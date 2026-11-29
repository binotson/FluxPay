import type { Metadata } from "next";
import { Suspense } from "react";
import { AccountPanel } from "@/components/account/account-panel";
import { requireCurrentProfile } from "@/server/auth/current-user";

export const metadata: Metadata = { title: "Account" };

export default function AccountPage() {
  return (
    <main className="mx-auto w-full max-w-3xl flex-1 px-4 py-8">
      <Suspense fallback={<p className="text-sm text-muted">Loading your account…</p>}>
        <AccountContent />
      </Suspense>
    </main>
  );
}

async function AccountContent() {
  const profile = await requireCurrentProfile("/account");
  return <AccountPanel initialProfile={profile} />;
}
