import type { Metadata } from "next";
import { Suspense } from "react";
import { PageContainer } from "@/components/app-shell/page-header";
import { DashboardView } from "@/components/dashboard/dashboard-view";
import { DashboardSkeleton } from "@/components/dashboard/skeletons";
import { requireCurrentProfile } from "@/server/auth/current-user";
import { deps } from "@/server/container";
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
  const summary = await getDashboardSummary(deps().db, profile.id);
  return (
    <DashboardView
      user={{ displayName: profile.displayName, emailVerified: profile.emailVerified }}
      summary={summary}
    />
  );
}
