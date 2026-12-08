"use client";
/**
 * React side of lib/voice.ts. The level changes ~60 times a second while
 * anyone talks, so screens read single fields (useVoiceValue) or the snapshot
 * without the level (useVoice), and only the orb follows the level, outside React.
 */
import * as React from "react";
import type { VoiceClient, VoiceSnapshot } from "@/lib/voice";

export const isLive = (s: VoiceSnapshot) => s.status !== "off" && s.status !== "error";

/** One field (or anything else that compares with ===) of the snapshot. */
export function useVoiceValue<T>(client: VoiceClient, pick: (s: VoiceSnapshot) => T): T {
  return React.useSyncExternalStore(
    client.subscribe,
    () => pick(client.getSnapshot()),
    () => pick(client.getServerSnapshot()),
  );
}

function sameButLevel(a: VoiceSnapshot, b: VoiceSnapshot): boolean {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)] as Array<keyof VoiceSnapshot>);
  for (const k of keys) if (k !== "level" && a[k] !== b[k]) return false;
  return true;
}

/** The snapshot, re-rendering on everything but the level. Its `level` is stale: read the client for that. */
export function useVoice(client: VoiceClient): VoiceSnapshot {
  const last = React.useRef<VoiceSnapshot | null>(null);
  const get = React.useCallback(() => {
    const s = client.getSnapshot();
    if (last.current && (last.current === s || sameButLevel(last.current, s))) return last.current;
    last.current = s;
    return s;
  }, [client]);
  return React.useSyncExternalStore(client.subscribe, get, client.getServerSnapshot);
}

function typingIn(t: EventTarget | null) {
  const el = t as HTMLElement | null;
  return !!el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName));
}

/**
 * While live: Esc ends, Space mutes and unmutes. Not while typing, or while a
 * dialog, menu or preview is open (Esc closes that first). Space only when
 * nothing else would take it: focus on the page itself or on a voice control.
 */
export function useVoiceKeys(client: VoiceClient) {
  React.useEffect(() => {
    const overlay = () => !!document.querySelector('[role="dialog"], [role="menu"], [role="listbox"], [role="alertdialog"]');
    const space = (e: KeyboardEvent) => e.code === "Space" || e.key === " ";
    const spaceIsOurs = () => {
      const a = document.activeElement as HTMLElement | null;
      return !a || a === document.body || !!a.closest("[data-voice-control]");
    };
    const down = (e: KeyboardEvent) => {
      if (!client.live || e.metaKey || e.ctrlKey || e.altKey || typingIn(e.target)) return;
      if (e.key === "Escape") {
        // An open overlay takes this Esc (it is still in the page while it closes).
        if (overlay()) return;
        e.preventDefault();
        client.end();
      } else if (space(e) && !e.defaultPrevented && spaceIsOurs() && !overlay()) {
        e.preventDefault();
        if (!e.repeat) client.toggleMute();
      }
    };
    // A focused button would also "click" on Space key-up.
    const up = (e: KeyboardEvent) => {
      if (client.live && space(e) && spaceIsOurs() && !typingIn(e.target)) e.preventDefault();
    };
    window.addEventListener("keydown", down);
    window.addEventListener("keyup", up);
    return () => {
      window.removeEventListener("keydown", down);
      window.removeEventListener("keyup", up);
    };
  }, [client]);
}

export function money(usd: number) {
  if (usd > 0 && usd < 0.01) return "under $0.01";
  return `$${usd.toFixed(2)}`;
}
