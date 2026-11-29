/**
 * Masking helpers for showing or logging sensitive identifiers.
 * Never log the unmasked values.
 */

/** "+2348012345678" → "+234801****678" */
export function maskPhone(phone: string): string {
  const p = phone.trim();
  if (p.length <= 7) return "*".repeat(p.length);
  return `${p.slice(0, p.length - 7)}****${p.slice(-3)}`;
}

/** Meter / smartcard numbers: keep the last 4 digits. */
export function maskAccountNumber(value: string): string {
  const v = value.trim();
  if (v.length <= 4) return "*".repeat(v.length);
  return `${"*".repeat(v.length - 4)}${v.slice(-4)}`;
}

/** "ada.obi@example.com" → "a***@example.com" */
export function maskEmail(email: string): string {
  const [local, domain] = email.split("@");
  if (!local || !domain) return "***";
  return `${local[0]}***@${domain}`;
}
