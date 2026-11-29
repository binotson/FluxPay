"use client";

import { Receipt } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { OrderStatusBadge } from "@/components/dashboard/dashboard-view";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/misc";
import { api } from "@/lib/api/client";
import { formatDateTime, naira, SERVICE_LABELS } from "@/lib/dashboard/format";
import type { OrderPage } from "@/lib/orders/types";

export function OrderList({ initial }: { initial: OrderPage }) {
  const [orders, setOrders] = useState(initial.orders);
  const [cursor, setCursor] = useState(initial.nextCursor);
  const [loading, setLoading] = useState(false);

  if (orders.length === 0) {
    return (
      <EmptyState
        icon={<Receipt />}
        title="No orders yet"
        description="Your data, airtime, cable TV and electricity purchases will appear here."
        action={
          <Button asChild>
            <Link href="/buy/data">Buy data</Link>
          </Button>
        }
      />
    );
  }

  async function more() {
    if (!cursor) return;
    setLoading(true);
    try {
      const page = await api<OrderPage>(`/orders?cursor=${encodeURIComponent(cursor)}`);
      setOrders((o) => [...o, ...page.orders]);
      setCursor(page.nextCursor);
    } finally {
      setLoading(false);
    }
  }

  return (
    <Card>
      <CardContent>
        <ul className="divide-y divide-border" data-testid="order-list">
          {orders.map((o) => (
            <li key={o.id}>
              <Link href={`/orders/${o.id}`} className="-mx-2 flex items-center gap-3 rounded-lg px-2 py-3 hover:bg-muted">
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium">
                    {SERVICE_LABELS[o.serviceType]} · {o.productName}
                  </p>
                  <p className="truncate text-xs text-muted-foreground">
                    {o.destination} · {formatDateTime(o.confirmedAt ?? o.createdAt)}
                  </p>
                </div>
                <div className="flex flex-col items-end gap-1">
                  <span className="tabular text-sm font-semibold">{naira(o.amountKobo)}</span>
                  <OrderStatusBadge status={o.status} />
                </div>
              </Link>
            </li>
          ))}
        </ul>
        {cursor ? (
          <div className="mt-4 flex justify-center">
            <Button variant="secondary" onClick={more} disabled={loading}>
              {loading ? "Loading…" : "Load more"}
            </Button>
          </div>
        ) : null}
      </CardContent>
    </Card>
  );
}
