import { z } from "zod";
import { refundDecisionSchema } from "@/lib/validation/orders";
import { parseJsonBody } from "@/server/http/body";
import { authedRoute, staffActor } from "@/server/http/handler";
import { ApiError, ok } from "@/server/http/response";
import { approveRefund } from "@/server/services/orders/refund-service";

/** POST /api/v1/admin/refunds/:id/approve { reason } (audited) */
export const POST = authedRoute<{ id: string }>({ permission: "refunds.approve" }, async ({ request, params, auth, deps }) => {
  if (!z.uuid().safeParse(params.id).success) throw new ApiError(404, "NOT_FOUND", "Refund not found.");
  const { reason } = await parseJsonBody(request, refundDecisionSchema);
  await approveRefund(deps.db, staffActor(request, auth), params.id, reason, deps.now());
  return ok({ id: params.id, status: "PROCESSED" });
});
