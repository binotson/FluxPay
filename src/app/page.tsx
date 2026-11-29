import Link from "next/link";

/**
 * Temporary landing page. The full marketing page and customer dashboard are
 * built in Phase 3. No statistics or testimonials are shown until real ones exist.
 */
export default function Home() {
  return (
    <main className="flex flex-1 flex-col items-center justify-center gap-8 px-4 py-16 text-center">
      <div className="flex items-center gap-3 text-2xl font-semibold">
        <span aria-hidden className="inline-block h-10 w-10 rounded-xl bg-gradient-to-br from-violet to-cyan" />
        FluxPay
      </div>
      <div className="max-w-xl">
        <h1 className="text-4xl font-semibold tracking-tight sm:text-5xl">Just Ask. We Handle the Rest.</h1>
        <p className="mt-4 text-lg text-muted">
          Buy data, airtime, cable TV and electricity by chatting with an assistant, in English or Hausa.
        </p>
      </div>
      <div className="flex flex-wrap justify-center gap-3">
        <Link
          href="/register"
          className="inline-flex h-11 items-center rounded-lg bg-violet px-5 text-sm font-semibold text-white hover:bg-violet/90"
        >
          Create an account
        </Link>
        <Link
          href="/login"
          className="inline-flex h-11 items-center rounded-lg border border-border bg-surface px-5 text-sm font-semibold"
        >
          Sign in
        </Link>
      </div>
    </main>
  );
}
