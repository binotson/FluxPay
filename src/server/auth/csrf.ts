import { getEnv } from "@/server/config/env";
import { ApiError } from "@/server/http/response";

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

/**
 * CSRF defence for cookie-authenticated requests: state-changing requests
 * must come from FluxPay's own origin. (SameSite=Lax is the first layer;
 * this is the second.) Bearer-token requests are not exposed to CSRF.
 */
export function assertSameOrigin(request: Request): void {
  if (SAFE_METHODS.has(request.method.toUpperCase())) return;
  const expected = new URL(getEnv().APP_URL).origin;
  const origin = request.headers.get("origin");
  if (origin) {
    if (origin === expected) return;
  } else {
    const referer = request.headers.get("referer");
    if (referer) {
      try {
        if (new URL(referer).origin === expected) return;
      } catch {
        /* fall through */
      }
    }
  }
  throw new ApiError(403, "FORBIDDEN", "Request origin not allowed.");
}
