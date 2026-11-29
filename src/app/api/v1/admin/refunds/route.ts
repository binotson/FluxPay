import { z } from "zod";
import { parseQuery } from "@/server/http/body";
import { authedRoute } from "@/server/http/handler";
import { ok } from "@/server/http/response";
import { listRefunds } from "@/server/services/orders/refund-service";

const query = z.object({ status: z.enum(["REQUESTED", "APPROVED", "PROCESSED", "REJECTED"]).optional() }).strict();

/** GET /api/v1/admin/refunds?status=REQUESTED */
export const GET = authedRoute({ permission: "refunds.approve" }, async ({ request, deps }) => {
  const q = parseQuery(request, query);
  return ok(await listRefunds(deps.db, q.status));
});
