"use client";

import { CheckCircle2, Loader2, Mic, SendHorizontal, ShieldCheck, Sparkles, Square, Volume2, VolumeX, XCircle } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { FormAlert } from "@/components/forms/fields";
import { OrderStatusBadge } from "@/components/dashboard/dashboard-view";
import { Button } from "@/components/ui/button";
import { api, ApiClientError } from "@/lib/api/client";
import { naira, SERVICE_LABELS } from "@/lib/dashboard/format";
import type { ServiceType } from "@/lib/dashboard/types";
import type { OrderDto } from "@/lib/orders/types";
import { cn } from "@/lib/utils";
import { useVoiceRecorder } from "./use-voice-recorder";

export interface ChatCard {
  confirmationId: string;
  token: string;
  orderId: string;
  reference: string;
  serviceType: string;
  productName: string;
  provider: string | null;
  destination: string;
  verifiedCustomerName: string | null;
  amountKobo: string;
  expiresAt: string;
}

interface ChatMessage {
  id: string;
  role: "user" | "assistant";
  text: string;
  cards?: ChatCard[];
}

interface Reply {
  conversationId: string;
  message: { id: string; text: string };
  cards: ChatCard[];
}

const SUGGESTIONS = ["What data plans do you have for MTN?", "Buy ₦500 airtime for 08031234567", "What's my wallet balance?", "Saya min katin waya na ₦200"];

/** Seconds until `until`, updated every second (kept in state, not read during render). */
function useSecondsLeft(until: string): number {
  const [left, setLeft] = useState(() => Math.max(0, Math.round((new Date(until).getTime() - Date.now()) / 1000)));
  useEffect(() => {
    const t = setInterval(() => setLeft(Math.max(0, Math.round((new Date(until).getTime() - Date.now()) / 1000))), 1000);
    return () => clearInterval(t);
  }, [until]);
  return left;
}

function formatLeft(left: number): string {
  return left > 0 ? `${Math.floor(left / 60)}:${String(left % 60).padStart(2, "0")}` : "expired";
}

function ConfirmCard({ card, emailVerified }: { card: ChatCard; emailVerified: boolean }) {
  const router = useRouter();
  const [state, setState] = useState<"idle" | "paying" | "cancelled" | { order: OrderDto } | { error: string; code?: string }>("idle");
  const secondsLeft = useSecondsLeft(card.expiresAt);
  const expired = secondsLeft === 0;

  async function pay() {
    setState("paying");
    try {
      const order = await api<OrderDto>(`/assistant/confirmations/${card.confirmationId}/approve`, { method: "POST", body: { token: card.token } });
      setState({ order });
      router.refresh();
    } catch (err) {
      const e = err instanceof ApiClientError ? err : null;
      setState({ error: e?.message ?? "Something went wrong. Your money is safe; check your orders.", code: e?.code });
    }
  }

  async function cancel() {
    try {
      await api(`/assistant/confirmations/${card.confirmationId}/decline`, { method: "POST", body: { token: card.token } });
    } finally {
      setState("cancelled");
    }
  }

  const done = typeof state === "object" && "order" in state ? state.order : null;
  const error = typeof state === "object" && "error" in state ? state : null;

  return (
    <div className="mt-2 w-full max-w-sm rounded-2xl border border-border bg-card p-4 text-sm shadow-xs" data-testid="confirmation-card">
      <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">{SERVICE_LABELS[card.serviceType as ServiceType] ?? card.serviceType}</p>
      <p className="mt-0.5 font-semibold">{card.productName}</p>
      <dl className="mt-3 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
        {card.provider ? (
          <>
            <dt className="text-muted-foreground">Provider</dt>
            <dd className="text-right">{card.provider}</dd>
          </>
        ) : null}
        <dt className="text-muted-foreground">For</dt>
        <dd className="text-right font-medium">{card.destination}</dd>
        {card.verifiedCustomerName ? (
          <>
            <dt className="text-muted-foreground">Name</dt>
            <dd className="flex items-center justify-end gap-1 text-right">
              <CheckCircle2 className="size-3.5 text-success" aria-hidden /> {card.verifiedCustomerName}
            </dd>
          </>
        ) : null}
        <dt className="text-muted-foreground">Price</dt>
        <dd className="tabular text-right text-base font-semibold">{naira(card.amountKobo)}</dd>
      </dl>

      {done ? (
        <div className="mt-3 flex items-center justify-between gap-2">
          <OrderStatusBadge status={done.status} />
          <Link href={`/orders/${done.id}`} className="font-medium text-primary underline">
            View order
          </Link>
        </div>
      ) : state === "cancelled" ? (
        <p className="mt-3 flex items-center gap-1.5 text-muted-foreground">
          <XCircle className="size-4" aria-hidden /> Cancelled. Nothing was charged.
        </p>
      ) : (
        <>
          {error ? (
            <div className="mt-3">
              <FormAlert tone="error">
                {error.error}{" "}
                {error.code === "INSUFFICIENT_FUNDS" ? (
                  <Link href="/wallet" className="font-medium underline">
                    Fund wallet
                  </Link>
                ) : null}
              </FormAlert>
            </div>
          ) : null}
          {!emailVerified ? (
            <p className="mt-3 text-xs text-muted-foreground">
              <Link href="/verify-email" className="text-primary underline">
                Verify your email
              </Link>{" "}
              to pay.
            </p>
          ) : null}
          <div className="mt-3 flex gap-2">
            <Button className="flex-1" onClick={pay} disabled={state === "paying" || expired || !emailVerified}>
              {state === "paying" ? (
                <>
                  <Loader2 className="animate-spin" aria-hidden /> Paying…
                </>
              ) : (
                `Pay ${naira(card.amountKobo)}`
              )}
            </Button>
            <Button variant="secondary" onClick={cancel} disabled={state === "paying"}>
              Cancel
            </Button>
          </div>
          <p className="mt-2 flex items-center gap-1 text-xs text-muted-foreground">
            <ShieldCheck className="size-3.5" aria-hidden /> Price held for {formatLeft(secondsLeft)}. Only you can approve this payment.
          </p>
        </>
      )}
    </div>
  );
}

