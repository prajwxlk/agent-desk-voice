"use client";
/**
 * Voice mode in the browser (docs/voice.md, "Web"). Audio goes straight to
 * OpenAI Realtime over WebRTC with a short-lived key from the desk server; the
 * model's tool calls come back over the "oai-events" data channel and are
 * relayed to the desk server. No React here: VoiceClient exposes
 * subscribe/getSnapshot for useSyncExternalStore.
 */
import { onDeskAlert, setVoiceLive } from "@/lib/api";

export type VoiceStatus = "off" | "connecting" | "listening" | "thinking" | "speaking" | "error";

/** USD per 1M tokens. */
export interface VoicePrices {
  audioIn: number;
  cachedAudioIn: number;
  audioOut: number;
  textIn: number;
  cachedTextIn: number;
  textOut: number;
}

/** POST /api/voice/session */
export interface VoiceSessionResponse {
  value: string;
  expiresAt: number;
  model: string;
  voice: string;
  prices: VoicePrices;
  /** USD voice has spent so far, and the limit (DESK_VOICE_BUDGET_USD, default 20). */
  spent?: number;
  budget?: number;
}

/** POST /api/voice/usage */
export interface VoiceUsageResponse {
  cost: number;
  spent: number;
  budget: number;
  over: boolean;
  error?: string;
}

/** POST /api/voice/tool */
export interface VoiceToolResponse {
  output: string;
  /** The session the tool was about (Home highlights its card); null clears it; absent leaves it. */
  focus?: string | null;
}

/** GET /api/voice/alert/:id?kind= */
export interface VoiceAlertResponse {
  text: string;
}

export interface VoiceSnapshot {
  status: VoiceStatus;
  muted: boolean;
  /** Why it stopped (status "error"), or the latest error event from OpenAI while live. */
  error?: string;
  /** What the person last said. */
  you?: string;
  /** What the model last said, filled in as it is generated. */
  it?: string;
  /** The session the conversation is about: the last tool's focus, or the session of the alert being said. */
  focus?: string;
  /** 0..1: the mic while listening, the voice while it speaks. */
  level: number;
  /** "Heard you → answering", ms, this conversation. */
  latencies: number[];
  p50?: number;
  /** USD, this conversation. */
  cost: number;
  /** USD spent by voice in all, and its limit, as the desk server counts them. */
  spent?: number;
  budget?: number;
  model?: string;
}

/** Realtime usage on response.done. */
export interface RealtimeUsage {
  input_token_details?: {
    text_tokens?: number;
    audio_tokens?: number;
    cached_tokens?: number;
    cached_tokens_details?: { text_tokens?: number; audio_tokens?: number };
  };
  output_token_details?: { text_tokens?: number; audio_tokens?: number };
}

export const REALTIME_CALLS_URL = "https://api.openai.com/v1/realtime/calls";

/** RMS of the time-domain signal (-1..1) above which we call it speech. ~-34 dBFS. */
const SPEECH_RMS = 0.02;
const SAMPLE_MS = 16;
/** How long to wait for output_audio_buffer.started once the answer is heard, so serverMs can go with ms. */
const SERVER_MS_WAIT = 1500;
/** Speech stopped but no response.created: stop showing "Thinking" after this. */
const AWAIT_RESPONSE_MS = 10_000;

const OFF: VoiceSnapshot = { status: "off", muted: false, level: 0, latencies: [], cost: 0 };

/** Cost in USD of one response's usage. Uncached = tokens − cached; input transcription is not included. */
export function usageCost(u: RealtimeUsage | undefined, p: VoicePrices): number {
  if (!u) return 0;
  const i = u.input_token_details ?? {};
  const o = u.output_token_details ?? {};
  const cachedText = i.cached_tokens_details?.text_tokens ?? 0;
  const cachedAudio = i.cached_tokens_details?.audio_tokens ?? 0;
  const usd =
    Math.max(0, (i.text_tokens ?? 0) - cachedText) * p.textIn +
    cachedText * p.cachedTextIn +
    Math.max(0, (i.audio_tokens ?? 0) - cachedAudio) * p.audioIn +
    cachedAudio * p.cachedAudioIn +
    (o.text_tokens ?? 0) * p.textOut +
    (o.audio_tokens ?? 0) * p.audioOut;
  return usd / 1_000_000;
}

