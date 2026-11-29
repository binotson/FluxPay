import { z } from "zod";
import { confirmationTokenSchema } from "@/lib/validation/assistant";
import { parseJsonBody } from "@/server/http/body";
import { authedRoute } from "@/server/http/handler";
import { ApiError, ok } from "@/server/http/response";
import { declineConfirmation } from "@/server/services/assistant/assistant-service";

/** POST /api/v1/assistant/confirmations/:id/decline { token } : the user tapped Cancel. */
export const POST = authedRoute<{ id: string }>({}, async ({ request, params, auth, deps }) => {
  if (!z.uuid().safeParse(params.id).success) throw new ApiError(404, "NOT_FOUND", "Confirmation not found.");
  const { token } = await parseJsonBody(request, confirmationTokenSchema);
  await declineConfirmation(deps, { userId: auth.user.id, confirmationId: params.id, token });
  return ok({ id: params.id, status: "CANCELLED" });
});
