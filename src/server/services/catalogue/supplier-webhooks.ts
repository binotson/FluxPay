import "server-only";
import { webhookEvents } from "@/server/db/schema";
import type { Database } from "@/server/db/types";
import { ApiError } from "@/server/http/response";
import type { VtuProvider } from "@/server/integrations/vtu/vtu-provider";
import { logger } from "@/server/observability/logger";

/**
 * Authenticate and record a supplier webhook. The body is never trusted
 * beyond the signed reference: order processing (Phase 8) re-queries the
 * supplier for the real status. Duplicates are recorded once.
 */
export async function recordSupplierWebhook(
  db: Database,
  vtu: VtuProvider,
  rawBody: string,
  headers: Headers,
): Promise<"RECORDED" | "DUPLICATE"> {
  if (!vtu.configured) throw new ApiError(503, "SERVICE_UNAVAILABLE", "Supplier not configured.");
  const event = vtu.verifyWebhook(rawBody, headers);
  if (!event) {
    logger.warn("supplier webhook rejected: bad signature", { supplier: vtu.code });
    throw new ApiError(401, "UNAUTHENTICATED", "Invalid signature.");
  }
  const inserted = await db
    .insert(webhookEvents)
    .values({
      source: vtu.code.toLowerCase(),
      dedupeKey: event.dedupeKey,
      eventType: event.eventType,
      signatureValid: true,
      payload: { reference: event.reference, ...event.payload },
    })
    .onConflictDoNothing()
    .returning({ id: webhookEvents.id });
  return inserted.length > 0 ? "RECORDED" : "DUPLICATE";
}
