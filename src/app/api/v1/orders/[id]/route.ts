import { z } from "zod";
import { authedRoute } from "@/server/http/handler";
import { ApiError, ok } from "@/server/http/response";
import { getOrderForUser } from "@/server/services/orders/order-service";

/** GET /api/v1/orders/:id : one of the user's own orders (includes the electricity token once delivered). */
export const GET = authedRoute<{ id: string }>({}, async ({ params, auth, deps }) => {
  if (!z.uuid().safeParse(params.id).success) throw new ApiError(404, "NOT_FOUND", "Order not found.");
  return ok(await getOrderForUser(deps.db, auth.user.id, params.id));
});
