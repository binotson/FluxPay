import "server-only";
import { and, eq, gt, isNull, lt, or } from "drizzle-orm";
import { userSessions } from "@/server/db/schema";
import type { DbExecutor } from "@/server/db/types";
import { hmacHex } from "@/server/security/hash";

/**
 * Server-side record of every session cookie we issue. Lets us list and
 * revoke sessions without asking Firebase on every request.
 * Only an HMAC of the cookie is stored.
 */

const LAST_SEEN_RESOLUTION_MS = 5 * 60 * 1000;

export function hashSessionToken(cookie: string): string {
  return hmacHex(cookie, "session");
}

export async function recordSession(
  db: DbExecutor,
  opts: { userId: string; cookie: string; userAgent?: string | null; ipHash?: string | null; expiresAt: Date },
) {
  const [row] = await db
    .insert(userSessions)
    .values({
      userId: opts.userId,
      sessionTokenHash: hashSessionToken(opts.cookie),
      userAgent: opts.userAgent?.slice(0, 256) ?? null,
      ipHash: opts.ipHash ?? null,
      expiresAt: opts.expiresAt,
    })
    .returning({ id: userSessions.id });
  return row!;
}

export async function findActiveSession(db: DbExecutor, cookie: string, now: Date) {
  const [row] = await db
    .select()
    .from(userSessions)
    .where(
      and(
        eq(userSessions.sessionTokenHash, hashSessionToken(cookie)),
        isNull(userSessions.revokedAt),
        gt(userSessions.expiresAt, now),
      ),
    )
    .limit(1);
  return row;
}

/** Throttled last-seen update (at most every 5 minutes per session). */
export async function touchSession(db: DbExecutor, sessionId: string, lastSeenAt: Date, now: Date) {
  if (now.getTime() - lastSeenAt.getTime() < LAST_SEEN_RESOLUTION_MS) return;
  await db.update(userSessions).set({ lastSeenAt: now }).where(eq(userSessions.id, sessionId));
}

export async function revokeSession(db: DbExecutor, sessionId: string, now: Date) {
  await db
    .update(userSessions)
    .set({ revokedAt: now })
    .where(and(eq(userSessions.id, sessionId), isNull(userSessions.revokedAt)));
}

export async function revokeAllSessions(db: DbExecutor, userId: string, now: Date) {
  await db
    .update(userSessions)
    .set({ revokedAt: now })
    .where(and(eq(userSessions.userId, userId), isNull(userSessions.revokedAt)));
}

/** Housekeeping (worker, Phase 8): drop long-dead session rows. */
export async function purgeExpiredSessions(db: DbExecutor, olderThan: Date) {
  await db
    .delete(userSessions)
    .where(or(lt(userSessions.expiresAt, olderThan), lt(userSessions.revokedAt, olderThan)));
}
