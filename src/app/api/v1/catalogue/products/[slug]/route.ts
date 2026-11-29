import { slugSchema } from "@/lib/validation/catalogue";
import { publicRoute } from "@/server/http/handler";
import { ApiError, ok } from "@/server/http/response";
import { getProduct } from "@/server/services/catalogue/catalogue-service";
import { currentSupplierEnvironment } from "@/server/services/catalogue/environment";

/** GET /api/v1/catalogue/products/:slug: one product on sale (404 if unknown or unavailable). */
export const GET = publicRoute<{ slug: string }>(async ({ params, deps }) => {
  const slug = slugSchema.safeParse(params.slug);
  if (!slug.success) throw new ApiError(404, "NOT_FOUND", "This product is not available.");
  return ok(await getProduct(deps.db, currentSupplierEnvironment(), slug.data));
});
