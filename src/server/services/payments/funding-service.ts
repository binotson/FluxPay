import "server-only";
import { randomBytes } from "node:crypto";
import { and, eq, gt, inArray, lt } from "drizzle-orm";
import { FUNDING_LIMITS, type FundingResult, type FundingStart } from "@/lib/payments/types";
import type { Deps } from "@/server/container";
import { ledgerTransactions, paymentTransactions, paymentWebhookEvents } from "@/server/db/schema";
import type { DbExecutor } from "@/server/db/types";
import { ApiError } from "@/server/http/response";
import { GatewayError, type VerifiedPayment } from "@/server/integrations/payments/payment-provider";
import { inMoneyTransaction } from "@/server/services/ledger/posting";
import { logger } from "@/server/observability/logger";
import { creditWalletFromPaymentTx, findWallet } from "@/server/services/wallet/wallet-service";

/**
 * Wallet funding through the payment gateway (Paystack).
 *
 *  1. start:   create a PENDING payment, then ask the gateway for a checkout URL.
 *  2. confirm: ALWAYS re-verify with the gateway API (never trust the browser
 *              redirect or the webhook body), check reference, amount and
 *              currency against our record, then mark SUCCESSFUL and credit
 *              the wallet in one database transaction (exactly once).
 *  3. webhook: authenticated by signature, de-duplicated, then confirm.
 *  4. reconcile: re-verify payments left PENDING (closed tab, lost webhook).
 *
 * The gateway is never called inside a database transaction.
 */

type FundingDeps = Pick<Deps, "db" | "payments" | "now">;

/** Only call an unpaid payment abandoned after this long. */
export const ABANDON_AFTER_MS = 30 * 60_000;

const DATE_FMT = new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Lagos", year: "numeric", month: "2-digit", day: "2-digit" });
const ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";

export function newFundingReference(now: Date): string {
  const date = DATE_FMT.format(now).replaceAll("-", "");
  const bytes = randomBytes(10);
  const suffix = [...bytes].map((b) => ALPHABET[b % ALPHABET.length]).join("");
  return `FXP-FUND-${date}-${suffix}`;
}

function unavailable(): ApiError {
  return new ApiError(503, "SERVICE_UNAVAILABLE", "Wallet funding is temporarily unavailable. Please try again shortly.");
}

const FAILURE_MESSAGES: Record<string, string> = {
  FAILED: "The payment was not successful. No money was added to your wallet.",
  ABANDONED: "The payment was not completed. No money was added to your wallet.",
  REVERSED: "The payment was reversed by the bank. No money was added to your wallet.",
  AMOUNT_MISMATCH: "We could not confirm this payment. Our team has been alerted and will contact you.",
};

async function isCredited(db: DbExecutor, paymentId: string): Promise<boolean> {
  const [row] = await db
    .select({ id: ledgerTransactions.id })
    .from(ledgerTransactions)
    .where(and(eq(ledgerTransactions.paymentTransactionId, paymentId), eq(ledgerTransactions.type, "WALLET_FUNDING")));
  return Boolean(row);
}

type PaymentRow = typeof paymentTransactions.$inferSelect;

async function toResult(db: DbExecutor, p: PaymentRow): Promise<FundingResult> {
  const credited = await isCredited(db, p.id);
  const message =
    p.failureReason === "AMOUNT_MISMATCH"
      ? FAILURE_MESSAGES.AMOUNT_MISMATCH!
      : p.status !== "PENDING" && p.status !== "SUCCESSFUL"
        ? FAILURE_MESSAGES[p.status]!
        : null;
  return { reference: p.reference, status: p.status, amountKobo: p.amountKobo.toString(), credited, message };
}

// ─── 1. Start ───────────────────────────────────────────────────────────────

