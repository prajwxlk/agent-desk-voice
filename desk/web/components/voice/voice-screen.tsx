"use client";
/**
 * Voice mode: talk to your sessions. One button, one state, the last thing
 * each side said. Everything else is in lib/voice.ts.
 */
import * as React from "react";
import Link from "next/link";
import { FileText, LayoutGrid, Mic, MicOff, SquareTerminal } from "lucide-react";
import { VoiceClient, type VoiceSnapshot } from "@/lib/voice";
import { useDesk } from "@/components/desk-shell";
import { FilledButton, OutlineButton } from "@/components/desk-ui";
import { SoundToggle } from "@/components/sound-toggle";
import { cn } from "@/lib/utils";

type Look = { word: string; ring: string; halo: string; pulse?: boolean };
const LOOK: Record<VoiceSnapshot["status"], Look> = {
  off: { word: "Off", ring: "border-desk-input", halo: "bg-desk-fill" },
  connecting: { word: "Connecting…", ring: "border-desk-input", halo: "bg-desk-fill", pulse: true },
  listening: { word: "Listening", ring: "border-working-dot", halo: "bg-working" },
  thinking: { word: "Thinking", ring: "border-needs-dot", halo: "bg-needs", pulse: true },
  speaking: { word: "Speaking", ring: "border-finished-dot", halo: "bg-finished" },
  error: { word: "Not connected", ring: "border-desk-input", halo: "bg-desk-fill" },
};
const MUTED: Look = { word: "Muted", ring: "border-desk-input", halo: "bg-desk-fill" };

function money(usd: number) {
  if (usd > 0 && usd < 0.01) return "under $0.01";
  return `$${usd.toFixed(2)}`;
}

function typingIn(t: EventTarget | null) {
  const el = t as HTMLElement | null;
  return !!el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName));
}

