import { z } from "zod";
import { authedRoute } from "@/server/http/handler";
import { ApiError, ok } from "@/server/http/response";
import { getConversation } from "@/server/services/assistant/assistant-service";

/** GET /api/v1/assistant/conversations/:id : messages of one of the user's own conversations. */
export const GET = authedRoute<{ id: string }>({}, async ({ params, auth, deps }) => {
  if (!z.uuid().safeParse(params.id).success) throw new ApiError(404, "NOT_FOUND", "Conversation not found.");
  return ok(await getConversation(deps.db, auth.user.id, params.id));
});
