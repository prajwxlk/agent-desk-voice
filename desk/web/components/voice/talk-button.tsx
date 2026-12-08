"use client";
/** Home header: "Talk" starts voice (the mic needs the click), "End" stops it. */
import * as React from "react";
import { LoaderCircle, Mic } from "lucide-react";
import type { VoiceClient } from "@/lib/voice";
import { cn } from "@/lib/utils";
import { useVoiceValue } from "@/components/voice/use-voice";

export function TalkButton({ client, className }: { client: VoiceClient; className?: string }) {
  const status = useVoiceValue(client, (s) => s.status);
  const muted = useVoiceValue(client, (s) => s.muted);
  const base = "inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-lg border px-3.5 text-sm font-medium outline-none focus-visible:ring-[3px] focus-visible:ring-ring/40";

  if (status === "off" || status === "error")
    return (
      <button type="button" data-voice-control="" onClick={() => void client.start()} className={cn(base, "border-border bg-white text-foreground hover:bg-desk-fill", className)}>
        <Mic className="size-4" aria-hidden="true" />
        Talk
      </button>
    );

  if (status === "connecting")
    return (
      <button type="button" data-voice-control="" onClick={() => client.end()} aria-label="Cancel voice" className={cn(base, "border-border bg-white text-desk-mid hover:bg-desk-fill", className)}>
        <LoaderCircle className="size-4 animate-spin motion-reduce:animate-none" aria-hidden="true" />
        Connecting…
      </button>
    );

  return (
    <button
      type="button"
      data-voice-control=""
      onClick={() => client.end()}
      aria-label="End voice"
      title="End voice (Esc)"
      className={cn(base, "border-working-dot/30 bg-working/60 text-working-ink hover:bg-working", className)}
    >
      <span aria-hidden="true" className="relative flex size-2.5 items-center justify-center">
        {!muted && <span className="absolute inline-flex size-full animate-ping rounded-full bg-working-dot/50 motion-reduce:hidden" />}
        <span className={cn("relative inline-flex size-2 rounded-full", muted ? "bg-desk-strong" : "bg-working-dot")} />
      </span>
      End
    </button>
  );
}
