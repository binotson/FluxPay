import "server-only";
import type { Deps } from "@/server/container";
import { ApiError } from "@/server/http/response";
import { logger } from "@/server/observability/logger";
import { findOrCreateUser, findUserByFirebaseUid, type UserRow } from "@/server/services/users/user-service";
import { readCookie, sessionCookieName } from "./cookies";
import { IdentityError, type VerifiedIdentity } from "./identity-provider";
import type { UserRole } from "./rbac";
import { findActiveSession, touchSession } from "./sessions";

export interface AuthenticatedUser {
  id: string;
  firebaseUid: string;
  email: string | null;
  emailVerified: boolean;
  role: UserRole;
  status: UserRow["status"];
  mfaEnabled: boolean;
}

export interface AuthContext {
  user: AuthenticatedUser;
  method: "session" | "bearer";
  /** user_sessions.id for cookie sessions. */
  sessionId?: string;
  identity: VerifiedIdentity;
}

function toAuthUser(u: UserRow): AuthenticatedUser {
  return {
    id: u.id,
    firebaseUid: u.firebaseUid,
    email: u.email,
    emailVerified: u.emailVerified,
    role: u.role,
    status: u.status,
    mfaEnabled: u.mfaEnabled,
  };
}

export function identityErrorToApiError(err: unknown): ApiError {
  if (err instanceof IdentityError) {
    switch (err.reason) {
      case "EXPIRED":
      case "REVOKED":
      case "INVALID":
        return new ApiError(401, "UNAUTHENTICATED", "Please sign in again.");
      case "DISABLED":
        return new ApiError(403, "ACCOUNT_SUSPENDED", "This account has been disabled.");
      case "NOT_CONFIGURED":
      case "UNAVAILABLE":
        logger.error("identity provider unavailable", { reason: err.reason });
        return new ApiError(503, "SERVICE_UNAVAILABLE", "Sign-in is temporarily unavailable.");
    }
  }
  if (err instanceof ApiError) return err;
  logger.error("unexpected authentication error", { err });
  return new ApiError(503, "SERVICE_UNAVAILABLE", "Sign-in is temporarily unavailable.");
}

export function assertUsable(user: UserRow) {
  if (user.status === "SUSPENDED" || user.status === "DELETED") {
    throw new ApiError(403, "ACCOUNT_SUSPENDED", "This account is not active. Please contact support.");
  }
}

/**
 * Authenticate a request from either:
 *  - `Authorization: Bearer <Firebase ID token>` (API clients), or
 *  - the HttpOnly session cookie (browser).
 *
 * Returns undefined when no credentials are present. Throws ApiError when
 * credentials are present but invalid. The user id ALWAYS comes from the
 * verified credential, never from the request.
 */
export async function authenticateRequest(
  request: Request,
  d: Deps,
  opts: { checkRevoked?: boolean } = {},
): Promise<AuthContext | undefined> {
  const header = request.headers.get("authorization");
  if (header) {
    const match = /^Bearer\s+(\S+)$/i.exec(header);
    if (!match) throw new ApiError(401, "UNAUTHENTICATED", "Malformed Authorization header.");
    return authenticateIdToken(match[1]!, d, opts);
  }

  const cookie = readCookie(request.headers.get("cookie"), sessionCookieName());
  if (cookie) return authenticateSessionCookie(cookie, d, opts);

  return undefined;
}

export async function authenticateIdToken(
  idToken: string,
  d: Deps,
  opts: { checkRevoked?: boolean } = {},
): Promise<AuthContext> {
  let identity: VerifiedIdentity;
  try {
    identity = await d.identity.verifyIdToken(idToken, { checkRevoked: opts.checkRevoked });
  } catch (err) {
    throw identityErrorToApiError(err);
  }
  // API clients may call before ever creating a browser session.
  const { user } = await findOrCreateUser(d.db, identity, { now: d.now() });
  assertUsable(user);
  return { user: toAuthUser(user), method: "bearer", identity };
}

export async function authenticateSessionCookie(
  cookie: string,
  d: Deps,
  opts: { checkRevoked?: boolean } = {},
): Promise<AuthContext> {
  let identity: VerifiedIdentity;
  try {
    identity = await d.identity.verifySessionCookie(cookie, { checkRevoked: opts.checkRevoked });
  } catch (err) {
    throw identityErrorToApiError(err);
  }

  const now = d.now();
  const session = await findActiveSession(d.db, cookie, now);
  if (!session) throw new ApiError(401, "UNAUTHENTICATED", "Please sign in again.");

  const user = await findUserByFirebaseUid(d.db, identity.uid);
  if (!user || user.id !== session.userId) {
    throw new ApiError(401, "UNAUTHENTICATED", "Please sign in again.");
  }
  assertUsable(user);
  await touchSession(d.db, session.id, session.lastSeenAt, now);

  return { user: toAuthUser(user), method: "session", sessionId: session.id, identity };
}
