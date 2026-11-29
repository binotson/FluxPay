/**
 * TEST FIXTURES for order tests: sync the SIMULATED supplier catalogue and
 * put products on sale through the real admin services.
 */
import { eq } from "drizzle-orm";
import { providerProducts } from "@/server/db/schema";
import type { Database } from "@/server/db/types";
import {
  createProductFromSupplier,
  updateProductStatus,
  type PricingInput,
  type StaffActor,
} from "@/server/services/catalogue/admin-catalogue-service";
import { syncSupplierCatalogue } from "@/server/services/catalogue/supplier-sync";
import type { SimulatedVtuProvider } from "./fake-vtu";

export async function putOnSale(
  db: Database,
  actor: StaffActor,
  supplierCode: string,
  slug: string,
  pricing: PricingInput,
  extra: { name?: string } = {},
) {
  const [pp] = await db.select().from(providerProducts).where(eq(providerProducts.providerProductCode, supplierCode));
  if (!pp) throw new Error(`no supplier product ${supplierCode}`);
  const created = await createProductFromSupplier(db, "TEST", actor, { providerProductId: pp.id, slug, name: extra.name, pricing, reason: "test fixture" }, new Date());
  await updateProductStatus(db, "TEST", actor, created.id, { isActive: true, reason: "test fixture" });
  return created.id;
}

/** Standard test catalogue: 1GB data (fixed), MTN airtime (₦50–₦50,000), GOtv Supa, Ikeja prepaid electricity. */
export async function standardCatalogue(db: Database, vtu: SimulatedVtuProvider, actorUserId: string) {
  await syncSupplierCatalogue(db, vtu, new Date());
  const actor: StaffActor = { userId: actorUserId, role: "ADMIN", ipHash: null, userAgent: null };
  return {
    data1gb: await putOnSale(db, actor, "mtn_data:1GB", "mtn-1gb", { pricingMode: "COST_PLUS_BPS", markupBps: 1000 }),
    airtime: await putOnSale(db, actor, "mtn_vtu", "mtn-airtime", { pricingMode: "FACE_VALUE", minAmountKobo: 5_000n, maxAmountKobo: 5_000_000n }),
    gotv: await putOnSale(db, actor, "gotv:SUPA", "gotv-supa", { pricingMode: "FIXED_PRICE", fixedPriceKobo: 650_000n }),
    electricity: await putOnSale(db, actor, "ikeja-electric:electricity", "ikeja-prepaid", {
      pricingMode: "FACE_VALUE",
      minAmountKobo: 100_000n,
      maxAmountKobo: 10_000_000n,
    }),
    actor,
  };
}
