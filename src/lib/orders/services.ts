import type { ServiceType } from "@/lib/dashboard/types";

/** URL slugs for the buy pages (/buy/<slug>). */
export const SERVICE_SLUGS: Record<ServiceType, string> = {
  DATA: "data",
  AIRTIME: "airtime",
  CABLE_TV: "cable-tv",
  ELECTRICITY: "electricity",
};

export function serviceFromSlug(slug: string): ServiceType | null {
  const entry = Object.entries(SERVICE_SLUGS).find(([, s]) => s === slug);
  return entry ? (entry[0] as ServiceType) : null;
}

export const DESTINATION_LABELS: Record<ServiceType, { label: string; placeholder: string; inputMode: "tel" | "numeric" }> = {
  DATA: { label: "Phone number", placeholder: "0803 123 4567", inputMode: "tel" },
  AIRTIME: { label: "Phone number", placeholder: "0803 123 4567", inputMode: "tel" },
  CABLE_TV: { label: "Smartcard / IUC number", placeholder: "e.g. 7012345678", inputMode: "numeric" },
  ELECTRICITY: { label: "Meter number", placeholder: "e.g. 45012345678", inputMode: "numeric" },
};
