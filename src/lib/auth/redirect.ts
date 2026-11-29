/**
 * Validate a post-login `next` path. Only same-site relative paths are
 * allowed, which prevents open redirects (e.g. ?next=https://evil.example
 * or ?next=//evil.example).
 */
export function safeNextPath(next: string | null | undefined, fallback = "/overview"): string {
  if (!next) return fallback;
  if (!next.startsWith("/") || next.startsWith("//") || next.startsWith("/\\")) return fallback;
  if (/[\u0000-\u001f]/.test(next)) return fallback;
  try {
    const url = new URL(next, "https://fluxpay.invalid");
    if (url.origin !== "https://fluxpay.invalid") return fallback;
    return `${url.pathname}${url.search}${url.hash}`;
  } catch {
    return fallback;
  }
}
