/**
 * SIMULATED VTU supplier for automated tests. It does not talk to Paybeta.
 * Webhook signatures use the real Paybeta scheme via the real adapter.
 */
import { createHmac } from "node:crypto";
import { PaybetaProvider } from "@/server/integrations/vtu/paybeta";
import type {
  PurchaseInput,
  PurchaseOutcome,
  QueryOutcome,
  SupplierCatalogue,
  SupplierWebhook,
  ValidatedCustomer,
  ValidationInput,
  VtuProvider,
} from "@/server/integrations/vtu/vtu-provider";

export const FAKE_VTU_KEY = "simulated-vtu-key-0000";

export function simulatedCatalogue(): SupplierCatalogue {
  return {
    networks: [
      { code: "MTN", name: "MTN" },
      { code: "GLO", name: "Glo" },
    ],
    billers: [
      { kind: "CABLE_TV", code: "GOTV", name: "GOtv", supportsPrepaid: false, supportsPostpaid: false },
      { kind: "ELECTRICITY", code: "IKEJA_ELECTRIC", name: "Ikeja Electric", supportsPrepaid: true, supportsPostpaid: true },
    ],
    products: [
      { code: "mtn_vtu", serviceType: "AIRTIME", networkCode: "MTN", name: "MTN airtime", costKobo: null, costDiscountBps: 0, validityLabel: null, meta: { service: "mtn_vtu" } },
      { code: "glo_vtu", serviceType: "AIRTIME", networkCode: "GLO", name: "Glo airtime", costKobo: null, costDiscountBps: 0, validityLabel: null, meta: { service: "glo_vtu" } },
      { code: "mtn_data:1GB", serviceType: "DATA", networkCode: "MTN", name: "MTN 1GB 30 days", costKobo: 50_000n, costDiscountBps: null, validityLabel: "30 days", meta: { service: "mtn_data", code: "1GB" } },
      { code: "mtn_data:2GB", serviceType: "DATA", networkCode: "MTN", name: "MTN 2GB 30 days", costKobo: 95_000n, costDiscountBps: null, validityLabel: "30 days", meta: { service: "mtn_data", code: "2GB" } },
      { code: "gotv:SUPA", serviceType: "CABLE_TV", billerCode: "GOTV", name: "GOtv Supa", costKobo: 640_000n, costDiscountBps: null, validityLabel: null, meta: { service: "gotv", packageCode: "SUPA" } },
      { code: "ikeja-electric:electricity", serviceType: "ELECTRICITY", billerCode: "IKEJA_ELECTRIC", name: "Ikeja electricity", costKobo: null, costDiscountBps: 0, validityLabel: null, meta: { service: "ikeja-electric" } },
    ],
    warnings: [],
    completeServices: ["AIRTIME", "DATA", "CABLE_TV", "ELECTRICITY"],
  };
}

export class SimulatedVtuProvider implements VtuProvider {
  readonly code = "PAYBETA";
  readonly name = "Paybeta (simulated)";
  configured = true;
  environment: "TEST" | "LIVE" = "TEST";
  readonly requeryAfterMs = 120_000;
  catalogue: SupplierCatalogue = simulatedCatalogue();
  catalogueError: Error | null = null;
  purchases: PurchaseInput[] = [];
  /** Scripted results by reference (default: SUCCESSFUL). */
  purchaseOutcomes = new Map<string, PurchaseOutcome>();
  queryOutcomes = new Map<string, QueryOutcome>();
  private real = new PaybetaProvider({ apiKey: FAKE_VTU_KEY, baseUrl: "https://api.sandbox.paybeta.ng" });

  async getBalance() {
    return { availableKobo: 10_000_000n, heldKobo: 0n };
  }

  async fetchCatalogue(): Promise<SupplierCatalogue> {
    if (this.catalogueError) throw this.catalogueError;
    return structuredClone(this.catalogue);
  }

  async validateCustomer(input: ValidationInput): Promise<ValidatedCustomer> {
    return { customerName: "SIMULATED CUSTOMER", customerAddress: input.kind === "ELECTRICITY" ? "1 Test Street" : null, minimumAmountKobo: null };
  }

  async purchase(input: PurchaseInput): Promise<PurchaseOutcome> {
    this.purchases.push(input);
    return (
      this.purchaseOutcomes.get(input.reference) ?? {
        status: "SUCCESSFUL",
        providerTransactionId: `SIM-${input.reference}`,
        chargedKobo: input.amountKobo,
        token: input.serviceType === "ELECTRICITY" ? "1111-2222-3333-4444-5555" : null,
        units: input.serviceType === "ELECTRICITY" ? "10.5" : null,
      }
    );
  }

  async queryTransaction(reference: string): Promise<QueryOutcome> {
    return this.queryOutcomes.get(reference) ?? { status: "NOT_FOUND" };
  }

  verifyWebhook(rawBody: string, headers: Headers): SupplierWebhook | null {
    return this.real.verifyWebhook(rawBody, headers);
  }
}

export function signedVtuWebhook(eventType: string, data: Record<string, unknown>, key = FAKE_VTU_KEY) {
  const body = JSON.stringify({ eventType, type: "data", data });
  const signature = createHmac("sha256", key).update(String(data.reference)).digest("hex");
  return { body, signature };
}
