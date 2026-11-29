import { startFundingSchema } from "@/lib/validation/payments";
import { getEnv } from "@/server/config/env";
import { parseJsonBody } from "@/server/http/body";
import { authedRoute } from "@/server/http/handler";
import { ok } from "@/server/http/response";
import { consumeRateLimit } from "@/server/security/rate-limit";
import { startFunding } from "@/server/services/payments/funding-service";

/**
 * POST /api/v1/payments/funding  { amountKobo: "500000" }
 * Start funding the signed-in user's wallet. Returns the gateway checkout URL.
 * Requires a verified email address.
 */
export const POST = authedRoute({ requireVerifiedEmail: true }, async ({ request, auth, deps }) => {
  await consumeRateLimit(deps.db, { key: `funding.start:${auth.user.id}`, limit: 10, windowSeconds: 3600 });
  const body = await parseJsonBody(request, startFundingSchema);
  const result = await startFunding(deps, {
    userId: auth.user.id,
    email: auth.user.email,
    amountKobo: body.amountKobo,
    // The gateway appends ?reference=… when it sends the customer back.
    callbackUrl: `${getEnv().APP_URL}/wallet/funding/complete`,
  });
  return ok(result, { status: 201 });
});
