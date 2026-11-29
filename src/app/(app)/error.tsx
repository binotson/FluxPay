"use client"; // Error boundaries must be Client Components

import Link from "next/link";
import { Button } from "@/components/forms/fields";

/**
 * Fallback for unexpected errors in signed-in pages (e.g. the identity
 * provider or database is temporarily unreachable). Details are logged on
 * the server; the browser only sees a generic message and the digest.
 */
export default function AppError({ error, retry }: { error: unknown; retry: () => void }) {
  const digest =
    typeof error === "object" && error !== null && "digest" in error ? String(error.digest) : undefined;

  return (
    <div className="mx-auto flex w-full max-w-md flex-1 flex-col items-center justify-center gap-4 px-4 py-16 text-center">
      <h1 className="text-xl font-semibold">Something went wrong</h1>
      <p className="text-sm text-muted-foreground">
        We couldn&apos;t load this page right now. Please try again in a moment.
      </p>
      {digest ? <p className="text-xs text-muted-foreground">Reference: {digest}</p> : null}
      <div className="flex gap-3">
        <Button onClick={() => retry()}>Try again</Button>
        <Link
          href="/"
          className="inline-flex h-11 items-center justify-center rounded-lg border border-border bg-card px-4 text-sm font-semibold hover:bg-background"
        >
          Go home
        </Link>
      </div>
    </div>
  );
}
