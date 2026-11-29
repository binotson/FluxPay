import { Plus, Wallet } from "lucide-react";
import Link from "next/link";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { naira } from "@/lib/dashboard/format";
import type { WalletSummary } from "@/lib/dashboard/types";
import { cn } from "@/lib/utils";

const WALLET_STATUS_NOTE: Record<Exclude<WalletSummary["status"], "ACTIVE">, string> = {
  FROZEN: "Your wallet is temporarily frozen. Contact support for help.",
  CLOSED: "This wallet is closed.",
};

/**
 * Wallet balance from the ledger. Funding opens with the Paystack
 * integration (Phase 6), so the button is shown but disabled until then.
 */
export function WalletCard({
  wallet,
  showWalletLink = true,
  className,
}: {
  wallet: WalletSummary | null;
  showWalletLink?: boolean;
  className?: string;
}) {
  return (
    <Card className={cn("relative overflow-hidden", className)}>
      <div
        aria-hidden
        className="pointer-events-none absolute -right-16 -top-16 size-48 rounded-full bg-gradient-to-br from-brand-from/25 to-brand-to/25 blur-2xl"
      />
      <CardContent className="relative flex flex-col gap-5">
        <div className="flex items-center justify-between gap-3">
          <p className="flex items-center gap-2 text-sm font-medium text-muted-foreground">
            <Wallet className="size-4" aria-hidden /> Wallet balance
          </p>
          {wallet && wallet.status !== "ACTIVE" ? (
            <Badge variant="warning">{wallet.status === "FROZEN" ? "Frozen" : "Closed"}</Badge>
          ) : null}
        </div>

        {wallet ? (
          <p className="tabular text-4xl font-semibold tracking-tight sm:text-5xl" data-testid="wallet-balance">
            {naira(wallet.balanceKobo)}
          </p>
        ) : (
          <p className="text-sm text-muted-foreground">Your wallet is being set up. Refresh in a moment.</p>
        )}

        {wallet && wallet.status !== "ACTIVE" ? (
          <p className="text-sm text-warning">{WALLET_STATUS_NOTE[wallet.status]}</p>
        ) : null}

        <div className="flex flex-wrap items-center gap-3">
          <Button disabled aria-describedby="fund-wallet-note">
            <Plus aria-hidden /> Fund wallet
          </Button>
          {showWalletLink ? (
            <Button variant="secondary" asChild>
              <Link href="/wallet">View activity</Link>
            </Button>
          ) : null}
        </div>
        <p id="fund-wallet-note" className="text-xs text-muted-foreground">
          Wallet funding with card and bank transfer is coming soon.
        </p>
      </CardContent>
    </Card>
  );
}
