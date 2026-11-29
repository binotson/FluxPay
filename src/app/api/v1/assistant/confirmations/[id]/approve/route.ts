import { z } from "zod";
import { confirmationTokenSchema } from "@/lib/validation/assistant";
import { parseJsonBody } from "@/server/http/body";
import { authedRoute } from "@/server/http/handler";
import { ApiError, ok } from "@/server/http/response";
import { consumeRateLimit } from "@/server/security/rate-limit";
import { approveConfirmation } from "@/server/services/assistant/assistant-service";

/**
 * POST /api/v1/assistant/confirmations/:id/approve { token }
 * The user tapped Confirm on an assistant card: pay and buy (exactly once).
 */
export const POST = authedRoute<{ id: string }>({ requireVerifiedEmail: true }, async ({ request, params, auth, deps }) => {
  if (!z.uuid().safeParse(params.id).success) throw new ApiError(404, "NOT_FOUND", "Confirmation not found.");
  await consumeRateLimit(deps.db, { key: `assistant.approve:${auth.user.id}`, limit: 20, windowSeconds: 600 });
  const { token } = await parseJsonBody(request, confirmationTokenSchema);
  return ok(await approveConfirmation(deps, { userId: auth.user.id, confirmationId: params.id, token }));
});