export function VoiceScreen() {
  const desk = useDesk();
  const [client] = React.useState(() => new VoiceClient());
  const v = React.useSyncExternalStore(client.subscribe, client.getSnapshot, client.getServerSnapshot);
  const live = v.status !== "off" && v.status !== "error";

  // Hang up when leaving the page.
  React.useEffect(() => () => client.end(), [client]);

  // Space mutes and unmutes; Esc ends. Not while typing or while a dialog is open.
  React.useEffect(() => {
    const ignore = (e: KeyboardEvent) => !client.live || typingIn(e.target) || e.metaKey || e.ctrlKey || e.altKey || !!document.querySelector('[role="dialog"]');
    const down = (e: KeyboardEvent) => {
      if (ignore(e)) return;
      if (e.code === "Space" || e.key === " ") {
        e.preventDefault();
        if (!e.repeat) client.toggleMute();
      } else if (e.key === "Escape") {
        e.preventDefault();
        client.end();
      }
    };
    // A focused button would also "click" on Space key-up.
    const up = (e: KeyboardEvent) => {
      if ((e.code === "Space" || e.key === " ") && !ignore(e)) e.preventDefault();
    };
    window.addEventListener("keydown", down);
    window.addEventListener("keyup", up);
    return () => {
      window.removeEventListener("keydown", down);
      window.removeEventListener("keyup", up);
    };
  }, [client]);

  const look: Look = live && v.muted ? MUTED : LOOK[v.status];
  const Icon = live && v.muted ? MicOff : Mic;
  const press = () => (live ? client.toggleMute() : void client.start());
  const label = !live ? "Start talking" : v.muted ? "Unmute" : "Mute";

  return (
    <div className="relative flex h-dvh min-h-[600px] overflow-hidden bg-white text-foreground max-[860px]:h-auto max-[860px]:overflow-visible">
      <aside className="flex w-14 flex-none flex-col items-center gap-1.5 border-r border-border bg-desk-subtle py-3.5">
        <span aria-hidden="true" className="mb-2.5 size-6 rounded-md bg-[#171717]" />
        <Link href="/" aria-label="All sessions" className="flex size-9 items-center justify-center rounded-lg hover:bg-desk-pressed">
          <LayoutGrid className="size-[18px]" />
        </Link>
        <span aria-current="page" aria-label="Voice" className="flex size-9 items-center justify-center rounded-lg bg-desk-pressed">
          <Mic className="size-[18px]" />
        </span>
        <button type="button" onClick={() => desk.openContext()} aria-label="Context notes" className="flex size-9 cursor-pointer items-center justify-center rounded-lg hover:bg-desk-pressed">
          <FileText className="size-[18px]" />
        </button>
        <Link href="/claude" aria-label="Claude Code: MCP servers, plugins, skills" className="flex size-9 items-center justify-center rounded-lg hover:bg-desk-pressed">
          <SquareTerminal className="size-[18px]" />
        </Link>
        <div className="mt-auto">
          <SoundToggle compact />
        </div>
      </aside>

      <main className="flex min-w-0 flex-1 flex-col">
        <header className="flex min-h-16 flex-none items-center px-6">
          <h1 className="m-0 text-xl font-semibold tracking-[-0.01em]">Voice</h1>
        </header>

        <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-5 px-6 pb-6">
          <div className="relative flex size-[260px] items-center justify-center">
            <span
              aria-hidden="true"
              style={{ ["--lvl" as string]: v.level }}
              className={cn(
                "absolute inset-[30px] rounded-full transition-[scale,background-color] duration-100 ease-out",
                "scale-[calc(1_+_var(--lvl)_*_0.38)] motion-reduce:scale-100",
                look.halo,
                look.pulse && "desk-pulse",
              )}
            />
            <button
              type="button"
              onClick={press}
              aria-label={label}
              aria-pressed={live ? v.muted : undefined}
              disabled={v.status === "connecting"}
              className={cn(
                "relative flex size-[168px] cursor-pointer items-center justify-center rounded-full border-[6px] bg-white shadow-[0_1px_2px_rgba(0,0,0,.06),0_8px_24px_rgba(0,0,0,.06)] outline-none transition-colors",
                "focus-visible:ring-[4px] focus-visible:ring-ring/40 disabled:cursor-default",
                look.ring,
              )}
            >
              <Icon className={cn("size-12", live ? "text-desk-ink" : "text-desk-mid")} strokeWidth={1.75} aria-hidden="true" />
            </button>
          </div>

          <div role="status" aria-live="polite" className="text-[15px] font-medium text-desk-mid">
            {look.word}
          </div>

          <div className={cn("flex w-full max-w-[640px] flex-col items-center gap-2 text-center", live && "min-h-[92px]")}>
            {v.you && <p className="m-0 line-clamp-2 text-[13px] leading-[1.45] text-desk-quiet">{v.you}</p>}
            {v.it && <p className="m-0 line-clamp-4 text-xl leading-[1.35] font-medium tracking-[-0.01em] text-desk-ink">{v.it}</p>}
            {v.status === "error" && v.error && (
              <p role="alert" className="m-0 max-w-[520px] text-sm leading-[1.5] text-error-ink">
                {v.error}
              </p>
            )}
            {live && v.error && <p className="m-0 text-[13px] text-error-ink">{v.error}</p>}
          </div>

          <div className="flex flex-col items-center gap-2">
            {v.status === "off" && (
              <>
                <FilledButton onClick={() => void client.start()} className="h-10 px-5">
                  <Mic className="size-4" aria-hidden="true" />
                  Start talking
                </FilledButton>
                <p className="m-0 text-[13px] text-desk-quiet">Ask “what’s going on?” The desk also tells you when a session needs you.</p>
              </>
            )}
            {v.status === "error" && (
              <FilledButton onClick={() => void client.start()} className="h-10 px-5">
                Try again
              </FilledButton>
            )}
            {v.status === "connecting" && <OutlineButton onClick={() => client.end()}>Cancel</OutlineButton>}
            {live && v.status !== "connecting" && (
              <>
                <OutlineButton onClick={() => client.end()}>End</OutlineButton>
                <p className="m-0 text-[13px] text-desk-quiet">
                  <kbd className="rounded bg-desk-fill px-1.5 py-px font-sans text-xs text-desk-mid">Space</kbd> {v.muted ? "unmutes" : "mutes"} ·{" "}
                  <kbd className="rounded bg-desk-fill px-1.5 py-px font-sans text-xs text-desk-mid">Esc</kbd> ends
                </p>
              </>
            )}
          </div>
        </div>

        {v.model && (
          <footer className="flex flex-none flex-wrap items-center justify-center gap-x-5 gap-y-1 px-6 pb-5 text-xs text-desk-quiet">
            <span>
              Heard you → answering: {v.p50 !== undefined ? `p50 ${v.p50} ms (${v.latencies.length})` : "not measured yet"}
            </span>
            <span>This conversation: {money(v.cost)}</span>
            {v.budget !== undefined && v.spent !== undefined && (
              <span>
                Spent {money(v.spent)} of {money(v.budget)}
              </span>
            )}
            <span className="font-mono text-[11px]">{v.model}</span>
          </footer>
        )}
      </main>
    </div>
  );
}
