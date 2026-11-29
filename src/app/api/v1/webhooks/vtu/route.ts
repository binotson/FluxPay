import { publicRoute } from "@/server/http/handler";
import { ApiError, ok } from "@/server/http/response";
import { recordSupplierWebhook } from "@/server/services/catalogue/supplier-webhooks";

const MAX_BYTES = 64 * 1024;

/**
 * POST /api/v1/webhooks/vtu
 * Supplier (Paybeta) transaction notifications. Authenticated by the
 * `Signature` header (HMAC-SHA256 of data.reference). Server-to-server: no
 * cookies, no CSRF check. Stored for order processing, which re-queries the
 * supplier rather than trusting the body.
 */
export const POST = publicRoute(async ({ request, deps }) => {
  const declared = Number(request.headers.get("content-length") ?? "0");
  if (declared > MAX_BYTES) throw new ApiError(413, "PAYLOAD_TOO_LARGE", "Payload too large.");
  const raw = await request.text();
  if (raw.length > MAX_BYTES) throw new ApiError(413, "PAYLOAD_TOO_LARGE", "Payload too large.");
  const outcome = await recordSupplierWebhook(deps.db, deps.vtu, raw, request.headers);
  return ok({ received: true, outcome });
});
