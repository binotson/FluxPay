"use client";

import { CheckCircle2, Clock, Copy, RotateCcw, XCircle } from "lucide-react";
import Link from "next/link";
import { useEffect, useState } from "react";
import { FormAlert } from "@/components/forms/fields";
import { OrderStatusBadge } from "@/components/dashboard/dashboard-view";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Label } from "@/components/ui/input";
import { api, ApiClientError } from "@/lib/api/client";
import { formatDateTime, naira, SERVICE_LABELS } from "@/lib/dashboard/format";
import { IN_FLIGHT_STATUSES, type OrderDto } from "@/lib/orders/types";

const POLL_MS = 3_000;
const MAX_POLLS = 40; // ~2 minutes; the worker keeps going after that

function Headline({ order }: { order: OrderDto }) {
  const s = order.status;
  if (s === "SUCCESSFUL") return <Title icon={<CheckCircle2 className="size-9 text-success" />} text="Purchase successful" />;
  if (s === "REFUNDED") return <Title icon={<RotateCcw className="size-9 text-muted-foreground" />} text="Refunded to your wallet" />;
  if (s === "FAILED") return <Title icon={<XCircle className="size-9 text-destructive" />} text="Purchase failed" />;
  if (s === "EXPIRED" || s === "CANCELLED") return <Title icon={<XCircle className="size-9 text-muted-foreground" />} text="Quote expired" />;
  if (s === "REFUND_PENDING") return <Title icon={<Clock className="size-9 text-warning" />} text="Refund under review" />;
  return <Title icon={<Clock className="size-9 animate-pulse text-warning" />} text="Confirming your purchase…" />;
}

function Title({ icon, text }: { icon: React.ReactNode; text: string }) {
  return (
    <div className="flex flex-col items-center gap-2 text-center">
      <span aria-hidden>{icon}</span>
      <h1 className="text-xl font-semibold">{text}</h1>
    </div>
  );
}

export function OrderView({ initial, refundWindowOpen }: { initial: OrderDto; refundWindowOpen: boolean }) {
  const [order, setOrder] = useState(initial);
  const [copied, setCopied] = useState(false);
  const [reason, setReason] = useState("");
  const [refundOpen, setRefundOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!IN_FLIGHT_STATUSES.includes(order.status) || order.status === "REFUND_PENDING") return;
    let polls = 0;
    const t = setInterval(async () => {
      polls += 1;
      try {
        const fresh = await api<OrderDto>(`/orders/${order.id}`);
        setOrder(fresh);
        if (!IN_FLIGHT_STATUSES.includes(fresh.status) || polls >= MAX_POLLS) clearInterval(t);
      } catch {
        if (polls >= MAX_POLLS) clearInterval(t);
      }
    }, POLL_MS);
    return () => clearInterval(t);
  }, [order.id, order.status]);

  async function copyToken() {
    if (!order.token) return;
    try {
      await navigator.clipboard.writeText(order.token);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      /* clipboard blocked: the token is still visible */
    }
  }

  async function submitRefund(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      setOrder(await api<OrderDto>(`/orders/${order.id}/refund-request`, { method: "POST", body: { reason } }));
      setRefundOpen(false);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : "Something went wrong. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mx-auto flex w-full max-w-lg flex-col gap-4">
      <Card>
        <CardContent className="flex flex-col gap-5" aria-live="polite">
          <Headline order={order} />
          {order.message ? <p className="text-center text-sm text-muted-foreground">{order.message}</p> : null}

          {order.token ? (
            <div className="rounded-xl border border-success/40 bg-success-soft p-4 text-center">
              <p className="text-xs font-medium uppercase tracking-wide text-success">Electricity token</p>
              <p className="tabular mt-1 break-words font-mono text-lg font-semibold tracking-wide sm:text-xl sm:tracking-wider" data-testid="electricity-token">
                {order.token}
              </p>
              {order.units ? <p className="mt-1 text-sm text-muted-foreground">{order.units} units</p> : null}
              <Button variant="secondary" size="sm" className="mt-3" onClick={copyToken}>
                <Copy aria-hidden /> {copied ? "Copied" : "Copy token"}
              </Button>
            </div>
          ) : null}

          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-sm">
            <dt className="text-muted-foreground">Service</dt>
            <dd className="text-right">{SERVICE_LABELS[order.serviceType]}</dd>
            <dt className="text-muted-foreground">Product</dt>
            <dd className="text-right font-medium">{order.productName}</dd>
            {order.provider ? (
              <>
                <dt className="text-muted-foreground">Provider</dt>
                <dd className="text-right">{order.provider}</dd>
              </>
            ) : null}
            <dt className="text-muted-foreground">For</dt>
            <dd className="text-right">{order.destination}</dd>
            {order.verifiedCustomerName ? (
              <>
                <dt className="text-muted-foreground">Account name</dt>
                <dd className="text-right">{order.verifiedCustomerName}</dd>
              </>
            ) : null}
            <dt className="text-muted-foreground">Amount</dt>
            <dd className="tabular text-right font-semibold">{naira(order.amountKobo)}</dd>
            <dt className="text-muted-foreground">Status</dt>
            <dd className="text-right">
              <OrderStatusBadge status={order.status} />
            </dd>
            <dt className="text-muted-foreground">Reference</dt>
            <dd className="text-right font-mono text-xs">{order.reference}</dd>
            <dt className="text-muted-foreground">Date</dt>
            <dd className="text-right">{formatDateTime(order.confirmedAt ?? order.createdAt)}</dd>
          </dl>
        </CardContent>
      </Card>

      {order.refund ? (
        <FormAlert tone={order.refund.status === "REJECTED" ? "error" : "info"}>
          {order.refund.status === "REQUESTED"
            ? "We've received your report and will review it shortly."
            : order.refund.status === "REJECTED"
              ? `Refund declined: ${order.refund.rejectionReason ?? "see support"}`
              : "Your refund has been added to your wallet."}
        </FormAlert>
      ) : null}

      {order.status === "SUCCESSFUL" && refundWindowOpen && !order.refund ? (
        <Card>
          <CardHeader>
            <CardTitle>Didn&apos;t receive it?</CardTitle>
          </CardHeader>
          <CardContent>
            {refundOpen ? (
              <form onSubmit={submitRefund} className="flex flex-col gap-3">
                <Label htmlFor="refund-reason">What went wrong?</Label>
                <textarea
                  id="refund-reason"
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                  minLength={10}
                  maxLength={500}
                  rows={3}
                  className="rounded-lg border border-input bg-card p-3 text-base outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/30"
                />
                {error ? <FormAlert tone="error">{error}</FormAlert> : null}
                <div className="flex gap-2">
                  <Button type="submit" disabled={busy || reason.trim().length < 10}>
                    {busy ? "Sending…" : "Report problem"}
                  </Button>
                  <Button type="button" variant="ghost" onClick={() => setRefundOpen(false)}>
                    Cancel
                  </Button>
                </div>
              </form>
            ) : (
              <Button variant="secondary" onClick={() => setRefundOpen(true)}>
                Report a problem
              </Button>
            )}
          </CardContent>
        </Card>
      ) : null}

      <div className="flex justify-center gap-3">
        <Button variant="secondary" asChild>
          <Link href="/orders">All orders</Link>
        </Button>
        <Button asChild>
          <Link href="/overview">Done</Link>
        </Button>
      </div>
    </div>
  );
}