const noopSubscribe = () => () => {};
const canSpeak = () => typeof window !== "undefined" && "speechSynthesis" in window && typeof SpeechSynthesisUtterance !== "undefined";

/** Read a reply aloud with the device's own voice (nothing is sent anywhere). */
function ReadAloud({ text, id, speakingId, onSpeak }: { text: string; id: string; speakingId: string | null; onSpeak: (id: string | null) => void }) {
  const supported = useSyncExternalStore(noopSubscribe, canSpeak, () => false);
  if (!supported) return null;
  const speaking = speakingId === id;
  return (
    <button
      type="button"
      onClick={() => {
        window.speechSynthesis.cancel();
        if (speaking) return onSpeak(null);
        const u = new SpeechSynthesisUtterance(text);
        u.onend = () => onSpeak(null);
        u.onerror = () => onSpeak(null);
        onSpeak(id);
        window.speechSynthesis.speak(u);
      }}
      aria-label={speaking ? "Stop reading aloud" : "Read aloud"}
      className="mt-1 inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-xs text-muted-foreground hover:bg-muted hover:text-foreground"
    >
      {speaking ? <VolumeX className="size-3.5" aria-hidden /> : <Volume2 className="size-3.5" aria-hidden />}
      {speaking ? "Stop" : "Listen"}
    </button>
  );
}

