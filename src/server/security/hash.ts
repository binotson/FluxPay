import "server-only";
import { createHash, createHmac, randomInt } from "node:crypto";
import { getEnv } from "@/server/config/env";

/**
 * Keyed hashing for values we must look up but never store raw
 * (session cookies, IP addresses). Production requires HASH_SECRET.
 */
const DEV_FALLBACK_SECRET = "fluxpay-dev-only-hash-secret-not-for-production";

function secret(): string {
  return getEnv().HASH_SECRET ?? DEV_FALLBACK_SECRET;
}

export function hmacHex(value: string, purpose: string): string {
  return createHmac("sha256", secret()).update(`${purpose}:${value}`).digest("hex");
}

export function sha256Hex(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

/** Unambiguous alphabet: no 0/O, 1/I/L. */
const CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";

export function randomCode(length: number): string {
  let out = "";
  for (let i = 0; i < length; i++) out += CODE_ALPHABET[randomInt(CODE_ALPHABET.length)];
  return out;
}
