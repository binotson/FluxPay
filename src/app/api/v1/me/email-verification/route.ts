import type { ProviderUserRecord } from "@/server/auth/identity-provider";
import { identityErrorToApiError } from "@/server/auth/authenticate";
import { authedRoute } from "@/server/http/handler";
import { ok } from "@/server/http/response";
import { consumeRateLimit } from "@/server/security/rate-limit";
import { getProfile, setEmailVerified } from "@/server/services/users/user-service";

/**
 * POST /api/v1/me/email-verification
 * Re-read the verification status from Firebase after the user clicks the
 * link in the verification email (session cookie claims are a snapshot).
 * The status is only ever taken from Firebase, never from the client.
 */
export const POST = authedRoute({}, async ({ auth, deps }) => {
  await consumeRateLimit(deps.db, {
    key: `auth.verify-refresh:${auth.user.id}`,
    limit: 10,
    windowSeconds: 300,
  });
  let record: ProviderUserRecord;
  try {
    record = await deps.identity.getUser(auth.user.firebaseUid);
  } catch (err) {
    throw identityErrorToApiError(err);
  }
  if (record.emailVerified !== auth.user.emailVerified) {
    await setEmailVerified(deps.db, auth.user.id, record.emailVerified);
  }
  return ok(await getProfile(deps.db, auth.user.id));
});
