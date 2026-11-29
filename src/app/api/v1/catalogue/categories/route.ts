import { publicRoute } from "@/server/http/handler";
import { ok } from "@/server/http/response";
import { listCategories } from "@/server/services/catalogue/catalogue-service";
import { currentSupplierEnvironment } from "@/server/services/catalogue/environment";

/** GET /api/v1/catalogue/categories: service categories with the number of products on sale. */
export const GET = publicRoute(async ({ deps }) => ok(await listCategories(deps.db, currentSupplierEnvironment())));
