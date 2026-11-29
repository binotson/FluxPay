import { ArrowDownLeft, ArrowUpRight, History, ShieldCheck } from "lucide-react";
import { PageHeader } from "@/components/app-shell/page-header";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/misc";
import { formatDateTime, LEDGER_TYPE_LABELS, naira } from "@/lib/dashboard/format";
import type { WalletOverview } from "@/lib/dashboard/types";
import { cn } from "@/lib/utils";
import type { FundingAvailability } from "./fund-wallet";
import { WalletCard } from "./wallet-card";

export function WalletView({ overview, funding }: { overview: WalletOverview; funding: FundingAvailability }) {
  return (
    <>
      <PageHeader title="Wallet" description="Your balance and every movement of money in and out of it." />

      <div className="grid gap-4 lg:grid-cols-3">
        <WalletCard wallet={overview.wallet} funding={funding} showWalletLink={false} className="lg:col-span-2" />
        <Card>
          <CardContent className="flex h-full flex-col gap-3">
            <p className="flex items-center gap-2 text-sm font-medium">
              <ShieldCheck className="size-4 text-success" aria-hidden /> How your balance is kept
            </p>
            <p className="text-sm text-muted-foreground">
              Every naira is recorded in a double-entry ledger. Your balance only changes through recorded
              transactions, and every purchase needs your confirmation.
            </p>
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Activity</CardTitle>
          <CardDescription>Most recent first.</CardDescription>
        </CardHeader>
        <CardContent>
          {overview.activity.length === 0 ? (
            <EmptyState
              icon={<History />}
              title="No wallet activity yet"
              description="When you fund your wallet or make a purchase, each movement will be listed here."
            />
          ) : (
            <ul className="divide-y divide-border" data-testid="wallet-activity">
              {overview.activity.map((entry) => {
                const incoming = entry.flow === "in";
                const Icon = incoming ? ArrowDownLeft : ArrowUpRight;
                return (
                  <li key={entry.id} className="flex items-center gap-3 py-3 first:pt-0 last:pb-0">
                    <span
                      className={cn(
                        "flex size-10 shrink-0 items-center justify-center rounded-xl",
                        incoming ? "bg-success-soft text-success" : "bg-muted text-muted-foreground",
                      )}
                    >
                      <Icon className="size-4.5" aria-hidden />
                    </span>
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-medium">{LEDGER_TYPE_LABELS[entry.type]}</p>
                      <p className="truncate text-xs text-muted-foreground">
                        {entry.description} · {formatDateTime(entry.postedAt)}
                      </p>
                    </div>
                    <div className="text-right">
                      <p className={cn("tabular text-sm font-semibold", incoming && "text-success")}>
                        <span className="sr-only">{incoming ? "Money in: " : "Money out: "}</span>
                        {incoming ? "+" : "−"}
                        {naira(entry.amountKobo)}
                      </p>
                      <p className="tabular text-xs text-muted-foreground">Balance {naira(entry.balanceAfterKobo)}</p>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </CardContent>
      </Card>
    </>
  );
}
