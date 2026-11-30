import "server-only";
import { and, eq, sql } from "drizzle-orm";
import type { VerifiedIdentity } from "@/server/auth/identity-provider";
import type { UserRole } from "@/server/auth/rbac";
import { classifyDbError } from "@/server/db/errors";
import {
  adminAuditLogs,
  ledgerAccounts,
  notificationPreferences,
  referrals,
  rewardAccounts,
  userPreferences,
  users,
  wallets,
} from "@/server/db/schema";
import type { Database, DbExecutor } from "@/server/db/types";
import { ApiError } from "@/server/http/response";
import { logger } from "@/server/observability/logger";
import { randomCode } from "@/server/security/hash";

export type UserRow = typeof users.$inferSelect;

const NOTIFICATION_CATEGORIES = ["TRANSACTIONS", "WALLET", "SECURITY", "PROMOTIONS", "SUPPORT"] as const;
const REFERRAL_CODE_PATTERN = /^[A-Z0-9]{6,16}$/;

export function normaliseEmail(email: string | undefined): string | null {
  const e = email?.trim().toLowerCase();
  return e ? e : null;
}

export function walletAccountCode(userId: string): string {
  return `customer_wallet:${userId}`;
}

export async function findUserByFirebaseUid(db: DbExecutor, uid: string): Promise<UserRow | undefined> {
  const [row] = await db.select().from(users).where(eq(users.firebaseUid, uid)).limit(1);
  return row;
}

export async function findUserById(db: DbExecutor, id: string): Promise<UserRow | undefined> {
  const [row] = await db.select().from(users).where(eq(users.id, id)).limit(1);
  return row;
}

/**
 * Create the user and everything a new account needs, atomically:
 * user row, wallet ledger account, wallet, preferences, notification
 * preferences, reward account and (optionally) a referral link.
 *
 * Role is always CUSTOMER here — whatever the token or client claims.
 */
async function provisionUser(
  db: Database,
  identity: VerifiedIdentity,
  referralCode: string | undefined,
  now: Date,
): Promise<{ user: UserRow; referralApplied: boolean }> {
  return db.transaction(async (tx) => {
    const [user] = await tx
      .insert(users)
      .values({
        firebaseUid: identity.uid,
        email: normaliseEmail(identity.email),
        emailVerified: identity.emailVerified,
        phoneNumber: identity.phoneNumber ?? null,
        phoneVerified: Boolean(identity.phoneNumber),
        displayName: identity.name?.slice(0, 80) ?? null,
        photoUrl: identity.picture ?? null,
        referralCode: randomCode(8),
        lastLoginAt: now,
      })
      .returning();
    if (!user) throw new Error("user insert returned no row");

    const [account] = await tx
      .insert(ledgerAccounts)
      .values({
        code: walletAccountCode(user.id),
        name: "Customer wallet",
        type: "LIABILITY",
        currency: "NGN",
        userId: user.id,
        isSystem: false,
        allowNegative: false,
      })
      .returning({ id: ledgerAccounts.id });
    if (!account) throw new Error("ledger account insert returned no row");

    await tx.insert(wallets).values({ userId: user.id, ledgerAccountId: account.id, currency: "NGN" });
    await tx.insert(userPreferences).values({ userId: user.id });
    await tx.insert(notificationPreferences).values(
      NOTIFICATION_CATEGORIES.map((category) => ({ userId: user.id, category, inApp: true })),
    );
    await tx.insert(rewardAccounts).values({ userId: user.id });

    let referralApplied = false;
    const code = referralCode?.trim().toUpperCase();
    if (code && REFERRAL_CODE_PATTERN.test(code)) {
      const [referrer] = await tx
        .select({ id: users.id, status: users.status })
        .from(users)
        .where(eq(users.referralCode, code))
        .limit(1);
      if (referrer && referrer.id !== user.id && referrer.status === "ACTIVE") {
        await tx.update(users).set({ referredByUserId: referrer.id }).where(eq(users.id, user.id));
        await tx.insert(referrals).values({
          referrerUserId: referrer.id,
          referredUserId: user.id,
          codeUsed: code,
        });
        user.referredByUserId = referrer.id;
        referralApplied = true;
      }
    }

    return { user, referralApplied };
  });
}

/** Keep identity fields in sync with the provider on every sign-in. Never touches role/status. */
async function syncExistingUser(db: DbExecutor, existing: UserRow, identity: VerifiedIdentity, now: Date) {
  const [updated] = await db
    .update(users)
    .set({
      email: normaliseEmail(identity.email) ?? existing.email,
      emailVerified: identity.emailVerified,
      // Keep a name the user chose; only fill it if empty.
      displayName: existing.displayName ?? identity.name?.slice(0, 80) ?? null,
      photoUrl: identity.picture ?? existing.photoUrl,
      phoneNumber: identity.phoneNumber ?? existing.phoneNumber,
      lastLoginAt: now,
    })
    .where(eq(users.id, existing.id))
    .returning();
  return updated ?? existing;
}

/**
 * Resolve the FluxPay user for a verified identity, creating the account on
 * first sign-in. Safe under concurrent first sign-ins (unique firebase_uid).
 */
