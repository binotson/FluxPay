import { createQuoteSchema } from "@/lib/validation/orders";
import { parseJsonBody } from "@/server/http/body";
import { authedRoute } from "@/server/http/handler";
import { ok } from "@/server/http/response";
import { consumeRateLimit } from "@/server/security/rate-limit";
import { createQuote } from "@/server/services/orders/order-service";

/**
 * POST /api/v1/orders/quote  { productSlug, destination, amountKobo?, meterType? }
 * Price a purchase and verify the smartcard / meter with the provider.
 * No money moves. The quote is valid for 5 minutes.
 */
export const POST = authedRoute({}, async ({ request, auth, deps }) => {
  await consumeRateLimit(deps.db, { key: `orders.quote:${auth.user.id}`, limit: 30, windowSeconds: 600 });
  const body = await parseJsonBody(request, createQuoteSchema);
  return ok(await createQuote(deps, { userId: auth.user.id, ...body }), { status: 201 });
});
