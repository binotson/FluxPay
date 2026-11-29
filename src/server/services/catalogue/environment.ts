import "server-only";
import { getEnv } from "@/server/config/env";
import { supplierEnvironmentFor, type SupplierEnvironment } from "./catalogue-service";

/** Supplier environment for this deployment: LIVE only in production. */
export function currentSupplierEnvironment(): SupplierEnvironment {
  return supplierEnvironmentFor(getEnv().APP_ENV);
}
