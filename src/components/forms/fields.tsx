import { AlertCircle, CheckCircle2, Info, Loader2 } from "lucide-react";
import type { InputHTMLAttributes, ReactNode } from "react";
import { forwardRef } from "react";
import { Button as UiButton, type ButtonProps as UiButtonProps } from "@/components/ui/button";
import { Input, Label } from "@/components/ui/input";
import { cn } from "@/lib/utils";

/**
 * Form building blocks used by the auth and account screens, built on the
 * design-system primitives in src/components/ui.
 */

interface FieldProps extends InputHTMLAttributes<HTMLInputElement> {
  label: string;
  error?: string;
  hint?: string;
}

export const Field = forwardRef<HTMLInputElement, FieldProps>(function Field(
  { label, error, hint, id, ...props },
  ref,
) {
  const inputId = id ?? props.name;
  const describedBy = error ? `${inputId}-error` : hint ? `${inputId}-hint` : undefined;
  return (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={inputId}>{label}</Label>
      <Input
        ref={ref}
        id={inputId}
        aria-invalid={error ? true : undefined}
        aria-describedby={describedBy}
        {...props}
      />
      {error ? (
        <p id={`${inputId}-error`} className="text-sm text-destructive">
          {error}
        </p>
      ) : hint ? (
        <p id={`${inputId}-hint`} className="text-sm text-muted-foreground">
          {hint}
        </p>
      ) : null}
    </div>
  );
});

const VARIANT_MAP = {
  primary: "default",
  secondary: "secondary",
  danger: "destructive",
  ghost: "ghost",
} as const satisfies Record<string, UiButtonProps["variant"]>;

interface ButtonProps extends Omit<UiButtonProps, "variant" | "asChild"> {
  variant?: keyof typeof VARIANT_MAP;
  loading?: boolean;
}

export function Button({ variant = "primary", loading, disabled, children, ...props }: ButtonProps) {
  return (
    <UiButton
      variant={VARIANT_MAP[variant]}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      {...props}
    >
      {loading ? (
        <>
          <Loader2 className="animate-spin" aria-hidden />
          Please wait…
        </>
      ) : (
        children
      )}
    </UiButton>
  );
}

const ALERT_TONES = {
  error: { className: "border-destructive/40 bg-destructive/5 text-destructive", Icon: AlertCircle },
  success: { className: "border-success/40 bg-success-soft text-success", Icon: CheckCircle2 },
  info: { className: "border-border bg-info-soft text-foreground", Icon: Info },
} as const;

export function FormAlert({ tone, children }: { tone: keyof typeof ALERT_TONES; children: ReactNode }) {
  const { className, Icon } = ALERT_TONES[tone];
  return (
    <div
      role={tone === "error" ? "alert" : "status"}
      className={cn("flex items-start gap-2 rounded-lg border px-3 py-2.5 text-sm", className)}
    >
      <Icon className="mt-0.5 size-4 shrink-0" aria-hidden />
      <div>{children}</div>
    </div>
  );
}
