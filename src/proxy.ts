import { NextResponse, type NextRequest } from "next/server";

/**
 * Optimistic redirect only: if there is no session cookie at all, send the
 * visitor to /login before rendering a protected page. Real verification
 * happens on the server for every page and API call (requireCurrentProfile /
 * authedRoute); this never grants access by itself.
 */
const SESSION_COOKIES = ["__Host-fluxpay_session", "fluxpay_session"];

export function proxy(request: NextRequest) {
  const hasSession = SESSION_COOKIES.some((name) => request.cookies.has(name));
  if (hasSession) return NextResponse.next();

  const url = request.nextUrl.clone();
  const next = `${request.nextUrl.pathname}${request.nextUrl.search}`;
  url.pathname = "/login";
  url.search = `?next=${encodeURIComponent(next)}`;
  return NextResponse.redirect(url);
}

export const config = {
  // Protected customer and staff areas. Keep in sync with the (app) route group.
  matcher: ["/account/:path*", "/overview/:path*", "/wallet/:path*", "/buy/:path*", "/orders/:path*", "/assistant/:path*", "/admin/:path*"],
};
