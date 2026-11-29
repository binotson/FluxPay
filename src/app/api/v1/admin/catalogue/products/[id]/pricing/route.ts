import { z } from "zod";
import { updatePricingSchema } from "@/lib/validation/catalogue";
import { parseJsonBody } from "@/server/http/body";
import { authedRoute, staffActor } from "@/server/http/handler";
import { ApiError, ok } from "@/server/http/response";
import { updateProductPricing } from "@/server/services/catalogue/admin-catalogue-service";
import { currentSupplierEnvironment } from "@/server/services/catalogue/environment";

/** PATCH /api/v1/admin/catalogue/products/:id/pricing: change the price (audited; never below cost). */
export const PATCH = authedRoute<{ id: string }>({ permission: "pricing.manage" }, async ({ request, params, auth, deps }) => {
  if (!z.uuid().safeParse(params.id).success) throw new ApiError(404, "NOT_FOUND", "Product not found.");
  const input = await parseJsonBody(request, updatePricingSchema);
  return ok(
    await updateProductPricing(deps.db, currentSupplierEnvironment(), staffActor(request, auth), params.id, input, deps.now()),
  );
});
