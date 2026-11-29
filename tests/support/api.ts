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
  /** Exact body bytes (e.g. signed webhooks). Takes precedence over `body`. */
  rawBody?: string | Uint8Array;
}

function buildRequest(method: string, path: string, opts: CallOptions): Request {
  const headers: Record<string, string> = { ...opts.headers };
  if (opts.origin !== null) headers.origin = opts.origin ?? APP_ORIGIN;
  if (opts.body !== undefined) headers["content-type"] = "application/json";
  if (opts.cookie) headers.cookie = `fluxpay_session=${opts.cookie}`;
  if (opts.bearer) headers.authorization = `Bearer ${opts.bearer}`;
  headers["x-forwarded-for"] = opts.ip ?? "203.0.113.10";
  return new Request(`${APP_ORIGIN}${path}`, {
    method,
    headers,
    body: (opts.rawBody as BodyInit | undefined) ?? (opts.body !== undefined ? JSON.stringify(opts.body) : undefined),
  });
}

type Json = {
  ok: boolean;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- test responses are inspected loosely
  data?: any;
  error?: { code: string; message: string; details?: unknown };
};

async function toResult(res: Response) {
  const json = (await res.json()) as Json;
  return { res, status: res.status, json };
}

export async function call(handler: Handler, method: string, path: string, opts: CallOptions = {}) {
  return toResult(await handler(buildRequest(method, path, opts)));
}

/** For dynamic routes, e.g. /products/[slug]. */
export async function callWithParams<P>(
  handler: (request: Request, ctx?: { params: Promise<P> }) => Promise<Response>,
  params: P,
  method: string,
  path: string,
  opts: CallOptions = {},
) {
  return toResult(await handler(buildRequest(method, path, opts), { params: Promise.resolve(params) }));
}

/** Extract the session cookie value from a Set-Cookie header. */
export function sessionCookieFrom(res: Response): string | undefined {
  const header = res.headers.get("set-cookie");
  const match = header && /fluxpay_session=([^;]*)/.exec(header);
  return match?.[1] || undefined;
}
