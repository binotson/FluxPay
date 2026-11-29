import "server-only";
import { randomUUID } from "node:crypto";
import { unstable_rethrow } from "next/navigation";
import { connection } from "next/server";
import { authenticateRequest, type AuthContext } from "@/server/auth/authenticate";
import { assertSameOrigin } from "@/server/auth/csrf";
import { assertPermission, assertRole, isSensitive, type Permission, type UserRole } from "@/server/auth/rbac";
import { deps, type Deps } from "@/server/container";
import { hmacHex } from "@/server/security/hash";
import { ApiError, toErrorResponse } from "./response";

/**
 * Wrappers for /api/v1 route handlers. They own the cross-cutting concerns
 * so individual handlers cannot forget them:
 *   authentication → CSRF (cookie sessions) → account status → RBAC → handler → safe errors
 */

export interface RouteArgs<P> {
  request: Request;
  params: P;
  deps: Deps;
  requestId: string;
}

export interface AuthedRouteArgs<P> extends RouteArgs<P> {
  auth: AuthContext;
}

export interface AuthedRouteOptions {
  roles?: readonly UserRole[];
  permission?: Permission;
  /** Financial actions require a verified email address. */
  requireVerifiedEmail?: boolean;
  /** Ask Firebase whether the token was revoked (adds a network call). */
  checkRevoked?: boolean;
}

type NextRouteContext<P> = { params: Promise<P> };

/**
 * API responses are never prerendered. With Cache Components, a GET handler
 * that reads nothing from the request (e.g. /catalogue/categories) would
 * otherwise run during `next build` and serve the build-time result forever.
 * Next.js's prerender signal is rethrown; outside a request scope (unit tests
 * calling handlers directly) there is nothing to mark, so that error is ignored.
 */
async function requestTime(): Promise<void> {
  try {
    await connection();
  } catch (err) {
    unstable_rethrow(err);
  }
}

function withRequestId(res: Response, requestId: string): Response {
  res.headers.set("x-request-id", requestId);
  return res;
}

export function publicRoute<P = Record<string, never>>(
  fn: (args: RouteArgs<P>) => Promise<Response>,
) {
  return async (request: Request, ctx?: NextRouteContext<P>): Promise<Response> => {
    await requestTime();
    const requestId = randomUUID();
    try {
      const params = ((await ctx?.params) ?? {}) as P;
      return withRequestId(await fn({ request, params, deps: deps(), requestId }), requestId);
    } catch (err) {
      return withRequestId(toErrorResponse(err, { requestId, path: new URL(request.url).pathname }), requestId);
    }
  };
}

export function authedRoute<P = Record<string, never>>(
  options: AuthedRouteOptions,
  fn: (args: AuthedRouteArgs<P>) => Promise<Response>,
) {
  return async (request: Request, ctx?: NextRouteContext<P>): Promise<Response> => {
    await requestTime();
    const requestId = randomUUID();
    try {
      const d = deps();
      const auth = await authenticateRequest(request, d, { checkRevoked: options.checkRevoked });
      if (!auth) throw new ApiError(401, "UNAUTHENTICATED", "Please sign in to continue.");

      if (auth.method === "session") assertSameOrigin(request);

      if (options.roles) assertRole(auth.user.role, options.roles);
      if (options.permission) {
        assertPermission(auth.user.role, options.permission);
        if (isSensitive(options.permission) && !auth.user.mfaEnabled) {
          // Staff MFA (TOTP) arrives in Phase 12; until then sensitive staff
          // actions are blocked outright rather than allowed without MFA.
          throw new ApiError(403, "FORBIDDEN", "Two-factor authentication is required for this action.");
        }
      }
      if (options.requireVerifiedEmail && !auth.user.emailVerified) {
        throw new ApiError(403, "EMAIL_NOT_VERIFIED", "Please verify your email address first.");
      }

      const params = ((await ctx?.params) ?? {}) as P;
      return withRequestId(await fn({ request, params, deps: d, requestId, auth }), requestId);
    } catch (err) {
      return withRequestId(toErrorResponse(err, { requestId, path: new URL(request.url).pathname }), requestId);
    }
  };
}

/** Best-effort client IP (first X-Forwarded-For hop set by the hosting proxy). */
export function clientIp(request: Request): string | undefined {
  const fwd = request.headers.get("x-forwarded-for");
  if (fwd) return fwd.split(",")[0]?.trim() || undefined;
  return request.headers.get("x-real-ip") ?? undefined;
}

export function clientIpHash(request: Request): string | null {
  const ip = clientIp(request);
  return ip ? hmacHex(ip, "ip") : null;
}


/** Who did it, for admin audit logs. The IP is stored only as an HMAC. */
export function staffActor(request: Request, auth: AuthContext) {
  return {
    userId: auth.user.id,
    role: auth.user.role,
    ipHash: clientIpHash(request),
    userAgent: request.headers.get("user-agent"),
  };
}
