import "server-only";
import { logger } from "@/server/observability/logger";

/**
 * Consistent JSON envelope for every /api/v1 response.
 *
 *   success: { "ok": true,  "data": … }
 *   failure: { "ok": false, "error": { "code": "…", "message": "…", "details"?: … } }
 *
 * bigint values are serialised as strings (kobo amounts).
 */

export type ApiErrorCode =
  | "BAD_REQUEST"
  | "VALIDATION_FAILED"
  | "UNAUTHENTICATED"
  | "REAUTH_REQUIRED"
  | "ACCOUNT_SUSPENDED"
  | "ACCOUNT_CONFLICT"
  | "EMAIL_NOT_VERIFIED"
  | "PAYLOAD_TOO_LARGE"
  | "UNSUPPORTED_MEDIA_TYPE"
  | "FORBIDDEN"
  | "NOT_FOUND"
  | "CONFLICT"
  | "RATE_LIMITED"
  | "INSUFFICIENT_FUNDS"
  | "WALLET_UNAVAILABLE"
  | "PRICE_BELOW_COST"
  | "PRODUCT_UNAVAILABLE"
  | "DUPLICATE_PURCHASE"
  | "QUOTE_EXPIRED"
  | "PRICE_CHANGED"
  | "MISCONFIGURED_PRODUCT"
  | "SERVICE_UNAVAILABLE"
  | "INTERNAL_ERROR";

export class ApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: ApiErrorCode,
    message: string,
    public readonly details?: unknown,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

function serialise(body: unknown): string {
  return JSON.stringify(body, (_k, v) => (typeof v === "bigint" ? v.toString() : v));
}

const baseHeaders = {
  "content-type": "application/json; charset=utf-8",
  "cache-control": "no-store",
};

export function ok<T>(data: T, init: { status?: number; headers?: Record<string, string> } = {}): Response {
  return new Response(serialise({ ok: true, data }), {
    status: init.status ?? 200,
    headers: { ...baseHeaders, ...init.headers },
  });
}

export function fail(
  status: number,
  code: ApiErrorCode,
  message: string,
  details?: unknown,
  headers: Record<string, string> = {},
): Response {
  return new Response(
    serialise({ ok: false, error: { code, message, ...(details !== undefined ? { details } : {}) } }),
    { status, headers: { ...baseHeaders, ...headers } },
  );
}

/** Convert any thrown value into a safe response. Internal details are logged, never returned. */
export function toErrorResponse(err: unknown, context: Record<string, unknown> = {}): Response {
  if (err instanceof ApiError) {
    const retry = (err.details as { retryAfterSeconds?: number } | undefined)?.retryAfterSeconds;
    return fail(err.status, err.code, err.message, err.details, retry ? { "retry-after": String(retry) } : {});
  }
  logger.error("unhandled api error", { ...context, err });
  return fail(500, "INTERNAL_ERROR", "Something went wrong. Please try again.");
}
