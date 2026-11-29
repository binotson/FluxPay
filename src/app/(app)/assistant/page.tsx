import type { Metadata } from "next";
import { Suspense } from "react";
import { z } from "zod";
import { AssistantChat } from "@/components/assistant/assistant-chat";
import { PageContainer, PageHeader } from "@/components/app-shell/page-header";
import { EmptyState, Skeleton } from "@/components/ui/misc";
import { requireCurrentProfile } from "@/server/auth/current-user";
import { deps } from "@/server/container";
import { ApiError } from "@/server/http/response";
import { getConversation } from "@/server/services/assistant/assistant-service";

export const metadata: Metadata = { title: "Assistant" };

export default function AssistantPage({ searchParams }: PageProps<"/assistant">) {
  return (
    <PageContainer className="flex min-h-[calc(100dvh-4rem)] max-w-3xl flex-col">
      <PageHeader title="Assistant" description="Just Ask. We Handle the Rest." />
      <Suspense fallback={<Skeleton className="h-64 rounded-2xl" />}>
        <Content searchParams={searchParams} />
      </Suspense>
    </PageContainer>
  );
}

async function Content({ searchParams }: { searchParams: PageProps<"/assistant">["searchParams"] }) {
  const profile = await requireCurrentProfile("/assistant");
  const d = deps();
  if (!d.llm.configured) {
    return <EmptyState title="The assistant is coming soon" description="Meanwhile you can buy everything from the Buy tab." />;
  }
  const raw = (await searchParams).c;
  const id = z.uuid().safeParse(Array.isArray(raw) ? raw[0] : raw);
  let initial: { id: string; messages: { id: string; role: "user" | "assistant"; text: string }[] } | null = null;
  if (id.success) {
    try {
      initial = await getConversation(d.db, profile.id, id.data);
    } catch (err) {
      if (!(err instanceof ApiError)) throw err;
    }
  }
  return (
    <AssistantChat
      key={initial?.id ?? "new"}
      initialConversationId={initial?.id ?? null}
      initialMessages={initial?.messages ?? []}
      emailVerified={profile.emailVerified}
      voiceEnabled={d.transcriber.configured}
    />
  );
}
