import "server-only";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { deps } from "@/server/container";
import { ApiError } from "@/server/http/response";
import { getProfile, type ProfileDto } from "@/server/services/users/user-service";
import { authenticateSessionCookie } from "./authenticate";
import { sessionCookieName } from "./cookies";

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

  let profile: ProfileDto | undefined;
  let reason: string | undefined;
  try {
    const d = deps();
    const auth = await authenticateSessionCookie(cookie, d);
    profile = await getProfile(d.db, auth.user.id);
  } catch (err) {
    if (err instanceof ApiError && (err.status === 401 || err.status === 403)) {
      reason = err.code === "ACCOUNT_SUSPENDED" ? "suspended" : "expired";
    } else {
      throw err;
    }
  }
  // redirect() throws, so it is kept outside the try/catch above.
  if (!profile) redirect(`${loginUrl}&reason=${reason ?? "expired"}`);
  return profile;
}
