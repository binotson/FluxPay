import { BadgeCheck, Languages, MessageCircle, Mic, Phone, ShieldCheck, Tv, Wifi, Zap, type LucideIcon } from "lucide-react";
import Link from "next/link";
import { ThemeToggle } from "@/components/theme/theme-toggle";
import { Button } from "@/components/ui/button";
import { Logo } from "@/components/ui/misc";

/**
 * Public landing page. Static (prerendered). Describes only what FluxPay
 * does or is being built to do: no statistics, testimonials or partner
 * logos until real ones exist.
 */

const SERVICES: { label: string; description: string; icon: LucideIcon }[] = [
  { label: "Data", description: "Data bundles for your phone or router.", icon: Wifi },
  { label: "Airtime", description: "Top up your line or someone else's.", icon: Phone },
  { label: "Cable TV", description: "Renew your TV subscription.", icon: Tv },
  { label: "Electricity", description: "Prepaid tokens and postpaid bills.", icon: Zap },
];

const STEPS: { title: string; body: string; icon: LucideIcon }[] = [
  {
    title: "Ask",
    body: "Type or say what you need, for example “Buy ₦1,000 airtime for my mum”.",
    icon: MessageCircle,
  },
  {
    title: "Confirm",
    body: "FluxPay shows exactly what you are buying and the price. Nothing happens until you confirm.",
    icon: BadgeCheck,
  },
  {
    title: "Done",
    body: "We handle the rest and keep a clear record of every transaction in your wallet.",
    icon: ShieldCheck,
  },
];

const PRINCIPLES: { title: string; body: string; icon: LucideIcon }[] = [
  {
    title: "You confirm every purchase",
    body: "The assistant prepares the order; only you can approve it.",
    icon: BadgeCheck,
  },
  {
    title: "Every naira accounted for",
    body: "Wallet balances are kept in a double-entry ledger, so every movement has a record.",
    icon: ShieldCheck,
  },
  {
    title: "English and Hausa",
    body: "Chat in the language you are most comfortable with.",
    icon: Languages,
  },
  {
    title: "Text or voice",
    body: "Type, or tap the microphone and speak.",
    icon: Mic,
  },
];

