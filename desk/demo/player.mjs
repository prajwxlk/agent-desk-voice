/**
 * Plays a demo scenario (scenarios.mjs) through a fake Claude Code. The fakes
 * (desk/server/test/fake-claude-sdk.mjs for the session host, fake-claude.mjs for
 * `--bg`) hand it the same few moves, so a scenario plays the same in either:
 *
 *   io.say(text)                       text in the Console
 *   io.tool(name, input)               a desk tool over MCP: { out, isError }
 *   io.read(file) io.grep(pattern) io.bash(command, description)
 *   io.edit(file, add) io.write(file, content)   tool calls, each posting PostToolUse
 *   io.permission(tool, input, suggestions)      a permission prompt: { behavior, message? }
 *   io.pause(ms)
 *   io.memo.get() / io.memo.set(patch)  what the session remembers between turns
 *   io.files()                          the project's files, relative to its folder
 *
 * DEMO_SPEED scales every delay (2 = twice as fast). FAKE_CLAUDE_DEFAULT=demo turns
 * on demo mode: prompts are matched to scenarios by title, anything else plays
 * genericScenario().
 */
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { SCENARIOS, genericScenario } from "./scenarios.mjs";

export { SCENARIOS, genericScenario };

/** The turn ends with this error, as Claude Code ends one on an API error. */
export class DemoStop extends Error {
  constructor(message) {
    super(message);
    this.demoStop = true;
  }
}

export const isDemoMode = () => process.env.FAKE_CLAUDE_DEFAULT === "demo";

export function demoSpeed() {
  const n = Number(process.env.DEMO_SPEED ?? 1);
  return Number.isFinite(n) && n > 0 ? n : 1;
}

/** How long each kind of step takes at DEMO_SPEED=1, in ms: long enough to see each change on the desk. */
export const STEP_MS = {
  say: 1500,
  begin: 2500,
  start: 2000,
  done: 2500,
  read: 3000,
  grep: 3000,
  edit: 4500,
  write: 5000,
  bash: 5500,
  found: 3000,
  suggest: 3000,
  ask: 3000,
  permission: 3000,
  finish: 3500,
  fail: 2000,
};
const KINDS = [...Object.keys(STEP_MS), "wait"];
const kindOf = (step) => KINDS.find((k) => k in step);
export const stepMs = (step) => ("wait" in step ? step.wait * 1000 : (STEP_MS[kindOf(step)] ?? 2500));

/** The scenario a first prompt asks for, or null to let the fake play its own scenarios. */
export function pickDemo(prompt, files = () => []) {
  const text = String(prompt ?? "");
  const tag = /\[demo:([^\]]+)\]/.exec(text)?.[1]?.trim();
  if (tag) return SCENARIOS.find((s) => s.name === tag) ?? (tag === "generic" ? genericScenario(text, files()) : null);
  if (!isDemoMode()) return null;
  const norm = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  const t = norm(text);
  return SCENARIOS.find((s) => t.startsWith(norm(s.title))) ?? genericScenario(text, files());
}

