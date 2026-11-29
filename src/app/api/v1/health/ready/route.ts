import { connection } from "next/server";
import { pingDatabase } from "@/server/db/client";
import { fail, ok } from "@/server/http/response";

/** Readiness probe: the app can serve traffic (database reachable). */
export async function GET() {
  await connection();
  const db = await pingDatabase();
  if (!db.ok) {
    return fail(503, "SERVICE_UNAVAILABLE", "Database is not reachable", { database: "down" });
  }
  return ok({ status: "ready", checks: { database: { status: "up", latencyMs: db.latencyMs } } });
}
