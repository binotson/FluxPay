import { networkQuerySchema } from "@/lib/validation/catalogue";
import { parseQuery } from "@/server/http/body";
import { publicRoute } from "@/server/http/handler";
import { ok } from "@/server/http/response";
import { listNetworks } from "@/server/services/catalogue/catalogue-service";
import { currentSupplierEnvironment } from "@/server/services/catalogue/environment";

/** GET /api/v1/catalogue/networks?serviceType=DATA|AIRTIME: networks with products on sale. */
export const GET = publicRoute(async ({ request, deps }) => {
  const q = parseQuery(request, networkQuerySchema);
  return ok(await listNetworks(deps.db, currentSupplierEnvironment(), q.serviceType));
});
