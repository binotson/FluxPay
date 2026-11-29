/**
 * Map Postgres errors raised by FluxPay's integrity triggers/constraints
 * (see drizzle/0001_ledger_integrity.sql) to domain error codes.
 */

export type DbIntegrityCode =
  | "APPEND_ONLY_VIOLATION"
  | "LEDGER_UNBALANCED"
  | "LEDGER_DIRECT_BALANCE_CHANGE"
  | "LEDGER_CURRENCY_MISMATCH"
  | "WALLET_ACCOUNT_INVALID"
  | "INSUFFICIENT_FUNDS"
  | "UNIQUE_VIOLATION"
  | "FOREIGN_KEY_VIOLATION"
  | "CHECK_VIOLATION";

interface PgErrorLike {
  code?: string;
  constraint?: string;
  cause?: unknown;
}

function findPgError(err: unknown, depth = 0): PgErrorLike | undefined {
  if (!err || typeof err !== "object" || depth > 4) return undefined;
  const e = err as PgErrorLike;
  if (typeof e.code === "string" && /^[0-9A-Z]{5}$/.test(e.code)) return e;
  return findPgError(e.cause, depth + 1);
}

export function classifyDbError(err: unknown): { code: DbIntegrityCode; constraint?: string } | undefined {
  const pg = findPgError(err);
  if (!pg) return undefined;
  switch (pg.code) {
    case "FXP01":
      return { code: "APPEND_ONLY_VIOLATION" };
    case "FXP02":
      return { code: "LEDGER_UNBALANCED" };
    case "FXP03":
      return { code: "LEDGER_DIRECT_BALANCE_CHANGE" };
    case "FXP04":
      return { code: "LEDGER_CURRENCY_MISMATCH" };
    case "FXP05":
      return { code: "WALLET_ACCOUNT_INVALID" };
    case "23505":
      return { code: "UNIQUE_VIOLATION", constraint: pg.constraint };
    case "23503":
      return { code: "FOREIGN_KEY_VIOLATION", constraint: pg.constraint };
    case "23514":
      if (pg.constraint === "ledger_accounts_non_negative_ck") return { code: "INSUFFICIENT_FUNDS" };
      return { code: "CHECK_VIOLATION", constraint: pg.constraint };
    default:
      return undefined;
  }
}
