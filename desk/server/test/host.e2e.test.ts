/**
 * End to end for desk-driven sessions: the real desk server and Native engine,
 * real session hosts running the real Agent SDK, and the fake `claude` speaking
 * the SDK's stream-json protocol (fake-claude-sdk.mjs).
 *
 * What a terminal does, done from the desk: messages, slash commands, Esc,
 * Shift+Tab, model, permission prompts with "don't ask again", Claude Code's own
 * questions and plan approval, ! commands, MCP servers, plugins; and a desk
 * restart in the middle of a turn.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { engineBinary } from "../src/paths.ts";
import { startDeskServer } from "../src/main.ts";
import type { ConsoleEntry, SessionCardDTO, SessionPageDTO, StreamEvent } from "../src/types.ts";

const HAS_ENGINE = existsSync(engineBinary());
const BASE = `http://127.0.0.1:${process.env.DESK_SERVER_PORT}`;
const FAKE_DIR = process.env.FAKE_CLAUDE_DIR!;

let desk: Awaited<ReturnType<typeof startDeskServer>> | undefined;

async function api<T = any>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${BASE}/api${path}`, { ...init, headers: { "Content-Type": "application/json", ...(init?.headers ?? {}) } });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`${path}: ${res.status} ${body.error ?? ""}`);
  return body as T;
}
const post = <T = any>(path: string, body: unknown = {}) => api<T>(path, { method: "POST", body: JSON.stringify(body) });

async function until<T>(what: string, fn: () => Promise<T | undefined | null | false> | T | undefined | null | false, ms = 45_000): Promise<T> {
  const start = Date.now();
  let last: unknown;
  while (Date.now() - start < ms) {
    try {
      const v = await fn();
      if (v) return v as T;
    } catch (e) {
      last = e;
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`timed out waiting for ${what}${last ? `: ${last}` : ""}`);
}

const card = async (id: string) => (await api<{ cards: SessionCardDTO[] }>("/sessions")).cards.find((c) => c.id === id);
const sessionPage = (id: string) => api<SessionPageDTO>(`/sessions/${id}`);
const consoleOf = (id: string) => api<ConsoleEntry[]>(`/sessions/${id}/console`);
const sdkSessions = (): Record<string, any> => {
  const f = join(FAKE_DIR, "sdk-sessions.json");
  return existsSync(f) ? JSON.parse(readFileSync(f, "utf8")) : {};
};
const recordOf = async (deskId: string) => sdkSessions()[(await sessionPage(deskId)).card.claudeId ?? ""];
const notes = async (deskId: string): Promise<any[]> => {
  const claudeId = (await sessionPage(deskId)).card.claudeId ?? "";
  const f = join(FAKE_DIR, `${claudeId.slice(0, 8)}.transcript.jsonl`);
  return existsSync(f)
    ? readFileSync(f, "utf8")
        .trim()
        .split("\n")
        .map((l) => JSON.parse(l))
    : [];
};
const idle = async (id: string) => (await sessionPage(id)).terminal?.state === "idle";

/** Read the desk's event stream in the background. */
function listen(): { events: StreamEvent[]; stop: () => void } {
  const events: StreamEvent[] = [];
  const ac = new AbortController();
  void (async () => {
    try {
      const res = await fetch(`${BASE}/api/stream`, { signal: ac.signal });
      const dec = new TextDecoder();
      let buf = "";
      for await (const chunk of res.body as any as AsyncIterable<Uint8Array>) {
        buf += dec.decode(chunk, { stream: true });
        let i: number;
        while ((i = buf.indexOf("\n\n")) >= 0) {
          const line = buf.slice(0, i).split("\n").find((l) => l.startsWith("data: "));
          buf = buf.slice(i + 2);
          if (line) events.push(JSON.parse(line.slice(6)));
        }
      }
    } catch {}
  })();
  return { events, stop: () => ac.abort() };
}