export async function startFunding(
  d: FundingDeps,
  input: { userId: string; email: string | null; amountKobo: bigint; callbackUrl: string },
): Promise<FundingStart> {
  if (!d.payments.configured) throw unavailable();
  if (!input.email) throw new ApiError(409, "CONFLICT", "Add an email address to your account to fund your wallet.");
  if (input.amountKobo < FUNDING_LIMITS.minKobo || input.amountKobo > FUNDING_LIMITS.maxKobo) {
    throw new ApiError(400, "VALIDATION_FAILED", "Choose an amount between ₦100 and ₦500,000.");
  }
  if (input.amountKobo % 100n !== 0n) throw new ApiError(400, "VALIDATION_FAILED", "Enter a whole naira amount.");

  const wallet = await findWallet(d.db, input.userId);
  if (!wallet) throw new ApiError(409, "CONFLICT", "No wallet found for this account.");
  if (wallet.status !== "ACTIVE") {
    throw new ApiError(403, "WALLET_UNAVAILABLE", "Your wallet is not active. Please contact support.");
  }

  const reference = newFundingReference(d.now());
  const [payment] = await d.db
    .insert(paymentTransactions)
    .values({
      userId: input.userId,
      walletId: wallet.id,
      provider: d.payments.name,
      environment: d.payments.environment,
      reference,
      amountKobo: input.amountKobo,
      currency: wallet.currency,
      status: "PENDING",
      // The app clock (injectable), so reconciliation ages are consistent.
      createdAt: d.now(),
    })
    .returning();
  if (!payment) throw new Error("payment insert returned no row");

  try {
    const init = await d.payments.initialize({
      reference,
      amountKobo: input.amountKobo,
      currency: wallet.currency,
      email: input.email,
      callbackUrl: input.callbackUrl,
      metadata: { purpose: "wallet_funding", payment_id: payment.id },
    });
    await d.db
      .update(paymentTransactions)
      .set({ authorizationUrl: init.authorizationUrl })
      .where(eq(paymentTransactions.id, payment.id));
    return { reference, amountKobo: input.amountKobo.toString(), authorizationUrl: init.authorizationUrl };
  } catch (err) {
    const reason = err instanceof GatewayError ? `init_${err.kind.toLowerCase()}` : "init_error";
    await d.db
      .update(paymentTransactions)
      .set({ status: "FAILED", failureReason: reason })
      .where(eq(paymentTransactions.id, payment.id));
    logger.warn("payment initialization failed", { paymentId: payment.id, reason });
    throw err instanceof GatewayError && err.kind === "REJECTED"
      ? new ApiError(400, "BAD_REQUEST", "The payment could not be started. Please check the amount and try again.")
      : unavailable();
  }
}

// ─── 2. Confirm ─────────────────────────────────────────────────────────────

/**
 * Verify a payment with the gateway and apply the result. Safe to call any
 * number of times, from anywhere, concurrently.
 * With `userId`, only that user's payment can be confirmed (404 otherwise).
 */
