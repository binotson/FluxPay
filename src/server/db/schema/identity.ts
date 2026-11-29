import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  index,
  pgTable,
  text,
  uniqueIndex,
  uuid,
  type AnyPgColumn,
} from "drizzle-orm/pg-core";
import {
  id,
  languageCode,
  themePreference,
  timestamps,
  tstz,
  userRole,
  userStatus,
  createdAt,
} from "./_shared";

export const users = pgTable(
  "users",
  {
    id: id(),
    /** Firebase Authentication UID — the only identity link to Firebase. */
    firebaseUid: text("firebase_uid").notNull(),
    email: text("email"),
    emailVerified: boolean("email_verified").notNull().default(false),
    /** E.164 format, e.g. +2348012345678. */
    phoneNumber: text("phone_number"),
    phoneVerified: boolean("phone_verified").notNull().default(false),
    displayName: text("display_name"),
    photoUrl: text("photo_url"),
    /** New users are always CUSTOMER; only staff tooling can change this. */
    role: userRole("role").notNull().default("CUSTOMER"),
    status: userStatus("status").notNull().default("ACTIVE"),
    referralCode: text("referral_code").notNull(),
    referredByUserId: uuid("referred_by_user_id").references((): AnyPgColumn => users.id, {
      onDelete: "set null",
    }),
    /** App-level TOTP MFA for staff (encrypted secret; never plaintext). */
    mfaEnabled: boolean("mfa_enabled").notNull().default(false),
    mfaSecretCiphertext: text("mfa_secret_ciphertext"),
    lastLoginAt: tstz("last_login_at"),
    deletionRequestedAt: tstz("deletion_requested_at"),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("users_firebase_uid_uq").on(t.firebaseUid),
    uniqueIndex("users_email_lower_uq").on(sql`lower(${t.email})`),
    uniqueIndex("users_phone_number_uq").on(t.phoneNumber),
    uniqueIndex("users_referral_code_uq").on(t.referralCode),
    index("users_role_idx").on(t.role),
    index("users_created_at_idx").on(t.createdAt),
    check("users_phone_e164_ck", sql`${t.phoneNumber} IS NULL OR ${t.phoneNumber} ~ '^\\+[1-9][0-9]{7,14}$'`),
    check("users_referral_code_ck", sql`${t.referralCode} ~ '^[A-Z0-9]{6,16}$'`),
    check("users_not_self_referred_ck", sql`${t.referredByUserId} IS NULL OR ${t.referredByUserId} <> ${t.id}`),
  ],
);

export const userPreferences = pgTable("user_preferences", {
  userId: uuid("user_id")
    .primaryKey()
    .references(() => users.id, { onDelete: "cascade" }),
  language: languageCode("language").notNull().default("en"),
  theme: themePreference("theme").notNull().default("system"),
  voiceEnabled: boolean("voice_enabled").notNull().default(false),
  voiceLanguage: languageCode("voice_language").notNull().default("en"),
  speakResponses: boolean("speak_responses").notNull().default(false),
  ...timestamps(),
});

export const userSessions = pgTable(
  "user_sessions",
  {
    id: id(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    /** SHA-256 of the session cookie / token id — never the raw token. */
    sessionTokenHash: text("session_token_hash").notNull(),
    userAgent: text("user_agent"),
    /** Salted hash of the client IP; raw IPs are not stored. */
    ipHash: text("ip_hash"),
    lastSeenAt: tstz("last_seen_at").notNull().defaultNow(),
    expiresAt: tstz("expires_at").notNull(),
    revokedAt: tstz("revoked_at"),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("user_sessions_token_hash_uq").on(t.sessionTokenHash),
    index("user_sessions_user_idx").on(t.userId),
  ],
);