/** The project's files, relative to `dir`: what a session would find with ls. */
export function listFiles(dir, max = 300) {
  const out = [];
  const walk = (rel, depth) => {
    if (depth > 5 || out.length >= max) return;
    let entries = [];
    try {
      entries = readdirSync(join(dir, rel), { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (e.name.startsWith(".") || e.name === "node_modules" || e.name === "dist") continue;
      const p = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) walk(p, depth + 1);
      else out.push(p);
    }
  };
  walk("", 0);
  return out;
}

const PERSON = /^Message from the person, sent from the Agent desk:\n/gm;
const clip = (s, n) => {
  const t = String(s ?? "").replace(/\s+/g, " ").trim();
  return t.length > n ? t.slice(0, n - 1).replace(/\s+\S*$/, "") + "…" : t;
};

/** "The person answered your question "…": X" → X. */
export function parseAnswer(text) {
  const m = /answered your question "([\s\S]*?)": ([\s\S]*?)(?:\n\nCarry on from here\.|$)/.exec(String(text ?? "").replace(PERSON, ""));
  return m ? { question: m[1], answer: m[2].trim() } : null;
}

/** The option an answer picked: the person may click one, add a note to it, or say it in other words. */
export function matchOption(answer, options = []) {
  const a = String(answer ?? "").toLowerCase();
  const exact = options.find((o) => a.startsWith(o.toLowerCase()) || a.includes(o.toLowerCase()));
  if (exact) return exact;
  const words = (s) => s.toLowerCase().match(/[a-z0-9]{3,}/g) ?? [];
  let best = null;
  let bestScore = 0;
  for (const o of options) {
    const w = words(o);
    const score = w.filter((x) => a.includes(x)).length / (w.length || 1);
    if (score > bestScore) [best, bestScore] = [o, score];
  }
  return bestScore >= 0.6 ? best : null;
}

/** What a message said, without the desk's wrapping. */
function said(text) {
  const t = String(text ?? "").replace(PERSON, "");
  const change = /asks for a change: ([\s\S]*?)(?:\n\nMake the change|$)/.exec(t)?.[1];
  return { change: change?.trim(), text: (change ?? t).trim() };
}

/** Plain message (or "ask for a change") after the scenario is done: act on it and finish again. */
function messageSteps(scn, text, memo) {
  const m = said(text);
  const line = clip(m.text.split("\n")[0], 90).replace(/[.!?]+$/, "");
  const file = memo.lastFile ?? scn.files?.[0] ?? "README.md";
  const title = m.change ? "Make the change you asked for" : "Follow up on your message";
  return [
    { say: m.change ? `On it: ${line}.` : `Got it: ${line}.` },
    { start: title, doing: `${m.change ? "Changing" : "Following up"}: ${line}`, approach: `Changes ${file}, then runs the tests again.` },
    { edit: file, add: `\n// ${line}\n` },
    { bash: "npm test", desc: "Run the tests" },
    { done: title, files: [file] },
    {
      finish: {
        summary: m.change ? `Made the change you asked for: ${line}. Tests pass.` : `Done: ${line}. Tests pass.`,
        tests: "pass",
        ...(memo.prUrl ? { pr_url: memo.prUrl } : {}),
      },
    },
  ];
}

/** A note heard mid-turn: say so and fold it in as a small task. */
function noteSteps(text) {
  const line = clip(said(text).text.split("\n")[0], 60).replace(/[.!?]+$/, "");
  const title = `Follow up: ${line}`;
  return [
    { say: `Noted: ${line}. I'll fold that in.` },
    { start: title, doing: `Following up: ${line}`, approach: "Folds your note into the work in progress." },
    { done: title },
  ];
}

/** A message the desk handed over in a tool response or a hook answer. */
function heardIn(r) {
  const m = r?.out?.message_from_person ?? r?.hookSpecificOutput?.additionalContext;
  return typeof m === "string" && m.trim() ? m : null;
}

/** The first turn of a scenario. Returns how it ended: "asked", "finished" or "done". */
export async function playFirstTurn(scn, io) {
  io.memo.set({ scenario: scn.name, phase: "working" });
  return run(scn, scn.steps, io);
}

/**
 * Any later message: the answer to its question, a nudge after it stopped, a note
 * while it waits, or a message or change request after it finished.
 */
export async function playFollowUp(scn, text, io) {
  const memo = io.memo.get();
  const ans = parseAnswer(text);
  if (ans && memo.phase === "asked" && scn.afterAnswer) {
    io.memo.set({ phase: "working" });
    return run(scn, scn.afterAnswer({ answer: ans.answer, option: matchOption(ans.answer, memo.options) }), io);
  }
  if (memo.phase === "stopped" && scn.afterMessage) {
    io.memo.set({ phase: "working" });
    return run(scn, scn.afterMessage(said(text).text), io);
  }
  if (memo.phase === "asked") {
    // A note while its question is open: it can't finish until the question is answered.
    io.say(`Noted. I still need your answer to: ${memo.question}`);
    return "asked";
  }
  return run(scn, messageSteps(scn, text, memo), io);
}

async function run(scn, script, io) {
  const steps = [...script];
  const speed = demoSpeed();
  const notes = [];
  let i = 0;
  const listen = (r) => {
    const m = heardIn(r);
    // An answer that arrives mid-turn is handled where the question was asked.
    if (m && !parseAnswer(m)) {
      notes.push(clip(said(m).text.split("\n")[0], 80).replace(/[.!?]+$/, ""));
      steps.splice(i + 1, 0, ...noteSteps(m));
    }
    return r;
  };
  for (; i < steps.length; i++) {
    const step = steps[i];
    await io.pause(stepMs(step) / speed);
    const kind = kindOf(step);
    switch (kind) {
      case "wait":
        break;
      case "say":
        io.say(step.say);
        break;
      case "begin":
        listen(await io.tool("desk_begin", { goal: step.begin.goal, checks: step.begin.checks, tasks: step.begin.tasks.map((title) => ({ title, visible: false })) }));
        break;
      case "start":
        // Nothing it changes needs before and after pictures.
        listen(await io.tool("desk_task", { task: step.start, status: "started", visible: false, ...(step.doing ? { doing: step.doing } : {}), ...(step.approach ? { approach: step.approach } : {}) }));
        break;
      case "done":
        listen(
          await io.tool("desk_task", {
            task: step.done,
            status: step.status ?? "done",
            ...(step.files ? { files: step.files } : {}),
            ...(step.note ? { note: step.note } : {}),
            ...(step.checks_met ? { checks_met: step.checks_met } : {}),
          }),
        );
        break;
      case "read":
        listen(await io.read(step.read));
        break;
      case "grep":
        listen(await io.grep(step.grep));
        break;
      case "bash":
        listen(await io.bash(step.bash, step.desc ?? step.bash));
        break;
      case "edit":
        listen(await io.edit(step.edit, step.add ?? ""));
        io.memo.set({ lastFile: step.edit });
        break;
      case "write":
        listen(await io.write(step.write, step.content ?? ""));
        break;
      case "found":
        listen(await io.tool("desk_found", step.found));
        break;
      case "suggest":
        listen(await io.tool("desk_suggest", step.suggest));
        break;
      case "ask": {
        const r = await io.tool("desk_ask", step.ask);
        const options = step.ask.options.map((o) => o.title);
        io.memo.set({ phase: "asked", question: step.ask.question, options });
        // The answer came back in the response: carry on with it, as rules.md says.
        const early = parseAnswer(r?.out?.message_from_person);
        if (early && scn.afterAnswer) {
          io.memo.set({ phase: "working" });
          steps.splice(i + 1, steps.length, ...scn.afterAnswer({ answer: early.answer, option: matchOption(early.answer, options) }));
          break;
        }
        io.say("I asked on the desk. I'll carry on when you answer.");
        return "asked";
      }
      case "permission": {
        const p = step.permission;
        const suggestions = p.suggestions ?? (p.tool === "Bash" ? [{ type: "addRules", rules: [{ toolName: "Bash", ruleContent: p.input.command }], behavior: "allow", destination: "localSettings" }] : []);
        const r = await io.permission(p.tool, p.input, suggestions);
        const allowed = r?.behavior === "allow";
        io.memo.set({ allowed });
        steps.splice(i + 1, 0, ...((allowed ? step.allowed : step.denied) ?? []));
        break;
      }
      case "finish": {
        let f = typeof step.finish === "function" ? step.finish(io.memo.get()) : step.finish;
        if (notes.length) f = { ...f, summary: `${f.summary} Also, as you asked: ${notes.join("; ")}.` };
        await io.tool("desk_finish", f);
        io.memo.set({ phase: "finished", ...(f.pr_url ? { prUrl: f.pr_url } : {}) });
        return "finished";
      }
      case "fail":
        io.memo.set({ phase: "stopped" });
        throw new DemoStop(step.fail);
    }
  }
  return "done";
}

/** When the moments that need the person come, in seconds from the start of the demo: for the banner. */
export function timeline(scn, startupSec = 3) {
  const out = [];
  let t = (scn.startAt ?? 0) / demoSpeed() + startupSec;
  for (const step of scn.steps) {
    t += stepMs(step) / 1000 / demoSpeed();
    // What comes after a question, a prompt or a stop waits for the person.
    if ("ask" in step) return [...out, { at: t, what: `asks: ${step.ask.question}` }];
    if ("permission" in step) return [...out, { at: t, what: `asks to run ${step.permission.input.command ?? step.permission.tool}` }];
    if ("fail" in step) return [...out, { at: t, what: "stops on an API error; send it a message to carry on" }];
    if ("finish" in step) out.push({ at: t, what: "finishes with a pull request" });
  }
  return out;
}
