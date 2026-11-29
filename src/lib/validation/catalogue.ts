import { z } from "zod";

/** Validation for catalogue queries and staff catalogue changes. */

export const serviceTypeSchema = z.enum(["DATA", "AIRTIME", "CABLE_TV", "ELECTRICITY"]);

/** Network / biller codes as stored (e.g. "MTN", "IKEDC"). */
export const targetCodeSchema = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[A-Z0-9_]{2,32}$/, "Invalid code");

export const slugSchema = z
  .string()
  .trim()
  .regex(/^[a-z0-9](?:[a-z0-9-]{0,78}[a-z0-9])?$/, "Use lowercase letters, numbers and dashes");

/**
 * Kobo amounts travel as decimal strings (never JSON numbers, which are
 * floats). Positive, at most ₦10 billion.
 */
export const koboStringSchema = z
  .string()
  .regex(/^[1-9]\d{0,13}$/, "Enter a positive whole amount in kobo")
  .transform((v) => BigInt(v));

export const productQuerySchema = z
  .object({
    serviceType: serviceTypeSchema.optional(),
    network: targetCodeSchema.optional(),
    biller: targetCodeSchema.optional(),
  })
  .strict();

export const networkQuerySchema = z.object({ serviceType: z.enum(["DATA", "AIRTIME"]).optional() }).strict();

export const billerQuerySchema = z.object({ kind: z.enum(["CABLE_TV", "ELECTRICITY"]).optional() }).strict();

const reasonSchema = z.string().trim().min(5, "Give a short reason (at least 5 characters)").max(500);

export const pricingInputSchema = z.discriminatedUnion("pricingMode", [
  z.object({ pricingMode: z.literal("COST_PLUS_BPS"), markupBps: z.number().int().min(0).max(10_000) }).strict(),
  z.object({ pricingMode: z.literal("FIXED_PRICE"), fixedPriceKobo: koboStringSchema }).strict(),
  z
    .object({ pricingMode: z.literal("FACE_VALUE"), minAmountKobo: koboStringSchema, maxAmountKobo: koboStringSchema })
    .strict()
    .refine((v) => v.maxAmountKobo >= v.minAmountKobo, { message: "Maximum must be at least the minimum", path: ["maxAmountKobo"] })
    .refine((v) => v.minAmountKobo % 100n === 0n && v.maxAmountKobo % 100n === 0n, {
      message: "Amounts must be whole naira",
      path: ["minAmountKobo"],
    }),
]);

export const updatePricingSchema = z.object({ pricing: pricingInputSchema, reason: reasonSchema }).strict();

export const updateStatusSchema = z
  .object({
    isActive: z.boolean().optional(),
    isFeatured: z.boolean().optional(),
    sortOrder: z.number().int().min(-10_000).max(10_000).optional(),
    reason: reasonSchema,
  })
  .strict()
  .refine((v) => v.isActive !== undefined || v.isFeatured !== undefined || v.sortOrder !== undefined, "Nothing to update");

export const createProductSchema = z
  .object({
    providerProductId: z.uuid(),
    name: z.string().trim().min(2).max(120).optional(),
    description: z.string().trim().max(500).optional(),
    slug: slugSchema.optional(),
    dataVolumeMb: z.number().int().positive().max(10_000_000).optional(),
    validityDays: z.number().int().positive().max(3650).optional(),
    validityLabel: z.string().trim().max(60).optional(),
    pricing: pricingInputSchema,
    reason: reasonSchema,
  })
  .strict();

export const adminProductQuerySchema = z
  .object({
    serviceType: serviceTypeSchema.optional(),
    status: z.enum(["active", "inactive", "all"]).optional(),
  })
  .strict();

export const providerProductQuerySchema = z
  .object({
    serviceType: serviceTypeSchema.optional(),
    unmapped: z.enum(["true", "false"]).optional(),
  })
  .strict();
