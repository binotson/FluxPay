import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { z } from "zod";
import { PageContainer } from "@/components/app-shell/page-header";
import { OrderView } from "@/components/orders/order-view";
import { Skeleton } from "@/components/ui/misc";
import { requireCurrentProfile } from "@/server/auth/current-user";
import { deps } from "@/server/container";
import { ApiError } from "@/server/http/response";
import { getOrderForUser } from "@/server/services/orders/order-service";
import { REFUND_WINDOW_MS } from "@/server/services/orders/refund-service";

export const metadata: Metadata = { title: "Order" };

export default function OrderPage({ params }: PageProps<"/orders/[id]">) {
  return (
    <PageContainer>
      <Suspense fallback={<Skeleton className="mx-auto h-96 w-full max-w-lg rounded-2xl" />}>
        <Content params={params} />
      </Suspense>
    </PageContainer>
  );
}

async function Content({ params }: { params: PageProps<"/orders/[id]">["params"] }) {
  const { id } = await params;
  if (!z.uuid().safeParse(id).success) notFound();
  const profile = await requireCurrentProfile(`/orders/${id}`);
  const d = deps();
  let order;
  try {
    order = await getOrderForUser(d.db, profile.id, id);
  } catch (err) {
    if (err instanceof ApiError && err.status === 404) notFound();
    throw err;
  }
  const completedAt = order.completedAt ? new Date(order.completedAt).getTime() : 0;
  return <OrderView initial={order} refundWindowOpen={d.now().getTime() - completedAt < REFUND_WINDOW_MS} />;
}
