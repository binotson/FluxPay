import type { Metadata } from "next";
import { Suspense } from "react";
import { PageContainer, PageHeader } from "@/components/app-shell/page-header";
import { OrderList } from "@/components/orders/order-list";
import { Skeleton } from "@/components/ui/misc";
import { requireCurrentProfile } from "@/server/auth/current-user";
import { deps } from "@/server/container";
import { listOrdersForUser } from "@/server/services/orders/order-service";

export const metadata: Metadata = { title: "Orders" };

export default function OrdersPage() {
  return (
    <PageContainer className="max-w-3xl">
      <PageHeader title="Orders" description="Every purchase you've made, newest first." />
      <Suspense fallback={<Skeleton className="h-96 rounded-2xl" />}>
        <Content />
      </Suspense>
    </PageContainer>
  );
}

async function Content() {
  const profile = await requireCurrentProfile("/orders");
  const page = await listOrdersForUser(deps().db, profile.id, { limit: 20 });
  return <OrderList initial={page} />;
}
