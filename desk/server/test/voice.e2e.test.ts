/**
 * Voice mode end to end (docs/voice.md): the real desk server and Native engine
 * on a throwaway database with the seeded sample sessions, and a fake OpenAI.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

// A data folder of its own, set before paths.ts reads it, so the brief sees only the samples.
vi.hoisted(() => {
  process.env.DESK_DATA_DIR = `${process.env.DESK_TEST_TMP}/voice-data`;
});

import { createServer, type IncomingHttpHeaders, type Server } from "node:http";
import { existsSync, readFileSync } from "node:fs";
import { DATA_DIR, engineBinary } from "../src/paths.ts";
import { startDeskServer } from "../src/main.ts";
import type { SessionCardDTO } from "../src/types.ts";

const HAS_ENGINE = existsSync(engineBinary());
const BASE = `http://127.0.0.1:${process.env.DESK_SERVER_PORT}`;

let desk: Awaited<ReturnType<typeof startDeskServer>> | undefined;
let openai: Server;
let openaiUrl = "";
const heard: Array<{ url?: string; headers: IncomingHttpHeaders; body: any }> = [];
let refuse = false;

async function raw(path: string, init: { method?: string; body?: unknown } = {}) {
  const res = await fetch(`${BASE}/api${path}`, {
    method: init.method ?? (init.body === undefined ? "GET" : "POST"),
    headers: { "Content-Type": "application/json" },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
  return { status: res.status, body: (await res.json().catch(() => ({}))) as any };
}
const tool = async (name: string, args: Record<string, unknown> = {}) => {
  const r = await raw("/voice/tool", { body: { name, args } });
  expect(r.status).toBe(200);
  return r.body.output as string;
};
const cards = async () => (await raw("/sessions")).body.cards as SessionCardDTO[];
const byTitle = async (title: string) => (await cards()).find((c) => c.title === title)!;

describe.skipIf(!HAS_ENGINE)("voice mode end to end", () => {
  const saved = {
    key: process.env.OPENAI_API_KEY,
    base: process.env.DESK_OPENAI_BASE,
    model: process.env.DESK_VOICE_MODEL,
    voice: process.env.DESK_VOICE_VOICE,
    budget: process.env.DESK_VOICE_BUDGET_USD,
  };

  beforeAll(async () => {
    delete process.env.DESK_VOICE_MODEL;
    delete process.env.DESK_VOICE_VOICE;
    delete process.env.DESK_VOICE_BUDGET_USD;
    desk = await startDeskServer({ watch: false, shots: null });
    const seeded = await raw("/dev/seed", { body: {} });
    expect(seeded.body.created).toBe(true);
    openai = createServer((req, res) => {
      let data = "";
      req.on("data", (c) => (data += c));
      req.on("end", () => {
        heard.push({ url: req.url, headers: req.headers, body: JSON.parse(data || "{}") });
        res.setHeader("Content-Type", "application/json");
        if (refuse) {
          res.statusCode = 401;
          return res.end(JSON.stringify({ error: { message: "Incorrect API key provided.", type: "invalid_request_error" } }));
        }
        res.end(JSON.stringify({ value: "ek_test_secret", expires_at: 1_900_000_000, session: { type: "realtime" } }));
      });
    });
    await new Promise<void>((r) => openai.listen(0, "127.0.0.1", () => r()));
    openaiUrl = `http://127.0.0.1:${(openai.address() as any).port}/v1`;
  });

  afterAll(async () => {
    await desk?.shutdown();
    await new Promise<void>((r) => openai?.close(() => r()));
    for (const [k, v] of [
      ["OPENAI_API_KEY", saved.key],
      ["DESK_OPENAI_BASE", saved.base],
      ["DESK_VOICE_MODEL", saved.model],
      ["DESK_VOICE_VOICE", saved.voice],
      ["DESK_VOICE_BUDGET_USD", saved.budget],
    ] as const)
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
  });

  it("get_brief lists the seeded sessions, Needs you first", async () => {
    const brief = await tool("get_brief");
    expect(brief.length).toBeLessThanOrEqual(1500);
    expect(brief.split("\n")[0]).toBe("3 need you, 2 running, 1 ready to review.");
    const at = (s: string) => brief.indexOf(s);
    expect(at("Needs you:")).toBeGreaterThan(0);
    expect(at("Needs you:")).toBeLessThan(at("Running:"));
    expect(at("Running:")).toBeLessThan(at("Ready to review:"));
    for (const t of ["Switch the summariser", "Rebuild the pricing page", "Re-run the benchmark"]) {
      expect(at(t)).toBeGreaterThan(at("Needs you:"));
      expect(at(t)).toBeLessThan(at("Running:"));
    }
    expect(at("Fix the signup email on mobile")).toBeGreaterThan(at("Running:"));
    expect(at("Speed up keyword import")).toBeGreaterThan(at("Ready to review:"));
    expect(brief).toContain("Question: Show annual prices by default? Options: 1) Default to annual, 2) Keep monthly, 3) Show me both first. Recommended: 1) Default to annual.");
    expect(brief).not.toMatch(/https?:\/\//);
  });

  it("get_session and the alert lines describe one session", async () => {
    const detail = await tool("get_session", { session: "the pricing one" });
    expect(detail).toMatch(/^Rebuild the pricing page \(RankHive\): asking\./);
    expect(detail).toContain("Goal: Make the three plans comparable at a glance");
    expect(detail).toContain("Monthly and annual toggle (waiting on you)");

    const pricing = await byTitle("Rebuild the pricing page");
    const needs = await raw(`/voice/alert/${pricing.id}?kind=needs`);
    expect(needs.body.text).toMatch(/^Rebuild the pricing page asks: Show annual prices by default\? Options: .*Recommended: 1\) Default to annual\.$/);
    const imp = await byTitle("Speed up keyword import");
    const done = await raw(`/voice/alert/${imp.id}?kind=done`);
    expect(done.body.text).toBe("Speed up keyword import finished. All four tasks are done and tests pass. PR 214, checks passed.");
    expect((await raw(`/voice/alert/${imp.id}?kind=other`)).status).toBe(400);
    expect((await raw(`/voice/alert/nope?kind=needs`)).status).toBe(404);
  });

  it("answer_question answers the seeded pricing question by its number, and the card leaves Needs you", async () => {
    const out = await tool("answer_question", { session: "pricing page", answer: "1" });
    expect(out).toBe("Answered Rebuild the pricing page: Default to annual.");
    const after = await byTitle("Rebuild the pricing page");
    expect(after.column).not.toBe("needs");
    expect(after.question).toBeUndefined();
    const page = (await raw(`/sessions/${after.id}`)).body;
    expect(page.answers.map((a: any) => a.answer)).toEqual(["Default to annual"]);
    expect(await tool("answer_question", { session: "pricing page", answer: "2" })).toBe("Rebuild the pricing page has no open question.");
  });

  it("answer_permission decides the session's pending prompt through the broker", async () => {
    expect(await tool("answer_permission", { session: "benchmark", decision: "allow" })).toBe(
      "Re-run the benchmark with 3 runs per question has no permission prompt the desk can answer.",
    );
    const email = await byTitle("Fix the signup email on mobile");
    const decision = desk!.permissions.request(email.id, "Bash", { command: "npm run email:send" }, 0);
    expect((await byTitle("Fix the signup email on mobile")).column).toBe("needs");
    expect(await tool("answer_permission", { session: "signup email", decision: "deny", note: "Preview it instead." })).toBe("Denied for Fix the signup email on mobile.");
    expect(await decision).toEqual({ behavior: "deny", message: "The person denied this in the Agent desk and said: Preview it instead." });
    expect(desk!.permissions.pending()).toEqual([]);
    expect(await tool("answer_permission", { session: "signup email", decision: "maybe" })).toBe("Say allow or deny.");
  });

  it("message_session asks which one for an unknown session; start_session refuses sample projects", async () => {
    const which = await raw("/voice/tool", { body: { name: "message_session", args: { session: "the database migration", text: "hi" } } });
    expect(which.status).toBe(200);
    expect(which.body.output).toMatch(/^No session matches "the database migration"\. Which one do you mean: .+\?$/);
    expect(await tool("message_session", { session: "signup email", text: "Check Outlook too." })).toMatch(/^(Sent to|Queued for) Fix the signup email on mobile/);
    expect(await tool("start_session", { task: "Add a changelog page", project: "RankHive" })).toBe(
      "RankHive is a sample project, so a session cannot start there. Add a real project on the desk first.",
    );
  });

  it("refuses an unknown tool or a malformed body with 400", async () => {
    expect((await raw("/voice/tool", { body: { name: "delete_everything", args: {} } })).status).toBe(400);
    expect((await raw("/voice/tool", { body: { args: {} } })).status).toBe(400);
    expect((await raw("/voice/tool", { body: { name: "get_brief", args: "x" } })).status).toBe(400);
  });

  it("tools name the card the screen should highlight: get_brief clears it, one-session tools set it", async () => {
    const brief = await raw("/voice/tool", { body: { name: "get_brief", args: {} } });
    expect(brief.body.focus).toBeNull();
    const target = await byTitle("Switch the summariser to a cheaper model");
    const one = await raw("/voice/tool", { body: { name: "get_session", args: { session: "summariser" } } });
    expect(one.body.focus).toBe(target.id);
    expect(one.body.output).toMatch(/^Switch the summariser/);
    const unknown = await raw("/voice/tool", { body: { name: "get_session", args: { session: "zebra crossing" } } });
    expect(unknown.body.focus).toBeUndefined();
    const msg = await raw("/voice/tool", { body: { name: "message_session", args: { session: "summariser", text: "Run the bigger eval first." } } });
    expect(msg.body.focus).toBe(target.id);
  });

  it("POST /voice/session needs a key, then mints a client secret from OpenAI", async () => {
    delete process.env.OPENAI_API_KEY;
    const none = await raw("/voice/session", { body: {} });
    expect(none.status).toBe(503);
    expect(none.body.error).toBe("Voice needs an OpenAI key: set OPENAI_API_KEY and restart the desk.");

    process.env.OPENAI_API_KEY = "sk-test-not-real";
    process.env.DESK_OPENAI_BASE = openaiUrl;
    const ok = await raw("/voice/session", { body: {} });
    expect(ok.status).toBe(200);
    expect(ok.body).toEqual({
      value: "ek_test_secret",
      expiresAt: 1_900_000_000,
      model: "gpt-realtime-2.1",
      voice: "marin",
      prices: { audioIn: 32, cachedAudioIn: 0.4, audioOut: 64, textIn: 4, cachedTextIn: 0.4, textOut: 24 },
      spent: 0,
      budget: 20,
    });
    expect(JSON.stringify(ok.body)).not.toContain("sk-test-not-real");
    const req = heard.at(-1)!;
    expect(req.url).toBe("/v1/realtime/client_secrets");
    expect(req.headers.authorization).toBe("Bearer sk-test-not-real");
    expect(req.body.expires_after).toEqual({ anchor: "created_at", seconds: 600 });
    expect(req.body.session.type).toBe("realtime");
    expect(req.body.session.model).toBe("gpt-realtime-2.1");
    expect(req.body.session.instructions).toMatch(/^You are the voice of Agent desk/);
    expect(req.body.session.tools.map((t: any) => t.name)).toEqual(["get_brief", "get_session", "answer_question", "answer_permission", "message_session", "start_session"]);
    expect(req.body.session.tool_choice).toBe("auto");
    expect(req.body.session.audio.input.turn_detection).toEqual({ type: "semantic_vad", eagerness: "high" });
    expect(req.body.session.audio.output.voice).toBe("marin");

    process.env.DESK_VOICE_MODEL = "gpt-realtime-2.1-mini";
    process.env.DESK_VOICE_VOICE = "cedar";
    const mini = await raw("/voice/session", { body: {} });
    expect(mini.body.model).toBe("gpt-realtime-2.1-mini");
    expect(mini.body.prices.audioIn).toBe(10);
    expect(heard.at(-1)!.body.session.audio.output.voice).toBe("cedar");

    refuse = true;
    const refused = await raw("/voice/session", { body: {} });
    expect(refused.status).toBe(502);
    expect(refused.body.error).toBe("Incorrect API key provided.");
    refuse = false;
  });

  it("latency: POST appends a line, GET returns count, p50, p95 and mean", async () => {
    expect((await raw("/voice/latency")).body).toEqual({ count: 0, p50: 0, p95: 0, mean: 0 });
    for (const ms of [400, 800, 1200]) expect((await raw("/voice/latency", { body: { ms, serverMs: ms / 2, model: "gpt-realtime-2.1" } })).status).toBe(200);
    expect((await raw("/voice/latency", { body: { ms: 0, model: "x" } })).status).toBe(400);
    expect((await raw("/voice/latency", { body: { ms: 60_000, model: "x" } })).status).toBe(400);
    expect((await raw("/voice/latency", { body: { ms: "fast", model: "x" } })).status).toBe(400);
    expect((await raw("/voice/latency")).body).toEqual({ count: 3, p50: 800, p95: 1200, mean: 800 });
    const lines = readFileSync(`${DATA_DIR}/voice-latency.jsonl`, "utf8").trim().split("\n").map((l) => JSON.parse(l));
    expect(lines).toHaveLength(3);
    expect(lines[0]).toMatchObject({ ms: 400, serverMs: 200, model: "gpt-realtime-2.1" });
    expect(typeof lines[0].at).toBe("string");
  });

  it("usage: totals what voice spent and refuses a new conversation at the spending limit", async () => {
    process.env.OPENAI_API_KEY = "sk-test-not-real";
    process.env.DESK_OPENAI_BASE = openaiUrl;
    delete process.env.DESK_VOICE_MODEL;
    expect((await raw("/voice/usage")).body).toEqual({ spent: 0, budget: 20, over: false });

    // 500×32 + 500×0.4 + 1000×4 + 1000×0.4 + 400×64 + 100×24 = 48,600 per 1M tokens: $0.0486.
    const usage = {
      input_token_details: { audio_tokens: 1000, text_tokens: 2000, cached_tokens_details: { audio_tokens: 500, text_tokens: 1000 } },
      output_token_details: { audio_tokens: 400, text_tokens: 100 },
    };
    const one = await raw("/voice/usage", { body: { model: "gpt-realtime-2.1", usage } });
    expect(one.status).toBe(200);
    expect(one.body.cost).toBeCloseTo(0.0486, 6);
    expect(one.body).toMatchObject({ budget: 20, over: false });
    expect((await raw("/voice/usage", { body: { model: "x", usage: "lots" } })).status).toBe(400);

    process.env.DESK_VOICE_BUDGET_USD = "0.05";
    const two = await raw("/voice/usage", { body: { model: "gpt-realtime-2.1", usage } });
    expect(two.body.spent).toBeCloseTo(0.0972, 6);
    expect(two.body.over).toBe(true);
    expect(two.body.error).toMatch(/^Voice has used \$0\.10 of its \$0\.05 limit\./);

    const asked = heard.length;
    const refused = await raw("/voice/session", { body: {} });
    expect(refused.status).toBe(402);
    expect(refused.body.error).toMatch(/^Voice has used \$0\.10 of its \$0\.05 limit\./);
    expect(heard.length).toBe(asked);

    process.env.DESK_VOICE_BUDGET_USD = "1";
    expect((await raw("/voice/session", { body: {} })).status).toBe(200);
    delete process.env.DESK_VOICE_BUDGET_USD;
  });
});
