import { adminProductQuerySchema, createProductSchema } from "@/lib/validation/catalogue";
import { parseJsonBody, parseQuery } from "@/server/http/body";
import { authedRoute, staffActor } from "@/server/http/handler";
import { ok } from "@/server/http/response";
import { createProductFromSupplier, listAdminProducts } from "@/server/services/catalogue/admin-catalogue-service";
import { currentSupplierEnvironment } from "@/server/services/catalogue/environment";

/** GET /api/v1/admin/catalogue/products: every product with cost, margin and sellability. */
export const GET = authedRoute({ permission: "catalogue.manage" }, async ({ request, deps }) => {
  const q = parseQuery(request, adminProductQuerySchema);
  return ok(await listAdminProducts(deps.db, currentSupplierEnvironment(), q));
});

/** POST /api/v1/admin/catalogue/products: put a supplier product on the catalogue (starts inactive). */
export const POST = authedRoute({ permission: "catalogue.manage" }, async ({ request, auth, deps }) => {
  const input = await parseJsonBody(request, createProductSchema);
  const product = await createProductFromSupplier(
    deps.db,
    currentSupplierEnvironment(),
    staffActor(request, auth),
    input,
    deps.now(),
  );
  return ok(product, { status: 201 });
});
