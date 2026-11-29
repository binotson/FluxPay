import "server-only";
import { and, eq } from "drizzle-orm";
import { ledgerAccounts, ledgerEntries, ledgerTransactions, orders, paymentTransactions, wallets } from "@/server/db/schema";
import type { Database, DbExecutor, DbTransaction } from "@/server/db/types";
import { ApiError } from "@/server/http/response";
import { ensureProviderFloatAccount, getSystemAccountId, lockAccount } from "@/server/services/ledger/accounts";
import { inMoneyTransaction, postLedgerTransaction, type ActorType } from "@/server/services/ledger/posting";

/**
 * Wallet money movements. Every operation is:
 *  - atomic: one balanced ledger transaction, or nothing;
 *  - idempotent: repeating it returns the original posting (alreadyPosted);
 *  - race-safe: the order / payment row is locked first, so concurrent
 *    attempts are serialised and exactly one posting can happen;
 *  - deadlock-safe: accounts are locked wallet → escrow → system accounts.
 *
 * Purchase lifecycle (orders are built in Phase 8):
 *   hold    wallet  → escrow                     (PURCHASE_HOLD)
 *   settle  escrow  → revenue; cost → supplier   (PURCHASE_SETTLEMENT)
 *   reverse escrow  → wallet                     (PURCHASE_REVERSAL)
 * An order is settled OR reversed, never both, and only after a hold.
 */

export interface PostingResult {
  ledgerTransactionId: string;
  /** True when this call found an existing posting instead of creating one. */
  alreadyPosted: boolean;
}

interface Actor {
  actorType: ActorType;
  actorUserId?: string | null;
}

// ─── helpers ────────────────────────────────────────────────────────────────

async function lockOrder(tx: DbExecutor, orderId: string) {
  const [order] = await tx
    .select({
      id: orders.id,
      reference: orders.reference,
      userId: orders.userId,
      amountKobo: orders.amountKobo,
      currency: orders.currency,
    })
    .from(orders)
    .where(eq(orders.id, orderId))
    .for("update");
  if (!order) throw new ApiError(404, "NOT_FOUND", "Order not found.");
  return order;
}

async function orderPostings(tx: DbExecutor, orderId: string) {
  const rows = await tx
    .select({ id: ledgerTransactions.id, type: ledgerTransactions.type })
    .from(ledgerTransactions)
    .where(eq(ledgerTransactions.orderId, orderId));
  const find = (t: string) => rows.find((r) => r.type === t)?.id;
  return {
    hold: find("PURCHASE_HOLD"),
    settlement: find("PURCHASE_SETTLEMENT"),
    reversal: find("PURCHASE_REVERSAL"),
  };
}

/** The hold's wallet debit line: which wallet account paid, and how much. */
async function holdDetails(tx: DbExecutor, holdTxnId: string, escrowAccountId: string) {
  const lines = await tx
    .select({ accountId: ledgerEntries.accountId, direction: ledgerEntries.direction, amountKobo: ledgerEntries.amountKobo })
    .from(ledgerEntries)
    .where(eq(ledgerEntries.transactionId, holdTxnId));
  const escrowCredit = lines.find((l) => l.accountId === escrowAccountId && l.direction === "CREDIT");
  const walletDebit = lines.find((l) => l.accountId !== escrowAccountId && l.direction === "DEBIT");
  if (!escrowCredit || !walletDebit) throw new Error(`hold ${holdTxnId} has an unexpected shape`);
  return { heldKobo: escrowCredit.amountKobo, walletAccountId: walletDebit.accountId };
}

export async function findWallet(db: DbExecutor, userId: string, currency = "NGN") {
  const [row] = await db
    .select({
      id: wallets.id,
      status: wallets.status,
      currency: wallets.currency,
      ledgerAccountId: wallets.ledgerAccountId,
      balanceKobo: ledgerAccounts.balanceKobo,
    })
    .from(wallets)
    .innerJoin(ledgerAccounts, eq(ledgerAccounts.id, wallets.ledgerAccountId))
    .where(and(eq(wallets.userId, userId), eq(wallets.currency, currency)));
  return row;
}

// ─── Funding ────────────────────────────────────────────────────────────────

/**
 * Credit a wallet for a SUCCESSFUL payment, exactly once (Paystack, Phase 6).
 * The payment must already be verified with the gateway; this never trusts
 * client input. A frozen wallet is still credited (the money was received);
 * freezing only blocks spending.
 */
export async function creditWalletFromPayment(
  db: Database,
  input: { paymentTransactionId: string } & Actor,
): Promise<PostingResult> {
  return inMoneyTransaction(db, (tx) => creditWalletFromPaymentTx(tx, input));
}

/**
 * Same as creditWalletFromPayment, inside the caller's transaction (so a
 * payment can be marked verified and credited atomically).
 *
 * Gateway fees are FluxPay's expense: the wallet receives the full amount;
 * the clearing account expects the amount less the fee.
 */
