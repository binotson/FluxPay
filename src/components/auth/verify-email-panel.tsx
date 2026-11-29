"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Button, FormAlert } from "@/components/forms/fields";
import { refreshVerificationStatus, resendVerificationEmail } from "@/lib/auth/actions";
import { firebaseErrorMessage } from "@/lib/auth/firebase-errors";

export function VerifyEmailPanel() {
  const router = useRouter();
  const [message, setMessage] = useState<{ tone: "error" | "success" | "info"; text: string } | null>(null);
  const [checking, setChecking] = useState(false);
  const [resending, setResending] = useState(false);

  async function onCheck() {
    setChecking(true);
    setMessage(null);
    try {
      const profile = await refreshVerificationStatus();
      if (profile.emailVerified) {
        router.replace("/overview");
        router.refresh();
      } else {
        setMessage({ tone: "info", text: "We have not seen your confirmation yet. Open the link in the email first." });
      }
    } catch (err) {
      const code = (err as { code?: string }).code;
      if (code === "UNAUTHENTICATED") router.replace("/login?next=/verify-email");
      else setMessage({ tone: "error", text: firebaseErrorMessage(err) });
    } finally {
      setChecking(false);
    }
  }

  async function onResend() {
    setResending(true);
    setMessage(null);
    try {
      const sent = await resendVerificationEmail();
      setMessage(
        sent
          ? { tone: "success", text: "A new verification email is on its way." }
          : { tone: "info", text: "Please sign in again, then request a new email." },
      );
    } catch (err) {
      setMessage({ tone: "error", text: firebaseErrorMessage(err) });
    } finally {
      setResending(false);
    }
  }

  return (
    <div className="flex flex-col gap-5">
      <div>
        <h1 className="text-2xl font-semibold">Verify your email</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          We sent a verification link to your email address. You need a verified email before you can fund your
          wallet or make purchases.
        </p>
      </div>
      {message ? <FormAlert tone={message.tone}>{message.text}</FormAlert> : null}
      <Button onClick={onCheck} loading={checking} className="w-full">
        I have verified my email
      </Button>
      <Button variant="secondary" onClick={onResend} loading={resending} className="w-full">
        Resend verification email
      </Button>
      <p className="text-center text-sm">
        <Link href="/overview" className="text-primary hover:underline">
          Continue to FluxPay
        </Link>
      </p>
    </div>
  );
}