export async function confirmFunding(
  d: FundingDeps,
  reference: string,
  opts: { userId?: string; source: "customer" | "webhook" | "reconcile" },
): Promise<FundingResult> {
  const [payment] = await d.db.select().from(paymentTransactions).where(eq(paymentTransactions.reference, reference));
  if (!payment || (opts.userId && payment.userId !== opts.userId)) {
    throw new ApiError(404, "NOT_FOUND", "Payment not found.");
  }

  // Final states need no gateway call (but make sure a success was credited).
  if (payment.status === "SUCCESSFUL") {
    if (!(await isCredited(d.db, payment.id))) {
      await inMoneyTransaction(d.db, (tx) =>
        creditWalletFromPaymentTx(tx, { paymentTransactionId: payment.id, actorType: "SYSTEM" }),
      );
    }
    return toResult(d.db, payment);
  }
  if (payment.status === "FAILED" || payment.status === "REVERSED") return toResult(d.db, payment);

  if (!d.payments.configured) throw unavailable();
  if (payment.environment !== d.payments.environment) {
    // Keys were switched between test and live: never verify across modes.
    logger.error("payment environment mismatch", { paymentId: payment.id, payment: payment.environment, gateway: d.payments.environment });
    throw unavailable();
  }

  let verified: VerifiedPayment;
  try {
    verified = await d.payments.verify(payment.reference);
  } catch (err) {
    if (err instanceof GatewayError && err.kind === "NOT_FOUND") return toResult(d.db, payment); // not paid yet
    logger.warn("payment verification unavailable", { paymentId: payment.id, source: opts.source });
    throw unavailable();
  }

  const now = d.now();
  const updated = await inMoneyTransaction(d.db, async (tx) => {
    const [locked] = await tx.select().from(paymentTransactions).where(eq(paymentTransactions.id, payment.id)).for("update");
    if (!locked) throw new Error("payment vanished");
    // Another request finished first.
    if (locked.status === "SUCCESSFUL" || locked.status === "FAILED" || locked.status === "REVERSED") return locked;

    const matches =
      verified.reference === locked.reference &&
      verified.currency === locked.currency &&
      verified.amountKobo === locked.amountKobo;

    if (verified.status === "SUCCESSFUL" && !matches) {
      // Paid, but not what we asked for: never credit automatically.
      logger.error("payment amount/currency mismatch", {
        paymentId: locked.id,
        expectedKobo: locked.amountKobo.toString(),
        gatewayKobo: verified.amountKobo.toString(),
        expectedCurrency: locked.currency,
        gatewayCurrency: verified.currency,
      });
      const [row] = await tx
        .update(paymentTransactions)
        .set({
          status: "FAILED",
          failureReason: "AMOUNT_MISMATCH",
          providerTransactionId: verified.providerTransactionId,
          verifiedAt: now,
          verificationPayload: verified.redacted,
        })
        .where(eq(paymentTransactions.id, locked.id))
        .returning();
      return row!;
    }

    if (verified.status === "PENDING") return locked;
    // Paystack reports a freshly initialized, not-yet-paid transaction as
    // "abandoned"; the customer may still be on the checkout page.
    if (verified.status === "ABANDONED" && now.getTime() - locked.createdAt.getTime() < ABANDON_AFTER_MS) return locked;

    const [row] = await tx
      .update(paymentTransactions)
      .set({
        status: verified.status,
        providerTransactionId: verified.providerTransactionId,
        feeKobo: verified.feeKobo,
        paidAt: verified.paidAt,
        verifiedAt: now,
        channel: verified.channel,
        failureReason: verified.status === "SUCCESSFUL" ? null : (verified.gatewayMessage ?? verified.status.toLowerCase()),
        verificationPayload: verified.redacted,
      })
      .where(eq(paymentTransactions.id, locked.id))
      .returning();

    if (verified.status === "SUCCESSFUL") {
      await creditWalletFromPaymentTx(tx, { paymentTransactionId: locked.id, actorType: "SYSTEM" });
    }
    return row!;
  });

  if (updated.status === "SUCCESSFUL") logger.info("wallet funded", { paymentId: updated.id, source: opts.source });
  return toResult(d.db, updated);
}

// ─── 3. Webhooks ────────────────────────────────────────────────────────────

export type WebhookOutcome = "PROCESSED" | "DUPLICATE" | "IGNORED";

/**
 * Handle a gateway webhook. Throws ApiError 401 for a bad signature (nothing
 * is stored), and 503 if verification is temporarily impossible so the
 * gateway retries later.
 */
