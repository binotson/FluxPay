import { productQuerySchema } from "@/lib/validation/catalogue";
import { parseQuery } from "@/server/http/body";
import { publicRoute } from "@/server/http/handler";
import { ok } from "@/server/http/response";
import { listProducts } from "@/server/services/catalogue/catalogue-service";
import { currentSupplierEnvironment } from "@/server/services/catalogue/environment";

/**
 * GET /api/v1/catalogue/products?serviceType=&network=&biller=
 * Products on sale right now, with retail prices. Never includes costs.
 */
export const GET = publicRoute(async ({ request, deps }) => {
  const q = parseQuery(request, productQuerySchema);
  return ok(await listProducts(deps.db, currentSupplierEnvironment(), q));
});
