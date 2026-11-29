/** Wallet funding read models (shared by server and UI). Kobo as strings. */

/** Whether a user can fund their wallet right now, and if not, why. */
export type FundingAvailability = "available" | "not_configured" | "email_unverified" | "wallet_inactive";

export type FundingStatus = "PENDING" | "SUCCESSFUL" | "FAILED" | "ABANDONED" | "REVERSED";

export interface FundingStart {
  reference: string;
  amountKobo: string;
  /** Gateway checkout page to send the customer to. */
  authorizationUrl: string;
}

export interface FundingResult {
  reference: string;
  status: FundingStatus;
  amountKobo: string;
  /** True once the wallet has been credited (exactly once). */
  credited: boolean;
  /** Customer-safe explanation for failed payments. */
  message: string | null;
}

/** Funding limits per payment, in kobo. Whole naira only. */
export const FUNDING_LIMITS = {
  minKobo: 10_000n, // ₦100
  maxKobo: 50_000_000n, // ₦500,000
} as const;
