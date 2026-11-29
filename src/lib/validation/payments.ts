import { z } from "zod";

/** Kobo as a decimal string (never a JSON number). Range rules live in the service. */
export const startFundingSchema = z
  .object({ amountKobo: z.string().regex(/^[1-9]\d{0,13}$/, "Enter a whole amount in kobo").transform((v) => BigInt(v)) })
  .strict();

export const fundingReferenceSchema = z.string().regex(/^FXP-FUND-\d{8}-[A-Z0-9]{10}$/);
