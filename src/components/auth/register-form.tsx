"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useState } from "react";
import { useForm } from "react-hook-form";
import { z } from "zod";
import { Button, Field, FormAlert } from "@/components/forms/fields";
import { registerWithEmail, signInWithGoogle } from "@/lib/auth/actions";
import { firebaseErrorMessage } from "@/lib/auth/firebase-errors";
import { displayNameSchema, emailSchema, passwordSchema, referralCodeSchema } from "@/lib/validation/account";
import { GoogleButton } from "./google-button";

const schema = z
  .object({
    displayName: displayNameSchema,
    email: emailSchema,
    password: passwordSchema,
    confirmPassword: z.string(),
    referralCode: z.union([z.literal(""), referralCodeSchema]).optional(),
  })
  .refine((v) => v.password === v.confirmPassword, {
    path: ["confirmPassword"],
    message: "Passwords do not match",
  });
type Values = z.input<typeof schema>;

export function RegisterForm() {
  const router = useRouter();
  const params = useSearchParams();
  const [error, setError] = useState<string | null>(null);
  const [googleLoading, setGoogleLoading] = useState(false);

  const {
    register,
    handleSubmit,
    getValues,
    formState: { errors, isSubmitting },
  } = useForm<Values>({
    resolver: zodResolver(schema),
    defaultValues: { referralCode: params.get("ref")?.toUpperCase() ?? "" },
  });

  async function onSubmit(values: Values) {
    setError(null);
    try {
      await registerWithEmail({
        displayName: values.displayName,
        email: values.email,
        password: values.password,
        referralCode: values.referralCode ? values.referralCode.toUpperCase() : undefined,
      });
      router.replace("/verify-email");
    } catch (err) {
      setError(firebaseErrorMessage(err));
    }
  }

  async function onGoogle() {
    setError(null);
    setGoogleLoading(true);
    try {
      const code = getValues("referralCode");
      await signInWithGoogle(code ? code.toUpperCase() : undefined);
      router.replace("/overview");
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
        <h1 className="text-2xl font-semibold">Create your account</h1>
        <p className="mt-1 text-sm text-muted-foreground">Data, airtime, TV and electricity, all in one place.</p>
      </div>

      {error ? <FormAlert tone="error">{error}</FormAlert> : null}

      <form onSubmit={handleSubmit(onSubmit)} noValidate className="flex flex-col gap-4">
        <Field label="Full name" autoComplete="name" error={errors.displayName?.message} {...register("displayName")} />
        <Field label="Email" type="email" autoComplete="email" error={errors.email?.message} {...register("email")} />
        <Field
          label="Password"
          type="password"
          autoComplete="new-password"
          hint="At least 8 characters, with a letter and a number."
          error={errors.password?.message}
          {...register("password")}
        />
        <Field
          label="Confirm password"
          type="password"
          autoComplete="new-password"
          error={errors.confirmPassword?.message}
          {...register("confirmPassword")}
        />
        <Field
          label="Referral code (optional)"
          autoComplete="off"
          autoCapitalize="characters"
          error={errors.referralCode?.message}
          {...register("referralCode")}
        />
        <Button type="submit" loading={isSubmitting} className="w-full">
          Create account
        </Button>
      </form>

      <div className="flex items-center gap-3 text-xs text-muted-foreground">
        <span className="h-px flex-1 bg-border" /> or <span className="h-px flex-1 bg-border" />
      </div>
      <GoogleButton onClick={onGoogle} loading={googleLoading} />

      <p className="text-center text-sm text-muted-foreground">
        Already have an account?{" "}
        <Link href="/login" className="font-medium text-primary hover:underline">
          Sign in
        </Link>
      </p>
    </div>
  );
}
