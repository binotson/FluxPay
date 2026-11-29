import type { z } from "zod";
import { ApiError } from "./response";

const DEFAULT_MAX_BYTES = 64 * 1024;

/**
 * Read and validate a JSON body. Schemas should be `.strict()` so unknown
 * fields (e.g. "role", "userId") are rejected rather than silently ignored.
 */
export async function parseJsonBody<S extends z.ZodType>(
  request: Request,
  schema: S,
  opts: { maxBytes?: number; optional?: boolean } = {},
): Promise<z.infer<S>> {
  const maxBytes = opts.maxBytes ?? DEFAULT_MAX_BYTES;
  const declared = Number(request.headers.get("content-length") ?? "0");
  if (declared > maxBytes) throw new ApiError(413, "PAYLOAD_TOO_LARGE", "Request body is too large.");

  const text = await request.text();
  if (text.length > maxBytes) throw new ApiError(413, "PAYLOAD_TOO_LARGE", "Request body is too large.");

  let raw: unknown = {};
  if (text.trim() !== "") {
    const type = request.headers.get("content-type") ?? "";
    if (!type.toLowerCase().includes("application/json")) {
      throw new ApiError(415, "UNSUPPORTED_MEDIA_TYPE", "Content-Type must be application/json.");
    }
    try {
      raw = JSON.parse(text);
    } catch {
      throw new ApiError(400, "BAD_REQUEST", "Malformed JSON body.");
    }
  } else if (!opts.optional) {
    throw new ApiError(400, "BAD_REQUEST", "Request body is required.");
  }

  const result = schema.safeParse(raw);
  if (!result.success) {
    throw new ApiError(
      400,
      "VALIDATION_FAILED",
      "Some fields are invalid.",
      result.error.issues.map((i) => ({ path: i.path.join("."), message: i.message })),
    );
  }
  return result.data;
}

/**
 * Read a binary body of one of the allowed content types, refusing anything
 * over `maxBytes` without buffering it (the stream is cut off at the limit,
 * even when no Content-Length was sent).
 */
export async function readBinaryBody(request: Request, opts: { maxBytes: number; contentTypes: string[] }): Promise<Uint8Array> {
  const type = (request.headers.get("content-type") ?? "").split(";")[0]!.trim().toLowerCase();
  if (!opts.contentTypes.includes(type)) {
    throw new ApiError(415, "UNSUPPORTED_MEDIA_TYPE", `Content-Type must be ${opts.contentTypes.join(" or ")}.`);
  }
  const declared = Number(request.headers.get("content-length") ?? "0");
  if (declared > opts.maxBytes) throw new ApiError(413, "PAYLOAD_TOO_LARGE", "Request body is too large.");
  if (!request.body) throw new ApiError(400, "BAD_REQUEST", "Request body is required.");

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > opts.maxBytes) {
      await reader.cancel().catch(() => {});
      throw new ApiError(413, "PAYLOAD_TOO_LARGE", "Request body is too large.");
    }
    chunks.push(value);
  }
  if (total === 0) throw new ApiError(400, "BAD_REQUEST", "Request body is required.");
  const out = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.byteLength;
  }
  return out;
}

/**
 * Validate URL query parameters. Repeated keys are rejected, and with a
 * `.strict()` schema so are unknown keys.
 */
export function parseQuery<S extends z.ZodType>(request: Request, schema: S): z.infer<S> {
  const params = new URL(request.url).searchParams;
  const raw: Record<string, string> = {};
  for (const [key, value] of params) {
    if (key in raw) throw new ApiError(400, "BAD_REQUEST", `Query parameter "${key}" was given more than once.`);
    raw[key] = value;
  }
  const result = schema.safeParse(raw);
  if (!result.success) {
    throw new ApiError(
      400,
      "VALIDATION_FAILED",
      "Some query parameters are invalid.",
      result.error.issues.map((i) => ({ path: i.path.join("."), message: i.message })),
    );
  }
  return result.data;
}
