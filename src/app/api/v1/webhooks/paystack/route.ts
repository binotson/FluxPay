import { publicRoute } from "@/server/http/handler";
import { ApiError, ok } from "@/server/http/response";
import { handlePaymentWebhook } from "@/server/services/payments/funding-service";

const MAX_BYTES = 256 * 1024;

/**
 * POST /api/v1/webhooks/paystack
 * Authenticated by the x-paystack-signature HMAC over the exact raw body.
 * No cookies and no CSRF check (server-to-server). Duplicates are harmless.
 * Returns 5xx only when the gateway should retry later.
 */
export const POST = publicRoute(async ({ request, deps }) => {
  const declared = Number(request.headers.get("content-length") ?? "0");
  if (declared > MAX_BYTES) throw new ApiError(413, "PAYLOAD_TOO_LARGE", "Payload too large.");
  const raw = await request.text();
  if (raw.length > MAX_BYTES) throw new ApiError(413, "PAYLOAD_TOO_LARGE", "Payload too large.");

  const outcome = await handlePaymentWebhook(deps, raw, request.headers.get("x-paystack-signature"));
  return ok({ received: true, outcome });
});
