"use client";
/**
 * The web app's only way out: the desk server, through the /api rewrite.
 * Reads are cached with TanStack Query; /api/stream says what changed.
 */
import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import type {
  ActivityDTO, ConsoleEntry, ConsoleEvent, NoteDTO, PermissionDTO, PermissionMode, ProjectDTO, SessionCardDTO, SessionPageDTO, StreamEvent,
} from "@server/types";
import { beep, electSoundLeader, unlockAudioOnFirstGesture } from "@/lib/sound";

export type { ActivityDTO, ConsoleEntry, NoteDTO, PermissionMode, ProjectDTO, SessionCardDTO, SessionPageDTO };

export interface McpServer {
  name: string;
  target: string;
  status: "connected" | "needs-auth" | "failed" | "unknown";
  statusText: string;
}
export interface Plugin {
  id: string;
  version?: string;
  scope?: string;
  enabled?: boolean;
  installPath?: string;
  errors?: string[];
}
export interface Marketplace {
  name: string;
  source?: string;
  repo?: string;
  path?: string;
}
export interface SkillEntry {
  kind: "skill" | "command" | "agent";
  name: string;
  description: string;
  from: string;
  path: string;
}
export interface ClaudeOverview {
  version: string | null;
  bundledVersion: string | null;
  sessionBin: "bundled" | "custom";
  auth: { loggedIn: boolean; method: string | null; email: string | null; org: string | null; plan: string | null };
}

export class ApiError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`/api${path}`, {
    ...init,
    headers: { "Content-Type": "application/json", ...(init?.headers ?? {}) },
  });
  const text = await res.text();
  const body = text ? JSON.parse(text) : {};
  if (!res.ok) throw new ApiError(body.error ?? `${res.status} ${res.statusText}`, res.status);
  return body as T;
}

