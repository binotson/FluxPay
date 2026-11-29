import { fundingReferenceSchema } from "@/lib/validation/payments";
import { authedRoute } from "@/server/http/handler";
import { ApiError, ok } from "@/server/http/response";
import { consumeRateLimit } from "@/server/security/rate-limit";
import { confirmFunding } from "@/server/services/payments/funding-service";

/**
 * POST /api/v1/payments/funding/:reference/confirm
 * Check the outcome of the user's own payment with the gateway (called when
 * the customer returns from checkout). Idempotent.
 */
export const POST = authedRoute<{ reference: string }>({}, async ({ params, auth, deps }) => {
  const ref = fundingReferenceSchema.safeParse(params.reference);
  if (!ref.success) throw new ApiError(404, "NOT_FOUND", "Payment not found.");
  await consumeRateLimit(deps.db, { key: `funding.confirm:${auth.user.id}`, limit: 30, windowSeconds: 600 });
  return ok(await confirmFunding(deps, ref.data, { userId: auth.user.id, source: "customer" }));
});