export async function creditWalletFromPaymentTx(
  tx: DbTransaction,
  input: { paymentTransactionId: string } & Actor,
): Promise<PostingResult> {
  const [payment] = await tx
    .select()
    .from(paymentTransactions)
    .where(eq(paymentTransactions.id, input.paymentTransactionId))
    .for("update");
  if (!payment) throw new ApiError(404, "NOT_FOUND", "Payment not found.");

  const [existing] = await tx
    .select({ id: ledgerTransactions.id })
    .from(ledgerTransactions)
    .where(and(eq(ledgerTransactions.paymentTransactionId, payment.id), eq(ledgerTransactions.type, "WALLET_FUNDING")));
  if (existing) return { ledgerTransactionId: existing.id, alreadyPosted: true };

  if (payment.status !== "SUCCESSFUL") {
    throw new ApiError(409, "CONFLICT", "Only successful, verified payments can fund a wallet.");
  }

  const [wallet] = await tx
    .select({ userId: wallets.userId, status: wallets.status, currency: wallets.currency, ledgerAccountId: wallets.ledgerAccountId })
    .from(wallets)
    .where(eq(wallets.id, payment.walletId));
  if (!wallet || wallet.userId !== payment.userId) throw new Error(`payment ${payment.id} points at another user's wallet`);
  if (wallet.currency !== payment.currency) throw new Error(`payment ${payment.id} currency does not match its wallet`);
  if (wallet.status === "CLOSED") throw new ApiError(409, "CONFLICT", "This wallet is closed; the payment needs manual handling.");

  const amount = payment.amountKobo;
  // A fee at or above the amount would be a gateway anomaly: keep it out of
  // the posting (it is still stored on the payment) for staff to review.
  const fee = payment.feeKobo !== null && payment.feeKobo > 0n && payment.feeKobo < amount ? payment.feeKobo : 0n;

  const clearing = await getSystemAccountId(tx, "paystackClearing");
  const lines: { accountId: string; direction: "DEBIT" | "CREDIT"; amountKobo: bigint }[] = [
    // Lock order: wallet first, then system accounts.
    { accountId: wallet.ledgerAccountId, direction: "CREDIT", amountKobo: amount },
    { accountId: clearing, direction: "DEBIT", amountKobo: amount - fee },
  ];
  if (fee > 0n) {
    lines.push({ accountId: await getSystemAccountId(tx, "paymentFees"), direction: "DEBIT", amountKobo: fee });
  }

  const id = await postLedgerTransaction(tx, {
    reference: `FUND:${payment.reference}`,
    type: "WALLET_FUNDING",
    description: "Wallet funding",
    currency: payment.currency,
    paymentTransactionId: payment.id,
    actorType: input.actorType,
    actorUserId: input.actorUserId ?? null,
    metadata: payment.feeKobo !== null ? { feeKobo: payment.feeKobo.toString(), feeRecorded: fee > 0n } : null,
    lines,
  });
  return { ledgerTransactionId: id, alreadyPosted: false };
}

// ─── Purchase hold / settle / reverse ───────────────────────────────────────

/**
 * Move the order amount from the customer's wallet into escrow. Runs inside
 * the caller's transaction (Phase 8 creates the order and the hold together).
 * The amount and owner come from the order row, never from the caller.
 */
export async function holdFundsForOrder(tx: DbTransaction, input: { orderId: string } & Actor): Promise<PostingResult> {
  const order = await lockOrder(tx, input.orderId);
  const posted = await orderPostings(tx, order.id);
  if (posted.hold) return { ledgerTransactionId: posted.hold, alreadyPosted: true };
  if (posted.settlement || posted.reversal) throw new Error(`order ${order.id} has postings but no hold`);

  const wallet = await findWallet(tx, order.userId, order.currency);
  if (!wallet) throw new ApiError(409, "CONFLICT", "No wallet found for this account.");
  if (wallet.status !== "ACTIVE") {
    throw new ApiError(403, "WALLET_UNAVAILABLE", "Your wallet is not active. Please contact support.");
  }

  // Lock the wallet account and check the balance for a clear error. The
  // database CHECK still forbids a negative balance if this were bypassed.
  const { balanceKobo } = await lockAccount(tx, wallet.ledgerAccountId);
  if (balanceKobo < order.amountKobo) {
    throw new ApiError(409, "INSUFFICIENT_FUNDS", "Your wallet balance is not enough for this purchase.", {
      requiredKobo: order.amountKobo.toString(),
    });
  }

  const escrow = await getSystemAccountId(tx, "purchaseEscrow");
  const id = await postLedgerTransaction(tx, {
    reference: `HOLD:${order.reference}`,
    type: "PURCHASE_HOLD",
    description: "Purchase payment held",
    currency: order.currency,
    orderId: order.id,
    actorType: input.actorType,
    actorUserId: input.actorUserId ?? null,
    lines: [
      { accountId: wallet.ledgerAccountId, direction: "DEBIT", amountKobo: order.amountKobo },
      { accountId: escrow, direction: "CREDIT", amountKobo: order.amountKobo },
    ],
  });
  return { ledgerTransactionId: id, alreadyPosted: false };
}