export const api = {
  sessions: () => call<{ cards: SessionCardDTO[]; projects: ProjectDTO[]; permissionMode: PermissionMode }>("/sessions"),
  session: (id: string) => call<SessionPageDTO>(`/sessions/${id}`),
  context: () => call<NoteDTO[]>("/context"),
  projects: () => call<ProjectDTO[]>("/projects"),
  permissions: () => call<Array<PermissionDTO & { sessionId: string }>>("/permissions"),
  start: (b: { task: string; projectId: string; place: string; permissionMode?: PermissionMode }) => call<{ id: string }>("/sessions", { method: "POST", body: JSON.stringify(b) }),
  answer: (id: string, b: { questionId?: string; answer: string }) => call(`/sessions/${id}/answer`, { method: "POST", body: JSON.stringify(b) }),
  message: (id: string, text: string) => call<{ delivered: boolean; queued: boolean }>(`/sessions/${id}/message`, { method: "POST", body: JSON.stringify({ text }) }),
  change: (id: string, text: string) => call(`/sessions/${id}/change`, { method: "POST", body: JSON.stringify({ text }) }),
  merge: (id: string) => call<{ opened?: string; merged?: boolean }>(`/sessions/${id}/merge`, { method: "POST" }),
  stop: (id: string) => call(`/sessions/${id}/stop`, { method: "POST" }),
  close: (id: string) => call(`/sessions/${id}/close`, { method: "POST" }),
  retry: (id: string) => call(`/sessions/${id}/retry`, { method: "POST" }),
  startItem: (id: string, where: string) => call<{ sessionId: string; sample?: boolean }>(`/items/${id}/start`, { method: "POST", body: JSON.stringify({ where }) }),
  reviewShot: (id: string, reviewed: "looks-right" | "change-asked") => call(`/shots/${id}/review`, { method: "POST", body: JSON.stringify({ reviewed }) }),
  addNote: (b: { body: string; title?: string; scope: string; scopeId?: string }) => call<{ id: string }>("/context", { method: "POST", body: JSON.stringify(b) }),
  removeNote: (id: string) => call(`/context/${id}`, { method: "DELETE" }),
  addProject: (b: { name?: string; mode: "new" | "clone" | "link"; url?: string; path?: string }) => call<ProjectDTO>("/projects", { method: "POST", body: JSON.stringify(b) }),
  pickFolder: () => call<{ path?: string }>("/pick-folder", { method: "POST" }),
  permission: (id: string, b: { decision: "allow" | "deny"; option?: number; input?: unknown; message?: string }) =>
    call(`/permissions/${id}`, { method: "POST", body: JSON.stringify(b) }),
  answerStranded: (id: string, b: { decision: "allow" | "deny"; message?: string }) => call(`/sessions/${id}/stranded`, { method: "POST", body: JSON.stringify(b) }),
  setMode: (id: string, permissionMode: PermissionMode) => call<{ permissionMode: PermissionMode }>(`/sessions/${id}/mode`, { method: "POST", body: JSON.stringify({ permissionMode }) }),
  // --- claims ---
  letEdit: (id: string, fileId: string) => call<{ ok: true; path: string }>(`/sessions/${id}/let-edit`, { method: "POST", body: JSON.stringify({ fileId }) }),

  // The Console: what a terminal does.
  console: (id: string) => call<ConsoleEntry[]>(`/sessions/${id}/console`),
  send: (id: string, text: string, images?: Array<{ mediaType: string; data: string }>) =>
    call<{ sent: boolean }>(`/sessions/${id}/send`, { method: "POST", body: JSON.stringify({ text, images }) }),
  command: (id: string, text: string) =>
    call<{ sent?: boolean; route?: "send" | "desk" | "terminal"; name?: string; args?: string; terminalCommand?: string; result?: any }>(`/sessions/${id}/command`, {
      method: "POST",
      body: JSON.stringify({ text }),
    }),
  bash: (id: string, command: string) => call<{ code: number; output: string }>(`/sessions/${id}/bash`, { method: "POST", body: JSON.stringify({ command }) }),
  interrupt: (id: string) => call(`/sessions/${id}/interrupt`, { method: "POST" }),
  setModel: (id: string, model: string) => call(`/sessions/${id}/model`, { method: "POST", body: JSON.stringify({ model }) }),
  end: (id: string) => call<{ ended: boolean; command: string }>(`/sessions/${id}/end`, { method: "POST" }),
  reload: (id: string) => call(`/sessions/${id}/reload`, { method: "POST" }),
  rewind: (id: string, uuid: string, dryRun: boolean) =>
    call<{ canRewind: boolean; error?: string; filesChanged?: string[]; insertions?: number; deletions?: number }>(`/sessions/${id}/rewind`, {
      method: "POST",
      body: JSON.stringify({ uuid, dryRun }),
    }),
  contextUsage: (id: string) => call<{ totalTokens?: number; maxTokens?: number; percentage?: number }>(`/sessions/${id}/context`),
  sessionMcp: (id: string) => call<Array<{ name: string; status: string; error?: string }>>(`/sessions/${id}/mcp`),
  sessionMcpAction: (id: string, name: string, action: "reconnect" | "enable" | "disable") =>
    call(`/sessions/${id}/mcp`, { method: "POST", body: JSON.stringify({ name, action }) }),
  files: (id: string, q: string) => call<string[]>(`/sessions/${id}/files?q=${encodeURIComponent(q)}`),

  // Claude Code itself.
  claudeOverview: () => call<ClaudeOverview>("/claude/overview"),
  login: () => call("/claude/auth/login", { method: "POST" }),
  mcpList: (projectId?: string) => call<McpServer[]>(`/claude/mcp${projectId ? `?projectId=${projectId}` : ""}`),
  mcpAdd: (b: { name: string; transport: string; target: string; scope: string; projectId?: string; env?: Record<string, string>; headers?: Record<string, string> }) =>
    call("/claude/mcp", { method: "POST", body: JSON.stringify(b) }),
  mcpRemove: (name: string, projectId?: string) => call(`/claude/mcp/${encodeURIComponent(name)}${projectId ? `?projectId=${projectId}` : ""}`, { method: "DELETE" }),
  mcpLogin: (name: string, projectId?: string) => call(`/claude/mcp/${encodeURIComponent(name)}/login`, { method: "POST", body: JSON.stringify({ projectId }) }),
  plugins: () => call<Plugin[]>("/claude/plugins"),
  pluginsAvailable: () => call<any[]>("/claude/plugins/available"),
  pluginAction: (action: "install" | "uninstall" | "enable" | "disable" | "update", id: string) =>
    call<{ reloaded: number }>(`/claude/plugins/${action}`, { method: "POST", body: JSON.stringify({ id }) }),
  marketplaces: () => call<Marketplace[]>("/claude/marketplaces"),
  marketplaceAdd: (source: string) => call("/claude/marketplaces", { method: "POST", body: JSON.stringify({ source }) }),
  marketplaceRemove: (name: string) => call(`/claude/marketplaces/${encodeURIComponent(name)}`, { method: "DELETE" }),
  skills: (projectId?: string) => call<SkillEntry[]>(`/claude/skills${projectId ? `?projectId=${projectId}` : ""}`),
};

export const keys = {
  sessions: ["sessions"] as const,
  session: (id: string) => ["session", id] as const,
  context: ["context"] as const,
  projects: ["projects"] as const,
};

export function useSessions() {
  return useQuery({ queryKey: keys.sessions, queryFn: api.sessions, refetchInterval: 15_000 });
}

export function useSession(id: string) {
  return useQuery({ queryKey: keys.session(id), queryFn: () => api.session(id), refetchInterval: 15_000, retry: (n, e: any) => e?.status !== 404 && n < 2 });
}

export function useContextNotes() {
  return useQuery({ queryKey: keys.context, queryFn: api.context });
}

/** Refresh whatever the desk says changed. */
export function invalidateAll(qc: QueryClient) {
  void qc.invalidateQueries({ queryKey: keys.sessions });
  void qc.invalidateQueries({ queryKey: ["session"] });
}

/** A mutation that refreshes sessions afterwards. */
export function useDeskMutation<TVars, TOut>(fn: (v: TVars) => Promise<TOut>, opts: { onSuccess?: (out: TOut, v: TVars) => void; onError?: (e: Error) => void } = {}) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: fn,
    onSuccess: (out, v) => {
      invalidateAll(qc);
      opts.onSuccess?.(out, v);
    },
    onError: (e: Error) => opts.onError?.(e),
  });
}

