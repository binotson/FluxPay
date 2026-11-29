import type { Metadata } from "next";
import { Suspense } from "react";
import { PageContainer } from "@/components/app-shell/page-header";
import { DashboardView } from "@/components/dashboard/dashboard-view";
import { DashboardSkeleton } from "@/components/dashboard/skeletons";
import { requireCurrentProfile } from "@/server/auth/current-user";
import { fundingAvailability } from "@/server/services/payments/availability";
import { deps } from "@/server/container";
import { listCategories } from "@/server/services/catalogue/catalogue-service";
import { currentSupplierEnvironment } from "@/server/services/catalogue/environment";
import { getDashboardSummary } from "@/server/services/dashboard/dashboard-service";

export const metadata: Metadata = { title: "Overview" };

export default function OverviewPage() {
  return (
    <PageContainer>
      <Suspense fallback={<DashboardSkeleton />}>
        <OverviewContent />
      </Suspense>
    </PageContainer>
  );
}

async function OverviewContent() {
  const profile = await requireCurrentProfile("/overview");
  const d = deps();
  const [summary, categories] = await Promise.all([
    getDashboardSummary(d.db, profile.id),
    listCategories(d.db, currentSupplierEnvironment()),
  ]);
  return (
    <DashboardView
      user={{ displayName: profile.displayName, emailVerified: profile.emailVerified }}
      summary={summary}
      funding={fundingAvailability(d.payments, profile, summary.wallet)}
      availableServices={categories.filter((c) => c.productCount > 0).map((c) => c.code)}
      assistantAvailable={d.llm.configured}
    />
  );
}
