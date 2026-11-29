import { providerProductQuerySchema } from "@/lib/validation/catalogue";
import { parseQuery } from "@/server/http/body";
import { authedRoute } from "@/server/http/handler";
import { ok } from "@/server/http/response";
import { listProviderProducts } from "@/server/services/catalogue/admin-catalogue-service";

/** GET /api/v1/admin/catalogue/provider-products?unmapped=true: supplier products (from catalogue sync). */
export const GET = authedRoute({ permission: "catalogue.manage" }, async ({ request, deps }) => {
  const q = parseQuery(request, providerProductQuerySchema);
  return ok(await listProviderProducts(deps.db, { unmappedOnly: q.unmapped === "true", serviceType: q.serviceType }));
});