/** Live activity lines per session, from the stream; not stored anywhere. */
const activityListeners = new Set<(sessionId: string, a: ActivityDTO) => void>();

export function useActivity(sessionId: string | undefined, initial: ActivityDTO | null | undefined): ActivityDTO | null {
  const [latest, setLatest] = useState<ActivityDTO | null>(initial ?? null);
  const seen = useRef(initial?.at);
  useEffect(() => {
    if (initial && initial.at !== seen.current) {
      seen.current = initial.at;
      setLatest(initial);
    }
  }, [initial]);
  useEffect(() => {
    if (!sessionId) return;
    const fn = (id: string, a: ActivityDTO) => id === sessionId && setLatest(a);
    activityListeners.add(fn);
    return () => void activityListeners.delete(fn);
  }, [sessionId]);
  return latest;
}

/** Desk alerts (a session needs you, or finished), from the stream. Voice mode says them out loud. */
type DeskAlert = { kind: "needs" | "done"; title: string };
const alertListeners = new Set<(sessionId: string, alert: DeskAlert) => void>();

export function onDeskAlert(fn: (sessionId: string, alert: DeskAlert) => void): () => void {
  alertListeners.add(fn);
  return () => void alertListeners.delete(fn);
}

/** While voice mode is live in this tab, alerts are spoken instead of beeped. */
let voiceLive = false;
export function setVoiceLive(on: boolean) {
  voiceLive = on;
}

/** One EventSource for the whole app. */
export function useDeskStream() {
  const qc = useQueryClient();
  const [connected, setConnected] = useState(true);
  useEffect(() => {
    unlockAudioOnFirstGesture();
    electSoundLeader();
  }, []);
  useEffect(() => {
    let es: EventSource | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const open = () => {
      es = new EventSource("/api/stream");
      es.onopen = () => {
        setConnected(true);
        invalidateAll(qc);
      };
      es.onerror = () => {
        setConnected(false);
        es?.close();
        timer = setTimeout(open, 2000);
      };
      es.onmessage = (m) => {
        let ev: StreamEvent;
        try {
          ev = JSON.parse(m.data);
        } catch {
          return;
        }
        if (ev.type === "activity" && ev.sessionId && ev.activity) {
          for (const fn of activityListeners) fn(ev.sessionId, ev.activity);
          return;
        }
        if (ev.type === "alert" && ev.alert) {
          if (ev.sessionId) for (const fn of alertListeners) fn(ev.sessionId, ev.alert);
          if (!voiceLive) void beep(ev.alert.kind);
          return;
        }
        if (ev.type === "claude" && ev.message) {
          toast(ev.message);
          void qc.invalidateQueries({ queryKey: ["claude"] });
          return;
        }
        if (ev.type === "sessions") void qc.invalidateQueries({ queryKey: keys.sessions });
        if (ev.type === "session" && ev.sessionId) void qc.invalidateQueries({ queryKey: keys.session(ev.sessionId) });
        if (ev.type === "notes") {
          void qc.invalidateQueries({ queryKey: keys.context });
          void qc.invalidateQueries({ queryKey: ["session"] });
        }
        if (ev.type === "projects") void qc.invalidateQueries({ queryKey: keys.sessions });
      };
    };
    open();
    return () => {
      if (timer) clearTimeout(timer);
      es?.close();
    };
  }, [qc]);
  return connected;
}

/**
 * A session's Console: the conversation as the terminal shows it. Loads once,
 * then follows the session's own stream (partial text included).
 */
export function useConsole(sessionId: string, enabled = true) {
  const [entries, setEntries] = useState<ConsoleEntry[] | null>(null);
  useEffect(() => {
    if (!enabled) return;
    let es: EventSource | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let closed = false;
    const open = () => {
      es = new EventSource(`/api/sessions/${sessionId}/console/stream`);
      es.onmessage = (m) => {
        let ev: ConsoleEvent;
        try {
          ev = JSON.parse(m.data);
        } catch {
          return;
        }
        if (ev.op === "reset") setEntries(ev.entries ?? []);
        else if (ev.op === "upsert" && ev.entry) {
          const e = ev.entry;
          setEntries((cur) => {
            const list = cur ?? [];
            const i = list.findIndex((x) => x.id === e.id);
            if (i < 0) {
              // Streaming text stays last until the full message replaces it.
              const p = list.findIndex((x) => x.id === "partial");
              if (p >= 0 && e.id !== "partial") return [...list.slice(0, p), e, ...list.slice(p)];
              return [...list, e];
            }
            const next = list.slice();
            next[i] = e;
            return next;
          });
        } else if (ev.op === "remove" && ev.id) setEntries((cur) => (cur ?? []).filter((x) => x.id !== ev.id));
      };
      es.onerror = () => {
        es?.close();
        if (!closed) timer = setTimeout(open, 2000);
      };
    };
    open();
    return () => {
      closed = true;
      if (timer) clearTimeout(timer);
      es?.close();
    };
  }, [sessionId, enabled]);
  return entries;
}