export function median(xs: number[]): number | undefined {
  if (!xs.length) return undefined;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

class HttpError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

/** Like api.ts's call, but a non-JSON error page (e.g. a 404 from an older desk server) still gives a clean message. */
async function desk<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`/api${path}`, { ...init, headers: { "Content-Type": "application/json", ...(init?.headers ?? {}) } });
  const text = await res.text();
  let body: unknown = {};
  try {
    body = text ? JSON.parse(text) : {};
  } catch {}
  if (!res.ok) {
    const error = (body as { error?: unknown } | null)?.error;
    throw new HttpError(typeof error === "string" ? error : `${res.status} ${res.statusText}`.trim(), res.status);
  }
  return body as T;
}

function describe(e: unknown): string {
  const name = (e as { name?: string } | null)?.name;
  if (name === "NotAllowedError" || name === "SecurityError") return "The browser blocked the microphone. Allow it for this page, then try again.";
  if (name === "NotFoundError" || name === "OverconstrainedError") return "No microphone found. Connect one, then try again.";
  if (name === "NotReadableError") return "Another app is using the microphone. Close it, then try again.";
  if (e instanceof HttpError && e.status === 404) return "This desk server has no voice mode yet. Update and restart the desk.";
  if (e instanceof Error && e.message) return e.message;
  return "Voice could not start.";
}

function openaiError(text: string, status: number): string {
  try {
    const m = JSON.parse(text)?.error?.message;
    if (typeof m === "string" && m) return `OpenAI refused the call: ${m}`;
  } catch {}
  return `OpenAI refused the call (${status}).`;
}

function rms(a: AnalyserNode, buf: Float32Array<ArrayBuffer>): number {
  a.getFloatTimeDomainData(buf);
  let sum = 0;
  for (let i = 0; i < buf.length; i++) sum += buf[i] * buf[i];
  return Math.sqrt(sum / buf.length);
}

/** The fields we read from OpenAI's server events. */
interface RealtimeEvent {
  type: string;
  transcript?: string;
  delta?: string;
  item_id?: string;
  response_id?: string;
  call_id?: string;
  name?: string;
  arguments?: string;
  response?: { id?: string; status?: string; status_details?: { error?: { message?: string } }; usage?: RealtimeUsage };
  error?: { message?: string; type?: string; code?: string };
}

interface Turn {
  /** performance.now() when speech_stopped arrived. */
  stoppedAt: number;
  /** The remote level has been below the threshold since speech_stopped, so a crossing is a new answer. */
  sawQuiet: boolean;
  ms?: number;
  serverMs?: number;
  timer?: ReturnType<typeof setTimeout>;
}

export class VoiceClient {
  private snap: VoiceSnapshot = OFF;
  private listeners = new Set<() => void>();

  /** Bumped on every start and teardown; callbacks from an older connection check it and do nothing. */
  private gen = 0;
  private abort: AbortController | null = null;
  private session: VoiceSessionResponse | null = null;
  private pc: RTCPeerConnection | null = null;
  private dc: RTCDataChannel | null = null;
  private mic: MediaStream | null = null;
  private player: HTMLAudioElement | null = null;
  private ctx: AudioContext | null = null;
  private micAnalyser: AnalyserNode | null = null;
  private outAnalyser: AnalyserNode | null = null;
  private buf: Float32Array<ArrayBuffer> | null = null;
  private sampler: ReturnType<typeof setInterval> | undefined;
  private stopAlerts: (() => void) | null = null;
  private muted = false;

  // What the conversation is doing right now.
  private open = false;
  private personSpeaking = false;
  private outputPlaying = false;
  private responses = new Set<string>();
  /** Speech stopped, or we sent response.create, and response.created has not come yet. */
  private awaiting = false;
  private awaitTimer: ReturnType<typeof setTimeout> | undefined;
  /** Tool outputs not yet sent, per response id. */
  private toolCalls = new Map<string, Promise<boolean>[]>();
  private toolsInFlight = 0;
  /** response.done came for a response with tool calls; waiting for their outputs before response.create. */
  private followUps = 0;
  private alerts: Array<{ sessionId: string; text: string }> = [];
  /** Live transcripts: the item being transcribed, and its text so far. */
  private youDraft = { item: "", text: "" };
  private itDraft = { item: "", text: "" };

