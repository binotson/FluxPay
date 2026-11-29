"use client";

/**
 * Browser client for FluxPay's /api/v1 endpoints. Uses the HttpOnly session
 * cookie (same-origin), so no tokens are handled in JavaScript.
 */

export class ApiClientError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
    public readonly details?: unknown,
  ) {
    super(message);
    this.name = "ApiClientError";
  }
}

type Envelope<T> =
  | { ok: true; data: T }
  | { ok: false; error: { code: string; message: string; details?: unknown } };

export async function api<T>(
  path: string,
  init: { method?: string; body?: unknown; headers?: Record<string, string> } = {},
): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`/api/v1${path}`, {
      method: init.method ?? "GET",
      credentials: "same-origin",
      headers: { ...(init.body !== undefined ? { "content-type": "application/json" } : {}), ...init.headers },
      body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
      cache: "no-store",
    });
  } catch {
    throw new ApiClientError(0, "NETWORK_ERROR", "Unable to reach FluxPay. Check your connection and try again.");
  }

  let payload: Envelope<T> | undefined;
  try {
    payload = (await res.json()) as Envelope<T>;
  } catch {
    /* non-JSON response */
  }
  if (!payload) throw new ApiClientError(res.status, "INTERNAL_ERROR", "Something went wrong. Please try again.");
  if (!payload.ok) {
    throw new ApiClientError(res.status, payload.error.code, payload.error.message, payload.error.details);
  }
  return payload.data;
}
