import { z } from "zod";

export const assistantMessageSchema = z
  .object({
    message: z.string().trim().min(1, "Type a message").max(1000, "Keep messages under 1000 characters"),
    conversationId: z.uuid().optional(),
    /** Present when the message started as speech: the raw transcript the user reviewed. */
    voiceTranscript: z.string().trim().min(1).max(1000).optional(),
  })
  .strict();

export const confirmationTokenSchema = z.object({ token: z.string().regex(/^[A-Za-z0-9_-]{40,64}$/) }).strict();
