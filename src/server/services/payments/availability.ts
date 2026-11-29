import "server-only";
import type { WalletSummary } from "@/lib/dashboard/types";
import type { FundingAvailability } from "@/lib/payments/types";
import type { PaymentProvider } from "@/server/integrations/payments/payment-provider";

/** Can this user fund their wallet right now? Mirrors the checks in startFunding. */
export function fundingAvailability(
  payments: Pick<PaymentProvider, "configured">,
  user: { emailVerified: boolean },
  wallet: WalletSummary | null,
): FundingAvailability {
  if (!payments.configured) return "not_configured";
  if (!user.emailVerified) return "email_unverified";
  if (!wallet || wallet.status !== "ACTIVE") return "wallet_inactive";
  return "available";
}
