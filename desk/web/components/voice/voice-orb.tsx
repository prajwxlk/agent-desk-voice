"use client";
/**
 * The voice orb: floats at the bottom of Home while voice is live. Colour
 * flows inside it and it swells with the level: the mic while listening, the
 * voice while it speaks. Click mutes. Above it, a caption of the last thing
 * said, which fades once the conversation goes quiet. The numbers (latency,
 * cost, spending limit) sit in its tooltip.
 */
import * as React from "react";
import { MicOff } from "lucide-react";
import type { VoiceClient, VoiceStatus } from "@/lib/voice";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { isLive, money, useVoice } from "@/components/voice/use-voice";

type OrbState = Exclude<VoiceStatus, "off" | "error"> | "muted";

const WORD: Record<OrbState, string> = {
  connecting: "Connecting…",
  listening: "Listening",
  thinking: "Thinking",
  speaking: "Speaking",
  muted: "Muted",
};

/** How each state moves. spin: turns per second; react: how much the level swells it; breathe: idle pulse depth. */
const MOTION: Record<OrbState, { spin: number; react: number; base: number; glow: number; glowReact: number; breathe: number; rate: number }> = {
  connecting: { spin: 0.08, react: 0, base: 0.94, glow: 0.3, glowReact: 0, breathe: 0.045, rate: 2.2 },
  listening: { spin: 0.22, react: 0.2, base: 1, glow: 0.42, glowReact: 0.5, breathe: 0.012, rate: 1.4 },
  thinking: { spin: 0.1, react: 0, base: 0.96, glow: 0.26, glowReact: 0, breathe: 0.025, rate: 1.1 },
  speaking: { spin: 0.42, react: 0.26, base: 1.03, glow: 0.62, glowReact: 0.38, breathe: 0.01, rate: 1.6 },
  muted: { spin: 0, react: 0, base: 0.94, glow: 0.12, glowReact: 0, breathe: 0, rate: 0 },
};

/** How long the caption stays after the last words, once nobody is talking. */
const CAPTION_MS = 6000;

function useReducedMotion() {
  const [reduce, setReduce] = React.useState(false);
  React.useEffect(() => {
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    const on = () => setReduce(mq.matches);
    on();
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, []);
  return reduce;
}

/** Drives the orb's CSS variables from the level, outside React, one frame at a time. */
function useOrbMotion(ref: React.RefObject<HTMLElement | null>, client: VoiceClient, state: OrbState, reduce: boolean, shown: boolean) {
  const stateRef = React.useRef(state);
  React.useEffect(() => {
    stateRef.current = state;
  }, [state]);
  // Reduced motion draws once per state; otherwise one loop reads the state as it goes.
  const still = reduce ? state : null;
  React.useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const put = (k: string, v: number, unit = "") => el.style.setProperty(k, v.toFixed(4) + unit);
    if (reduce) {
      // No swirl: a still orb with a steady glow for its state.
      const m = MOTION[stateRef.current];
      put("--orb-a1", 20, "deg");
      put("--orb-a2", 140, "deg");
      put("--orb-a3", 260, "deg");
      put("--orb-scale", 1);
      put("--orb-glow", m.glow);
      put("--orb-lvl", 0);
      return;
    }
    let raf = 0;
    let last = performance.now();
    let t = 0;
    let lvl = 0;
    let spin = MOTION[stateRef.current].spin;
    let scale = MOTION[stateRef.current].base;
    let glow = MOTION[stateRef.current].glow;
    const a = [20, 140, 260];
    const frame = (now: number) => {
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      t += dt;
      const m = MOTION[stateRef.current];
      const target = m.react || m.glowReact ? client.getSnapshot().level : 0;
      // Quick to rise, slower to fall, so it moves like a voice rather than a meter.
      lvl += (target - lvl) * (1 - Math.exp(-dt * (target > lvl ? 22 : 7)));
      spin += (m.spin + lvl * 0.25 - spin) * (1 - Math.exp(-dt * 3));
      a[0] += spin * 360 * dt;
      a[1] -= spin * 0.72 * 360 * dt;
      a[2] += spin * 1.35 * 360 * dt;
      const breathe = m.breathe * Math.sin(t * m.rate * Math.PI * 2);
      scale += (m.base + breathe + lvl * m.react - scale) * (1 - Math.exp(-dt * 14));
      glow += (m.glow + lvl * m.glowReact - glow) * (1 - Math.exp(-dt * 10));
      put("--orb-a1", a[0] % 360, "deg");
      put("--orb-a2", a[1] % 360, "deg");
      put("--orb-a3", a[2] % 360, "deg");
      put("--orb-scale", scale);
      put("--orb-glow", glow);
      put("--orb-lvl", lvl);
      raf = requestAnimationFrame(frame);
    };
    raf = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(raf);
  }, [ref, client, shown, reduce, still]);
}

