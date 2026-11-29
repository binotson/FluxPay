import { createSessionSchema, endSessionSchema } from "@/lib/validation/account";
import { assertUsable, authenticateRequest, identityErrorToApiError } from "@/server/auth/authenticate";
import {
  serializeClearedSessionCookie,
  serializeSessionCookie,
  sessionMaxAgeSeconds,
} from "@/server/auth/cookies";
import { assertSameOrigin } from "@/server/auth/csrf";
import type { VerifiedIdentity } from "@/server/auth/identity-provider";
import { recordSession, revokeAllSessions, revokeSession } from "@/server/auth/sessions";
import { parseJsonBody } from "@/server/http/body";
import { clientIpHash, publicRoute } from "@/server/http/handler";
import { ApiError, ok } from "@/server/http/response";
import { logger } from "@/server/observability/logger";
import { consumeRateLimit } from "@/server/security/rate-limit";
import { findOrCreateUser, getProfile } from "@/server/services/users/user-service";

/** A session may only be created from a sign-in that happened in the last 5 minutes. */
const MAX_SIGN_IN_AGE_SECONDS = 5 * 60;

/**
 * POST /api/v1/auth/session
 * Exchange a fresh Firebase ID token for an HttpOnly session cookie.
 * Creates the FluxPay account (and wallet) on first sign-in.
 */
export const POST = publicRoute(async ({ request, deps }) => {
  assertSameOrigin(request);
  const ipHash = clientIpHash(request);
  await consumeRateLimit(deps.db, {
    key: `auth.session:${ipHash ?? "unknown"}`,
    limit: 20,
    windowSeconds: 300,
  });

  const body = await parseJsonBody(request, createSessionSchema);

  let identity: VerifiedIdentity;
  try {
    identity = await deps.identity.verifyIdToken(body.idToken, { checkRevoked: true });
  } catch (err) {
    throw identityErrorToApiError(err);
  }

  const now = deps.now();
  if (now.getTime() / 1000 - identity.authTime > MAX_SIGN_IN_AGE_SECONDS) {
    throw new ApiError(401, "REAUTH_REQUIRED", "Please sign in again to continue.");
  }

  const { user, created, referralApplied } = await findOrCreateUser(deps.db, identity, {
    referralCode: body.referralCode,
    now,
  });
  assertUsable(user);

  const maxAge = sessionMaxAgeSeconds();
  let cookie: string;
  try {
    cookie = await deps.identity.createSessionCookie(body.idToken, maxAge * 1000);
  } catch (err) {
    throw identityErrorToApiError(err);
  }
  await recordSession(deps.db, {
    userId: user.id,
    cookie,
    userAgent: request.headers.get("user-agent"),
    ipHash,
    expiresAt: new Date(now.getTime() + maxAge * 1000),
  });
  logger.info("session created", { userId: user.id, created, provider: identity.signInProvider });

  return ok(
    { profile: await getProfile(deps.db, user.id), created, referralApplied },
    { status: created ? 201 : 200, headers: { "set-cookie": serializeSessionCookie(cookie, maxAge) } },
  );
});

/**
 * DELETE /api/v1/auth/session
 * Sign out. `{ "allDevices": true }` revokes every session and Firebase refresh token.
 * Always clears the cookie, even if the session had already expired.
 */
export const DELETE = publicRoute(async ({ request, deps }) => {
  assertSameOrigin(request);
  const body = await parseJsonBody(request, endSessionSchema, { optional: true });
  const now = deps.now();

  const auth = await authenticateRequest(request, deps).catch(() => undefined);
  if (auth?.sessionId) {
    if (body.allDevices) {
      await revokeAllSessions(deps.db, auth.user.id, now);
      await deps.identity.revokeRefreshTokens(auth.user.firebaseUid).catch((err: unknown) => {
        logger.warn("failed to revoke firebase refresh tokens", { userId: auth.user.id, err });
      });
    } else {
      await revokeSession(deps.db, auth.sessionId, now);
    }
  }

  return ok({ signedOut: true }, { headers: { "set-cookie": serializeClearedSessionCookie() } });
});
