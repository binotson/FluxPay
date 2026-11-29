import { Gift, MessageCircle, Phone, Receipt, Tv, Wifi, Zap, type LucideIcon } from "lucide-react";
import Link from "next/link";
import { PageHeader } from "@/components/app-shell/page-header";
import { FormAlert } from "@/components/forms/fields";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/misc";
import {
  firstName,
  formatDateTime,
  formatPoints,
  naira,
  ORDER_STATUS,
  SERVICE_LABELS,
} from "@/lib/dashboard/format";
import type { DashboardSummary, RecentOrder, ServiceType } from "@/lib/dashboard/types";
import type { FundingAvailability } from "./fund-wallet";
import { SERVICE_SLUGS } from "@/lib/orders/services";
import { WalletCard } from "./wallet-card";

export interface DashboardUser {
  displayName: string | null;
  emailVerified: boolean;
}

const SERVICE_ICONS: Record<ServiceType, LucideIcon> = {
  DATA: Wifi,
  AIRTIME: Phone,
  CABLE_TV: Tv,
  ELECTRICITY: Zap,
};

const SERVICE_ORDER: ServiceType[] = ["DATA", "AIRTIME", "CABLE_TV", "ELECTRICITY"];

export function OrderStatusBadge({ status }: { status: RecentOrder["status"] }) {
  const { label, tone } = ORDER_STATUS[status];
  return <Badge variant={tone}>{label}</Badge>;
}

export function DashboardView({
  user,
  summary,
  funding,
  availableServices = [],
  assistantAvailable = false,
}: {
  user: DashboardUser;
  summary: DashboardSummary;
  funding: FundingAvailability;
  /** Services with at least one product on sale. */
  availableServices?: ServiceType[];
  assistantAvailable?: boolean;
}) {
  const name = firstName(user.displayName);

  return (
    <>
      <PageHeader
        title={name ? `Welcome back, ${name}` : "Welcome to FluxPay"}
        description="Just Ask. We Handle the Rest."
      />

      {!user.emailVerified ? (
        <FormAlert tone="info">
          Verify your email address to fund your wallet and make purchases.{" "}
          <Link href="/verify-email" className="font-medium text-primary underline">
            Verify now
          </Link>
        </FormAlert>
      ) : null}

      <div className="grid gap-4 lg:grid-cols-3">
        <WalletCard wallet={summary.wallet} funding={funding} className="lg:col-span-2" />

        <Card>
          <CardContent className="flex h-full flex-col gap-3">
            <p className="flex items-center gap-2 text-sm font-medium text-muted-foreground">
              <Gift className="size-4" aria-hidden /> Reward points
            </p>
            <p className="tabular text-3xl font-semibold" data-testid="reward-points">
              {formatPoints(summary.rewardPoints)}
            </p>
            <p className="mt-auto text-sm text-muted-foreground">
              You&apos;ll earn points on purchases once rewards launch.
            </p>
          </CardContent>
        </Card>
      </div>

      <section aria-labelledby="services-heading" className="flex flex-col gap-3">
        <div className="flex items-center justify-between">
          <h2 id="services-heading" className="text-lg font-semibold">
            Services
          </h2>
          {availableServices.length === 0 ? <Badge variant="outline">Coming soon</Badge> : null}
        </div>
        <ul className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          {SERVICE_ORDER.map((service) => {
            const Icon = SERVICE_ICONS[service];
            const inner = (
              <>
                <span className="flex size-10 items-center justify-center rounded-xl bg-accent text-accent-foreground">
                  <Icon className="size-5" aria-hidden />
                </span>
                <span className="font-medium">{SERVICE_LABELS[service]}</span>
              </>
            );
            return (
              <li key={service}>
                {availableServices.includes(service) ? (
                  <Link
                    href={`/buy/${SERVICE_SLUGS[service]}`}
                    className="flex h-full flex-col items-start gap-3 rounded-2xl border border-border bg-card p-4 transition-colors hover:border-primary hover:bg-accent/40"
                  >
                    {inner}
                  </Link>
                ) : (
                  <div className="flex h-full flex-col items-start gap-3 rounded-2xl border border-border bg-card p-4 opacity-70">
                    {inner}
                    {availableServices.length > 0 ? <span className="text-xs text-muted-foreground">Coming soon</span> : null}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      </section>

      <div className="grid gap-4 lg:grid-cols-3">
        <Card className="lg:col-span-2">
          <CardHeader className="flex-row items-center justify-between">
            <CardTitle>Recent transactions</CardTitle>
          </CardHeader>
          <CardContent>
            {summary.recentOrders.length === 0 ? (
              <EmptyState
                icon={<Receipt />}
                title="No transactions yet"
                description="Your data, airtime, cable TV and electricity purchases will appear here."
              />
            ) : (
              <ul className="divide-y divide-border" data-testid="recent-orders">
                {summary.recentOrders.map((order) => {
                  const Icon = SERVICE_ICONS[order.serviceType];
                  return (
                    <li key={order.id}>
                      <Link href={`/orders/${order.id}`} className="-mx-2 flex items-center gap-3 rounded-lg px-2 py-3 hover:bg-muted">
                      <span className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-muted text-muted-foreground">
                        <Icon className="size-4.5" aria-hidden />
                      </span>
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-sm font-medium">
                          {SERVICE_LABELS[order.serviceType]} · {order.destination}
                        </p>
                        <p className="text-xs text-muted-foreground">{formatDateTime(order.createdAt)}</p>
                      </div>
                      <div className="flex flex-col items-end gap-1">
                        <span className="tabular text-sm font-semibold">{naira(order.amountKobo)}</span>
                        <OrderStatusBadge status={order.status} />
                      </div>
                      </Link>
                    </li>
                  );
                })}
              </ul>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <MessageCircle className="size-4" aria-hidden /> FluxPay assistant
            </CardTitle>
            <CardDescription>{assistantAvailable ? "English or Hausa" : "Coming soon"}</CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-3 text-sm text-muted-foreground">
            <p>
              Soon you&apos;ll be able to type or say what you need, like &ldquo;Buy 2GB data for my MTN line&rdquo;,
              in English or Hausa.
            </p>
            <p>You&apos;ll always see the price and confirm before any money moves.</p>
            {assistantAvailable ? (
              <Link href="/assistant" className="font-medium text-primary underline">
                Open the assistant
              </Link>
            ) : null}
          </CardContent>
        </Card>
      </div>
    </>
  );
}
