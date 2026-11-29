import type { Metadata } from "next";
import { Suspense } from "react";
import { PageContainer } from "@/components/app-shell/page-header";
import { WalletSkeleton } from "@/components/dashboard/skeletons";
import { WalletView } from "@/components/dashboard/wallet-view";
import { requireCurrentProfile } from "@/server/auth/current-user";
import { fundingAvailability } from "@/server/services/payments/availability";
import { deps } from "@/server/container";
import { getWalletOverview } from "@/server/services/dashboard/dashboard-service";

export const metadata: Metadata = { title: "Wallet" };

export default function WalletPage() {
  return (
    <PageContainer>
      <Suspense fallback={<WalletSkeleton />}>
        <WalletContent />
      </Suspense>
    </PageContainer>
  );
}

async function WalletContent() {
  const profile = await requireCurrentProfile("/wallet");
  const d = deps();
  const overview = await getWalletOverview(d.db, profile.id);
  return <WalletView overview={overview} funding={fundingAvailability(d.payments, profile, overview.wallet)} />;
}
