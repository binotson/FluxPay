import { billerQuerySchema } from "@/lib/validation/catalogue";
import { parseQuery } from "@/server/http/body";
import { publicRoute } from "@/server/http/handler";
import { ok } from "@/server/http/response";
import { listBillers } from "@/server/services/catalogue/catalogue-service";
import { currentSupplierEnvironment } from "@/server/services/catalogue/environment";

/** GET /api/v1/catalogue/billers?kind=CABLE_TV|ELECTRICITY: billers with products on sale. */
export const GET = publicRoute(async ({ request, deps }) => {
  const q = parseQuery(request, billerQuerySchema);
  return ok(await listBillers(deps.db, currentSupplierEnvironment(), q.kind));
});
