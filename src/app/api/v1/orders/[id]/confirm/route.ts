import { z } from "zod";
import { idempotencyKeySchema } from "@/lib/validation/orders";
import { authedRoute } from "@/server/http/handler";
import { ApiError, ok } from "@/server/http/response";
import { consumeRateLimit } from "@/server/security/rate-limit";
import { confirmOrder } from "@/server/services/orders/order-service";

/**
 * POST /api/v1/orders/:id/confirm   (header: Idempotency-Key)
 * Pay for a quote from the wallet and buy it. Repeating the request with the
 * same Idempotency-Key never buys twice. Requires a verified email address.
 */
export const POST = authedRoute<{ id: string }>({ requireVerifiedEmail: true }, async ({ request, params, auth, deps }) => {
  if (!z.uuid().safeParse(params.id).success) throw new ApiError(404, "NOT_FOUND", "Order not found.");
  const key = idempotencyKeySchema.safeParse(request.headers.get("idempotency-key"));
  if (!key.success) throw new ApiError(400, "VALIDATION_FAILED", "An Idempotency-Key header (16–100 letters, digits, - or _) is required.");
  await consumeRateLimit(deps.db, { key: `orders.confirm:${auth.user.id}`, limit: 20, windowSeconds: 600 });
  return ok(await confirmOrder(deps, { userId: auth.user.id, orderId: params.id, idempotencyKey: key.data }));
});