export function AssistantChat({
  initialConversationId,
  initialMessages,
  emailVerified,
  voiceEnabled = false,
}: {
  initialConversationId: string | null;
  initialMessages: ChatMessage[];
  emailVerified: boolean;
  /** Server-side transcription is configured. */
  voiceEnabled?: boolean;
}) {
  const [messages, setMessages] = useState<ChatMessage[]>(initialMessages);
  const [conversationId, setConversationId] = useState(initialConversationId);
  const [input, setInput] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** The raw transcript while the message box holds a voice message under review. */
  const [voiceTranscript, setVoiceTranscript] = useState<string | null>(null);
  const [transcribing, setTranscribing] = useState(false);
  const [speakingId, setSpeakingId] = useState<string | null>(null);
  const endRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  const onRecorded = useCallback(async ({ wav, silent }: { wav: Uint8Array; silent: boolean }) => {
    if (silent) {
      setError("I didn't hear anything. Tap the microphone and speak, or type your message.");
      return;
    }
    setTranscribing(true);
    try {
      const { text } = await api<{ text: string }>("/assistant/transcribe", { method: "POST", binary: { bytes: wav, contentType: "audio/wav" } });
      if (!text) {
        setError("I couldn't make out any words. Please try again or type your message.");
        return;
      }
      setInput(text);
      setVoiceTranscript(text);
      inputRef.current?.focus();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : "Couldn't reach FluxPay. Please try again.");
    } finally {
      setTranscribing(false);
    }
  }, []);
  const onRecordError = useCallback((message: string) => setError(message), []);
  const voice = useVoiceRecorder(onRecorded, onRecordError);
  const showMic = voiceEnabled && voice.supported;

  useEffect(() => {
    endRef.current?.scrollIntoView?.({ behavior: "smooth", block: "end" });
  }, [messages, sending]);

  // Grow the message box with its text (up to max-h-40) so a transcript can be checked in full.
  useEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight}px`;
  }, [input]);

  async function send(text: string) {
    const message = text.trim();
    if (!message || sending) return;
    setError(null);
    setSending(true);
    setInput("");
    const transcript = voiceTranscript;
    setVoiceTranscript(null);
    setMessages((m) => [...m, { id: `local-${Date.now()}`, role: "user", text: message }]);
    try {
      const reply = await api<Reply>("/assistant/messages", {
        method: "POST",
        body: { message, ...(conversationId ? { conversationId } : {}), ...(transcript ? { voiceTranscript: transcript } : {}) },
      });
      setMessages((m) => [...m, { id: reply.message.id, role: "assistant", text: reply.message.text, cards: reply.cards }]);
      if (!conversationId) {
        setConversationId(reply.conversationId);
        // Native history API: updates the URL without a server round trip. A router
        // navigation would re-render the page and remount this chat (new key),
        // dropping a message the user sent while it was in flight.
        window.history.replaceState(null, "", `/assistant?c=${reply.conversationId}`);
      }
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : "Couldn't reach the assistant. Please try again.");
      setInput(message);
      setVoiceTranscript(transcript);
    } finally {
      setSending(false);
    }
  }

  return (
    <div className="mx-auto flex w-full max-w-2xl flex-1 flex-col">
      <div className="flex-1 space-y-4 pb-4" aria-live="polite">
        {messages.length === 0 ? (
          <div className="flex flex-col items-center gap-4 py-10 text-center">
            <span className="flex size-12 items-center justify-center rounded-2xl bg-gradient-to-br from-brand-from to-brand-to text-white">
              <Sparkles className="size-6" aria-hidden />
            </span>
            <div>
              <h2 className="text-lg font-semibold">Just ask</h2>
              <p className="text-sm text-muted-foreground">
                {showMic ? "Type or tap the microphone, " : ""}in English or Hausa. You&apos;ll always confirm before any money moves.
              </p>
            </div>
            <div className="flex flex-wrap justify-center gap-2">
              {SUGGESTIONS.map((s) => (
                <Button key={s} variant="secondary" size="sm" onClick={() => void send(s)}>
                  {s}
                </Button>
              ))}
            </div>
          </div>
        ) : (
          messages.map((m) => (
            <div key={m.id} className={cn("flex flex-col", m.role === "user" ? "items-end" : "items-start")}>
              <div
                className={cn(
                  "max-w-[85%] whitespace-pre-wrap rounded-2xl px-4 py-2.5 text-sm",
                  m.role === "user" ? "rounded-br-md bg-primary text-primary-foreground" : "rounded-bl-md border border-border bg-card",
                )}
              >
                {m.text}
              </div>
              {m.role === "assistant" ? <ReadAloud text={m.text} id={m.id} speakingId={speakingId} onSpeak={setSpeakingId} /> : null}
              {m.cards?.map((c) => <ConfirmCard key={c.confirmationId} card={c} emailVerified={emailVerified} />)}
            </div>
          ))
        )}
        {sending ? (
          <div className="flex items-center gap-2 text-sm text-muted-foreground">
            <Loader2 className="size-4 animate-spin" aria-hidden /> Thinking…
          </div>
        ) : null}
        <div ref={endRef} />
      </div>

      <div className="sticky bottom-20 mt-2 md:bottom-4">
        {error ? <FormAlert tone="error">{error}</FormAlert> : null}
        {voiceTranscript !== null && input.trim() !== "" ? (
          <p className="mb-1 rounded-lg bg-background/90 px-2 py-1 text-xs text-muted-foreground" role="status">
            Heard from your voice. Check the words (especially numbers), edit if needed, then send.
          </p>
        ) : null}
        {voice.state === "recording" ? (
          <p className="mb-1 flex items-center gap-2 rounded-lg bg-background/90 px-2 py-1 text-xs text-muted-foreground" role="status">
            <span className="size-2 animate-pulse rounded-full bg-destructive" aria-hidden /> Listening… {voice.seconds}s of 30. Tap stop when you&apos;re done.
          </p>
        ) : null}
        {transcribing || voice.state === "processing" ? (
          <p className="mb-1 flex items-center gap-2 rounded-lg bg-background/90 px-2 py-1 text-xs text-muted-foreground" role="status">
            <Loader2 className="size-3.5 animate-spin" aria-hidden /> Turning your voice into text…
          </p>
        ) : null}

        <form
          onSubmit={(e) => {
            e.preventDefault();
            void send(input);
          }}
          className="flex items-end gap-2 rounded-2xl border border-border bg-card p-2 shadow-sm"
        >
          <label htmlFor="assistant-input" className="sr-only">
            Message the assistant
          </label>
          <textarea
            ref={inputRef}
            id="assistant-input"
            rows={1}
            value={input}
            maxLength={1000}
            placeholder="e.g. Buy 1GB MTN data for 0803 123 4567"
            onChange={(e) => {
              setInput(e.target.value);
              if (e.target.value.trim() === "") setVoiceTranscript(null);
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                void send(input);
              }
            }}
            className="max-h-40 min-h-10 flex-1 resize-none bg-transparent px-2 py-2 text-base outline-none placeholder:text-muted-foreground"
          />
          {showMic ? (
            voice.state === "recording" ? (
              <Button type="button" size="icon" variant="secondary" aria-label="Stop recording" onClick={voice.stop}>
                <Square className="fill-current" aria-hidden />
              </Button>
            ) : (
              <Button
                type="button"
                size="icon"
                variant="secondary"
                aria-label="Speak your message"
                disabled={sending || transcribing || voice.state !== "idle"}
                onClick={() => {
                  setError(null);
                  void voice.start();
                }}
              >
                <Mic aria-hidden />
              </Button>
            )
          ) : null}
          <Button type="submit" size="icon" aria-label="Send" disabled={sending || transcribing || voice.state !== "idle" || input.trim() === ""}>
            <SendHorizontal aria-hidden />
          </Button>
        </form>
      </div>
    </div>
  );
}
