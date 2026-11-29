import { z } from "zod";

/** Shared (client + server) validation for authentication and profile inputs. */

export const passwordSchema = z
  .string()
  .min(8, "Use at least 8 characters")
  .max(128, "Use at most 128 characters")
  .regex(/[A-Za-z]/, "Include at least one letter")
  .regex(/[0-9]/, "Include at least one number");

export const emailSchema = z.email("Enter a valid email address").max(254);

export const referralCodeSchema = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[A-Z0-9]{6,16}$/, "Referral codes are 6–16 letters or numbers");

export const displayNameSchema = z
  .string()
  .trim()
  .min(1, "Enter your name")
  .max(80, "Use at most 80 characters")
  .regex(/^[^<>{}]*$/, "Name contains invalid characters");

export const createSessionSchema = z
  .object({
    idToken: z.string().min(20).max(8192),
    referralCode: referralCodeSchema.optional(),
  })
  .strict();

export const endSessionSchema = z.object({ allDevices: z.boolean().optional() }).strict();

export const preferencesPatchSchema = z
  .object({
    language: z.enum(["en", "ha"]).optional(),
    theme: z.enum(["system", "light", "dark"]).optional(),
    voiceEnabled: z.boolean().optional(),
    voiceLanguage: z.enum(["en", "ha"]).optional(),
    speakResponses: z.boolean().optional(),
  })
  .strict();

export const profilePatchSchema = z
  .object({
    displayName: displayNameSchema.nullable().optional(),
    preferences: preferencesPatchSchema.optional(),
  })
  .strict()
  .refine((v) => v.displayName !== undefined || v.preferences !== undefined, "Nothing to update");

export const deletionRequestSchema = z
  .object({
    confirm: z.literal(true, "Please confirm the deletion request"),
    reason: z.string().trim().max(500).optional(),
  })
  .strict();