  // Latency.
  private lastMicSpeech = 0;
  private speechStartedAt = 0;
  private turn: Turn | null = null;

  subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn);
    return () => void this.listeners.delete(fn);
  };
  getSnapshot = (): VoiceSnapshot => this.snap;
  getServerSnapshot = (): VoiceSnapshot => OFF;

  get live(): boolean {
    return this.snap.status !== "off" && this.snap.status !== "error";
  }

  async start(): Promise<void> {
    if (this.live) return;
    this.teardown();
    const gen = this.gen;
    const abort = new AbortController();
    this.abort = abort;
    this.muted = false;
    this.set({ ...OFF, status: "connecting", error: undefined, you: undefined, it: undefined, focus: undefined, p50: undefined });
    this.stopAlerts = onDeskAlert((id, a) => this.onAlert(gen, id, a.kind, a.title));
    try {
      const session = await desk<VoiceSessionResponse>("/voice/session", { method: "POST", signal: abort.signal });
      if (gen !== this.gen) return;
      this.session = session;
      this.set({ model: session.model, spent: session.spent, budget: session.budget });

      if (!navigator.mediaDevices?.getUserMedia) throw new Error("This page cannot use the microphone. Open the desk at http://127.0.0.1 or localhost.");
      const mic = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
      if (gen !== this.gen) return void mic.getTracks().forEach((t) => t.stop());
      this.mic = mic;
      for (const t of mic.getAudioTracks()) t.enabled = !this.muted;

      const ctx = new AudioContext();
      this.ctx = ctx;
      void ctx.resume().catch(() => {});
      this.micAnalyser = this.analyser(mic);
      this.buf = new Float32Array(this.micAnalyser.fftSize);
      this.sampler = setInterval(() => this.sample(), SAMPLE_MS);

      const pc = new RTCPeerConnection();
      this.pc = pc;
      const player = new Audio();
      player.autoplay = true;
      this.player = player;
      pc.ontrack = (e) => {
        if (gen !== this.gen) return;
        const stream = e.streams[0] ?? new MediaStream([e.track]);
        player.srcObject = stream;
        void player.play().catch(() => {});
        // Chrome feeds a remote WebRTC stream to Web Audio only while a media element plays it, as the player does.
        this.outAnalyser = this.analyser(stream);
      };
      pc.onconnectionstatechange = () => {
        if (gen === this.gen && pc.connectionState === "failed") this.fail("Lost the connection to OpenAI. Check the network, then try again.");
      };
      for (const t of mic.getAudioTracks()) pc.addTrack(t, mic);

      const dc = pc.createDataChannel("oai-events");
      this.dc = dc;
      dc.onopen = () => {
        if (gen !== this.gen) return;
        this.open = true;
        setVoiceLive(true);
        this.update();
      };
      dc.onmessage = (m) => this.onEvent(gen, m.data);
      dc.onclose = () => {
        if (gen === this.gen) this.fail("The voice session ended. Start again to keep talking.");
      };

      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      if (gen !== this.gen) return;
      const res = await fetch(REALTIME_CALLS_URL, {
        method: "POST",
        body: offer.sdp,
        headers: { Authorization: `Bearer ${session.value}`, "Content-Type": "application/sdp" },
        signal: abort.signal,
      });
      const sdp = await res.text();
      if (gen !== this.gen) return;
      if (!res.ok) throw new Error(openaiError(sdp, res.status));
      await pc.setRemoteDescription({ type: "answer", sdp });
    } catch (e) {
      if (gen === this.gen) this.fail(describe(e));
    }
  }

  /** Hang up. Safe to call at any time. */
  end(): void {
    if (this.snap.status === "off") return;
    this.teardown();
    this.set({ status: "off", level: 0, error: undefined, focus: undefined });
  }

  setMuted(muted: boolean): void {
    this.muted = muted;
    for (const t of this.mic?.getAudioTracks() ?? []) t.enabled = !muted;
    this.set({ muted });
  }

  toggleMute(): void {
    this.setMuted(!this.muted);
  }

  // ------------------------------------------------------------ plumbing

  private set(patch: Partial<VoiceSnapshot>): void {
    const next = { ...this.snap, ...patch };
    if ((Object.keys(next) as Array<keyof VoiceSnapshot>).every((k) => next[k] === this.snap[k])) return;
    this.snap = next;
    for (const fn of this.listeners) fn();
  }

  private fail(message: string): void {
    this.teardown();
    this.set({ status: "error", error: message, level: 0, focus: undefined });
  }

  private teardown(): void {
    this.gen++;
    this.abort?.abort();
    this.abort = null;
    this.stopAlerts?.();
    this.stopAlerts = null;
    clearInterval(this.sampler);
    clearTimeout(this.awaitTimer);
    if (this.turn?.timer) clearTimeout(this.turn.timer);
    if (this.dc) this.dc.onclose = null;
    this.dc?.close();
    this.pc?.close();
    this.mic?.getTracks().forEach((t) => t.stop());
    if (this.player) {
      this.player.pause();
      this.player.srcObject = null;
    }
    void this.ctx?.close().catch(() => {});
    this.dc = this.pc = this.mic = this.player = this.ctx = this.micAnalyser = this.outAnalyser = this.buf = null;
    this.session = null;
    this.open = this.personSpeaking = this.outputPlaying = this.awaiting = false;
    this.responses.clear();
    this.toolCalls.clear();
    this.toolsInFlight = this.followUps = 0;
    this.alerts = [];
    this.youDraft = { item: "", text: "" };
    this.itDraft = { item: "", text: "" };
    this.turn = null;
    this.lastMicSpeech = this.speechStartedAt = 0;
    setVoiceLive(false);
  }

  private send(ev: object): void {
    if (this.dc?.readyState === "open") this.dc.send(JSON.stringify(ev));
  }

  private analyser(stream: MediaStream): AnalyserNode {
    const ctx = this.ctx!;
    const a = ctx.createAnalyser();
    a.fftSize = 1024;
    ctx.createMediaStreamSource(stream).connect(a);
    return a;
  }

  private status(): VoiceStatus {
    if (!this.open) return "connecting";
    if (this.personSpeaking) return "listening";
    if (this.outputPlaying) return "speaking";
    if (this.responses.size || this.awaiting || this.toolsInFlight || this.followUps) return "thinking";
    return "listening";
  }

  private update(): void {
    if (this.live) this.set({ status: this.status() });
    this.flushAlerts();
  }

  private awaitResponse(): void {
    this.awaiting = true;
    clearTimeout(this.awaitTimer);
    const gen = this.gen;
    this.awaitTimer = setTimeout(() => {
      if (gen !== this.gen) return;
      this.awaiting = false;
      this.update();
    }, AWAIT_RESPONSE_MS);
  }

  // ------------------------------------------------------------ levels and latency

  private sample(): void {
    const buf = this.buf;
    if (!buf) return;
    const now = performance.now();
    const mic = this.micAnalyser && !this.muted ? rms(this.micAnalyser, buf) : 0;
    const out = this.outAnalyser ? rms(this.outAnalyser, buf) : 0;
    if (mic > SPEECH_RMS) this.lastMicSpeech = now;

    const t = this.turn;
    if (t && t.ms === undefined) {
      if (out < SPEECH_RMS) t.sawQuiet = true;
      else if (t.sawQuiet) {
        // The first answer audio since the person stopped.
        if (this.lastMicSpeech >= this.speechStartedAt - 2000 && this.lastMicSpeech > 0) {
          t.ms = now - this.lastMicSpeech;
          if (t.serverMs !== undefined) this.finishTurn();
          else t.timer = setTimeout(() => this.finishTurn(), SERVER_MS_WAIT);
        } else this.turn = null; // never heard the mic above the threshold: nothing to measure from
      }
    }

    // While it speaks, the level is its voice (the mic only hears its echo, if anything); otherwise the mic.
    // Fast attack, slow release; the floor keeps room noise off the orb.
    const src = this.outputPlaying && !this.personSpeaking ? out : Math.max(mic, out);
    const raw = Math.min(1, Math.max(0, (Math.sqrt(src) - 0.05) * 2.4));
    const level = Math.round(Math.max(raw, this.snap.level * 0.85) * 100) / 100;
    this.set({ level: level < 0.02 ? 0 : level });
  }

  /** Report the turn's latency once, then forget it. */
  private finishTurn(): void {
    const t = this.turn;
    if (!t) return;
    this.turn = null;
    if (t.timer) clearTimeout(t.timer);
    if (t.ms === undefined || !(t.ms > 0 && t.ms < 60_000)) return;
    const ms = Math.round(t.ms);
    const serverMs = t.serverMs !== undefined && t.serverMs > 0 ? Math.round(t.serverMs) : undefined;
    const latencies = [...this.snap.latencies, ms];
    this.set({ latencies, p50: Math.round(median(latencies)!) });
    void desk("/voice/latency", { method: "POST", body: JSON.stringify({ ms, serverMs, model: this.session?.model ?? this.snap.model }) }).catch(() => {});
  }

  /** Report the current turn if its answer was heard; otherwise drop it. */
  private closeTurn(): void {
    if (this.turn?.ms !== undefined) this.finishTurn();
    else if (this.turn?.timer) clearTimeout(this.turn.timer);
    this.turn = null;
  }

  // ------------------------------------------------------------ OpenAI events

  private onEvent(gen: number, data: unknown): void {
    if (gen !== this.gen || typeof data !== "string") return;
    let ev: RealtimeEvent;
    try {
      ev = JSON.parse(data);
    } catch {
      return;
    }
    if (!ev || typeof ev.type !== "string") return;
    const now = performance.now();
    switch (ev.type) {
      case "input_audio_buffer.speech_started":
        this.personSpeaking = true;
        this.speechStartedAt = now;
        this.closeTurn();
        break;
      case "input_audio_buffer.speech_stopped":
        this.personSpeaking = false;
        this.turn = { stoppedAt: now, sawQuiet: false };
        this.awaitResponse();
        break;
      case "conversation.item.input_audio_transcription.delta":
        this.draft(this.youDraft, ev, "you");
        break;
      case "conversation.item.input_audio_transcription.completed":
        if (typeof ev.transcript === "string" && ev.transcript.trim()) this.set({ you: ev.transcript.trim() });
        break;
      case "response.created":
        this.responses.add(ev.response?.id ?? "");
        this.awaiting = false;
        clearTimeout(this.awaitTimer);
        if (this.snap.error) this.set({ error: undefined });
        break;
      case "response.output_audio_transcript.delta":
        this.draft(this.itDraft, ev, "it");
        break;
      case "response.output_audio_transcript.done":
        if (typeof ev.transcript === "string" && ev.transcript.trim()) this.set({ it: ev.transcript.trim() });
        break;
      case "response.function_call_arguments.done":
        this.onToolCall(gen, ev);
        break;
      case "response.done":
        void this.onResponseDone(gen, ev.response ?? {});
        break;
      case "output_audio_buffer.started":
        this.outputPlaying = true;
        if (this.turn && this.turn.serverMs === undefined) {
          this.turn.serverMs = now - this.turn.stoppedAt;
          if (this.turn.ms !== undefined) this.finishTurn();
        }
        break;
      case "output_audio_buffer.stopped":
      case "output_audio_buffer.cleared":
        this.outputPlaying = false;
        break;
      case "error": {
        const message = typeof ev.error?.message === "string" ? ev.error.message : "OpenAI reported an error.";
        console.warn("voice:", ev.error ?? ev);
        this.set({ error: message });
        break;
      }
    }
    this.update();
  }

  /** A transcript as it comes in, so the caption keeps up with the voice; the .done/.completed event replaces it. */
  private draft(d: { item: string; text: string }, ev: RealtimeEvent, key: "you" | "it"): void {
    if (typeof ev.delta !== "string") return;
    const item = ev.item_id ?? "";
    if (item !== d.item) {
      d.item = item;
      d.text = "";
    }
    d.text += ev.delta;
    if (d.text.trim()) this.set({ [key]: d.text.trim() });
  }

  /** Relay the model's call to the desk server, and its output back to the model. */
  private onToolCall(gen: number, ev: RealtimeEvent): void {
    const { call_id, name } = ev;
    if (!call_id || !name) return;
    let args: unknown = {};
    try {
      args = ev.arguments ? JSON.parse(ev.arguments) : {};
    } catch {}
    this.toolsInFlight++;
    const sent = desk<VoiceToolResponse>("/voice/tool", { method: "POST", body: JSON.stringify({ name, args }) })
      .then(
        (r) => {
          if (gen === this.gen && r.focus !== undefined) this.set({ focus: r.focus ?? undefined });
          return r.output;
        },
        (e: unknown) => `The desk could not run ${name}: ${e instanceof Error ? e.message : "it did not answer"}.`,
      )
      .then((output) => {
        if (gen !== this.gen) return false;
        this.send({ type: "conversation.item.create", item: { type: "function_call_output", call_id, output } });
        return true;
      })
      .finally(() => {
        if (gen !== this.gen) return;
        this.toolsInFlight--;
        this.update();
      });
    const key = ev.response_id ?? "";
    this.toolCalls.set(key, [...(this.toolCalls.get(key) ?? []), sent]);
  }

  private async onResponseDone(gen: number, r: NonNullable<RealtimeEvent["response"]>): Promise<void> {
    const id = r.id ?? "";
    this.responses.delete(id);
    if (this.session) this.set({ cost: this.snap.cost + usageCost(r.usage, this.session.prices) });
    if (this.session && r.usage) void this.reportUsage(gen, r.usage);
    if (r.status === "failed") this.set({ error: r.status_details?.error?.message ?? "OpenAI could not answer that." });
    const calls = this.toolCalls.get(id);
    if (!calls) return this.update();
    this.toolCalls.delete(id);
    this.followUps++;
    this.update();
    const sent = await Promise.all(calls);
    if (gen !== this.gen) return;
    this.followUps--;
    // One response.create for all of this response's outputs. If the person has started talking
    // (or a response is already coming), that response sees the outputs anyway.
    if (sent.some(Boolean) && !this.personSpeaking && !this.awaiting && !this.responses.size) {
      this.awaitResponse();
      this.send({ type: "response.create" });
    }
    this.update();
  }

  /** The desk server keeps the running total and hangs up at the spending limit. */
  private async reportUsage(gen: number, usage: RealtimeUsage): Promise<void> {
    try {
      const u = await desk<VoiceUsageResponse>("/voice/usage", { method: "POST", body: JSON.stringify({ model: this.session?.model, usage }) });
      if (gen !== this.gen) return;
      this.set({ spent: u.spent, budget: u.budget });
      if (u.over) this.fail(u.error ?? "Voice reached its spending limit.");
    } catch {
      // A missed report only leaves the desk's total one response short.
    }
  }

  // ------------------------------------------------------------ desk alerts

  private onAlert(gen: number, sessionId: string, kind: "needs" | "done", title: string): void {
    desk<VoiceAlertResponse>(`/voice/alert/${encodeURIComponent(sessionId)}?kind=${kind}`)
      .then(
        (r) => r.text,
        () => (kind === "needs" ? `${title} needs you.` : `${title} has finished.`),
      )
      .then((text) => {
        if (gen !== this.gen || !text) return;
        this.alerts.push({ sessionId, text });
        this.flushAlerts();
      });
  }

  /** Say queued alerts once nobody is talking and no response is running. */
  private flushAlerts(): void {
    if (!this.alerts.length || !this.open || this.dc?.readyState !== "open") return;
    if (this.personSpeaking || this.outputPlaying || this.responses.size || this.awaiting || this.toolsInFlight || this.followUps) return;
    const said = this.alerts.splice(0);
    for (const { text } of said)
      this.send({ type: "conversation.item.create", item: { type: "message", role: "system", content: [{ type: "input_text", text: `Desk alert: ${text}` }] } });
    // The card of the alert it is about to say (the first, if several came at once).
    this.set({ focus: said[0]!.sessionId });
    // Alert turns are not measured.
    this.closeTurn();
    this.awaitResponse();
    this.send({ type: "response.create" });
    this.set({ status: this.status() });
  }
}
