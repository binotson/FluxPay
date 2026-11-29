import "server-only";
import { eq } from "drizzle-orm";
import { classifyDbError } from "@/server/db/errors";
import { ledgerEntries, ledgerTransactions } from "@/server/db/schema";
import type { Database, DbExecutor, DbTransaction } from "@/server/db/types";
import { ApiError } from "@/server/http/response";

/**
 * The one way money moves: a balanced, append-only ledger transaction.
 *
 * Rules are checked here (clear errors) AND by the database (no bypass):
 * at least two lines, positive amounts, one currency, debits = credits.
 *
 * LOCK ORDER: the database locks each account when its line is inserted,
 * in the order given. To avoid deadlocks every caller lists lines in the
 * same global order: customer wallet → purchase escrow → other system
 * accounts.
 */

export type LedgerTransactionType = (typeof ledgerTransactions.$inferInsert)["type"];
export type ActorType = (typeof ledgerTransactions.$inferInsert)["actorType"];

export interface LedgerLine {
  accountId: string;
  direction: "DEBIT" | "CREDIT";
  amountKobo: bigint;
}

export interface PostingInput {
  /** Unique financial reference, e.g. "HOLD:FXP-20261129-7K3QZ9". */
  reference: string;
  type: LedgerTransactionType;
  description: string;
  currency: string;
  lines: LedgerLine[];
  actorType: ActorType;
  actorUserId?: string | null;
  orderId?: string | null;
  paymentTransactionId?: string | null;
  refundId?: string | null;
  reversesTransactionId?: string | null;
  metadata?: Record<string, unknown> | null;
}

export class LedgerValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "LedgerValidationError";
  }
}

export function assertBalanced(lines: readonly LedgerLine[]): void {
  if (lines.length < 2) throw new LedgerValidationError("a ledger transaction needs at least two lines");
  let debits = 0n;
  let credits = 0n;
  for (const l of lines) {
    if (typeof l.amountKobo !== "bigint" || l.amountKobo <= 0n) {
      throw new LedgerValidationError("ledger line amounts must be positive bigint kobo");
    }
    if (l.direction === "DEBIT") debits += l.amountKobo;
    else credits += l.amountKobo;
  }
  if (debits !== credits) throw new LedgerValidationError(`unbalanced: debits ${debits} ≠ credits ${credits}`);
}

/** Post inside the caller's transaction. Returns the ledger transaction id. */
export async function postLedgerTransaction(tx: DbExecutor, input: PostingInput): Promise<string> {
  assertBalanced(input.lines);
  if (!/^[A-Z]{3}$/.test(input.currency)) throw new LedgerValidationError("invalid currency");

  const [txn] = await tx
    .insert(ledgerTransactions)
    .values({
      reference: input.reference,
      type: input.type,
      description: input.description,
      actorType: input.actorType,
      actorUserId: input.actorUserId ?? null,
      orderId: input.orderId ?? null,
      paymentTransactionId: input.paymentTransactionId ?? null,
      refundId: input.refundId ?? null,
      reversesTransactionId: input.reversesTransactionId ?? null,
      metadata: input.metadata ?? null,
    })
    .returning({ id: ledgerTransactions.id });
  if (!txn) throw new Error("ledger transaction insert returned no row");

  // One INSERT per line, in order, so account locks follow the documented order.
  for (const line of input.lines) {
    await tx.insert(ledgerEntries).values({
      transactionId: txn.id,
      accountId: line.accountId,
      direction: line.direction,
      amountKobo: line.amountKobo,
      currency: input.currency,
    });
  }
  return txn.id;
}

export async function findLedgerTransactionByReference(db: DbExecutor, reference: string) {
  const [row] = await db.select().from(ledgerTransactions).where(eq(ledgerTransactions.reference, reference));
  return row;
}

const RETRYABLE = new Set(["40001", "40P01"]); // serialization failure, deadlock

function pgCode(err: unknown): string | undefined {
  let e: unknown = err;
  for (let i = 0; i < 5 && e && typeof e === "object"; i++) {
    const code = (e as { code?: unknown }).code;
    if (typeof code === "string") return code;
    e = (e as { cause?: unknown }).cause;
  }
  return undefined;
}

/**
 * Run a money-moving unit of work in its own transaction, retrying a few
 * times on deadlock / serialization failure (the whole transaction is rolled
 * back first, so retrying is safe). Integrity violations become domain errors.
 */
export async function inMoneyTransaction<T>(db: Database, fn: (tx: DbTransaction) => Promise<T>, attempts = 3): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await db.transaction(fn);
    } catch (err) {
      const code = pgCode(err);
      if (code && RETRYABLE.has(code) && attempt < attempts) continue;
      throw toLedgerApiError(err);
    }
  }
}

export function toLedgerApiError(err: unknown): unknown {
  if (err instanceof ApiError) return err;
  const cls = classifyDbError(err);
  if (cls?.code === "INSUFFICIENT_FUNDS") {
    return new ApiError(409, "INSUFFICIENT_FUNDS", "Your wallet balance is not enough for this purchase.");
  }
  return err;
}
