/**
 * Pull the supplier catalogue into provider_products (idempotent).
 *   npm run vtu:sync
 * Staff then put products on sale and price them via the admin catalogue API.
 */
import "dotenv/config";
import { deps } from "@/server/container";
import { getPool } from "@/server/db/client";
import { syncSupplierCatalogue } from "@/server/services/catalogue/supplier-sync";

async function main() {
  const d = deps();
  if (!d.vtu.configured) throw new Error("Set VTU_PROVIDER_API_KEY and VTU_PROVIDER_BASE_URL first");
  const summary = await syncSupplierCatalogue(d.db, d.vtu, d.now());
  console.log(JSON.stringify(summary, null, 2));
  if (summary.completeServices.length < 4) process.exitCode = 1;
}

main()
  .catch((err: unknown) => {
    console.error(err instanceof Error ? err.message : err);
    process.exitCode = 1;
  })
  .finally(() => getPool().end());
