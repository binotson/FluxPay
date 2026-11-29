import type { ServiceType } from "@/lib/dashboard/types";

/**
 * Public catalogue read models (customers, the web UI and, later, the AI
 * assistant). They never include supplier cost, margin or supplier identity.
 * Money is kobo serialised as a decimal string.
 */

export type { ServiceType };

export type ProductPricing =
  /** A fixed retail price (data bundles, TV plans). */
  | { type: "FIXED"; priceKobo: string }
  /** The customer chooses the amount (airtime, electricity). */
  | { type: "RANGE"; minKobo: string; maxKobo: string; stepKobo: string };

export interface CatalogueProduct {
  slug: string;
  serviceType: ServiceType;
  name: string;
  description: string | null;
  network: { code: string; name: string } | null;
  biller: { code: string; name: string; kind: "CABLE_TV" | "ELECTRICITY" } | null;
  dataVolumeMb: number | null;
  validityDays: number | null;
  validityLabel: string | null;
  featured: boolean;
  pricing: ProductPricing;
}

export interface CatalogueCategory {
  code: ServiceType;
  name: string;
  description: string | null;
  /** Number of products customers can buy right now. */
  productCount: number;
}

export interface CatalogueNetwork {
  code: string;
  name: string;
  productCount: number;
}

export interface CatalogueBiller {
  code: string;
  name: string;
  kind: "CABLE_TV" | "ELECTRICITY";
  supportsPrepaid: boolean;
  supportsPostpaid: boolean;
  productCount: number;
}
