import "server-only";
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { getEnv } from "@/server/config/env";

/**
 * Field-level encryption for sensitive values stored in the database
 * (electricity tokens now; MFA secrets in Phase 12).
 *
 * AES-256-GCM with a random 96-bit IV per value; the auth tag makes any
 * tampering fail decryption. Format: "v1:<iv>:<tag>:<ciphertext>" (base64url).
 * The key is FIELD_ENCRYPTION_KEY (32 bytes, base64).
 */

const VERSION = "v1";

export function isEncryptionConfigured(): boolean {
  return Boolean(getEnv().FIELD_ENCRYPTION_KEY);
}

function key(): Buffer {
  const raw = getEnv().FIELD_ENCRYPTION_KEY;
  if (!raw) throw new Error("FIELD_ENCRYPTION_KEY is not configured");
  const k = Buffer.from(raw, "base64");
  if (k.length !== 32) throw new Error("FIELD_ENCRYPTION_KEY must be 32 bytes");
  return k;
}

/** `context` binds the ciphertext to its record (e.g. the order id): it cannot be moved to another row. */
export function encryptField(plaintext: string, context: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key(), iv);
  cipher.setAAD(Buffer.from(context, "utf8"));
  const ct = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [VERSION, iv.toString("base64url"), tag.toString("base64url"), ct.toString("base64url")].join(":");
}

export function decryptField(value: string, context: string): string {
  const [version, iv, tag, ct] = value.split(":");
  if (version !== VERSION || !iv || !tag || ct === undefined) throw new Error("Unsupported ciphertext format");
  const decipher = createDecipheriv("aes-256-gcm", key(), Buffer.from(iv, "base64url"));
  decipher.setAAD(Buffer.from(context, "utf8"));
  decipher.setAuthTag(Buffer.from(tag, "base64url"));
  return Buffer.concat([decipher.update(Buffer.from(ct, "base64url")), decipher.final()]).toString("utf8");
}
