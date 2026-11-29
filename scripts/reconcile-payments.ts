/**
 * Re-verify wallet-funding payments left PENDING (closed tab, lost webhook)
 * with the gateway, crediting those that succeeded. Safe to run repeatedly.
 * The Phase 8 worker runs this on a schedule; until then run it by hand/cron:
 *
 *   npm run payments:reconcile
 */
import "dotenv/config";
import { deps } from "@/server/container";
import { getPool } from "@/server/db/client";
import { reconcilePendingPayments } from "@/server/services/payments/funding-service";

async function main() {
  const d = deps();
  if (!d.payments.configured) throw new Error("PAYSTACK_SECRET_KEY is not set");
  const summary = await reconcilePendingPayments(d);
  console.log(JSON.stringify(summary, null, 2));
  if (summary.errors > 0) process.exitCode = 1;
}

main()
  .catch((err: unknown) => {
    console.error(err instanceof Error ? err.message : err);
    process.exitCode = 1;
  })
  .finally(() => getPool().end());
