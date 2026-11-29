import type { Metadata } from "next";
import { Suspense } from "react";
import { AccountPanel } from "@/components/account/account-panel";
import { PageContainer } from "@/components/app-shell/page-header";
import { Skeleton } from "@/components/ui/misc";
import { requireCurrentProfile } from "@/server/auth/current-user";

export const metadata: Metadata = { title: "Account" };

export default function AccountPage() {
  return (
    <PageContainer className="max-w-3xl">
      <Suspense fallback={<Skeleton className="h-96 rounded-2xl" />}>
        <AccountContent />
      </Suspense>
    </PageContainer>
  );
}

async function AccountContent() {
  const profile = await requireCurrentProfile("/account");
  return <AccountPanel initialProfile={profile} />;
}
