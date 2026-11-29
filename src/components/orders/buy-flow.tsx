"use client";

import { CheckCircle2, ShieldCheck } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useId, useMemo, useState } from "react";
import { FormAlert } from "@/components/forms/fields";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input, Label } from "@/components/ui/input";
import { EmptyState } from "@/components/ui/misc";
import { api, ApiClientError } from "@/lib/api/client";
import type { CatalogueProduct } from "@/lib/catalogue/types";
import { naira, SERVICE_LABELS } from "@/lib/dashboard/format";
import type { ServiceType } from "@/lib/dashboard/types";
import { formatNaira, toKobo } from "@/lib/money";
import type { MeterType, OrderDto } from "@/lib/orders/types";
import { DESTINATION_LABELS } from "@/lib/orders/services";
import { cn } from "@/lib/utils";
import { parseNairaInput } from "@/components/dashboard/fund-wallet";

interface Props {
  serviceType: ServiceType;
  products: CatalogueProduct[];
  walletBalanceKobo: string | null;
  emailVerified: boolean;
}

function providerOf(p: CatalogueProduct): { code: string; name: string } {
  return p.network ?? (p.biller ? { code: p.biller.code, name: p.biller.name } : { code: "?", name: "Provider" });
}

function newIdempotencyKey(): string {
  return typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`;
}

export function BuyFlow({ serviceType, products, walletBalanceKobo, emailVerified }: Props) {
  const router = useRouter();
  const ids = { dest: useId(), amount: useId() };
  const providers = useMemo(() => {
    const map = new Map<string, string>();
    for (const p of products) map.set(providerOf(p).code, providerOf(p).name);
    return [...map.entries()].map(([code, name]) => ({ code, name }));
  }, [products]);

  const [provider, setProvider] = useState(providers[0]?.code ?? "");
  const options = products.filter((p) => providerOf(p).code === provider);
  const [slug, setSlug] = useState(options[0]?.slug ?? "");
  const product = options.find((p) => p.slug === slug) ?? options[0];
  const [destination, setDestination] = useState("");
  const [amount, setAmount] = useState("");
  const [meterType, setMeterType] = useState<MeterType>("PREPAID");
  const [quote, setQuote] = useState<OrderDto | null>(null);
  const [idemKey, setIdemKey] = useState<string>("");
  const [error, setError] = useState<{ text: string; code?: string } | null>(null);
  const [busy, setBusy] = useState<"quote" | "pay" | null>(null);
  const [secondsLeft, setSecondsLeft] = useState(0);

  useEffect(() => {
    if (!quote?.quoteExpiresAt) return;
    const update = () => setSecondsLeft(Math.max(0, Math.round((new Date(quote.quoteExpiresAt!).getTime() - Date.now()) / 1000)));
    update();
    const t = setInterval(update, 1000);
    return () => clearInterval(t);
  }, [quote]);

  if (products.length === 0) {
    return (
      <EmptyState
        title={`No ${SERVICE_LABELS[serviceType].toLowerCase()} products available right now`}
        description="Products appear here as soon as they are on sale. Please check back soon."
      />
    );
  }

  const isRange = product?.pricing.type === "RANGE";
  const amountKobo = isRange ? parseNairaInput(amount) : null;
  const dest = DESTINATION_LABELS[serviceType];

  async function getQuote(e: React.FormEvent) {
    e.preventDefault();
    if (!product) return;
    setError(null);
    if (isRange && amountKobo === null) {
      setError({ text: "Enter an amount in whole naira." });
      return;
    }
    setBusy("quote");
    try {
      const q = await api<OrderDto>("/orders/quote", {
        method: "POST",
        body: {
          productSlug: product.slug,
          destination,
          ...(isRange ? { amountKobo: amountKobo!.toString() } : {}),
          ...(serviceType === "ELECTRICITY" ? { meterType } : {}),
        },
      });
      setQuote(q);
      setIdemKey(newIdempotencyKey()); // one key per quote: retries never buy twice
    } catch (err) {
      setError({ text: err instanceof ApiClientError ? err.message : "Something went wrong. Please try again." });
    } finally {
      setBusy(null);
    }
  }

  async function pay() {
    if (!quote) return;
    setError(null);
    setBusy("pay");
    try {
      const done = await api<OrderDto>(`/orders/${quote.id}/confirm`, { method: "POST", headers: { "idempotency-key": idemKey } });
      router.push(`/orders/${done.id}`);
      router.refresh();
    } catch (err) {
      const e = err instanceof ApiClientError ? err : null;
      setError({ text: e?.message ?? "Something went wrong. Your money is safe; please check your order history.", code: e?.code });
      if (e?.code === "QUOTE_EXPIRED" || e?.code === "PRICE_CHANGED" || e?.code === "PRODUCT_UNAVAILABLE") setQuote(null);
      setBusy(null);
    }
  }

  if (quote) {
    const price = toKobo(quote.amountKobo);
    const balance = walletBalanceKobo !== null ? toKobo(walletBalanceKobo) : null;
    const short = balance !== null && balance < price;
    return (
      <Card className="mx-auto w-full max-w-lg">
        <CardContent className="flex flex-col gap-5">
          <div>
            <p className="text-sm text-muted-foreground">You are buying</p>
            <h2 className="text-xl font-semibold">{quote.productName}</h2>
            {quote.provider ? <p className="text-sm text-muted-foreground">{quote.provider}</p> : null}
          </div>
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-sm">
            <dt className="text-muted-foreground">{dest.label}</dt>
            <dd className="text-right font-medium">{quote.destination}</dd>
            {quote.verifiedCustomerName ? (
              <>
                <dt className="text-muted-foreground">Account name</dt>
                <dd className="flex items-center justify-end gap-1 text-right font-medium">
                  <CheckCircle2 className="size-4 text-success" aria-hidden /> {quote.verifiedCustomerName}
                </dd>
              </>
            ) : null}
            {quote.meterType ? (
              <>
                <dt className="text-muted-foreground">Meter type</dt>
                <dd className="text-right font-medium">{quote.meterType === "PREPAID" ? "Prepaid" : "Postpaid"}</dd>
              </>
            ) : null}
            <dt className="text-muted-foreground">Price</dt>
            <dd className="tabular text-right text-lg font-semibold">{naira(quote.amountKobo)}</dd>
            {balance !== null ? (
              <>
                <dt className="text-muted-foreground">Wallet after</dt>
                <dd className={cn("tabular text-right", short && "text-destructive")}>{short ? "Not enough balance" : formatNaira(balance - price)}</dd>
              </>
            ) : null}
          </dl>

          {error ? (
            <FormAlert tone="error">
              {error.text}{" "}
              {error.code === "INSUFFICIENT_FUNDS" ? (
                <Link href="/wallet" className="font-medium underline">
                  Fund wallet
                </Link>
              ) : null}
            </FormAlert>
          ) : null}
          {!emailVerified ? (
            <FormAlert tone="info">
              Verify your email to make purchases.{" "}
              <Link href="/verify-email" className="font-medium underline">
                Verify now
              </Link>
            </FormAlert>
          ) : null}

          <div className="flex flex-col gap-2">
            <Button size="lg" onClick={pay} disabled={busy !== null || secondsLeft === 0 || !emailVerified || short}>
              {busy === "pay" ? "Processing payment…" : `Pay ${naira(quote.amountKobo)}`}
            </Button>
            <Button variant="ghost" onClick={() => setQuote(null)} disabled={busy !== null}>
              Change details
            </Button>
          </div>
          <p className="flex items-center justify-center gap-1.5 text-xs text-muted-foreground">
            <ShieldCheck className="size-3.5" aria-hidden />
            {secondsLeft > 0 ? `Price held for ${Math.floor(secondsLeft / 60)}:${String(secondsLeft % 60).padStart(2, "0")}` : "This price has expired. Change details to get a new one."}
          </p>
        </CardContent>
      </Card>
    );
  }

  return (
    <form onSubmit={getQuote} noValidate className="mx-auto flex w-full max-w-lg flex-col gap-6">
      <fieldset className="flex flex-col gap-2">
        <legend className="mb-2 text-sm font-medium">{serviceType === "DATA" || serviceType === "AIRTIME" ? "Network" : "Provider"}</legend>
        <div className="flex flex-wrap gap-2">
          {providers.map((p) => (
            <Button
              key={p.code}
              type="button"
              variant={p.code === provider ? "default" : "secondary"}
              size="sm"
              aria-pressed={p.code === provider}
              onClick={() => {
                setProvider(p.code);
                setSlug(products.find((x) => providerOf(x).code === p.code)?.slug ?? "");
              }}
            >
              {p.name}
            </Button>
          ))}
        </div>
      </fieldset>

      {options.length > 1 || (!isRange && options.length === 1) ? (
        <fieldset className="flex flex-col gap-2">
          <legend className="mb-2 text-sm font-medium">{serviceType === "CABLE_TV" ? "Package" : "Bundle"}</legend>
          <div className="grid gap-2 sm:grid-cols-2">
            {options.map((o) => (
              <button
                key={o.slug}
                type="button"
                aria-pressed={o.slug === product?.slug}
                onClick={() => setSlug(o.slug)}
                className={cn(
                  "flex flex-col items-start gap-1 rounded-xl border p-3 text-left transition-colors",
                  o.slug === product?.slug ? "border-primary bg-accent" : "border-border bg-card hover:bg-muted",
                )}
              >
                <span className="text-sm font-medium">{o.name}</span>
                <span className="flex items-center gap-2 text-sm">
                  {o.pricing.type === "FIXED" ? <span className="tabular font-semibold">{naira(o.pricing.priceKobo)}</span> : null}
                  {o.validityDays ? <Badge variant="muted">{o.validityDays} days</Badge> : o.validityLabel ? <Badge variant="muted">{o.validityLabel}</Badge> : null}
                </span>
              </button>
            ))}
          </div>
        </fieldset>
      ) : null}

      {serviceType === "ELECTRICITY" ? (
        <fieldset className="flex flex-col gap-2">
          <legend className="mb-2 text-sm font-medium">Meter type</legend>
          <div className="flex gap-2">
            {(["PREPAID", "POSTPAID"] as const).map((m) => (
              <Button key={m} type="button" size="sm" variant={meterType === m ? "default" : "secondary"} aria-pressed={meterType === m} onClick={() => setMeterType(m)}>
                {m === "PREPAID" ? "Prepaid" : "Postpaid"}
              </Button>
            ))}
          </div>
        </fieldset>
      ) : null}

      <div className="flex flex-col gap-1.5">
        <Label htmlFor={ids.dest}>{dest.label}</Label>
        <Input
          id={ids.dest}
          inputMode={dest.inputMode}
          autoComplete={dest.inputMode === "tel" ? "tel" : "off"}
          placeholder={dest.placeholder}
          value={destination}
          onChange={(e) => setDestination(e.target.value)}
          required
        />
      </div>

      {isRange && product?.pricing.type === "RANGE" ? (
        <div className="flex flex-col gap-1.5">
          <Label htmlFor={ids.amount}>Amount (₦)</Label>
          <Input id={ids.amount} inputMode="numeric" placeholder="e.g. 1000" value={amount} onChange={(e) => setAmount(e.target.value)} aria-describedby={`${ids.amount}-help`} />
          <p id={`${ids.amount}-help`} className="text-sm text-muted-foreground">
            Between {naira(product.pricing.minKobo)} and {naira(product.pricing.maxKobo)}.
          </p>
          <div className="mt-1 grid grid-cols-4 gap-2">
            {(serviceType === "AIRTIME" ? ["100", "200", "500", "1000"] : ["2000", "5000", "10000", "20000"]).map((v) => (
              <Button key={v} type="button" size="sm" variant="secondary" onClick={() => setAmount(v)}>
                ₦{Number(v).toLocaleString("en-NG")}
              </Button>
            ))}
          </div>
        </div>
      ) : null}

      {error ? <FormAlert tone="error">{error.text}</FormAlert> : null}

      <Button type="submit" size="lg" disabled={busy !== null || !product || destination.trim() === ""}>
        {busy === "quote" ? (serviceType === "CABLE_TV" || serviceType === "ELECTRICITY" ? "Verifying…" : "Getting price…") : "Continue"}
      </Button>
      <p className="text-center text-xs text-muted-foreground">You&apos;ll see the final price and confirm before any money moves.</p>
    </form>
  );
}
