import { authedRoute } from "@/server/http/handler";
import { ok } from "@/server/http/response";
import { listConversations } from "@/server/services/assistant/assistant-service";

/** GET /api/v1/assistant/conversations : the user's own conversations, newest first. */
export const GET = authedRoute({}, async ({ auth, deps }) => ok(await listConversations(deps.db, auth.user.id)));