let projectId = "";
const started: string[] = [];
const start = async (task: string, extra: Record<string, unknown> = {}) => {
  const { id } = await post<{ id: string }>("/sessions", { task, projectId, place: "here", runtime: "host", ...extra });
  started.push(id);
  return id;
};

describe.skipIf(!HAS_ENGINE)("desk-driven sessions, through session hosts and the Agent SDK", () => {
  beforeAll(async () => {
    mkdirSync(FAKE_DIR, { recursive: true });
    desk = await startDeskServer({ watch: true });
    const p = await post("/projects", { mode: "new", name: "Host site" });
    projectId = p.id;
  });

  afterAll(async () => {
    await desk?.hosted?.driver.shutdownAll();
    await desk?.shutdown();
  });

  it("runs, asks through desk_ask, continues after the answer, and the Console shows the conversation", async () => {
    const alerts = listen();
    const id = await start("Write a README intro. [scenario:ask]");
    await until("the question", async () => (await card(id))?.column === "needs" && (await card(id))?.question);
    const c = (await card(id))!;
    expect(c.runtime).toBe("host");
    expect(c.question!.question).toMatch(/tone/);
    await until("the turn to end", () => idle(id));
    // The beep comes before a person could answer.
    await until("the needs alert", () => alerts.events.some((e) => e.type === "alert" && e.sessionId === id && e.alert?.kind === "needs"));
    await post(`/sessions/${id}/answer`, { questionId: c.question!.id, answer: "Friendly" });
    await until("Ready to review", async () => (await card(id))?.column === "review");
    // One Claude Code process for the whole conversation: the answer went into the same session.
    const rec = await recordOf(id);
    expect(rec.starts).toBe(1);
    expect(rec.prompts.at(-1)).toMatch(/answered your question/);
    const log = await consoleOf(id);
    expect(log.some((e) => e.kind === "user" && /README intro/.test(e.text))).toBe(true);
    expect(log.some((e) => e.kind === "tool" && /desk_begin/.test(e.text) && e.status === "done")).toBe(true);
    expect(log.some((e) => e.kind === "turn")).toBe(true);
    expect(log.some((e) => e.kind === "notice" && /Claude Code 2\.1\.332-fake/.test(e.text))).toBe(true);
    // A beep for "needs you", then one for "done".
    await until("the done alert", () => alerts.events.some((e) => e.type === "alert" && e.sessionId === id && e.alert?.kind === "done"));
    expect(alerts.events.filter((e) => e.type === "alert" && e.sessionId === id).map((e) => e.alert!.kind)).toEqual(["needs", "done"]);
    alerts.stop();
  });

  it("slash commands go to Claude Code, desk commands are routed to the desk, terminal-only ones say so", async () => {
    const id = await start("Quick one. [scenario:finish]");
    await until("finished", async () => (await card(id))?.column === "review");
    await until("idle", () => idle(id));
    const page = await sessionPage(id);
    const names = page.terminal!.commands.map((c) => c.name);
    expect(names).toEqual(expect.arrayContaining(["compact", "context", "fake-skill", "fakeplug:hello", "mcp__fake__prompt", "model", "rewind", "export"]));
    expect(page.terminal!.commands.find((c) => c.name === "theme")?.route).toBe("terminal");
    expect(page.terminal!.commands.find((c) => c.name === "fakeplug:hello")?.source).toBe("plugin");

    expect(await post(`/sessions/${id}/command`, { text: "/compact keep the API notes" })).toMatchObject({ sent: true, name: "compact" });
    await until("the compact notice", async () => (await consoleOf(id)).some((e) => e.kind === "notice" && /compacted/i.test(e.text)));
    // Claude Code does not echo slash commands; the desk shows the line once.
    expect((await consoleOf(id)).filter((e) => e.kind === "user" && e.command === "/compact")).toHaveLength(1);
    await until("idle again", () => idle(id));
    await post(`/sessions/${id}/command`, { text: "/context" });
    await until("the context output", async () => (await consoleOf(id)).some((e) => e.kind === "output" && /6%/.test(e.text)));
    await until("idle again", () => idle(id));
    await post(`/sessions/${id}/command`, { text: "/fake-skill a tagline" });
    await until("the skill ran", async () => (await consoleOf(id)).some((e) => e.kind === "assistant" && /Ran \/fake-skill with: a tagline/.test(e.text)));

    expect(await post(`/sessions/${id}/command`, { text: "/rewind" })).toMatchObject({ route: "desk", name: "rewind" });
    expect(await post(`/sessions/${id}/command`, { text: "/theme" })).toMatchObject({ route: "terminal" });
    expect((await post(`/sessions/${id}/command`, { text: "/theme" })).terminalCommand).toMatch(/claude --resume /);
    await until("idle again", () => idle(id));
    expect(await post(`/sessions/${id}/command`, { text: "/model fake-haiku" })).toMatchObject({ route: "desk", result: { model: "fake-haiku" } });
    expect((await recordOf(id)).model).toBe("fake-haiku");
    expect((await sessionPage(id)).terminal!.model).toBe("fake-haiku");

    // Shift+Tab: the mode switches in the running session.
    await post(`/sessions/${id}/mode`, { permissionMode: "plan" });
    await until("plan mode", async () => (await recordOf(id)).mode === "plan");
    expect((await sessionPage(id)).terminal!.permissionMode).toBe("plan");

    // ! runs in the session's folder and goes with the next message.
    const r = await post(`/sessions/${id}/bash`, { command: "echo hello-from-bang" });
    expect(r.output).toMatch(/hello-from-bang/);
    expect((await sessionPage(id)).terminal!.pendingBash).toBe(1);
    await post(`/sessions/${id}/send`, { text: "Use that output." });
    await until("the message with the shell output", async () => (await recordOf(id)).prompts.some((p: string) => /<bash-stdout>hello-from-bang/.test(p) && /Use that output/.test(p)));
    expect((await sessionPage(id)).terminal!.pendingBash).toBe(0);

    // Images go as image blocks.
    await until("idle again", () => idle(id));
    const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
    await post(`/sessions/${id}/send`, { text: "What is in this picture?", images: [{ mediaType: "image/png", data: png }] });
    await until("the image to arrive", async () => (await recordOf(id)).images === 1);

    // Files for @, rewind, context usage and MCP status from the live session.
    expect(await api(`/sessions/${id}/files?q=read`)).toContain("README.md");
    expect(await post(`/sessions/${id}/rewind`, { uuid: "some-message", dryRun: true })).toMatchObject({ canRewind: true });
    expect(await api(`/sessions/${id}/context`)).toMatchObject({ percentage: 6 });
    expect(await api(`/sessions/${id}/mcp`)).toEqual([expect.objectContaining({ name: "desk", status: "connected" })]);
    await post(`/sessions/${id}/mcp`, { name: "desk", action: "reconnect" });
    await until("the reconnect", async () => (await notes(id)).some((n) => n.mcp === "mcp_reconnect"));
    const md = await fetch(`${BASE}/api/sessions/${id}/export`).then((x) => x.text());
    expect(md).toMatch(/^# Quick one/);
  });

  it("Esc interrupts a running turn and the session takes the next message", async () => {
    const id = await start("Keep busy. [scenario:slow]");
    await until("working", async () => (await sessionPage(id)).terminal?.state === "running" && (await consoleOf(id)).some((e) => e.kind === "tool" && /echo step/.test(e.text)));
    await post(`/sessions/${id}/interrupt`);
    await until("the turn to stop", () => idle(id));
    expect((await notes(id)).some((n) => n.turnInterrupted)).toBe(true);
    expect((await consoleOf(id)).some((e) => e.kind === "turn" && e.tone === "error")).toBe(true);
    await post(`/sessions/${id}/send`, { text: "Now finish up. [then:finish]" });
    await until("Ready to review", async () => (await card(id))?.column === "review");
    expect((await recordOf(id)).starts).toBe(1);
  });

  it("a permission prompt is answered on the desk, with don't-ask-again", async () => {
    const id = await start("Build it. [scenario:permission]");
    const c = await until("the permission", async () => (await card(id))?.blocked?.permission);
    expect(c.toolName).toBe("Bash");
    expect(c.options).toEqual([{ id: 0, label: "Yes, and don't ask again for npm run build" }]);
    await post(`/permissions/${c.id}`, { decision: "allow", option: 0 });
    await until("Ready to review", async () => (await card(id))?.column === "review");
    const answer = (await notes(id)).find((n) => n.permission === "Bash").answer;
    expect(answer.behavior).toBe("allow");
    expect(answer.updatedPermissions).toEqual([{ type: "addRules", rules: [{ toolName: "Bash", ruleContent: "npm run build" }], behavior: "allow", destination: "localSettings" }]);
  });

  it("Claude Code's own questions are answered one by one on the desk", async () => {
    const id = await start("Pick colours. [scenario:ask-user]");
    const q1 = await until("the first question", async () => (await card(id))?.question);
    expect(q1).toMatchObject({ source: "ask-user", question: "Which colour for the header?", step: { n: 1, of: 2 } });
    expect(q1.options.map((o) => o.title)).toEqual(["Blue", "Green"]);
    expect((await card(id))!.column).toBe("needs");
    await post(`/sessions/${id}/answer`, { questionId: q1.id, answer: "Green" });
    const q2 = await until("the second question", async () => (await card(id))?.question?.step?.n === 2 && (await card(id))?.question);
    expect(q2.question).toBe("Which size?");
    await post(`/sessions/${id}/answer`, { questionId: q2.id, answer: "Large" });
    await until("Ready to review", async () => (await card(id))?.column === "review");
    expect((await notes(id)).find((n) => n.answers)?.answers).toEqual({ "Which colour for the header?": "Green", "Which size?": "Large" });
  });

  it("plan approval: approving in Accept edits switches the mode, as the terminal does", async () => {
    const id = await start("Plan first. [scenario:plan]", { permissionMode: "plan" });
    const q = await until("the plan", async () => (await card(id))?.question);
    expect(q).toMatchObject({ source: "plan", question: "Approve the plan?" });
    expect(q.detail).toMatch(/Write one intro paragraph/);
    await post(`/sessions/${id}/answer`, { questionId: q.id, answer: "Yes, and auto-accept edits" });
    await until("Ready to review", async () => (await card(id))?.column === "review");
    expect((await sessionPage(id)).finished?.summary).toMatch(/Mode after approval: acceptEdits/);
  });

  it("after a desk restart mid-turn, the session keeps running and the desk finds it again", async () => {
    const id = await start("Keep busy. [scenario:slow]");
    await until("working", async () => (await sessionPage(id)).terminal?.state === "running");
    const pid = desk!.hosted!.driver.pidOf(id)!;
    await desk!.shutdown();
    desk = await startDeskServer({ watch: true });
    expect(desk.hosted!.driver.pidOf(id)).toBe(pid);
    await until("still running, seen again", async () => (await card(id))?.state === "working");
    await until("the console again", async () => (await consoleOf(id)).some((e) => e.kind === "user" && /Keep busy/.test(e.text)));
    await post(`/sessions/${id}/interrupt`);
    await until("idle", () => idle(id));
    expect((await recordOf(id)).starts).toBe(1);
  });

  it("a closed host starts again with --resume when a message arrives", async () => {
    const id = await start("Quick one. [scenario:finish]");
    await until("finished", async () => (await card(id))?.column === "review");
    await until("idle", () => idle(id));
    const ended = await post(`/sessions/${id}/end`);
    expect(ended.command).toMatch(/claude --resume /);
    await until("exited", async () => (await sessionPage(id)).terminal?.state === "exited");
    expect((await card(id))!.column).toBe("review");
    await post(`/sessions/${id}/message`, { text: "One more thing." });
    await until("Ready to review again", async () => {
      const r = await recordOf(id);
      return r?.starts === 2 && r.resumed && (await card(id))?.column === "review" && (await idle(id));
    });
  });

  it("MCP servers, plugins and the account, as `claude mcp` and `claude plugin` do", async () => {
    expect(await api("/claude/overview")).toMatchObject({ auth: { loggedIn: true, email: "fake@example.com" }, bundledVersion: expect.stringMatching(/^2\./) });
    await post("/claude/mcp", { name: "docs", transport: "http", target: "https://example.com/mcp", headers: { Authorization: "Bearer x" }, scope: "user" });
    await post("/claude/mcp", { name: "files", transport: "stdio", target: "npx -y files-server", env: { ROOT: "/tmp" }, scope: "local", projectId });
    await post("/claude/mcp", { name: "authy", transport: "http", target: "https://auth.example.com/mcp" });
    const list = await api<any[]>(`/claude/mcp?projectId=${projectId}`);
    expect(list).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: "docs", status: "connected", target: "https://example.com/mcp (HTTP)" }),
        expect.objectContaining({ name: "files", status: "connected" }),
        expect.objectContaining({ name: "authy", status: "needs-auth" }),
      ]),
    );
    await post("/claude/mcp/authy/login", {});
    await until("signed in", async () => (await api<any[]>("/claude/mcp")).find((s) => s.name === "authy")?.status === "connected");
    await api("/claude/mcp/docs", { method: "DELETE" });
    expect((await api<any[]>("/claude/mcp")).some((s) => s.name === "docs")).toBe(false);
    await expect(post("/claude/mcp", { name: "bad name!", target: "x" })).rejects.toThrow(/400/);

    await post("/claude/plugins/install", { id: "hello@fake-market" });
    expect(await api("/claude/plugins")).toEqual([expect.objectContaining({ id: "hello@fake-market", enabled: true })]);
    await post("/claude/plugins/disable", { id: "hello@fake-market" });
    expect((await api<any[]>("/claude/plugins"))[0].enabled).toBe(false);
    expect(await api("/claude/marketplaces")).toEqual([expect.objectContaining({ name: "fake-market" })]);
    expect(await api("/claude/plugins/available")).toEqual([expect.objectContaining({ pluginId: "hello@fake-market" })]);
    expect(Array.isArray(await api("/claude/skills"))).toBe(true);
  });

  it("a [demo:name] tag plays that script from desk/demo (npm run desk:demo): plan, permission prompt, Allow, pull request", async () => {
    process.env.DEMO_SPEED = "100"; // the host and the fake it runs read it when they start
    try {
      const id = await start("Run the database migration for order notes. [demo:migration]");
      await until("the permission prompt", async () => (await card(id))?.blocked?.permission);
      const c = (await card(id))!;
      expect(c.stateLine).toBe("Permission: wants to run a shell command: npm run db:migrate");
      expect(c.meta).toBe("1 of 3 tasks");
      await post(`/permissions/${c.blocked!.permission!.id}`, { decision: "allow" });
      await until("Ready to review", async () => (await card(id))?.column === "review");
      const page = await sessionPage(id);
      expect(page.goal?.sentence).toMatch(/^Orders can carry a note/);
      expect(page.changes.map((x) => [x.title, x.status])).toEqual([
        ["Write the order notes migration", "done"],
        ["Run the migration", "done"],
        ["Show the note on the order page", "done"],
      ]);
      expect(page.finished).toMatchObject({ prUrl: expect.stringMatching(/\/pull\/143$/), testsPass: true });
      expect(page.finished!.summary).toMatch(/ran the migration on the local database/);
      expect((await consoleOf(id)).some((e) => e.kind === "tool" && e.tool === "Bash" && /db:migrate/.test(e.text))).toBe(true);
    } finally {
      delete process.env.DEMO_SPEED;
    }
  });
});
