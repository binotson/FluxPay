"use client";

import { CheckCircle2, Clock, Loader2, XCircle } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { api, ApiClientError } from "@/lib/api/client";
import { naira } from "@/lib/dashboard/format";
import type { FundingResult } from "@/lib/payments/types";

const POLL_INTERVAL_MS = 3_000;
const MAX_POLLS = 6;

type View =
  | { kind: "checking" }
  | { kind: "result"; result: FundingResult; gaveUp: boolean }
  | { kind: "error"; message: string };

/**
 * Shown when the customer returns from the gateway. The server re-verifies
 * the payment with the gateway; this page never decides the outcome itself.
 */
export function FundingComplete({ reference }: { reference: string | null }) {
  const router = useRouter();
  const [view, setView] = useState<View>(
    reference ? { kind: "checking" } : { kind: "error", message: "This payment link is missing its reference." },
  );

  useEffect(() => {
    if (!reference) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    async function check(attempt: number) {
      try {
        const result = await api<FundingResult>(`/payments/funding/${encodeURIComponent(reference!)}/confirm`, {
          method: "POST",
        });
        if (cancelled) return;
        if (result.status === "PENDING" && attempt < MAX_POLLS) {
          setView({ kind: "result", result, gaveUp: false });
          timer = setTimeout(() => void check(attempt + 1), POLL_INTERVAL_MS);
          return;
        }
        setView({ kind: "result", result, gaveUp: result.status === "PENDING" });
        if (result.credited) router.refresh();
      } catch (err) {
        if (cancelled) return;
        setView({
          kind: "error",
          message: err instanceof ApiClientError ? err.message : "We could not check this payment. Please try again.",
        });
      }
    }

    void check(1);
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [reference, router]);

  return (
    <Card className="mx-auto w-full max-w-md">
      <CardContent className="flex flex-col items-center gap-4 py-10 text-center" aria-live="polite">
        <Body view={view} />
        <div className="mt-2 flex flex-wrap justify-center gap-3">
          <Button asChild>
            <Link href="/wallet">Go to wallet</Link>
          </Button>
          <Button variant="secondary" asChild>
            <Link href="/overview">Overview</Link>
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}

function Body({ view }: { view: View }) {
  if (view.kind === "checking" || (view.kind === "result" && view.result.status === "PENDING" && !view.gaveUp)) {
    return (
      <>
        <Loader2 className="size-10 animate-spin text-primary" aria-hidden />
        <h1 className="text-xl font-semibold">Confirming your payment…</h1>
        <p className="text-sm text-muted-foreground">This usually takes a few seconds. Please keep this page open.</p>
      </>
    );
  }
  if (view.kind === "error") {
    return (
      <>
        <XCircle className="size-10 text-destructive" aria-hidden />
        <h1 className="text-xl font-semibold">Something went wrong</h1>
        <p className="text-sm text-muted-foreground">{view.message}</p>
      </>
    );
  }
  const { result } = view;
  if (result.status === "SUCCESSFUL" && result.credited) {
    return (
      <>
        <CheckCircle2 className="size-10 text-success" aria-hidden />
        <h1 className="text-xl font-semibold">{naira(result.amountKobo)} added to your wallet</h1>
        <p className="text-sm text-muted-foreground">Reference {result.reference}</p>
      </>
    );
  }
  if (result.status === "PENDING") {
    return (
      <>
        <Clock className="size-10 text-warning" aria-hidden />
        <h1 className="text-xl font-semibold">Payment still processing</h1>
        <p className="text-sm text-muted-foreground">
          We haven&apos;t received confirmation yet. If you were charged, your wallet will be credited automatically
          as soon as the payment is confirmed. Reference {result.reference}
        </p>
      </>
    );
  }
  return (
    <>
      <XCircle className="size-10 text-destructive" aria-hidden />
      <h1 className="text-xl font-semibold">Payment not completed</h1>
      <p className="text-sm text-muted-foreground">{result.message ?? "No money was added to your wallet."}</p>
    </>
  );
}