export async function handlePaymentWebhook(
  d: FundingDeps,
  rawBody: string,
  signature: string | null,
): Promise<WebhookOutcome> {
  if (!d.payments.configured) throw unavailable();
  if (!d.payments.verifyWebhookSignature(rawBody, signature)) {
    logger.warn("payment webhook rejected: bad signature");
    throw new ApiError(401, "UNAUTHENTICATED", "Invalid signature.");
  }

  let event;
  try {
    event = d.payments.parseWebhook(rawBody);
  } catch {
    throw new ApiError(400, "BAD_REQUEST", "Malformed webhook.");
  }

  const [inserted] = await d.db
    .insert(paymentWebhookEvents)
    .values({
      provider: d.payments.name,
      dedupeKey: event.dedupeKey,
      eventType: event.event,
      reference: event.reference,
      signatureValid: true,
      payload: event.payload,
    })
    .onConflictDoNothing({ target: [paymentWebhookEvents.provider, paymentWebhookEvents.dedupeKey] })
    .returning();

  let row = inserted;
  if (!row) {
    const [existing] = await d.db
      .select()
      .from(paymentWebhookEvents)
      .where(and(eq(paymentWebhookEvents.provider, d.payments.name), eq(paymentWebhookEvents.dedupeKey, event.dedupeKey)));
    if (!existing || existing.status === "PROCESSED" || existing.status === "IGNORED") return "DUPLICATE";
    row = existing; // a previous attempt failed: retry it
  }

  const mark = (status: "PROCESSED" | "IGNORED" | "FAILED" | "PROCESSING", lastError: string | null = null) =>
    d.db
      .update(paymentWebhookEvents)
      .set({
        status,
        lastError,
        attempts: row.attempts + 1,
        processedAt: status === "PROCESSED" || status === "IGNORED" ? d.now() : null,
      })
      .where(eq(paymentWebhookEvents.id, row.id));

  if (event.event !== "charge.success" || !event.reference) {
    await mark("IGNORED");
    return "IGNORED";
  }

  const [ours] = await d.db
    .select({ id: paymentTransactions.id })
    .from(paymentTransactions)
    .where(eq(paymentTransactions.reference, event.reference));
  if (!ours) {
    // Not a FluxPay funding reference (e.g. another integration on the account).
    await mark("IGNORED");
    return "IGNORED";
  }

  try {
    await confirmFunding(d, event.reference, { source: "webhook" });
    await mark("PROCESSED");
    return "PROCESSED";
  } catch (err) {
    await mark("FAILED", err instanceof Error ? err.message.slice(0, 300) : "error");
    throw err;
  }
}

// ─── 4. Reconciliation ──────────────────────────────────────────────────────

export interface ReconcileSummary {
  checked: number;
  successful: number;
  failed: number;
  stillPending: number;
  errors: number;
  expired: number;
}

/**
 * Re-verify payments still PENDING/ABANDONED (customer closed the tab, webhook
 * lost). Payments older than `expireAfterHours` that the gateway never saw
 * become ABANDONED. Scheduled by the worker in Phase 8.
 */
export async function reconcilePendingPayments(
  d: FundingDeps,
  opts: { minAgeMinutes?: number; expireAfterHours?: number; limit?: number } = {},
): Promise<ReconcileSummary> {
  const now = d.now();
  const minAge = new Date(now.getTime() - (opts.minAgeMinutes ?? 10) * 60_000);
  const maxAge = new Date(now.getTime() - (opts.expireAfterHours ?? 48) * 3_600_000);
  const summary: ReconcileSummary = { checked: 0, successful: 0, failed: 0, stillPending: 0, errors: 0, expired: 0 };

  const candidates = await d.db
    .select()
    .from(paymentTransactions)
    .where(
      and(
        inArray(paymentTransactions.status, ["PENDING", "ABANDONED"]),
        lt(paymentTransactions.createdAt, minAge),
        gt(paymentTransactions.createdAt, new Date(maxAge.getTime() - 7 * 24 * 3_600_000)),
        eq(paymentTransactions.environment, d.payments.environment),
      ),
    )
    .limit(opts.limit ?? 50);

  for (const p of candidates) {
    summary.checked += 1;
    try {
      const r = await confirmFunding(d, p.reference, { source: "reconcile" });
      if (r.status === "SUCCESSFUL") summary.successful += 1;
      else if (r.status === "FAILED" || r.status === "REVERSED") summary.failed += 1;
      else if (p.createdAt < maxAge && p.status === "PENDING") {
        await d.db
          .update(paymentTransactions)
          .set({ status: "ABANDONED", failureReason: "expired_unpaid" })
          .where(and(eq(paymentTransactions.id, p.id), eq(paymentTransactions.status, "PENDING")));
        summary.expired += 1;
      } else summary.stillPending += 1;
    } catch {
      summary.errors += 1;
    }
  }
  return summary;
}
