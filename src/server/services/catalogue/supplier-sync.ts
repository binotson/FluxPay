import "server-only";
import { and, eq, inArray, notInArray, sql } from "drizzle-orm";
import { billers, networks, providerProducts, serviceProviders } from "@/server/db/schema";
import type { Database } from "@/server/db/types";
import type { ServiceType, VtuProvider } from "@/server/integrations/vtu/vtu-provider";
import { logger } from "@/server/observability/logger";

/**
 * Pull the supplier's catalogue into provider_products (and the networks /
 * billers it refers to). Idempotent; run on a schedule (Phase 8 worker) or
 * with `npm run vtu:sync`.
 *
 *  - The supplier row is created on first sync and marked active: configuring
 *    its credentials is the operator's decision to use it. Its environment
 *    (TEST / LIVE) comes from the adapter.
 *  - Networks and billers are created if missing; existing rows keep any staff
 *    changes (name, active flag).
 *  - Supplier products are upserted with fresh cost and marked available.
 *    Products missing from a COMPLETE category fetch become unavailable; a
 *    category that failed to load is left untouched.
 *  - Retail products (service_products) are never created or activated here:
 *    staff curate and price them (Phase 4). A cost increase automatically
 *    takes a fixed-price product off sale if it would sell below cost.
 */

export interface SyncSummary {
  providerId: string;
  environment: "TEST" | "LIVE";
  networksCreated: number;
  billersCreated: number;
  productsCreated: number;
  productsUpdated: number;
  productsMadeUnavailable: number;
  costChanges: { code: string; fromKobo: string | null; toKobo: string | null }[];
  completeServices: ServiceType[];
  warnings: string[];
}

export async function syncSupplierCatalogue(db: Database, vtu: VtuProvider, now: Date): Promise<SyncSummary> {
  const catalogue = await vtu.fetchCatalogue();

  return db.transaction(async (tx) => {
    const [current] = await tx.select().from(serviceProviders).where(eq(serviceProviders.code, vtu.code)).for("update");
    let provider: typeof serviceProviders.$inferSelect | undefined;
    if (!current) {
      [provider] = await tx
        .insert(serviceProviders)
        .values({
          code: vtu.code,
          name: vtu.name,
          adapter: vtu.code.toLowerCase(),
          environment: vtu.environment,
          isActive: true,
          supportedServices: catalogue.completeServices,
          lastCatalogueSyncAt: now,
        })
        .returning();
    } else {
      // Keep services already known if this run only partly succeeded.
      const supported = [...new Set([...current.supportedServices, ...catalogue.completeServices])];
      [provider] = await tx
        .update(serviceProviders)
        .set({ environment: vtu.environment, supportedServices: supported, lastCatalogueSyncAt: now })
        .where(eq(serviceProviders.id, current.id))
        .returning();
    }
    if (!provider) throw new Error("supplier row missing after upsert");

    const summary: SyncSummary = {
      providerId: provider.id,
      environment: vtu.environment,
      networksCreated: 0,
      billersCreated: 0,
      productsCreated: 0,
      productsUpdated: 0,
      productsMadeUnavailable: 0,
      costChanges: [],
      completeServices: catalogue.completeServices,
      warnings: [...catalogue.warnings],
    };

    // Networks and billers: insert if missing, never overwrite staff edits.
    for (const n of catalogue.networks) {
      const created = await tx.insert(networks).values({ code: n.code, name: n.name }).onConflictDoNothing().returning({ id: networks.id });
      summary.networksCreated += created.length;
    }
    for (const b of catalogue.billers) {
      const created = await tx
        .insert(billers)
        .values({ kind: b.kind, code: b.code, name: b.name, supportsPrepaid: b.supportsPrepaid, supportsPostpaid: b.supportsPostpaid })
        .onConflictDoNothing()
        .returning({ id: billers.id });
      summary.billersCreated += created.length;
    }

    const networkIds = new Map(
      (await tx.select({ id: networks.id, code: networks.code }).from(networks)).map((r) => [r.code, r.id]),
    );
    const billerIds = new Map(
      (await tx.select({ id: billers.id, kind: billers.kind, code: billers.code }).from(billers)).map((r) => [`${r.kind}:${r.code}`, r.id]),
    );
    const existing = new Map(
      (
        await tx
          .select({ id: providerProducts.id, code: providerProducts.providerProductCode, costKobo: providerProducts.costKobo })
          .from(providerProducts)
          .where(eq(providerProducts.providerId, provider.id))
      ).map((r) => [r.code, r]),
    );

    const seen = new Set<string>();
    for (const p of catalogue.products) {
      if (seen.has(p.code)) {
        summary.warnings.push(`duplicate supplier product code ${p.code} ignored`);
        continue;
      }
      const networkId = p.networkCode ? networkIds.get(p.networkCode) : undefined;
      const billerId = p.billerCode ? billerIds.get(`${p.serviceType}:${p.billerCode}`) : undefined;
      const phone = p.serviceType === "DATA" || p.serviceType === "AIRTIME";
      if (phone ? !networkId : !billerId) {
        summary.warnings.push(`product ${p.code} has no known network/biller; skipped`);
        continue;
      }
      seen.add(p.code);

      const values = {
        providerId: provider.id,
        providerProductCode: p.code,
        serviceType: p.serviceType,
        networkId: phone ? networkId! : null,
        billerId: phone ? null : billerId!,
        name: p.name.slice(0, 200),
        costKobo: p.costKobo,
        costDiscountBps: p.costDiscountBps,
        validityLabel: p.validityLabel,
        isAvailable: true,
        raw: { meta: p.meta },
        lastSyncedAt: now,
      };
      const before = existing.get(p.code);
      if (!before) {
        await tx.insert(providerProducts).values(values);
        summary.productsCreated += 1;
      } else {
        await tx
          .update(providerProducts)
          .set(values)
          .where(eq(providerProducts.id, before.id));
        summary.productsUpdated += 1;
        if (before.costKobo !== p.costKobo) {
          summary.costChanges.push({
            code: p.code,
            fromKobo: before.costKobo?.toString() ?? null,
            toKobo: p.costKobo?.toString() ?? null,
          });
        }
      }
    }

    // Products that disappeared from fully fetched categories.
    if (catalogue.completeServices.length > 0) {
      const gone = await tx
        .update(providerProducts)
        .set({ isAvailable: false, lastSyncedAt: now })
        .where(
          and(
            eq(providerProducts.providerId, provider.id),
            eq(providerProducts.isAvailable, true),
            inArray(providerProducts.serviceType, catalogue.completeServices),
            seen.size > 0 ? notInArray(providerProducts.providerProductCode, [...seen]) : sql`true`,
          ),
        )
        .returning({ id: providerProducts.id });
      summary.productsMadeUnavailable = gone.length;
    }

    logger.info("supplier catalogue synced", {
      supplier: vtu.code,
      environment: vtu.environment,
      created: summary.productsCreated,
      updated: summary.productsUpdated,
      unavailable: summary.productsMadeUnavailable,
      costChanges: summary.costChanges.length,
      warnings: summary.warnings.length,
    });
    return summary;
  });
}
