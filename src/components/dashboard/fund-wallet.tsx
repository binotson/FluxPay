"use client";

import { Lock, Plus } from "lucide-react";
import { useId, useState } from "react";
import { FormAlert } from "@/components/forms/fields";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Input, Label } from "@/components/ui/input";
import { api, ApiClientError } from "@/lib/api/client";
import { formatNaira, nairaToKobo } from "@/lib/money";
import { FUNDING_LIMITS, type FundingAvailability, type FundingStart } from "@/lib/payments/types";

export type { FundingAvailability };

const UNAVAILABLE_NOTE: Record<Exclude<FundingAvailability, "available">, string> = {
  not_configured: "Wallet funding with card and bank transfer is coming soon.",
  email_unverified: "Verify your email address to fund your wallet.",
  wallet_inactive: "Your wallet is not active, so it cannot be funded right now.",
};

const QUICK_AMOUNTS = ["1000", "2000", "5000", "10000"];

/** Parse a naira amount typed by the user ("2,500" → 250000 kobo). Whole naira only. */
export function parseNairaInput(value: string): bigint | null {
  const cleaned = value.replace(/[₦,\s]/g, "");
  if (!/^\d{1,9}$/.test(cleaned)) return null;
  try {
    return nairaToKobo(cleaned);
  } catch {
    return null;
  }
}

export function validateFundingAmount(kobo: bigint | null): string | null {
  if (kobo === null) return "Enter an amount in whole naira, for example 2000.";
  if (kobo < FUNDING_LIMITS.minKobo) return `The minimum is ${formatNaira(FUNDING_LIMITS.minKobo, { alwaysShowKobo: false })}.`;
  if (kobo > FUNDING_LIMITS.maxKobo) return `The maximum is ${formatNaira(FUNDING_LIMITS.maxKobo, { alwaysShowKobo: false })} per payment.`;
  return null;
}

export function FundWalletButton({ availability }: { availability: FundingAvailability }) {
  const noteId = useId();
  const inputId = useId();
  const [open, setOpen] = useState(false);
  const [amount, setAmount] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  if (availability !== "available") {
    return (
      <div className="flex flex-col gap-2">
        <Button disabled aria-describedby={noteId}>
          <Plus aria-hidden /> Fund wallet
        </Button>
        <p id={noteId} className="text-xs text-muted-foreground">
          {UNAVAILABLE_NOTE[availability]}
        </p>
      </div>
    );
  }

  const kobo = parseNairaInput(amount);
  const amountError = amount === "" ? null : validateFundingAmount(kobo);

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    const problem = validateFundingAmount(kobo);
    if (problem) {
      setError(problem);
      return;
    }
    setError(null);
    setSubmitting(true);
    try {
      const start = await api<FundingStart>("/payments/funding", {
        method: "POST",
        body: { amountKobo: kobo!.toString() },
      });
      // Leave for the gateway's secure checkout page.
      window.location.assign(start.authorizationUrl);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : "Something went wrong. Please try again.");
      setSubmitting(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={(o) => !submitting && setOpen(o)}>
      <DialogTrigger asChild>
        <Button>
          <Plus aria-hidden /> Fund wallet
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogTitle>Fund your wallet</DialogTitle>
        <DialogDescription>Pay securely with card, bank transfer or USSD through Paystack.</DialogDescription>

        <form onSubmit={onSubmit} noValidate className="mt-5 flex flex-col gap-4">
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={inputId}>Amount (₦)</Label>
            <Input
              id={inputId}
              inputMode="numeric"
              autoComplete="off"
              placeholder="e.g. 2000"
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              aria-invalid={amountError ? true : undefined}
              aria-describedby={`${inputId}-help`}
              autoFocus
            />
            <p id={`${inputId}-help`} className={amountError ? "text-sm text-destructive" : "text-sm text-muted-foreground"}>
              {amountError ?? "Between ₦100 and ₦500,000."}
            </p>
          </div>

          <div className="grid grid-cols-4 gap-2" role="group" aria-label="Quick amounts">
            {QUICK_AMOUNTS.map((n) => (
              <Button key={n} type="button" variant="secondary" size="sm" onClick={() => setAmount(n)}>
                ₦{Number(n).toLocaleString("en-NG")}
              </Button>
            ))}
          </div>

          {error ? <FormAlert tone="error">{error}</FormAlert> : null}

          <Button type="submit" size="lg" disabled={submitting}>
            {submitting ? "Opening secure checkout…" : kobo && !amountError ? `Pay ${formatNaira(kobo)}` : "Continue"}
          </Button>
          <p className="flex items-center justify-center gap-1.5 text-xs text-muted-foreground">
            <Lock className="size-3" aria-hidden /> Your card details go to Paystack, never to FluxPay.
          </p>
        </form>
      </DialogContent>
    </Dialog>
  );
}
