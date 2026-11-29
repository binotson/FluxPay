import { orderListQuerySchema } from "@/lib/validation/orders";
import { parseQuery } from "@/server/http/body";
import { authedRoute } from "@/server/http/handler";
import { ok } from "@/server/http/response";
import { listOrdersForUser } from "@/server/services/orders/order-service";

/** GET /api/v1/orders?cursor=&limit= : the signed-in user's own purchases, newest first. */
export const GET = authedRoute({}, async ({ request, auth, deps }) => {
  const q = parseQuery(request, orderListQuerySchema);
  return ok(await listOrdersForUser(deps.db, auth.user.id, q));
});
