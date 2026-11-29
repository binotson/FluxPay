import "server-only";
import { sql } from "drizzle-orm";
import type { DbExecutor } from "@/server/db/types";
import { ApiError } from "@/server/http/response";

/**
 * Postgres fixed-window rate limiter (no Redis).
 * One atomic upsert per call; returns 429 with Retry-After when exceeded.
 */
export async function consumeRateLimit(
  db: DbExecutor,
  opts: { key: string; limit: number; windowSeconds: number; now?: Date },
): Promise<{ remaining: number }> {
  const now = opts.now ?? new Date();
  const windowMs = opts.windowSeconds * 1000;
  const windowStart = new Date(Math.floor(now.getTime() / windowMs) * windowMs);
  const expiresAt = new Date(windowStart.getTime() + windowMs);

  const result = (await db.execute(sql`
    INSERT INTO rate_limit_buckets (key, window_start, count, expires_at)
    VALUES (${opts.key}, ${windowStart.toISOString()}, 1, ${expiresAt.toISOString()})
    ON CONFLICT (key, window_start) DO UPDATE SET count = rate_limit_buckets.count + 1
    RETURNING count
  `)) as unknown as { rows: Array<{ count: number | string }> };
  const count = Number(result.rows[0]?.count ?? 1);

  if (count > opts.limit) {
    const retryAfter = Math.max(1, Math.ceil((expiresAt.getTime() - now.getTime()) / 1000));
    throw new ApiError(429, "RATE_LIMITED", "Too many requests. Please wait and try again.", {
      retryAfterSeconds: retryAfter,
    });
  }
  return { remaining: opts.limit - count };
}
