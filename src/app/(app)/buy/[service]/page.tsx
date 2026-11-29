import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { PageContainer, PageHeader } from "@/components/app-shell/page-header";
import { BuyFlow } from "@/components/orders/buy-flow";
import { Skeleton } from "@/components/ui/misc";
import { SERVICE_LABELS } from "@/lib/dashboard/format";
import { serviceFromSlug } from "@/lib/orders/services";
import { requireCurrentProfile } from "@/server/auth/current-user";
import { deps } from "@/server/container";
import { listProducts } from "@/server/services/catalogue/catalogue-service";
import { currentSupplierEnvironment } from "@/server/services/catalogue/environment";
import { findWallet } from "@/server/services/wallet/wallet-service";

export const metadata: Metadata = { title: "Buy" };

export default function BuyPage({ params }: PageProps<"/buy/[service]">) {
  return (
    <PageContainer>
      <Suspense fallback={<Skeleton className="mx-auto h-96 w-full max-w-lg rounded-2xl" />}>
        <Content params={params} />
      </Suspense>
    </PageContainer>
  );
}

async function Content({ params }: { params: PageProps<"/buy/[service]">["params"] }) {
  const { service } = await params;
  const serviceType = serviceFromSlug(service);
  if (!serviceType) notFound();
  const profile = await requireCurrentProfile(`/buy/${service}`);
  const d = deps();
  const [products, wallet] = await Promise.all([
    listProducts(d.db, currentSupplierEnvironment(), { serviceType }),
    findWallet(d.db, profile.id),
  ]);
  return (
    <>
      <PageHeader title={`Buy ${SERVICE_LABELS[serviceType].toLowerCase()}`} description="Choose, check the price, then confirm." />
      <BuyFlow
        serviceType={serviceType}
        products={products}
        walletBalanceKobo={wallet ? wallet.balanceKobo.toString() : null}
        emailVerified={profile.emailVerified}
      />
    </>
  );
}
