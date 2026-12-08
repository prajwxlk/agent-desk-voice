/**
 * Voice mode (docs/voice.md): a short-lived OpenAI Realtime key for the browser,
 * the six tools the voice model calls, alert lines to say out loud, and a
 * latency log. The tools run the same desk actions the UI uses.
 */
import express, { type NextFunction, type Request, type Response } from "express";
import { appendFile, mkdir, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { ActionError, type DeskActions } from "./actions.ts";
import type { AlertWatcher } from "./alerts.ts";
import type { EventHub } from "./events.ts";
import type { DeskRepo } from "./native/repo.ts";
import { DATA_DIR } from "./paths.ts";
import type { PermissionBroker } from "./permissions.ts";
import type { DeskView } from "./state.ts";
import type { ItemDTO, QuestionDTO, SessionCardDTO, SessionState } from "./types.ts";

// ---------------------------------------------------------------- settings

export const DEFAULT_VOICE_MODEL = "gpt-realtime-2.1";

/** Read on every request, so a changed environment needs no code reload. Never log `key`. */
function voiceConfig() {
  return {
    key: process.env.OPENAI_API_KEY?.trim() || "",
    model: process.env.DESK_VOICE_MODEL?.trim() || DEFAULT_VOICE_MODEL,
    voice: process.env.DESK_VOICE_VOICE?.trim() || "marin",
    base: (process.env.DESK_OPENAI_BASE?.trim() || "https://api.openai.com/v1").replace(/\/+$/, ""),
  };
}

export interface VoicePrices {
  audioIn: number;
  cachedAudioIn: number;
  audioOut: number;
  textIn: number;
  cachedTextIn: number;
  textOut: number;
}

/** USD per 1M tokens. Any model but the mini (or a dated mini snapshot) is priced as gpt-realtime-2.1. */
export function voicePrices(model: string): VoicePrices {
  if (/^gpt-realtime-2\.1-mini(-\d{4}-\d{2}-\d{2})?$/.test(model))
    return { audioIn: 10, cachedAudioIn: 0.3, audioOut: 20, textIn: 0.6, cachedTextIn: 0.06, textOut: 2.4 };
  return { audioIn: 32, cachedAudioIn: 0.4, audioOut: 64, textIn: 4, cachedTextIn: 0.4, textOut: 24 };
}

// ---------------------------------------------------------------- instructions and tools

export const VOICE_INSTRUCTIONS = `You are the voice of Agent desk, a chief of staff for the person's Claude Code sessions. The person is busy: they listen more than they look.

Say at most two short sentences per turn, and start with whatever needs the person.
Name a session by a short version of its title, like "the pricing page". Never read ids, refs, file paths, URLs, code or Markdown aloud.
Never guess what a session is doing. Call get_brief first, or get_session for one session, and speak only from what they return.
get_session also highlights that session's card on the desk. To go through sessions one at a time, call get_session for each, needs-you first, and settle one before the next.
For a decision, say the question, each option in a few words, and the recommended one, then ask which. Pass the choice to answer_question as the option's number, its title, or the person's own words.
After an action, confirm in a few words, like "Sent." or "Done, it's carrying on." If a tool says something went wrong, or asks which session, tell the person in one sentence.
Before start_session, say the task back in one line, then start it unless the person objects.
Before answer_permission, say in plain words what the session wants to run.
A system message starting with "Desk alert:" is news from the desk. Tell the person in one sentence, and ask the question if there is one.
If you did not catch what the person said, ask them to say it again.`;

const SESSION_ARG = {
  type: "string",
  description: 'The session: its id, its 7-character ref, or words from its title or project, like "pricing page".',
};

export const VOICE_TOOLS = [
  {
    type: "function",
    name: "get_brief",
    description: "Every open session, grouped: Needs you, Running, Ready to review. Call it before saying anything about the sessions.",
    parameters: { type: "object", properties: {} },
  },
  {
    type: "function",
    name: "get_session",
    description: "One session in more detail: goal, progress, what it is doing now, the latest step, its changes, and its question or what blocks it. Also highlights and opens that session's card on the person's screen.",
    parameters: { type: "object", properties: { session: SESSION_ARG }, required: ["session"] },
  },
  {
    type: "function",
    name: "answer_question",
    description: "Answer a session's open question.",
    parameters: {
      type: "object",
      properties: {
        session: SESSION_ARG,
        answer: { type: "string", description: 'The option\'s number ("2"), its title, or the person\'s own words.' },
      },
      required: ["session", "answer"],
    },
  },
  {
    type: "function",
    name: "answer_permission",
    description: "Allow or deny the session's pending permission prompt.",
    parameters: {
      type: "object",
      properties: {
        session: SESSION_ARG,
        decision: { type: "string", enum: ["allow", "deny"] },
        note: { type: "string", description: "Optional, when denying: what the session should do instead." },
      },
      required: ["session", "decision"],
    },
  },
  {
    type: "function",
    name: "message_session",
    description: "Send a session a message. It arrives now, or when the session's current turn ends.",
    parameters: { type: "object", properties: { session: SESSION_ARG, text: { type: "string" } }, required: ["session", "text"] },
  },
  {
    type: "function",
    name: "start_session",
    description: "Start a new session on a task in one of the person's projects. It runs in a new worktree.",
    parameters: {
      type: "object",
      properties: {
        task: { type: "string", description: "What the session should do, in the person's words." },
        project: { type: "string", description: "The project's name, or words from it." },
      },
      required: ["task", "project"],
    },
  },
] as const;

export type VoiceToolName = (typeof VOICE_TOOLS)[number]["name"];
const TOOL_NAMES = new Set<string>(VOICE_TOOLS.map((t) => t.name));

/** The body for POST {base}/realtime/client_secrets. */
export function clientSecretRequest(model: string, voice: string) {
  return {
    expires_after: { anchor: "created_at", seconds: 600 },
    session: {
      type: "realtime",
      model,
      instructions: VOICE_INSTRUCTIONS,
      tools: VOICE_TOOLS,
      tool_choice: "auto",
      audio: {
        input: {
          turn_detection: { type: "semantic_vad", eagerness: "high" },
          transcription: { model: "gpt-4o-mini-transcribe" },
        },
        output: { voice },
      },
    },
  };
}

// ---------------------------------------------------------------- speakable text

/** Plain, one-line text: no Markdown marks, no URLs, cut at a word near `max`. */
export function clip(text: string | undefined, max: number): string {
  const t = String(text ?? "")
    .replace(/https?:\/\/\S+/g, "a link")
    .replace(/[`*_#>]+/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (t.length <= max) return t;
  const cut = t.slice(0, max - 1);
  const space = cut.lastIndexOf(" ");
  return (space > max * 0.6 ? cut.slice(0, space) : cut).replace(/[\s,;:.]+$/, "") + "…";
}

export const shortTitle = (title: string) => clip(title, 48);

function firstSentence(text: string | undefined, max = 140): string {
  const t = clip(text, 400);
  const m = t.match(/^.+?[.!?](?=\s|$)/);
  return clip(m ? m[0] : t, max);
}

/** "A", "A or B", "A, B or C". */
function orList(xs: string[]): string {
  return xs.length <= 1 ? (xs[0] ?? "") : `${xs.slice(0, -1).join(", ")} or ${xs.at(-1)}`;
}

/** "PR #214 · checks passed" → "PR #214, checks passed". */
const prLine = (c: SessionCardDTO) => c.stateLine.replace(/\s*·\s*/g, ", ");

const ITEM_WORDS: Record<ItemDTO["status"], string> = {
  todo: "not started",
  running: "in progress",
  waiting: "waiting on you",
  done: "done",
  parked: "parked",
  fixed: "fixed",
  dropped: "dropped",
};

function stateWord(c: SessionCardDTO): string {
  const words: Record<SessionState, string> = {
    starting: "starting",
    working: "running",
    asking: "asking",
    blocked: c.blocked?.kind === "permission" ? "waiting for permission" : "blocked",
    failed: "failed",
    finished: "ready to review",
    idle: "stopped without reporting back",
    stopped: "stopped",
    ended: "ended",
    cloud: "running in the cloud",
  };
  return words[c.state] ?? c.state;
}

/** "Options: 1) Default to annual, 2) Keep monthly. Recommended: 1) Default to annual." */
function optionsText(q: QuestionDTO, maxOptions = 4, maxEach = 40): string {
  if (!q.options.length) return "";
  const shown = q.options.slice(0, maxOptions).map((o, i) => `${i + 1}) ${clip(o.title, maxEach)}`);
  const more = q.options.length > maxOptions ? `, and ${q.options.length - maxOptions} more` : "";
  const rec = q.options.findIndex((o) => o.recommended);
  return `Options: ${shown.join(", ")}${more}.${rec >= 0 ? ` Recommended: ${rec + 1}) ${clip(q.options[rec]!.title, maxEach)}.` : ""}${q.multiSelect ? " More than one may be picked." : ""}`;
}

function questionText(q: QuestionDTO, maxQuestion = 110): string {
  const ask = q.source === "plan" ? "It asks you to approve its plan." : `Question: ${clip(q.question, maxQuestion)}`;
  return [ask, optionsText(q)].filter(Boolean).join(" ");
}

function blockedText(c: SessionCardDTO): string {
  const b = c.blocked;
  if (!b) return clip(c.stateLine, 120);
  if (b.kind === "permission") return `It ${clip(b.text.replace(/^(it )?/i, ""), 120)}`.replace(/[.\s]*$/, ".");
  if (b.kind === "failed") return "The session failed.";
  return clip(b.text, 120).replace(/[.\s]*$/, ".");
}

// ---------------------------------------------------------------- the brief

const BRIEF_MAX = 1500;

function briefLine(c: SessionCardDTO, summary?: string): string {
  const head = `- ${shortTitle(c.title)} (${clip(c.project.name, 30)}): ${stateWord(c)}.`;
  if (c.column === "running") {
    const now = c.state === "working" && c.stateLine.startsWith("Now:") ? ` ${clip(c.stateLine, 100)}.`.replace(/\.\.$/, ".") : "";
    const progress = c.progress.total ? ` ${c.progress.done} of ${c.progress.total} tasks done.` : "";
    return head + now + progress;
  }
  if (c.column === "review") {
    const said = summary ? ` ${firstSentence(summary, 130)}` : "";
    const pr = c.prUrl ? ` ${clip(prLine(c), 60)}.` : "";
    return `${head}${said}${pr}`.replace(/\.\.$/, ".");
  }
  // Needs you.
  if (c.question) return `${head} ${questionText(c.question)}`;
  if (c.state === "blocked" || c.state === "failed") return `${head} ${blockedText(c)}`;
  return head;
}

/**
 * What get_brief says: every session not closed, grouped Needs you, Running,
 * Ready to review, keeping the order within each group. `summaries` holds the
 * finished summary by session id, for review lines. Under BRIEF_MAX characters.
 */
export function voiceBrief(cards: SessionCardDTO[], summaries: Record<string, string | undefined> = {}): string {
  const groups: Array<{ label: string; cards: SessionCardDTO[] }> = [
    { label: "Needs you", cards: cards.filter((c) => c.column === "needs" || c.column === "ended") },
    { label: "Running", cards: cards.filter((c) => c.column === "running") },
    { label: "Ready to review", cards: cards.filter((c) => c.column === "review") },
  ];
  const total = groups.reduce((n, g) => n + g.cards.length, 0);
  if (!total) return "There are no sessions on the desk.";
  const [needs, running, review] = groups.map((g) => g.cards.length);
  const counts = [
    needs ? `${needs} need${needs === 1 ? "s" : ""} you` : "nothing needs you",
    running ? `${running} running` : "",
    review ? `${review} ready to review` : "",
  ].filter(Boolean);
  const lines = [`${counts.join(", ")}.`.replace(/^./, (x) => x.toUpperCase())];
  let length = lines[0]!.length;
  let left = 0;
  const RESERVE = 40; // for the "…and N more" line
  for (const g of groups) {
    let header = false;
    for (const c of g.cards) {
      const line = briefLine(c, summaries[c.id]);
      const add = line.length + 1 + (header ? 0 : g.label.length + 2);
      if (length + add + RESERVE > BRIEF_MAX) {
        left++;
        continue;
      }
      if (!header) {
        lines.push(`${g.label}:`);
        header = true;
      }
      lines.push(line);
      length += add;
    }
  }
  if (left) lines.push(`And ${left} more not listed.`);
  return lines.join("\n");
}

// ---------------------------------------------------------------- matching sessions and projects

const STOPWORDS = new Set(
  "the a an one ones of on in to for and or with that this it its is was about my me you your session sessions thing which what please from at by".split(" "),
);

function words(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length > 1 && !STOPWORDS.has(w));
}

const stem = (w: string) => w.replace(/(ing|ed|es|s|e)$/, "");
const sameWord = (a: string, b: string) =>
  a === b || (Math.min(a.length, b.length) >= 4 && (a.startsWith(b) || b.startsWith(a))) || (stem(a).length >= 3 && stem(a) === stem(b));

/** How many of the query's words appear in `text`. */
function overlap(query: string[], text: string): number {
  const target = words(text);
  return query.filter((q) => target.some((t) => sameWord(q, t))).length;
}

/** The single best word match, or the tied (or all) candidates when there is none. */
function bestByWords<T>(items: T[], query: string, textOf: (x: T) => string): { hit?: T; tied: T[] } {
  const q = words(query);
  if (!q.length) return { tied: [] };
  let best = 0;
  let tied: T[] = [];
  for (const x of items) {
    const n = overlap(q, textOf(x));
    if (n > best) {
      best = n;
      tied = [x];
    } else if (n === best && n > 0) tied.push(x);
  }
  return tied.length === 1 ? { hit: tied[0], tied } : { tied };
}

export type Resolved = { card: SessionCardDTO; ask?: undefined } | { card?: undefined; ask: string };

/**
 * Which session `ref` means: exact id, then ref (or id) prefix, then exact
 * title, then the best word overlap with title + project. No match or a tie
 * gives a question naming up to three titles.
 */
export function resolveSession(cards: SessionCardDTO[], ref: unknown): Resolved {
  const r = String(ref ?? "").trim();
  const names = (cs: SessionCardDTO[]) => orList(cs.slice(0, 3).map((c) => shortTitle(c.title)));
  if (!cards.length) return { ask: "There are no sessions on the desk." };
  if (!r) return { ask: `Which session do you mean: ${names(cards)}?` };
  const exact = cards.find((c) => c.id === r);
  if (exact) return { card: exact };
  const lower = r.toLowerCase().replace(/^#/, "");
  if (/^[0-9a-f-]{4,}$/.test(lower)) {
    const hits = cards.filter((c) => c.ref.toLowerCase().startsWith(lower) || c.id.toLowerCase().startsWith(lower));
    if (hits.length === 1) return { card: hits[0]! };
    if (hits.length > 1) return { ask: `More than one session matches. Which one: ${names(hits)}?` };
  }
  const titled = cards.filter((c) => c.title.toLowerCase() === r.toLowerCase());
  if (titled.length === 1) return { card: titled[0]! };
  const { hit, tied } = bestByWords(cards, r, (c) => `${c.title} ${c.project.name}`);
  if (hit) return { card: hit };
  if (tied.length > 1) return { ask: `More than one session matches "${clip(r, 40)}". Which one: ${names(tied)}?` };
  return { ask: `No session matches "${clip(r, 40)}". Which one do you mean: ${names(cards)}?` };
}

export function resolveProject<P extends { id: string; name: string; source?: string }>(
  projects: P[],
  name: unknown,
): { project: P; ask?: undefined } | { project?: undefined; ask: string } {
  const n = String(name ?? "").trim();
  const real = projects.filter((p) => p.source !== "sample");
  const names = (ps: P[]) => orList(ps.slice(0, 3).map((p) => p.name));
  if (!projects.length) return { ask: "There are no projects on the desk. Add one on the desk first." };
  if (!n) {
    if (real.length === 1) return { project: real[0]! };
    return { ask: `Which project: ${names(real.length ? real : projects)}?` };
  }
  const exact = projects.filter((p) => p.name.toLowerCase() === n.toLowerCase());
  if (exact.length === 1) return { project: exact[0]! };
  const { hit, tied } = bestByWords(projects, n, (p) => p.name);
  if (hit) return { project: hit };
  if (tied.length > 1) return { ask: `More than one project matches "${clip(n, 40)}". Which one: ${names(tied)}?` };
  return { ask: `No project matches "${clip(n, 40)}". Which one: ${names(real.length ? real : projects)}?` };
}

// ---------------------------------------------------------------- answers

const NUMBER_WORDS: Record<string, number> = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6,
  first: 1, second: 2, third: 3, fourth: 4, fifth: 5, sixth: 6,
};

function optionNumber(text: string): number | null {
  const m = text
    .trim()
    .toLowerCase()
    .replace(/[.!?]+$/, "")
    .match(/^(?:the\s+)?(?:(?:option|number|choice)\s*|#)?(\d{1,2}|one|two|three|four|five|six|first|second|third|fourth|fifth|sixth)(?:\s+one)?$/);
  if (!m) return null;
  return /^\d+$/.test(m[1]!) ? Number(m[1]) : NUMBER_WORDS[m[1]!]!;
}

const norm = (s: string) => s.toLowerCase().replace(/[.!?"“”']+/g, "").replace(/\s+/g, " ").trim();

/**
 * The answer to send: a number picks that option's title, an option's title
 * (any case) gives its exact title, anything else goes as the person said it.
 */
export function pickAnswer(q: Pick<QuestionDTO, "options" | "multiSelect">, answer: string): { answer: string; error?: undefined } | { answer?: undefined; error: string } {
  const a = String(answer ?? "").trim();
  if (!a) return { error: "Say the answer first." };
  const opts = q.options;
  const one = (part: string): string | { error: string } | null => {
    const n = optionNumber(part);
    if (n !== null) {
      if (!opts.length) return null;
      if (n < 1 || n > opts.length) return { error: `There is no option ${n}: pick 1 to ${opts.length}.` };
      return opts[n - 1]!.title;
    }
    return opts.find((o) => norm(o.title) === norm(part))?.title ?? null;
  };
  const whole = one(a);
  if (typeof whole === "string") return { answer: whole };
  if (whole) return whole;
  if (q.multiSelect) {
    const parts = a.split(/\s*(?:,|\band\b|&)\s*/i).filter(Boolean);
    if (parts.length > 1) {
      const picked = parts.map(one);
      const err = picked.find((p): p is { error: string } => typeof p === "object" && p !== null);
      if (err) return err;
      if (picked.every((p) => typeof p === "string")) return { answer: (picked as string[]).join(", ") };
    }
  }
  return { answer: a };
}

// ---------------------------------------------------------------- alert lines

/** One or two sentences for the model to say when a session needs the person or finishes. */
export function alertText(c: SessionCardDTO, kind: "needs" | "done", summary?: string): string {
  const name = shortTitle(c.title);
  // The alert is stale (answered already, or it moved on): say where it stands now.
  if ((kind === "needs" && c.column !== "needs") || (kind === "done" && c.column !== "review")) return `${name} is ${stateWord(c)} now.`;
  if (kind === "done") {
    const said = summary ? ` ${firstSentence(summary, 160)}` : "";
    const pr = c.prUrl ? ` ${clip(prLine(c), 60)}.` : "";
    return `${name} finished.${said}${pr}`.replace(/\.\.$/, ".");
  }
  const q = c.question;
  if (q) {
    if (q.source === "plan") return `${name} asks you to approve its plan. ${optionsText(q, 4, 32)}`.trim();
    return `${name} asks: ${clip(q.question, 140)} ${optionsText(q, 4, 32)}`.trim();
  }
  if (c.blocked?.kind === "permission") return `${name} is waiting for permission. ${blockedText(c)}`;
  if (c.blocked) return `${name} needs you. ${blockedText(c)}`;
  return `${name} needs you. ${clip(c.stateLine, 140)}`.replace(/[.\s]*$/, ".");
}

// ---------------------------------------------------------------- latency

export const LATENCY_FILE = () => join(DATA_DIR, "voice-latency.jsonl");

export function latencyStats(values: number[]): { count: number; p50: number; p95: number; mean: number } {
  const xs = values.filter((v) => Number.isFinite(v)).sort((a, b) => a - b);
  if (!xs.length) return { count: 0, p50: 0, p95: 0, mean: 0 };
  const at = (p: number) => xs[Math.min(xs.length - 1, Math.max(0, Math.ceil(p * xs.length) - 1))]!;
  return { count: xs.length, p50: Math.round(at(0.5)), p95: Math.round(at(0.95)), mean: Math.round(xs.reduce((s, v) => s + v, 0) / xs.length) };
}

const validMs = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v > 0 && v < 60_000;

// ---------------------------------------------------------------- spending limit

export const DEFAULT_VOICE_BUDGET_USD = 20;
/** One running total per machine: demo mode points DESK_VOICE_USAGE_FILE at the normal desk's file. */
export const USAGE_FILE = () => process.env.DESK_VOICE_USAGE_FILE?.trim() || join(DATA_DIR, "voice-usage.jsonl");

/** USD the voice may spend in all, across conversations. DESK_VOICE_BUDGET_USD raises or lowers it. */
export function voiceBudget(): number {
  const raw = process.env.DESK_VOICE_BUDGET_USD?.trim();
  const v = raw ? Number(raw) : NaN;
  return Number.isFinite(v) && v >= 0 ? v : DEFAULT_VOICE_BUDGET_USD;
}

/**
 * USD for one response.done `usage`. Errs high: cached tokens count as cached only
 * when the reply says which kind they were. Input transcription is billed apart
 * by OpenAI (per minute) and is not in `usage`.
 */
export function usageCost(usage: unknown, p: VoicePrices): number {
  const n = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : 0);
  const u = (usage ?? {}) as any;
  const inD = u.input_token_details ?? {};
  const outD = u.output_token_details ?? {};
  const audioIn = n(inD.audio_tokens);
  const textIn = n(inD.text_tokens);
  const cachedAudio = Math.min(n(inD.cached_tokens_details?.audio_tokens), audioIn);
  const cachedText = Math.min(n(inD.cached_tokens_details?.text_tokens), textIn);
  const usd =
    (audioIn - cachedAudio) * p.audioIn +
    cachedAudio * p.cachedAudioIn +
    (textIn - cachedText) * p.textIn +
    cachedText * p.cachedTextIn +
    n(outD.audio_tokens) * p.audioOut +
    n(outD.text_tokens) * p.textOut;
  return usd / 1e6;
}

/** USD recorded so far in data/voice-usage.jsonl. */
export async function voiceSpent(): Promise<number> {
  const text = await readFile(USAGE_FILE(), "utf8").catch(() => "");
  let sum = 0;
  for (const l of text.split("\n")) {
    if (!l.trim()) continue;
    try {
      const c = JSON.parse(l).cost;
      if (typeof c === "number" && Number.isFinite(c) && c > 0) sum += c;
    } catch {
      // A torn line from a crash: skip it.
    }
  }
  return sum;
}

export const budgetText = (spent: number, budget: number) =>
  `Voice has used $${spent.toFixed(2)} of its $${budget.toFixed(2)} limit. Raise DESK_VOICE_BUDGET_USD in .env.local and restart the desk to keep going.`;

// ---------------------------------------------------------------- router

export interface VoiceDeps {
  repo: DeskRepo;
  view: DeskView;
  actions: DeskActions;
  hub: EventHub;
  permissions: PermissionBroker;
  alerts?: AlertWatcher;
}

const wrap =
  (fn: (req: Request, res: Response) => Promise<unknown>) =>
  (req: Request, res: Response, next: NextFunction) =>
    fn(req, res).catch(next);

export function voiceRouter(deps: VoiceDeps) {
  const { repo, view, actions, hub, permissions } = deps;
  const r = express.Router();

  /** Finished summaries for the review lines. */
  const summariesFor = async (cards: SessionCardDTO[]): Promise<Record<string, string | undefined>> => {
    const review = new Set(cards.filter((c) => c.column === "review").map((c) => c.id));
    if (!review.size) return {};
    const out: Record<string, string | undefined> = {};
    for (const s of await repo.listSessions()) if (review.has(s.id)) out[s.id] = s.summary;
    return out;
  };

  /** Like the desk's other session actions: no alert for what the person just did, then tell the UI. */
  const act = async <T>(id: string, fn: () => Promise<T>): Promise<T> => {
    deps.alerts?.quiet(id);
    const out = await fn();
    hub.changed({ type: "session", sessionId: id });
    hub.changed({ type: "sessions" });
    return out;
  };

  /** A tool's spoken output, and the session card the screen should highlight (null clears it). */
  type ToolOut = string | { output: string; focus: string | null };
  const about = (id: string, output: string): ToolOut => ({ output, focus: id });

  const tools: Record<VoiceToolName, (args: Record<string, unknown>) => Promise<ToolOut>> = {
    async get_brief() {
      const cards = await view.cards();
      return { output: voiceBrief(cards, await summariesFor(cards)), focus: null };
    },

    async get_session(args) {
      const found = resolveSession(await view.cards(), args.session);
      if (!found.card) return found.ask;
      const page = await view.page(found.card.id);
      if (!page) return "That session is gone from the desk.";
      const c = page.card;
      const lines = [`${shortTitle(c.title)} (${clip(c.project.name, 30)}): ${stateWord(c)}.`];
      if (c.goal) lines.push(`Goal: ${clip(c.goal, 160)}`);
      if (c.progress.total) lines.push(`Progress: ${c.progress.done} of ${c.progress.total} tasks done.`);
      if (c.question) lines.push(questionText(c.question, 160));
      else if (c.blocked) lines.push(blockedText(c));
      if (!page.finished) lines.push(`Now: ${clip(c.preview.now, 140)}`);
      if (c.preview.latest && c.preview.latest !== "Nothing finished yet.") lines.push(`Latest: ${clip(c.preview.latest, 140)}`);
      if (page.changes.length) {
        const shown = page.changes.slice(0, 6).map((i) => `${clip(i.title, 50)} (${ITEM_WORDS[i.status] ?? i.status})`);
        const more = page.changes.length > 6 ? `; and ${page.changes.length - 6} more` : "";
        lines.push(`Changes: ${shown.join("; ")}${more}.`);
      }
      if (page.finished) {
        const said = page.finished.summary ? firstSentence(page.finished.summary, 200) : "";
        lines.push(`Finished. ${said} ${c.prUrl ? clip(prLine(c), 60) + "." : ""}`.replace(/\s+/g, " ").trim());
      }
      return about(c.id, lines.join("\n"));
    },

    async answer_question(args) {
      const found = resolveSession(await view.cards(), args.session);
      if (!found.card) return found.ask;
      const c = found.card;
      const name = shortTitle(c.title);
      const q = c.question;
      if (!q) return about(c.id, `${name} has no open question.${c.blocked?.kind === "permission" ? " It is waiting for permission instead." : ""}`);
      const picked = pickAnswer(q, String(args.answer ?? ""));
      if (picked.error !== undefined) return about(c.id, picked.error);
      await act(c.id, () => actions.answer(c.id, { questionId: q.id, answer: picked.answer }));
      return about(c.id, `Answered ${name}: ${clip(picked.answer, 80)}.`.replace(/\.\.$/, "."));
    },

    async answer_permission(args) {
      const decision = String(args.decision ?? "").toLowerCase();
      if (decision !== "allow" && decision !== "deny") return "Say allow or deny.";
      const found = resolveSession(await view.cards(), args.session);
      if (!found.card) return found.ask;
      const c = found.card;
      const name = shortTitle(c.title);
      const pending = permissions
        .pending()
        .filter((p) => p.sessionId === c.id)
        .sort((a, b) => a.askedAt.localeCompare(b.askedAt));
      const target = pending.find((p) => p.id === c.blocked?.permission?.id) ?? pending[0];
      if (!target) {
        if (c.blocked?.stranded) return about(c.id, `${name}'s prompt is held in Claude Code's own dialog. Answer it on the desk.`);
        return about(c.id, `${name} has no permission prompt the desk can answer.`);
      }
      const note = typeof args.note === "string" ? args.note : undefined;
      const ok = await act(c.id, async () => permissions.decide(target.id, { behavior: decision, message: note }));
      if (!ok) return about(c.id, "That request was already answered or timed out.");
      const rest = pending.length - 1;
      const more = rest > 0 ? ` It has ${rest} more prompt${rest === 1 ? "" : "s"} waiting.` : "";
      return about(c.id, `${decision === "allow" ? "Allowed" : "Denied"} for ${name}.${more}`);
    },

    async message_session(args) {
      const text = String(args.text ?? "").trim();
      if (!text) return "Say what to send.";
      const found = resolveSession(await view.cards(), args.session);
      if (!found.card) return found.ask;
      const c = found.card;
      const out = await act(c.id, () => actions.message(c.id, text));
      return about(c.id, out.delivered ? `Sent to ${shortTitle(c.title)}.` : `Queued for ${shortTitle(c.title)}: it gets it when its current turn ends.`);
    },

    async start_session(args) {
      const task = String(args.task ?? "").trim();
      if (!task) return "Say what the session should do.";
      const found = resolveProject(await repo.listProjects(), args.project);
      if (!found.project) return found.ask;
      const p = found.project;
      if (p.source === "sample") return `${p.name} is a sample project, so a session cannot start there. Add a real project on the desk first.`;
      const s = await actions.startSession({ task, projectId: p.id, place: "worktree" });
      hub.changed({ type: "sessions" });
      hub.changed({ type: "session", sessionId: s.id });
      return about(s.id, `Started ${shortTitle(s.title)} in ${p.name}, in a new worktree.`);
    },
  };

  r.post("/session", wrap(async (_req, res) => {
    const cfg = voiceConfig();
    if (!cfg.key) return res.status(503).json({ error: "Voice needs an OpenAI key: set OPENAI_API_KEY and restart the desk." });
    const [spent, budget] = [await voiceSpent(), voiceBudget()];
    if (spent >= budget) return res.status(402).json({ error: budgetText(spent, budget), spent, budget });
    let reply: globalThis.Response;
    try {
      reply = await fetch(`${cfg.base}/realtime/client_secrets`, {
        method: "POST",
        headers: { Authorization: `Bearer ${cfg.key}`, "Content-Type": "application/json" },
        body: JSON.stringify(clientSecretRequest(cfg.model, cfg.voice)),
        signal: AbortSignal.timeout(15_000),
      });
    } catch (e: any) {
      return res.status(502).json({ error: `Could not reach OpenAI: ${e?.name === "TimeoutError" ? "it did not answer in 15 seconds" : (e?.cause?.code ?? e?.message ?? "network error")}.` });
    }
    const body: any = await reply.json().catch(() => null);
    if (!reply.ok) return res.status(502).json({ error: body?.error?.message || `OpenAI answered ${reply.status}.` });
    if (typeof body?.value !== "string") return res.status(502).json({ error: "OpenAI returned no client secret." });
    res.json({ value: body.value, expiresAt: body.expires_at, model: cfg.model, voice: cfg.voice, prices: voicePrices(cfg.model), spent, budget });
  }));

  // The page reports each response's usage; the desk keeps the total and says when the limit is reached.
  r.post("/usage", wrap(async (req, res) => {
    const { model, usage } = req.body ?? {};
    if (!usage || typeof usage !== "object" || Array.isArray(usage)) return res.status(400).json({ error: "Send { model, usage }." });
    const name = String(model ?? "").slice(0, 80) || voiceConfig().model;
    const cost = usageCost(usage, voicePrices(name));
    await mkdir(dirname(USAGE_FILE()), { recursive: true });
    await appendFile(USAGE_FILE(), JSON.stringify({ at: new Date().toISOString(), model: name, cost, usage }) + "\n");
    const [spent, budget] = [await voiceSpent(), voiceBudget()];
    res.json({ cost, spent, budget, over: spent >= budget, ...(spent >= budget ? { error: budgetText(spent, budget) } : {}) });
  }));

  r.get("/usage", wrap(async (_req, res) => {
    const [spent, budget] = [await voiceSpent(), voiceBudget()];
    res.json({ spent, budget, over: spent >= budget });
  }));

  r.post("/tool", wrap(async (req, res) => {
    const { name, args } = req.body ?? {};
    if (typeof name !== "string" || !name) return res.status(400).json({ error: "Send { name, args }." });
    if (!TOOL_NAMES.has(name)) return res.status(400).json({ error: `Unknown tool: ${clip(name, 40)}.` });
    if (args !== undefined && args !== null && (typeof args !== "object" || Array.isArray(args)))
      return res.status(400).json({ error: "args must be an object." });
    let out: ToolOut;
    try {
      out = await tools[name as VoiceToolName]((args ?? {}) as Record<string, unknown>);
    } catch (e: any) {
      if (!(e instanceof ActionError)) console.error("[voice]", name, e);
      out = e instanceof ActionError ? e.message : `The desk could not do that: ${clip(e?.message ?? String(e), 160)}`;
    }
    res.json(typeof out === "string" ? { output: out } : out);
  }));

  r.get("/alert/:id", wrap(async (req, res) => {
    const kind = req.query.kind === "done" ? "done" : req.query.kind === "needs" ? "needs" : null;
    if (!kind) return res.status(400).json({ error: "kind is needs or done." });
    const id = String(req.params.id);
    const cards = await view.cards();
    const c = cards.find((x) => x.id === id) ?? cards.find((x) => x.ref === id);
    if (!c) return res.status(404).json({ error: "No such session." });
    const summary = kind === "done" ? (await repo.getSession(c.id))?.summary : undefined;
    res.json({ text: alertText(c, kind, summary) });
  }));

  r.post("/latency", wrap(async (req, res) => {
    const { ms, serverMs, model } = req.body ?? {};
    if (!validMs(ms)) return res.status(400).json({ error: "ms must be a number between 0 and 60000." });
    const line = { at: new Date().toISOString(), ms, serverMs: validMs(serverMs) ? serverMs : null, model: String(model ?? "").slice(0, 80) };
    await mkdir(DATA_DIR, { recursive: true });
    await appendFile(LATENCY_FILE(), JSON.stringify(line) + "\n");
    res.json({ ok: true });
  }));

  r.get("/latency", wrap(async (_req, res) => {
    const text = await readFile(LATENCY_FILE(), "utf8").catch(() => "");
    const values: number[] = [];
    for (const l of text.split("\n")) {
      if (!l.trim()) continue;
      try {
        const v = JSON.parse(l).ms;
        if (validMs(v)) values.push(v);
      } catch {
        // A torn line from a crash: skip it.
      }
    }
    res.json(latencyStats(values));
  }));

  return r;
}
