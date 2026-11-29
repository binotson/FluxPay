/**
 * Customer-facing product name from a supplier's name. Supplier names often
 * embed the SUPPLIER's price ("1GB Weekly Plan - 800 Naira", "Plan/750 Daily",
 * "ValueData 10,000"), which would contradict our retail price, so prices are
 * removed. Nothing is invented.
 */
export function retailName(supplierName: string, supplierCostKobo?: bigint | null): string {
  let name = supplierName;
  if (supplierCostKobo && supplierCostKobo % 100n === 0n) {
    // The exact supplier price as a bare number ("750", "5000" or "5,000"),
    // unless it is a quantity ("750MB", "1000 mins").
    const digits = (supplierCostKobo / 100n).toString();
    const withCommas = digits.replace(/\B(?=(\d{3})+(?!\d))/g, ",?");
    const price = new RegExp(`(^|[\\s/\\-–(])(?:${withCommas})(?![\\d.,]|\\s*(?:k?b|mb|gb|tb|mins?|minutes?|sms|secs?|days?|hrs?|hours?|weeks?|months?)\\b)`, "gi");
    name = name.replace(price, " ");
  }
  return name
    .replace(/\s*[-–]?\s*(?:₦|NGN\s?)\s?[\d,]+(?:\.\d+)?/gi, " ")
    .replace(/\s*[-–]?\s*[\d,]+(?:\.\d+)?\s*naira\b/gi, " ")
    .replace(/_/g, " ")
    .replace(/\s*[-–]\s*(?=[-–]|$)/g, " ")
    .replace(/\(\s*\)/g, " ")
    .replace(/\b(\w+)\s+\1\b/gi, "$1") // "Enugu Electricity electricity"
    .replace(/\s{2,}/g, " ")
    .replace(/^[\s-–]+|[\s-–]+$/g, "")
    .trim();
}
