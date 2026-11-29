import { z } from "zod";
import { slugSchema } from "./catalogue";

/** Shared (client + server) validation for orders. */

export const meterTypeSchema = z.enum(["PREPAID", "POSTPAID"]);

export const createQuoteSchema = z
  .object({
    productSlug: slugSchema,
    /** Phone number, smartcard or meter number (normalised on the server). */
    destination: z.string().trim().min(6).max(20),
    /** Face-value products only (airtime, electricity): kobo as a string. */
    amountKobo: z
      .string()
      .regex(/^[1-9]\d{0,13}$/, "Enter a whole amount in kobo")
      .transform((v) => BigInt(v))
      .optional(),
    meterType: meterTypeSchema.optional(),
  })
  .strict();

/** Client-generated, one per confirmation attempt (e.g. a UUID). */
export const idempotencyKeySchema = z.string().regex(/^[A-Za-z0-9_-]{16,100}$/, "Invalid Idempotency-Key");

export const refundRequestSchema = z
  .object({ reason: z.string().trim().min(10, "Tell us what went wrong (at least 10 characters)").max(500) })
  .strict();

export const refundDecisionSchema = z
  .object({ reason: z.string().trim().min(5).max(500) })
  .strict();

export const orderListQuerySchema = z
  .object({
    cursor: z.string().max(100).optional(),
    limit: z.coerce.number().int().min(1).max(50).optional(),
  })
  .strict();

/** +234XXXXXXXXXX from 0XXXXXXXXXX / 234XXXXXXXXXX / +234XXXXXXXXXX. */
export function normaliseNigerianPhone(input: string): string | null {
  const digits = input.replace(/[\s()-]/g, "");
  const m = /^(?:\+?234|0)([789][01]\d{8})$/.exec(digits);
  return m ? `+234${m[1]}` : null;
}

export function normaliseAccountNumber(input: string, kind: "SMARTCARD" | "METER"): string | null {
  const digits = input.replace(/[\s-]/g, "");
  const ok = kind === "SMARTCARD" ? /^\d{8,12}$/.test(digits) : /^\d{6,13}$/.test(digits);
  return ok ? digits : null;
}
