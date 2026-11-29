import type { Metadata } from "next";
import { Suspense } from "react";
import { PageContainer } from "@/components/app-shell/page-header";
import { FundingComplete } from "@/components/dashboard/funding-complete";
import { Skeleton } from "@/components/ui/misc";
import { fundingReferenceSchema } from "@/lib/validation/payments";
import { requireCurrentProfile } from "@/server/auth/current-user";

export const metadata: Metadata = { title: "Payment" };

export default function FundingCompletePage({ searchParams }: PageProps<"/wallet/funding/complete">) {
  return (
    <PageContainer>
      <Suspense fallback={<Skeleton className="mx-auto h-72 w-full max-w-md rounded-2xl" />}>
        <Content searchParams={searchParams} />
      </Suspense>
    </PageContainer>
  );
}

async function Content({ searchParams }: { searchParams: PageProps<"/wallet/funding/complete">["searchParams"] }) {
  await requireCurrentProfile("/wallet");
  const params = await searchParams;
  // Paystack sends both `reference` and `trxref` (same value).
  const raw = params.reference ?? params.trxref;
  const parsed = fundingReferenceSchema.safeParse(Array.isArray(raw) ? raw[0] : raw);
  return <FundingComplete reference={parsed.success ? parsed.data : null} />;
}
