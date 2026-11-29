"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useState } from "react";
import { useForm } from "react-hook-form";
import { z } from "zod";
import { Button, Field, FormAlert } from "@/components/forms/fields";
import { signInWithEmail, signInWithGoogle } from "@/lib/auth/actions";
import { firebaseErrorMessage } from "@/lib/auth/firebase-errors";
import { safeNextPath } from "@/lib/auth/redirect";
import { emailSchema } from "@/lib/validation/account";
import { GoogleButton } from "./google-button";

const schema = z.object({
  email: emailSchema,
  password: z.string().min(1, "Enter your password"),
});
type Values = z.infer<typeof schema>;

const REASONS: Record<string, string> = {
  expired: "Your session has ended. Please sign in again.",
  suspended: "This account is not active. Please contact support.",
};

export function LoginForm() {
  const router = useRouter();
  const params = useSearchParams();
  const next = safeNextPath(params.get("next"));
  const reason = params.get("reason");
  const [error, setError] = useState<string | null>(null);
  const [googleLoading, setGoogleLoading] = useState(false);

  const {
    register,
    handleSubmit,
    formState: { errors, isSubmitting },
  } = useForm<Values>({ resolver: zodResolver(schema) });

  async function onSubmit(values: Values) {
    setError(null);
    try {
      await signInWithEmail(values.email, values.password);
      router.replace(next);
      router.refresh();
    } catch (err) {
      setError(firebaseErrorMessage(err));
    }
  }

  async function onGoogle() {
    setError(null);
    setGoogleLoading(true);
    try {
      await signInWithGoogle();
      router.replace(next);
      router.refresh();
    } catch (err) {
      setError(firebaseErrorMessage(err));
    } finally {
      setGoogleLoading(false);
    }
  }

  return (
    <div className="flex flex-col gap-5">
      <div>
        <h1 className="text-2xl font-semibold">Welcome back</h1>
        <p className="mt-1 text-sm text-muted-foreground">Sign in to your FluxPay account.</p>
      </div>

      {reason && REASONS[reason] ? <FormAlert tone="info">{REASONS[reason]}</FormAlert> : null}
      {error ? <FormAlert tone="error">{error}</FormAlert> : null}

      <form onSubmit={handleSubmit(onSubmit)} noValidate className="flex flex-col gap-4">
        <Field label="Email" type="email" autoComplete="email" error={errors.email?.message} {...register("email")} />
        <Field
          label="Password"
          type="password"
          autoComplete="current-password"
          error={errors.password?.message}
          {...register("password")}
        />
        <div className="-mt-1 text-right text-sm">
          <Link href="/forgot-password" className="text-primary hover:underline">
            Forgot password?
          </Link>
        </div>
        <Button type="submit" loading={isSubmitting} className="w-full">
          Sign in
        </Button>
      </form>

      <div className="flex items-center gap-3 text-xs text-muted-foreground">
        <span className="h-px flex-1 bg-border" /> or <span className="h-px flex-1 bg-border" />
      </div>
      <GoogleButton onClick={onGoogle} loading={googleLoading} />

      <p className="text-center text-sm text-muted-foreground">
        New to FluxPay?{" "}
        <Link href="/register" className="font-medium text-primary hover:underline">
          Create an account
        </Link>
      </p>
    </div>
  );
}