export default function Home() {
  return (
    <div className="flex flex-1 flex-col">
      <header className="sticky top-0 z-30 border-b border-border/60 bg-background/80 backdrop-blur">
        <div className="mx-auto flex h-16 w-full max-w-6xl items-center justify-between gap-3 px-4 md:px-8">
          <Link href="/">
            <Logo />
          </Link>
          <nav aria-label="Account" className="flex items-center gap-1 sm:gap-2">
            <ThemeToggle />
            <Button variant="ghost" asChild className="hidden sm:inline-flex">
              <Link href="/login">Sign in</Link>
            </Button>
            <Button asChild size="sm" className="sm:h-11 sm:px-4">
              <Link href="/register">Get started</Link>
            </Button>
          </nav>
        </div>
      </header>

      <main className="flex flex-1 flex-col">
        <section className="relative overflow-hidden">
          <div
            aria-hidden
            className="pointer-events-none absolute left-1/2 top-0 h-[28rem] w-[56rem] max-w-[200vw] -translate-x-1/2 rounded-full bg-gradient-to-br from-brand-from/20 to-brand-to/20 blur-3xl"
          />
          <div className="relative mx-auto flex w-full max-w-6xl flex-col items-center gap-6 px-4 pb-16 pt-16 text-center md:px-8 md:pb-24 md:pt-24">
            <h1 className="max-w-3xl text-4xl font-semibold tracking-tight text-balance sm:text-6xl">
              Just Ask.{" "}
              <span className="bg-gradient-to-r from-brand-from to-brand-to bg-clip-text text-transparent">
                We Handle the Rest.
              </span>
            </h1>
            <p className="max-w-xl text-lg text-muted-foreground text-pretty">
              Buy data, airtime, cable TV and electricity by chatting with an assistant, in English or Hausa.
            </p>
            <div className="flex w-full flex-col justify-center gap-3 sm:w-auto sm:flex-row">
              <Button size="lg" asChild>
                <Link href="/register">Create a free account</Link>
              </Button>
              <Button size="lg" variant="secondary" asChild>
                <Link href="/login">Sign in</Link>
              </Button>
            </div>
          </div>
        </section>

        <section aria-labelledby="services-heading" className="mx-auto w-full max-w-6xl px-4 py-12 md:px-8">
          <h2 id="services-heading" className="text-2xl font-semibold tracking-tight sm:text-3xl">
            Everyday payments, in one place
          </h2>
          <ul className="mt-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            {SERVICES.map(({ label, description, icon: Icon }) => (
              <li key={label} className="rounded-2xl border border-border bg-card p-5">
                <span className="flex size-11 items-center justify-center rounded-xl bg-accent text-accent-foreground">
                  <Icon className="size-5" aria-hidden />
                </span>
                <h3 className="mt-4 font-semibold">{label}</h3>
                <p className="mt-1 text-sm text-muted-foreground">{description}</p>
              </li>
            ))}
          </ul>
        </section>

        <section aria-labelledby="how-heading" className="border-y border-border bg-card/50">
          <div className="mx-auto w-full max-w-6xl px-4 py-12 md:px-8 md:py-16">
            <h2 id="how-heading" className="text-2xl font-semibold tracking-tight sm:text-3xl">
              How it works
            </h2>
            <ol className="mt-6 grid gap-4 md:grid-cols-3">
              {STEPS.map(({ title, body, icon: Icon }, i) => (
                <li key={title} className="rounded-2xl border border-border bg-card p-5">
                  <div className="flex items-center gap-3">
                    <span className="flex size-9 items-center justify-center rounded-full bg-primary text-sm font-semibold text-primary-foreground">
                      {i + 1}
                    </span>
                    <Icon className="size-5 text-muted-foreground" aria-hidden />
                  </div>
                  <h3 className="mt-4 text-lg font-semibold">{title}</h3>
                  <p className="mt-1 text-sm text-muted-foreground">{body}</p>
                </li>
              ))}
            </ol>
          </div>
        </section>

        <section aria-labelledby="principles-heading" className="mx-auto w-full max-w-6xl px-4 py-12 md:px-8 md:py-16">
          <h2 id="principles-heading" className="text-2xl font-semibold tracking-tight sm:text-3xl">
            Built to be trusted
          </h2>
          <ul className="mt-6 grid gap-x-8 gap-y-6 sm:grid-cols-2">
            {PRINCIPLES.map(({ title, body, icon: Icon }) => (
              <li key={title} className="flex gap-4">
                <span className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-success-soft text-success">
                  <Icon className="size-5" aria-hidden />
                </span>
                <div>
                  <h3 className="font-semibold">{title}</h3>
                  <p className="mt-1 text-sm text-muted-foreground">{body}</p>
                </div>
              </li>
            ))}
          </ul>
        </section>

        <section className="mx-auto w-full max-w-6xl px-4 pb-16 md:px-8">
          <div className="flex flex-col items-start gap-4 rounded-3xl bg-gradient-to-br from-brand-from to-brand-to p-8 text-white sm:flex-row sm:items-center sm:justify-between md:p-10">
            <div>
              <h2 className="text-2xl font-semibold tracking-tight">Ready when you are</h2>
              <p className="mt-1 text-white/85">Create your free account, then just ask.</p>
            </div>
            <Button size="lg" variant="secondary" asChild className="border-transparent bg-white text-slate-900 hover:bg-white/90">
              <Link href="/register">Get started</Link>
            </Button>
          </div>
        </section>
      </main>

      <footer className="border-t border-border">
        <div className="mx-auto flex w-full max-w-6xl flex-col gap-2 px-4 py-6 text-sm text-muted-foreground sm:flex-row sm:items-center sm:justify-between md:px-8">
          <Logo className="text-foreground" />
          <p>Just Ask. We Handle the Rest.</p>
        </div>
      </footer>
    </div>
  );
}
