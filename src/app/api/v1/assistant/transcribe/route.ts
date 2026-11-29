import { readBinaryBody } from "@/server/http/body";
import { authedRoute } from "@/server/http/handler";
import { ok } from "@/server/http/response";
import { MAX_WAV_BYTES } from "@/server/integrations/ai/transcriber";
import { transcribeVoice } from "@/server/services/assistant/voice-service";

/**
 * POST /api/v1/assistant/transcribe (body: audio/wav, 16-bit PCM, ≤ 30 s)
 * Returns { text } for the user to review in the message box. Nothing is sent
 * to the assistant and nothing is bought. The audio is not stored.
 */
export const POST = authedRoute({}, async ({ request, auth, deps }) => {
  const wav = await readBinaryBody(request, { maxBytes: MAX_WAV_BYTES, contentTypes: ["audio/wav", "audio/x-wav", "audio/wave"] });
  return ok(await transcribeVoice(deps, { userId: auth.user.id, wav }));
});