export function VoiceOrb({ client, className }: { client: VoiceClient; className?: string }) {
  const v = useVoice(client);
  const reduce = useReducedMotion();
  const live = isLive(v);
  const state: OrbState = v.status === "off" || v.status === "error" ? "connecting" : v.muted ? "muted" : v.status;
  const orbRef = React.useRef<HTMLSpanElement>(null);
  useOrbMotion(orbRef, client, state, reduce, live);

  // The caption stays while a turn is under way, then fades CAPTION_MS after the last words.
  const talking = v.status === "speaking" || v.status === "thinking";
  const said = `${v.you ?? ""}\n${v.it ?? ""}\n${v.error ?? ""}`;
  const [faded, setFaded] = React.useState<string | null>(null);
  React.useEffect(() => {
    if (talking) return;
    const t = setTimeout(() => setFaded(said), CAPTION_MS);
    return () => clearTimeout(t);
  }, [said, talking]);
  const caption = (talking || faded !== said) && (v.it || v.you || v.error);

  if (!live) return null;
  const word = WORD[state];
  const spent = v.budget !== undefined && v.spent !== undefined ? `Spent ${money(v.spent)} of ${money(v.budget)}` : undefined;

  return (
    <div className={cn("pointer-events-none flex flex-col items-center gap-2.5", className)}>
      <div
        aria-hidden={!caption}
        className={cn(
          "flex max-w-[min(380px,calc(100vw-48px))] flex-col items-center gap-1 rounded-2xl border border-border bg-white/90 px-4 py-2.5 text-center shadow-[0_12px_32px_rgba(0,0,0,.10)] backdrop-blur-md transition-[opacity,translate] duration-500 ease-out",
          caption ? "translate-y-0 opacity-100" : "translate-y-1 opacity-0",
        )}
      >
        {v.you && <p className="m-0 line-clamp-1 text-xs leading-[1.45] text-desk-quiet">“{v.you}”</p>}
        {v.it && <p className="m-0 line-clamp-3 text-[15px] leading-[1.4] font-medium tracking-[-0.005em] text-desk-ink">{v.it}</p>}
        {v.error && <p className="m-0 text-xs leading-[1.45] text-error-ink">{v.error}</p>}
      </div>

      <Tooltip>
        <TooltipTrigger asChild>
          <button
            type="button"
            data-voice-control=""
            data-voice-orb=""
            onClick={() => client.toggleMute()}
            aria-label={v.muted ? "Unmute" : "Mute"}
            aria-pressed={v.muted}
            className="pointer-events-auto relative size-[84px] cursor-pointer rounded-full outline-none animate-in fade-in-0 zoom-in-75 duration-500 focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:ring-offset-4"
          >
            <span ref={orbRef} data-state={state} className="voice-orb">
              <span className="voice-orb-glow" />
              <span className="voice-orb-body">
                <span className="voice-orb-swirl" />
                <span className="voice-orb-blob voice-orb-b1" />
                <span className="voice-orb-blob voice-orb-b2" />
                <span className="voice-orb-blob voice-orb-b3" />
                <span className="voice-orb-sheen" />
              </span>
              {v.muted && <MicOff className="relative size-6 text-desk-mid" strokeWidth={2} aria-hidden="true" />}
            </span>
          </button>
        </TooltipTrigger>
        <TooltipContent side="right" sideOffset={10} className="flex max-w-none flex-col gap-0.5 py-2 text-left">
          <span className="font-medium">
            {word} · click to {v.muted ? "unmute" : "mute"}
          </span>
          <span className="opacity-75">Heard you → answering: {v.p50 !== undefined ? `p50 ${v.p50} ms (${v.latencies.length})` : "not measured yet"}</span>
          <span className="opacity-75">
            This conversation: {money(v.cost)}
            {spent && ` · ${spent}`}
          </span>
          <span className="opacity-75">
            <kbd className="font-sans">Space</kbd> mutes · <kbd className="font-sans">Esc</kbd> ends
          </span>
        </TooltipContent>
      </Tooltip>

      <span role="status" aria-live="polite" className="text-[11px] leading-none font-medium tracking-[0.01em] text-desk-quiet">
        {word}
      </span>
    </div>
  );
}
