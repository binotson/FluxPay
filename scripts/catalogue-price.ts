/**
 * Put every available supplier product on sale, with the owner's pricing rule:
 *   - fixed-price products (data, cable TV): supplier price + markup, rounded UP to whole naira;
 *   - amount-based products (airtime, electricity): face value (our margin is the supplier's commission).
 *
 *   npm run catalogue:price -- --markup-bps 500              # preview only, writes nothing
 *   npm run catalogue:price -- --markup-bps 500 --apply      # write
 *   npm run catalogue:price -- --fix-names [--apply]         # remove supplier prices left in listed names
 *
 * Options: --reason "...", --airtime-min/--airtime-max, --electricity-min/--electricity-max (whole naira).
 * Products already on the catalogue are left alone. Every change goes through the
 * admin catalogue service, so it is validated (never below cost) and audit-logged
 * with actor "cli:catalogue-price".
 */
import "./load-env";
import { and, eq, isNull } from "drizzle-orm";
import { getPool } from "@/server/db/client";
import { providerProducts, serviceProducts, serviceProviders } from "@/server/db/schema";
import { deps } from "@/server/container";
import { ApiError } from "@/server/http/response";
import {
  createProductFromSupplier,
  renameProduct,
  slugify,
  updateProductStatus,
  type PricingInput,
  type StaffActor,
} from "@/server/services/catalogue/admin-catalogue-service";
import { currentSupplierEnvironment } from "@/server/services/catalogue/environment";
import { priceProduct } from "@/server/services/catalogue/pricing";
import { retailName } from "@/server/services/catalogue/retail-name";

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : undefined;
}
function naira(name: string, fallback: number): bigint {
  const v = Number(arg(name) ?? fallback);
  if (!Number.isInteger(v) || v <= 0) throw new Error(`--${name} must be a whole number of naira`);
  return BigInt(v) * 100n;
}

/** Listed products whose name still shows the supplier's price: remove only that. */
async function fixNames(apply: boolean) {
  const d = deps();
  const env = currentSupplierEnvironment();
  const actor: StaffActor = { userId: null, role: "SUPER_ADMIN", ipHash: null, userAgent: "cli:catalogue-price" };
  const rows = await d.db
    .select({ id: serviceProducts.id, name: serviceProducts.name, cost: providerProducts.costKobo })
    .from(serviceProducts)
    .innerJoin(providerProducts, eq(providerProducts.serviceProductId, serviceProducts.id));
  const changes = rows.map((r) => ({ ...r, next: retailName(r.name, r.cost) })).filter((r) => r.next !== r.name && r.next.length >= 2);
  console.log(JSON.stringify({ mode: apply ? "APPLY" : "PREVIEW (add --apply to write)", renames: changes.map((c) => `${c.name} → ${c.next}`) }, null, 2));
  if (!apply) return;
  for (const c of changes) await renameProduct(d.db, env, actor, c.id, { name: c.next, reason: "Remove the supplier's price from the product name" });
  console.log(`renamed ${changes.length}`);
}

async function main() {
  if (process.argv.includes("--fix-names")) return fixNames(process.argv.includes("--apply"));
  const markupBps = Number(arg("markup-bps"));
  if (!Number.isInteger(markupBps) || markupBps < 0 || markupBps > 10_000) throw new Error("--markup-bps is required (e.g. 500 for 5%)");
  const apply = process.argv.includes("--apply");
  const reason = arg("reason") ?? `Owner pricing rule: ${markupBps / 100}% on fixed-price products, face value on airtime and electricity`;
  const ranges = {
    AIRTIME: { min: naira("airtime-min", 50), max: naira("airtime-max", 50_000) },
    ELECTRICITY: { min: naira("electricity-min", 1_000), max: naira("electricity-max", 100_000) },
  };

  const d = deps();
  if (!d.vtu.configured) throw new Error("Set the supplier key first");
  const env = currentSupplierEnvironment();
  const actor: StaffActor = { userId: null, role: "SUPER_ADMIN", ipHash: null, userAgent: "cli:catalogue-price" };

  const rows = await d.db
    .select({ pp: providerProducts })
    .from(providerProducts)
    .innerJoin(serviceProviders, eq(serviceProviders.id, providerProducts.providerId))
    .where(and(eq(serviceProviders.code, d.vtu.code), eq(providerProducts.isAvailable, true), isNull(providerProducts.serviceProductId)));

  const plan = rows.map(({ pp }) => {
    const pricing: PricingInput =
      pp.serviceType === "AIRTIME" || pp.serviceType === "ELECTRICITY"
        ? { pricingMode: "FACE_VALUE", minAmountKobo: ranges[pp.serviceType].min, maxAmountKobo: ranges[pp.serviceType].max }
        : { pricingMode: "COST_PLUS_BPS", markupBps };
    const check = priceProduct(
      { pricingMode: pricing.pricingMode, markupBps: pricing.pricingMode === "COST_PLUS_BPS" ? markupBps : null, fixedPriceKobo: null, minAmountKobo: pricing.pricingMode === "FACE_VALUE" ? pricing.minAmountKobo : null, maxAmountKobo: pricing.pricingMode === "FACE_VALUE" ? pricing.maxAmountKobo : null },
      { costKobo: pp.costKobo, costDiscountBps: pp.costDiscountBps },
    );
    return { pp, pricing, check, name: retailName(pp.name, pp.costKobo) };
  });

  const byType: Record<string, { count: number; examples: string[] }> = {};
  for (const p of plan) {
    const t = (byType[p.pp.serviceType] ??= { count: 0, examples: [] });
    t.count++;
    if (t.examples.length < 4 && p.check.ok) {
      const price = p.check.price;
      t.examples.push(
        price.type === "FIXED"
          ? `${p.name}: supplier ₦${Number(price.costKobo) / 100} → sell ₦${Number(price.priceKobo) / 100}`
          : `${p.name}: face value ₦${Number(price.minKobo) / 100}–₦${Number(price.maxKobo) / 100}`,
      );
    }
  }
  const unpriceable = plan.filter((p) => !p.check.ok);
  console.log(JSON.stringify({ environment: env, mode: apply ? "APPLY" : "PREVIEW (add --apply to write)", markupPercent: markupBps / 100, products: byType, cannotPrice: unpriceable.map((p) => `${p.pp.providerProductCode}: ${p.check.ok ? "" : p.check.reason}`) }, null, 2));
  if (!apply) return;

  let created = 0;
  const failed: string[] = [];
  for (const p of plan) {
    if (!p.check.ok) continue;
    const slugs = [undefined, slugify(`${p.pp.providerProductCode}`)];
    for (const slug of slugs) {
      try {
        const product = await createProductFromSupplier(d.db, env, actor, { providerProductId: p.pp.id, name: p.name, slug, pricing: p.pricing, reason }, d.now());
        await updateProductStatus(d.db, env, actor, product.id, { isActive: true, reason });
        created++;
        break;
      } catch (err) {
        const slugTaken = err instanceof ApiError && err.code === "CONFLICT" && /slug/i.test(err.message);
        if (slugTaken && slug === undefined) continue;
        failed.push(`${p.pp.providerProductCode}: ${err instanceof Error ? err.message : String(err)}`);
        break;
      }
    }
  }
  console.log(JSON.stringify({ onSale: created, failed }, null, 2));
  if (failed.length) process.exitCode = 1;
}

main()
  .catch((err: unknown) => {
    console.error(err instanceof Error ? err.message : err);
    process.exitCode = 1;
  })
  .finally(() => getPool().end());