export async function findOrCreateUser(
  db: Database,
  identity: VerifiedIdentity,
  opts: { referralCode?: string; now: Date },
): Promise<{ user: UserRow; created: boolean; referralApplied: boolean }> {
  const existing = await findUserByFirebaseUid(db, identity.uid);
  if (existing) {
    return { user: await syncExistingUser(db, existing, identity, opts.now), created: false, referralApplied: false };
  }

  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const { user, referralApplied } = await provisionUser(db, identity, opts.referralCode, opts.now);
      logger.info("user provisioned", { userId: user.id });
      return { user, created: true, referralApplied };
    } catch (err) {
      const cls = classifyDbError(err);
      if (cls?.code !== "UNIQUE_VIOLATION") throw err;

      if (cls.constraint === "users_firebase_uid_uq") {
        // Another request provisioned this user concurrently.
        const raced = await findUserByFirebaseUid(db, identity.uid);
        if (raced) return { user: raced, created: false, referralApplied: false };
      }
      if (cls.constraint === "users_email_lower_uq") {
        throw new ApiError(
          409,
          "ACCOUNT_CONFLICT",
          "An account with this email already exists. Sign in with the method you used originally.",
        );
      }
      if (cls.constraint === "users_referral_code_uq" && attempt < 3) continue; // regenerate code
      throw err;
    }
  }
  throw new Error("unreachable");
}

// ─── Profile ────────────────────────────────────────────────────────────────

export interface ProfileDto {
  id: string;
  email: string | null;
  emailVerified: boolean;
  phoneNumber: string | null;
  displayName: string | null;
  photoUrl: string | null;
  role: UserRole;
  status: UserRow["status"];
  referralCode: string;
  deletionRequestedAt: string | null;
  createdAt: string;
  preferences: {
    language: "en" | "ha";
    theme: "system" | "light" | "dark";
    voiceEnabled: boolean;
    voiceLanguage: "en" | "ha";
    speakResponses: boolean;
  };
}

export async function getProfile(db: DbExecutor, userId: string): Promise<ProfileDto> {
  const [row] = await db
    .select({ user: users, prefs: userPreferences })
    .from(users)
    .leftJoin(userPreferences, eq(userPreferences.userId, users.id))
    .where(eq(users.id, userId))
    .limit(1);
  if (!row) throw new ApiError(404, "NOT_FOUND", "Account not found.");
  return toProfileDto(row.user, row.prefs);
}

/** Shape a user row (and its optional preferences row) as the public profile. */
export function toProfileDto(user: UserRow, prefs: typeof userPreferences.$inferSelect | null): ProfileDto {
  return {
    id: user.id,
    email: user.email,
    emailVerified: user.emailVerified,
    phoneNumber: user.phoneNumber,
    displayName: user.displayName,
    photoUrl: user.photoUrl,
    role: user.role,
    status: user.status,
    referralCode: user.referralCode,
    deletionRequestedAt: user.deletionRequestedAt?.toISOString() ?? null,
    createdAt: user.createdAt.toISOString(),
    preferences: {
      language: prefs?.language ?? "en",
      theme: prefs?.theme ?? "system",
      voiceEnabled: prefs?.voiceEnabled ?? false,
      voiceLanguage: prefs?.voiceLanguage ?? "en",
      speakResponses: prefs?.speakResponses ?? false,
    },
  };
}

export interface ProfilePatch {
  displayName?: string | null;
  preferences?: Partial<ProfileDto["preferences"]>;
}

/** Only whitelisted, self-service fields. Role, status, email and ids are not editable here. */
export async function updateProfile(db: Database, userId: string, patch: ProfilePatch): Promise<ProfileDto> {
  await db.transaction(async (tx) => {
    if (patch.displayName !== undefined) {
      await tx.update(users).set({ displayName: patch.displayName }).where(eq(users.id, userId));
    }
    if (patch.preferences && Object.keys(patch.preferences).length > 0) {
      await tx
        .insert(userPreferences)
        .values({ userId, ...patch.preferences })
        .onConflictDoUpdate({ target: userPreferences.userId, set: patch.preferences });
    }
  });
  return getProfile(db, userId);
}

export async function setEmailVerified(db: DbExecutor, userId: string, verified: boolean) {
  await db.update(users).set({ emailVerified: verified }).where(eq(users.id, userId));
}

// ─── Account deletion requests ──────────────────────────────────────────────
// A request only flags the account. Staff process it (Phase 12): personal data
// is anonymised while financial records are retained as the law requires.

export async function requestAccountDeletion(
  db: Database,
  user: Pick<UserRow, "id" | "role">,
  opts: { reason?: string; now: Date },
) {
  await db.transaction(async (tx) => {
    const [updated] = await tx
      .update(users)
      .set({ status: "DELETION_REQUESTED", deletionRequestedAt: opts.now })
      .where(and(eq(users.id, user.id), eq(users.status, "ACTIVE")))
      .returning({ id: users.id });
    if (!updated) throw new ApiError(409, "CONFLICT", "A deletion request is already pending for this account.");
    await tx.insert(adminAuditLogs).values({
      actorUserId: user.id,
      actorRole: user.role,
      action: "account.deletion_requested",
      targetType: "user",
      targetId: user.id,
      reason: opts.reason?.slice(0, 500) ?? null,
    });
  });
}

export async function cancelAccountDeletion(db: Database, user: Pick<UserRow, "id" | "role">) {
  await db.transaction(async (tx) => {
    const [updated] = await tx
      .update(users)
      .set({ status: "ACTIVE", deletionRequestedAt: null })
      .where(and(eq(users.id, user.id), eq(users.status, "DELETION_REQUESTED")))
      .returning({ id: users.id });
    if (!updated) throw new ApiError(409, "CONFLICT", "There is no pending deletion request.");
    await tx.insert(adminAuditLogs).values({
      actorUserId: user.id,
      actorRole: user.role,
      action: "account.deletion_cancelled",
      targetType: "user",
      targetId: user.id,
    });
  });
}

/** Used by tests and admin tooling to assert there is exactly one wallet. */
export async function countWallets(db: DbExecutor, userId: string): Promise<number> {
  const [r] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(wallets)
    .where(eq(wallets.userId, userId));
  return r?.n ?? 0;
}
