/**
 * Money utilities. All amounts are integer kobo held as `bigint`.
 * Floating-point numbers are never used for money.
 *
 * 1 NGN = 100 kobo.
 */

export type Kobo = bigint;

export const KOBO_PER_NAIRA = 100n;
export const BPS_DENOMINATOR = 10_000n;

export class MoneyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MoneyError";
  }
}

const NAIRA_PATTERN = /^(\d{1,15})(?:\.(\d{1,2}))?$/;

/**
 * Parse a naira amount written as a decimal string ("1500", "1,500.50") into kobo.
 * Rejects negatives, more than 2 decimal places, exponents and non-numeric input.
 */
export function nairaToKobo(input: string): Kobo {
  const normalised = input.trim().replace(/,/g, "");
  const match = NAIRA_PATTERN.exec(normalised);
  if (!match) throw new MoneyError(`Invalid naira amount: "${input}"`);
  const whole = BigInt(match[1]!);
  const fraction = BigInt((match[2] ?? "").padEnd(2, "0"));
  return whole * KOBO_PER_NAIRA + fraction;
}

/** Strictly parse a kobo integer from a string or safe integer. */
export function toKobo(value: string | number | bigint): Kobo {
  if (typeof value === "bigint") return value;
  if (typeof value === "number") {
    if (!Number.isSafeInteger(value)) throw new MoneyError(`Kobo must be a safe integer, got ${value}`);
    return BigInt(value);
  }
  if (!/^-?\d+$/.test(value.trim())) throw new MoneyError(`Invalid kobo value: "${value}"`);
  return BigInt(value.trim());
}

/** Serialise kobo for JSON transport (bigint is not JSON-serialisable). */
export function koboToString(kobo: Kobo): string {
  return kobo.toString();
}

/** Format kobo as "₦1,500.50". Pure string arithmetic — no floats. */
export function formatNaira(kobo: Kobo, opts: { symbol?: boolean; alwaysShowKobo?: boolean } = {}): string {
  const { symbol = true, alwaysShowKobo = true } = opts;
  const negative = kobo < 0n;
  const abs = negative ? -kobo : kobo;
  const whole = abs / KOBO_PER_NAIRA;
  const fraction = abs % KOBO_PER_NAIRA;
  const wholeStr = whole.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  const fractionStr = alwaysShowKobo || fraction !== 0n ? `.${fraction.toString().padStart(2, "0")}` : "";
  return `${negative ? "-" : ""}${symbol ? "₦" : ""}${wholeStr}${fractionStr}`;
}

/**
 * Apply basis points to an amount, rounding half away from zero.
 * e.g. applyBps(10_000n, 150) = 150n (1.5% of ₦100).
 */
export function applyBps(amount: Kobo, bps: number | bigint): Kobo {
  if (typeof bps === "number" && !Number.isSafeInteger(bps)) throw new MoneyError("bps must be an integer");
  const b = typeof bps === "bigint" ? bps : BigInt(bps);
  const product = amount * b;
  const negative = product < 0n;
  const abs = negative ? -product : product;
  const rounded = (abs + BPS_DENOMINATOR / 2n) / BPS_DENOMINATOR;
  return negative ? -rounded : rounded;
}

export function sumKobo(values: readonly Kobo[]): Kobo {
  return values.reduce((acc, v) => acc + v, 0n);
}

export function assertPositiveKobo(value: Kobo, label = "amount"): Kobo {
  if (value <= 0n) throw new MoneyError(`${label} must be greater than zero`);
  return value;
}