/**
 * Complete a purchase: recognise the held amount as revenue and the
 * supplier's actual cost against its float. Inside the caller's transaction.
 */
export async function settleOrder(
  tx: DbTransaction,
  input: { orderId: string; providerCode: string; costKobo: bigint } & Actor,
): Promise<PostingResult> {
  if (input.costKobo < 0n) throw new ApiError(400, "BAD_REQUEST", "Supplier cost cannot be negative.");
  const order = await lockOrder(tx, input.orderId);
  const posted = await orderPostings(tx, order.id);
  if (posted.settlement) return { ledgerTransactionId: posted.settlement, alreadyPosted: true };
  if (!posted.hold) throw new ApiError(409, "CONFLICT", "This order has no funds on hold.");
  if (posted.reversal) throw new ApiError(409, "CONFLICT", "This order was already reversed and cannot be settled.");

  const escrow = await getSystemAccountId(tx, "purchaseEscrow");
  const { heldKobo } = await holdDetails(tx, posted.hold, escrow);
  const revenue = await getSystemAccountId(tx, "salesRevenue");
  const lines = [
    { accountId: escrow, direction: "DEBIT" as const, amountKobo: heldKobo },
    { accountId: revenue, direction: "CREDIT" as const, amountKobo: heldKobo },
  ];
  if (input.costKobo > 0n) {
    const costOfSales = await getSystemAccountId(tx, "costOfSales");
    const float = await ensureProviderFloatAccount(tx, input.providerCode);
    lines.push(
      { accountId: costOfSales, direction: "DEBIT", amountKobo: input.costKobo },
      { accountId: float, direction: "CREDIT", amountKobo: input.costKobo },
    );
  }

  const id = await postLedgerTransaction(tx, {
    reference: `SETTLE:${order.reference}`,
    type: "PURCHASE_SETTLEMENT",
    description: "Purchase completed",
    currency: order.currency,
    orderId: order.id,
    actorType: input.actorType,
    actorUserId: input.actorUserId ?? null,
    metadata: {
      providerCode: input.providerCode,
      costKobo: input.costKobo.toString(),
      // A cost above the price is recorded as it happened and flagged for review.
      loss: input.costKobo > heldKobo,
    },
    lines,
  });
  return { ledgerTransactionId: id, alreadyPosted: false };
}

/**
 * Return held funds to the wallet they came from (definitive failure only;
 * uncertain outcomes stay in escrow for reconciliation). Inside the caller's
 * transaction. Frozen wallets are still credited back.
 */
export async function reverseOrderHold(
  tx: DbTransaction,
  input: { orderId: string; reason: string } & Actor,
): Promise<PostingResult> {
  const order = await lockOrder(tx, input.orderId);
  const posted = await orderPostings(tx, order.id);
  if (posted.reversal) return { ledgerTransactionId: posted.reversal, alreadyPosted: true };
  if (!posted.hold) throw new ApiError(409, "CONFLICT", "This order has no funds on hold.");
  if (posted.settlement) throw new ApiError(409, "CONFLICT", "This order was completed; use a refund instead.");

  const escrow = await getSystemAccountId(tx, "purchaseEscrow");
  const { heldKobo, walletAccountId } = await holdDetails(tx, posted.hold, escrow);
  // Lock order: wallet before escrow.
  await lockAccount(tx, walletAccountId);

  const id = await postLedgerTransaction(tx, {
    reference: `REVERSE:${order.reference}`,
    type: "PURCHASE_REVERSAL",
    description: "Purchase reversed, money returned",
    currency: order.currency,
    orderId: order.id,
    reversesTransactionId: posted.hold,
    actorType: input.actorType,
    actorUserId: input.actorUserId ?? null,
    metadata: { reason: input.reason.slice(0, 300) },
    lines: [
      { accountId: walletAccountId, direction: "CREDIT", amountKobo: heldKobo },
      { accountId: escrow, direction: "DEBIT", amountKobo: heldKobo },
    ],
  });
  return { ledgerTransactionId: id, alreadyPosted: false };
}

/** Standalone wrappers (own transaction, retry on deadlock) for workers and tests. */
export const walletOps = {
  hold: (db: Database, input: Parameters<typeof holdFundsForOrder>[1]) =>
    inMoneyTransaction(db, (tx) => holdFundsForOrder(tx, input)),
  settle: (db: Database, input: Parameters<typeof settleOrder>[1]) =>
    inMoneyTransaction(db, (tx) => settleOrder(tx, input)),
  reverse: (db: Database, input: Parameters<typeof reverseOrderHold>[1]) =>
    inMoneyTransaction(db, (tx) => reverseOrderHold(tx, input)),
};
