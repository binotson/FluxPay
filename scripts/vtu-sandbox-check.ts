/**
 * READ-ONLY check of the supplier sandbox. Never purchases anything and
 * refuses to run against the live API. Answers the questions the Paybeta
 * docs leave open (see docs/SUPPLIER_PAYBETA.md):
 *
 *   npm run vtu:sandbox-check
 *   npm run vtu:sandbox-check -- --smartcard 1234567890 --meter 12345678901
 */
import "dotenv/config";
import { getEnv } from "@/server/config/env";
import { PaybetaProvider } from "@/server/integrations/vtu/paybeta";

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : undefined;
}

async function main() {
  const env = getEnv();
  const vtu = new PaybetaProvider({ apiKey: env.VTU_PROVIDER_API_KEY, baseUrl: env.VTU_PROVIDER_BASE_URL });
  if (!vtu.configured) throw new Error("Set VTU_PROVIDER_API_KEY and VTU_PROVIDER_BASE_URL first");
  if (vtu.environment !== "TEST") throw new Error("Refusing to run against the LIVE supplier API");

  const report: Record<string, unknown> = { environment: vtu.environment };

  try {
    const b = await vtu.getBalance();
    report.balance = { availableKobo: b.availableKobo.toString(), heldKobo: b.heldKobo.toString() };
  } catch (e) {
    report.balance = `ERROR: ${(e as Error).message}`;
  }

  const cat = await vtu.fetchCatalogue();
  const count = (t: string) => cat.products.filter((p) => p.serviceType === t).length;
  report.catalogue = {
    completeServices: cat.completeServices,
    networks: cat.networks.map((n) => n.code),
    billers: cat.billers.map((b) => `${b.kind}:${b.code}`),
    products: { DATA: count("DATA"), AIRTIME: count("AIRTIME"), CABLE_TV: count("CABLE_TV"), ELECTRICITY: count("ELECTRICITY") },
    sampleData: cat.products.filter((p) => p.serviceType === "DATA").slice(0, 3).map((p) => ({ code: p.code, name: p.name, costKobo: p.costKobo?.toString() })),
    warnings: cat.warnings,
  };

  const smartcard = arg("smartcard");
  const cable = cat.products.find((p) => p.serviceType === "CABLE_TV");
  if (smartcard && cable) {
    report.cableValidation = await vtu
      .validateCustomer({ kind: "CABLE_TV", meta: cable.meta, smartCardNumber: smartcard })
      .then((r) => ({ ok: true, hasName: Boolean(r.customerName) }), (e: Error) => `ERROR: ${e.message}`);
  }
  const meter = arg("meter");
  const elec = cat.products.find((p) => p.serviceType === "ELECTRICITY");
  if (meter && elec) {
    report.meterValidation = await vtu
      .validateCustomer({ kind: "ELECTRICITY", meta: elec.meta, meterNumber: meter, meterType: "PREPAID" })
      .then((r) => ({ ok: true, hasName: Boolean(r.customerName), minimumAmountKobo: r.minimumAmountKobo?.toString() ?? null }), (e: Error) => `ERROR: ${e.message}`);
  }

  // Unknown reference: shows the "not found" shape of the query endpoint.
  report.queryUnknownReference = await vtu.queryTransaction(`FXPCHECK${Date.now()}`);

  console.log(JSON.stringify(report, null, 2));
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
