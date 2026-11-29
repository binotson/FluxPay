import { z } from "zod";
import { refundRequestSchema } from "@/lib/validation/orders";
import { parseJsonBody } from "@/server/http/body";
import { authedRoute } from "@/server/http/handler";
import { ApiError, ok } from "@/server/http/response";
import { consumeRateLimit } from "@/server/security/rate-limit";
import { getOrderForUser } from "@/server/services/orders/order-service";
import { requestRefund } from "@/server/services/orders/refund-service";

/** POST /api/v1/orders/:id/refund-request { reason } : report a completed purchase that didn't arrive (within 7 days). */
export const POST = authedRoute<{ id: string }>({}, async ({ request, params, auth, deps }) => {
  if (!z.uuid().safeParse(params.id).success) throw new ApiError(404, "NOT_FOUND", "Order not found.");
  await consumeRateLimit(deps.db, { key: `orders.refund:${auth.user.id}`, limit: 10, windowSeconds: 3600 });
  const { reason } = await parseJsonBody(request, refundRequestSchema);
  await requestRefund(deps.db, { userId: auth.user.id, orderId: params.id, reason, now: deps.now() });
  return ok(await getOrderForUser(deps.db, auth.user.id, params.id), { status: 201 });
});
