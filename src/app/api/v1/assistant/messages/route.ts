import { assistantMessageSchema } from "@/lib/validation/assistant";
import { parseJsonBody } from "@/server/http/body";
import { authedRoute } from "@/server/http/handler";
import { ok } from "@/server/http/response";
import { sendMessage } from "@/server/services/assistant/assistant-service";

/**
 * POST /api/v1/assistant/messages { message, conversationId?, voiceTranscript? }
 * Returns the assistant's reply and any confirmation cards. Cards carry a
 * single-use token for this user only; the model never sees it.
 */
export const POST = authedRoute({}, async ({ request, auth, deps }) => {
  const body = await parseJsonBody(request, assistantMessageSchema);
  return ok(
    await sendMessage(deps, {
      userId: auth.user.id,
      text: body.message,
      conversationId: body.conversationId,
      ...(body.voiceTranscript ? { channel: "AI_VOICE" as const, transcript: body.voiceTranscript } : {}),
    }),
  );
});
