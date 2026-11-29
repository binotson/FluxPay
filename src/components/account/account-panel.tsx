"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { useForm } from "react-hook-form";
import { z } from "zod";
import { PageHeader } from "@/components/app-shell/page-header";
import { Button, Field, FormAlert } from "@/components/forms/fields";
import { useTheme } from "@/components/theme/theme-provider";
import { THEME_LABELS } from "@/components/theme/theme-toggle";
import { Badge } from "@/components/ui/badge";
import { Select } from "@/components/ui/input";
import { api } from "@/lib/api/client";
import { signOut } from "@/lib/auth/actions";
import { firebaseErrorMessage } from "@/lib/auth/firebase-errors";
import type { Profile } from "@/lib/auth/types";
import { displayNameSchema } from "@/lib/validation/account";

const profileSchema = z.object({
  displayName: displayNameSchema,
  language: z.enum(["en", "ha"]),
  theme: z.enum(["system", "light", "dark"]),
  voiceEnabled: z.boolean(),
  speakResponses: z.boolean(),
});
type ProfileValues = z.infer<typeof profileSchema>;

type Message = { tone: "error" | "success" | "info"; text: string } | null;

export function AccountPanel({ initialProfile }: { initialProfile: Profile }) {
  const router = useRouter();
  const { setTheme } = useTheme();
  const [profile, setProfile] = useState(initialProfile);
  const [message, setMessage] = useState<Message>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);

  const {
    register,
    handleSubmit,
    formState: { errors, isSubmitting, isDirty },
    reset,
  } = useForm<ProfileValues>({
    resolver: zodResolver(profileSchema),
    defaultValues: {
      displayName: profile.displayName ?? "",
      language: profile.preferences.language,
      theme: profile.preferences.theme,
      voiceEnabled: profile.preferences.voiceEnabled,
      speakResponses: profile.preferences.speakResponses,
    },
  });

  async function onSave(values: ProfileValues) {
    setMessage(null);
    try {
      const updated = await api<Profile>("/me", {
        method: "PATCH",
        body: {
          displayName: values.displayName,
          preferences: {
            language: values.language,
            theme: values.theme,
            voiceEnabled: values.voiceEnabled,
            speakResponses: values.speakResponses,
          },
        },
      });
      setProfile(updated);
      setTheme(updated.preferences.theme);
      reset(values);
      setMessage({ tone: "success", text: "Your changes have been saved." });
    } catch (err) {
      setMessage({ tone: "error", text: firebaseErrorMessage(err) });
    }
  }

  async function run(label: string, fn: () => Promise<void>) {
    setBusy(label);
    setMessage(null);
    try {
      await fn();
    } catch (err) {
      setMessage({ tone: "error", text: firebaseErrorMessage(err) });
    } finally {
      setBusy(null);
    }
  }

  const onSignOut = (allDevices: boolean) =>
    run(allDevices ? "signout-all" : "signout", async () => {
      await signOut({ allDevices });
      router.replace("/login");
      router.refresh();
    });

  const onRequestDeletion = () =>
    run("delete", async () => {
      const updated = await api<Profile>("/me/deletion-request", { method: "POST", body: { confirm: true } });
      setProfile(updated);
      setConfirmDelete(false);
      setMessage({ tone: "info", text: "Your deletion request has been received. Our team will contact you." });
    });

  const onCancelDeletion = () =>
    run("cancel-delete", async () => {
      const updated = await api<Profile>("/me/deletion-request", { method: "DELETE" });
      setProfile(updated);
      setMessage({ tone: "success", text: "Your deletion request has been withdrawn." });
    });

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Account"
        description={profile.email}
        actions={<Badge variant="outline">{profile.role.replace("_", " ").toLowerCase()}</Badge>}
      />

      {message ? <FormAlert tone={message.tone}>{message.text}</FormAlert> : null}

      {!profile.emailVerified ? (
        <FormAlert tone="info">
          Your email is not verified yet. You need to verify it before funding your wallet.{" "}
          <Link href="/verify-email" className="font-medium text-primary underline">
            Verify now
          </Link>
        </FormAlert>
      ) : null}

      {profile.status === "DELETION_REQUESTED" ? (
        <FormAlert tone="info">
          You asked for this account to be deleted. Until our team processes it, you can withdraw the request.
        </FormAlert>
      ) : null}

      <section className="rounded-2xl border border-border bg-card p-5 sm:p-6">
        <h2 className="mb-4 text-lg font-semibold">Profile and preferences</h2>
        <form onSubmit={handleSubmit(onSave)} noValidate className="grid gap-4 sm:grid-cols-2">
          <div className="sm:col-span-2">
            <Field label="Full name" autoComplete="name" error={errors.displayName?.message} {...register("displayName")} />
          </div>
          <label className="flex flex-col gap-1.5 text-sm font-medium">
            Language
            <Select {...register("language")}>
              <option value="en">English</option>
              <option value="ha">Hausa</option>
            </Select>
          </label>
          <label className="flex flex-col gap-1.5 text-sm font-medium">
            Theme
            <Select {...register("theme")}>
              <option value="system">{THEME_LABELS.system}</option>
              <option value="light">{THEME_LABELS.light}</option>
              <option value="dark">{THEME_LABELS.dark}</option>
            </Select>
          </label>
          <label className="flex items-center gap-3 text-sm">
            <input type="checkbox" {...register("voiceEnabled")} className="h-4 w-4 accent-primary" />
            Enable voice commands
          </label>
          <label className="flex items-center gap-3 text-sm">
            <input type="checkbox" {...register("speakResponses")} className="h-4 w-4 accent-primary" />
            Read assistant replies aloud
          </label>
          <div className="sm:col-span-2">
            <Button type="submit" loading={isSubmitting} disabled={!isDirty}>
              Save changes
            </Button>
          </div>
        </form>
      </section>

      <section className="rounded-2xl border border-border bg-card p-5 sm:p-6">
        <h2 className="mb-1 text-lg font-semibold">Referral code</h2>
        <p className="mb-3 text-sm text-muted-foreground">Share this code with friends when they sign up.</p>
        <code className="inline-block rounded-lg bg-background px-3 py-2 font-mono text-base tracking-wider">
          {profile.referralCode}
        </code>
      </section>

      <section className="rounded-2xl border border-border bg-card p-5 sm:p-6">
        <h2 className="mb-4 text-lg font-semibold">Security</h2>
        <div className="flex flex-wrap gap-3">
          <Button variant="secondary" onClick={() => onSignOut(false)} loading={busy === "signout"}>
            Sign out
          </Button>
          <Button variant="secondary" onClick={() => onSignOut(true)} loading={busy === "signout-all"}>
            Sign out of all devices
          </Button>
          <Link href="/forgot-password" className="inline-flex h-11 items-center px-2 text-sm text-primary hover:underline">
            Change password
          </Link>
        </div>
      </section>

      <section className="rounded-2xl border border-destructive/30 bg-card p-5 sm:p-6">
        <h2 className="mb-1 text-lg font-semibold">Delete account</h2>
        <p className="mb-4 text-sm text-muted-foreground">
          We will close your account and remove your personal details. Records of payments and purchases are kept
          for as long as the law requires. Any wallet balance must be settled first.
        </p>
        {profile.status === "DELETION_REQUESTED" ? (
          <Button variant="secondary" onClick={onCancelDeletion} loading={busy === "cancel-delete"}>
            Withdraw deletion request
          </Button>
        ) : confirmDelete ? (
          <div className="flex flex-wrap gap-3">
            <Button variant="danger" onClick={onRequestDeletion} loading={busy === "delete"}>
              Yes, request deletion
            </Button>
            <Button variant="ghost" onClick={() => setConfirmDelete(false)}>
              Keep my account
            </Button>
          </div>
        ) : (
          <Button variant="secondary" onClick={() => setConfirmDelete(true)}>
            Request account deletion
          </Button>
        )}
      </section>
    </div>
  );
}
