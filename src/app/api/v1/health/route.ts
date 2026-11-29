import { connection } from "next/server";
import { ok } from "@/server/http/response";

/** Liveness probe: the process is up. Does not touch the database. */
export async function GET() {
  await connection();
  return ok({
    status: "ok",
    service: "fluxpay",
    version: process.env.npm_package_version ?? "unknown",
    time: new Date().toISOString(),
  });
}
