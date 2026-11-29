/** Helpers for calling Next.js route handlers directly in tests. */

export const APP_ORIGIN = "http://localhost:3000";

/** Route handlers under test are called without a params context. */
type Handler = (request: Request) => Promise<Response>;

export interface CallOptions {
  body?: unknown;
  cookie?: string;
  bearer?: string;
  /** Set to null to omit the Origin header. */
  origin?: string | null;
  ip?: string;
  headers?: Record<string, string>;
}

export async function call(handler: Handler, method: string, path: string, opts: CallOptions = {}) {
  const headers: Record<string, string> = { ...opts.headers };
  if (opts.origin !== null) headers.origin = opts.origin ?? APP_ORIGIN;
  if (opts.body !== undefined) headers["content-type"] = "application/json";
  if (opts.cookie) headers.cookie = `fluxpay_session=${opts.cookie}`;
  if (opts.bearer) headers.authorization = `Bearer ${opts.bearer}`;
  headers["x-forwarded-for"] = opts.ip ?? "203.0.113.10";

  const res = await handler(
    new Request(`${APP_ORIGIN}${path}`, {
      method,
      headers,
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
    }),
  );
  const json = (await res.json()) as {
    ok: boolean;
    data?: Record<string, unknown> & { [k: string]: unknown };
    error?: { code: string; message: string; details?: unknown };
  };
  return { res, status: res.status, json };
}

/** Extract the session cookie value from a Set-Cookie header. */
export function sessionCookieFrom(res: Response): string | undefined {
  const header = res.headers.get("set-cookie");
  const match = header && /fluxpay_session=([^;]*)/.exec(header);
  return match?.[1] || undefined;
}
