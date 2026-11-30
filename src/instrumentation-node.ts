/**
 * Node.js-only startup checks (imported from instrumentation.ts).
 * Fails fast if the environment is misconfigured: in production the process
 * exits so the orchestrator marks the deploy as failed instead of serving 500s.
 */
import { getEnv } from "@/server/config/env";
import { warmPool } from "@/server/db/client";
import { logger } from "@/server/observability/logger";

try {
  const env = getEnv();
  logger.info("fluxpay server starting", { appEnv: env.APP_ENV });
} catch (err) {
  logger.error("environment validation failed", { err });
  if (process.env.NODE_ENV === "production") process.exit(1);
  throw err;
}

// Open database connections in the background; never at build time.
if (process.env.NEXT_PHASE !== "phase-production-build") {
  void warmPool().catch((err: unknown) => {
    logger.warn("database pool warm-up failed", { error: err instanceof Error ? err.name : "unknown" });
  });
}
