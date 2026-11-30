import "server-only";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { connection } from "next/server";
import { cache } from "react";
import { deps } from "@/server/container";
import { ApiError } from "@/server/http/response";
import type { ProfileDto } from "@/server/services/users/user-service";
import { authenticateSessionCookieWithProfile } from "./authenticate";
import { sessionCookieName } from "./cookies";

type SessionResolution = { ok: true; profile: ProfileDto } | { ok: false; reason: "expired" | "suspended" };

/**
 * Verify the session cookie and load the profile. Memoised per request, so
 * the app shell and the page share one lookup.
 */
const resolveSession = cache(async (cookie: string): Promise<SessionResolution> => {
  // Verifying a session reads the clock (token expiry) and writes last-seen,
  // so it must run per request. Without this, the session-aware App Shell
  // prerender (cacheComponents + partialPrefetching) resolves cookies() and
  // then trips over Date.now() inside the Firebase Admin SDK.
  await connection();
  try {
    const d = deps();
    const { profile } = await authenticateSessionCookieWithProfile(cookie, d);
    return { ok: true, profile };
  } catch (err) {
    if (err instanceof ApiError && (err.status === 401 || err.status === 403)) {
      return { ok: false, reason: err.code === "ACCOUNT_SUSPENDED" ? "suspended" : "expired" };
    }
    throw err;
  }
});

/**
 * The signed-in profile, or null. Never redirects: used by the app shell,
 * which leaves the redirect (with the right `next` path) to the page.
 */
export async function getCurrentProfileOrNull(): Promise<ProfileDto | null> {
  const store = await cookies();
  const cookie = store.get(sessionCookieName())?.value;
  if (!cookie) return null;
  const result = await resolveSession(cookie);
  return result.ok ? result.profile : null;
}

/**
 * Data-access-layer entry point for Server Components: resolves the signed-in
 * user from the HttpOnly session cookie, or redirects to /login.
 * Must be called inside a <Suspense> boundary (it reads request cookies).
 */
export async function requireCurrentProfile(nextPath: string): Promise<ProfileDto> {
  const store = await cookies();
  const cookie = store.get(sessionCookieName())?.value;
  const loginUrl = `/login?next=${encodeURIComponent(nextPath)}`;
  if (!cookie) redirect(loginUrl);

  const result = await resolveSession(cookie);
  // redirect() throws, so it is kept outside any try/catch.
  if (!result.ok) redirect(`${loginUrl}&reason=${result.reason}`);
  return result.profile;
}
