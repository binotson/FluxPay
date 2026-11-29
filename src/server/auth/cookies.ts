import { getEnv } from "@/server/config/env";

/**
 * Session cookie settings.
 * Production uses the `__Host-` prefix: the browser then guarantees the
 * cookie is Secure, host-only (no Domain) and Path=/.
 */
export function sessionCookieName(): string {
  return getEnv().APP_ENV === "production" ? "__Host-fluxpay_session" : "fluxpay_session";
}

export function sessionMaxAgeSeconds(): number {
  return getEnv().SESSION_MAX_AGE_DAYS * 24 * 60 * 60;
}

function secureFlag(): boolean {
  const env = getEnv();
  return env.APP_ENV === "production" || env.APP_URL.startsWith("https://");
}

export function serializeSessionCookie(value: string, maxAgeSeconds = sessionMaxAgeSeconds()): string {
  const parts = [
    `${sessionCookieName()}=${value}`,
    "Path=/",
    `Max-Age=${maxAgeSeconds}`,
    "HttpOnly",
    "SameSite=Lax",
  ];
  if (secureFlag()) parts.push("Secure");
  return parts.join("; ");
}

export function serializeClearedSessionCookie(): string {
  return serializeSessionCookie("", 0);
}

/** Read one cookie from a Cookie header without extra dependencies. */
export function readCookie(header: string | null, name: string): string | undefined {
  if (!header) return undefined;
  for (const part of header.split(";")) {
    const idx = part.indexOf("=");
    if (idx === -1) continue;
    if (part.slice(0, idx).trim() === name) {
      const value = part.slice(idx + 1).trim();
      return value === "" ? undefined : value;
    }
  }
  return undefined;
}
