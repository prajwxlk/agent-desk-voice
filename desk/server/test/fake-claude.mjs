#!/usr/bin/env node
/**
 * A fake `claude` CLI for tests. It answers the commands the desk uses and acts
 * out a scripted session that really calls the desk tools over MCP and really
 * posts hooks, so the desk can be tested end to end without Claude Code.
 *
 * State lives in $FAKE_CLAUDE_DIR (agents.json, logs, transcripts).
 * The scenario is picked by a "[scenario:name]" tag in the prompt.
 *
 * Like Claude Code 2.1.283, `--bg` ignores --session-id and picks its own id
 * (the short id is its first 8 characters), and a session whose turn is over
 * shows in `agents` as blocked and idle. No SessionStart hook on a fresh start.
 *
 *   ask (default)     plan, edit, ask a question, stop; on resume finish
 *   finish            plan, edit, finish
 *   skip-finish       plan, edit, stop without reporting (the gate sends it back once)
 *   shots:<url>       plan, before picture, edit, done with no after picture, finish
 *                     (the gate sends it back), then after picture and finish
 *   permission        plan, then wait on a permission request for a shell command
 *   stranded          plan, then wait at a permission prompt no hook reported (only the
 *                     transcript in $CLAUDE_CONFIG_DIR shows the call); on resume, run it again
 *   slow              plan, then keep working (shell commands, now and then a Read) for a long time
 *   recall:<query>    plan, look up <query> (and README.md) with desk_recall, finish
 *   edit:<path>       plan, edit <path> (relative to its folder), then keep working slowly so the
 *                     desk keeps the file claimed. If the edit is refused, it works on something
 *                     else, and edits the file once a message says "<path> is free now". A message
 *                     saying "wrap up" makes it finish. Two of these on one file show a clash.
 *   tasks:<a>,<b>     plan one task per file and do them in order, keeping each file a while before
 *                     reporting its task done. A task whose edit is refused is put aside (blocked)
 *                     while it does the others, and picked up again once a message says
 *                     "<file> is free now"; heard while another task is under way, it makes that
 *                     change on the spot and reports its task done. Finishes when every task is done.
 *   one-task:<a>,<b>  plan one task that edits <a>, then <b>, keeping each a while. A refused edit
 *                     waits for "<file> is free now". Finishes when both are edited.
 *
 * With "[copy-on-resume]" in the prompt, resuming the session while it is still
 * alive starts a copy under a new id, as Claude Code 2.1.283 does, and the copy
 * takes a moment to start and sends no SessionStart.
 *
 * Every hook carries `permission_mode` (Manual is reported as "default"). Before
 * each tool call it posts PreToolUse; an "ask" answer posts PermissionRequest,
 * whose `setMode` update changes the mode, as in Claude Code.
 */
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync, appendFileSync } from "node:fs";
import { join } from "node:path";
import { randomBytes, randomUUID } from "node:crypto";

const DIR = process.env.FAKE_CLAUDE_DIR || join(process.cwd(), ".fake-claude");
mkdirSync(DIR, { recursive: true });
const AGENTS = join(DIR, "agents.json");

function load() {
  try {
    return JSON.parse(readFileSync(AGENTS, "utf8"));
  } catch {
    return [];
  }
}
function save(list) {
  writeFileSync(AGENTS, JSON.stringify(list, null, 2));
}
function update(id, patch) {
  const list = load();
  const a = list.find((x) => x.id === id);
  if (a) Object.assign(a, patch);
  save(list);
  return a;
}
function log(id, line) {
  appendFileSync(join(DIR, `${id}.log`), `${new Date().toISOString()} ${line}\n`);
}

function flag(args, name) {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
}
function prompt(args) {
  const i = args.indexOf("--");
  return i >= 0 ? args.slice(i + 1).join(" ") : args[args.length - 1];
}

const args = process.argv.slice(2);

// ---------------------------------------------------------------- CLI commands

if (args[0] === "--version") {
  console.log(process.env.FAKE_CLAUDE_DEFAULT === "demo" ? "2.1.332 (Claude Code)" : "2.1.332 (Claude Code) [fake]");
  process.exit(0);
}

// What the Agent SDK runs: stream-json in and out (fake-claude-sdk.mjs).
if (args.includes("--input-format") || args.some((a) => a.startsWith("--input-format="))) {
  const { runSdk } = await import("./fake-claude-sdk.mjs");
  await runSdk(args, { DIR, log });
  process.exit(0);
}

// `claude mcp`, `claude plugin`, `claude auth`: state in $FAKE_CLAUDE_DIR.
const jsonFile = (name, fallback) => {
  const f = join(DIR, name);
  return { get: () => (existsSync(f) ? JSON.parse(readFileSync(f, "utf8")) : fallback), set: (v) => writeFileSync(f, JSON.stringify(v, null, 2)) };
};
if (args[0] === "mcp") {
  const store = jsonFile("mcp.json", {});
  const servers = store.get();
  const sub = args[1];
  if (sub === "list") {
    console.log("Checking MCP server health…\n");
    for (const [name, s] of Object.entries(servers))
      console.log(`${name}: ${s.target}${s.transport !== "stdio" ? ` (${s.transport.toUpperCase()})` : ""} - ${s.needsAuth && !s.loggedIn ? "! Needs authentication" : "✔ Connected"}`);
    if (!Object.keys(servers).length) console.log("No MCP servers configured. Use `claude mcp add` to add a server.");
    process.exit(0);
  }
  if (sub === "add") {
    const rest = args.slice(2);
    const s = { scope: "local", transport: "stdio", env: {}, headers: {} };
    const pos = [];
    for (let i = 0; i < rest.length; i++) {
      const a = rest[i];
      if (a === "--") {
        pos.push(rest.slice(i + 1).join(" "));
        break;
      }
      if (a === "-s" || a === "--scope") s.scope = rest[++i];
      else if (a === "-t" || a === "--transport") s.transport = rest[++i];
      else if (a === "-e" || a === "--env") {
        const [k, ...v] = rest[++i].split("=");
        s.env[k] = v.join("=");
      } else if (a === "-H" || a === "--header") {
        const [k, ...v] = rest[++i].split(": ");
        s.headers[k] = v.join(": ");
      } else pos.push(a);
    }
    const [name, target] = pos;
    if (servers[name]) {
      console.error(`MCP server ${name} already exists in ${s.scope} config`);
      process.exit(1);
    }
    servers[name] = { ...s, target, needsAuth: /auth/.test(name) };
    store.set(servers);
    console.log(`Added ${s.transport} MCP server ${name} to ${s.scope} config`);
    process.exit(0);
  }
  if (sub === "remove") {
    const name = args[args.length - 1];
    if (!servers[name]) {
      console.error(`No MCP server found with name: ${name}`);
      process.exit(1);
    }
    delete servers[name];
    store.set(servers);
    console.log(`Removed MCP server ${name}`);
    process.exit(0);
  }
  if (sub === "get") {
    const s = servers[args[2]];
    console.log(s ? `${args[2]}:\n  Scope: ${s.scope}\n  Type: ${s.transport}\n  Target: ${s.target}` : `No MCP server found with name: ${args[2]}`);
    process.exit(s ? 0 : 1);
  }
  if (sub === "login") {
    const s = servers[args[2]];
    if (!s) process.exit(1);
    s.loggedIn = true;
    store.set(servers);
    console.log(`Authenticated with ${args[2]}`);
    process.exit(0);
  }
  process.exit(2);
}
if (args[0] === "plugin" || args[0] === "plugins") {
  const plugins = jsonFile("plugins.json", []);
  const markets = jsonFile("marketplaces.json", [{ name: "fake-market", source: "github", repo: "fake/market", installLocation: "/tmp/fake-market" }]);
  const available = [{ pluginId: "hello@fake-market", name: "hello", description: "Says hello", marketplaceName: "fake-market" }];
  const [, sub, ...rest] = args;
  const id = rest.find((a, i) => !a.startsWith("-") && rest[i - 1] !== "-s" && rest[i - 1] !== "--scope");
  if (sub === "list") {
    console.log(JSON.stringify(rest.includes("--available") ? { installed: plugins.get(), available } : plugins.get(), null, 2));
    process.exit(0);
  }
  if (sub === "install") {
    const list = plugins.get();
    if (!list.some((p) => p.id === id)) list.push({ id, version: "1.0.0", scope: "user", enabled: true, installPath: join(DIR, "plugins", id) });
    plugins.set(list);
    console.log(JSON.stringify({ ok: true, id }));
    process.exit(0);
  }
  if (["uninstall", "enable", "disable", "update"].includes(sub)) {
    let list = plugins.get();
    if (!list.some((p) => p.id === id)) {
      console.error(`Plugin ${id} is not installed`);
      process.exit(1);
    }
    if (sub === "uninstall") list = list.filter((p) => p.id !== id);
    else list = list.map((p) => (p.id === id ? { ...p, enabled: sub === "update" ? p.enabled : sub === "enable" } : p));
    plugins.set(list);
    console.log(JSON.stringify({ ok: true, id }));
    process.exit(0);
  }
  if (sub === "marketplace") {
    const [msub, name] = rest;
    if (msub === "list") console.log(JSON.stringify(markets.get(), null, 2));
    else if (msub === "add") markets.set([...markets.get(), { name: name.split("/").pop(), source: "github", repo: name }]);
    else if (msub === "remove") markets.set(markets.get().filter((m) => m.name !== name));
    process.exit(0);
  }
  process.exit(2);
}
if (args[0] === "auth") {
  const demo = process.env.FAKE_CLAUDE_DEFAULT === "demo";
  if (args[1] === "status") console.log(JSON.stringify({ loggedIn: true, authMethod: "claude.ai", email: demo ? "dev@acme.example" : "fake@example.com", orgName: demo ? "Acme" : "Fake org", subscriptionType: "pro" }, null, 2));
  process.exit(0);
}

if (args[0] === "agents") {
  const all = args.includes("--all");
  const list = load().filter((a) => all || ["working", "blocked"].includes(a.state));
  console.log(JSON.stringify(list.map(({ wiring, prompt: _p, mode: _m, ...a }) => a), null, 2));
  process.exit(0);
}

if (args[0] === "stop" || args[0] === "kill") {
  const a = load().find((x) => x.id === args[1] || x.sessionId === args[1]);
  if (!a) {
    console.error(`No session ${args[1]}`);
    process.exit(1);
  }
  if (a.runner) {
    try {
      process.kill(a.runner);
    } catch {}
  }
  update(a.id, { state: "stopped", status: undefined, runner: undefined });
  console.log(`Stopped ${a.id}`);
  process.exit(0);
}

if (args[0] === "logs") {
  const a = load().find((x) => x.id === args[1] || x.name === args[1]);
  const f = a && join(DIR, `${a.id}.log`);
  console.log(f && existsSync(f) ? readFileSync(f, "utf8") : "");
  process.exit(0);
}

if (args[0] === "__run") {
  await runScenario(args[1], args[2] === "resume");
  process.exit(0);
}

if (args.includes("--cloud")) {
  console.log(`Created cloud session: https://claude.ai/code/session_fake${randomBytes(4).toString("hex")}`);
  process.exit(0);
}

if (args.includes("--bg")) {
  if (existsSync(join(process.cwd(), ".untrusted"))) {
    console.error(`Workspace not trusted. Run \`claude\` in ${process.cwd()} once and accept the trust prompt, then retry.`);
    process.exit(1);
  }
  const wiring = {
    settings: flag(args, "--settings"),
    mcp: flag(args, "--mcp-config"),
    rules: flag(args, "--append-system-prompt-file"),
    permissionMode: flag(args, "--permission-mode"),
  };
  const resumeId = flag(args, "--resume");
  let a;
  if (resumeId) {
    a = load().find((x) => x.sessionId === resumeId);
    if (!a) {
      console.error(`No conversation found with session ID: ${resumeId}`);
      process.exit(1);
    }
    if (/\[copy-on-resume\]/.test(a.firstPrompt) && a.state === "blocked" && a.status === "idle") {
      const original = a;
      const sessionId = randomUUID();
      a = { ...original, id: sessionId.slice(0, 8), sessionId, copyOf: original.id, startedAt: Date.now(), state: "working", status: "busy", prompt: prompt(args), wiring, mode: wiring.permissionMode ?? "default" };
      save([...load(), a]);
      console.log(`note: session ${original.id} is already running in the background, so this started a copy as ${a.id}. \`claude attach ${original.id}\` opens the original.`);
    } else update(a.id, { state: "working", status: "busy", waitingFor: undefined, prompt: prompt(args), wiring, mode: wiring.permissionMode ?? "default" });
  } else {
    const sessionId = randomUUID();
    a = {
      id: sessionId.slice(0, 8),
      sessionId,
      requestedSessionId: flag(args, "--session-id"),
      name: flag(args, "--name"),
      cwd: process.cwd(),
      kind: "background",
      startedAt: Date.now(),
      state: "working",
      status: "busy",
      prompt: prompt(args),
      firstPrompt: prompt(args),
      wiring,
      mode: wiring.permissionMode ?? "default",
    };
    save([...load(), a]);
  }
  const child = spawn(process.execPath, [process.argv[1], "__run", a.id, resumeId ? "resume" : "start"], {
    cwd: a.cwd,
    detached: true,
    stdio: "ignore",
    env: process.env,
  });
  child.unref();
  update(a.id, { runner: child.pid, pid: child.pid });
  console.log(`Started background session ${a.id}`);
  console.log(`  claude attach ${a.id}   claude logs ${a.id}   claude stop ${a.id}`);
  process.exit(0);
}

console.error(`fake claude: unsupported arguments: ${args.join(" ")}`);
process.exit(2);

// ---------------------------------------------------------------- the scripted session

async function runScenario(id, resumed) {
  const a = load().find((x) => x.id === id);
  const settings = JSON.parse(readFileSync(a.wiring.settings, "utf8"));
  const hookUrl = settings.hooks?.PostToolUse?.[0]?.hooks?.[0]?.url;
  const mcpUrl = JSON.parse(a.wiring.mcp).mcpServers.desk.url;
  const scenario = /\[scenario:([^\]]+)\]/.exec(a.firstPrompt)?.[1] ?? "ask";
  const transcript = join(DIR, `${id}.transcript.jsonl`);
  const note = (o) => appendFileSync(transcript, JSON.stringify(o) + "\n");
  const pause = (ms) => new Promise((r) => setTimeout(r, ms));
  const speed = Number(process.env.FAKE_CLAUDE_STEP_MS ?? 150);

  let mode = a.mode ?? "default";
  // Everything the desk has said to the session (hook answers and desk tool responses).
  let inbox = "";
  const hook = async (event, extra = {}) => {
    const permission_mode = mode === "manual" ? "default" : mode;
    const res = await fetch(hookUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ session_id: a.sessionId, cwd: a.cwd, hook_event_name: event, transcript_path: transcript, permission_mode, ...extra }),
    });
    const text = await res.text();
    const out = text ? JSON.parse(text) : {};
    inbox += text;
    note({ hook: event, out });
    log(id, `hook ${event} -> ${text.slice(0, 200)}`);
    return out;
  };

  /** PreToolUse, and the PermissionRequest an "ask" leads to. False when the call may not run. */
  const pre = async (tool_name, tool_input) => {
    const r = await hook("PreToolUse", { tool_name, tool_input });
    // --- claims --- A denied call does not run, as in Claude Code.
    if (r.hookSpecificOutput?.permissionDecision === "deny") {
      note({ refused: tool_name, input: tool_input, reason: r.hookSpecificOutput.permissionDecisionReason });
      return false;
    }
    if (r.hookSpecificOutput?.permissionDecision !== "ask") return true;
    const p = await hook("PermissionRequest", { tool_name, tool_input });
    const d = p.hookSpecificOutput?.decision;
    for (const u of d?.updatedPermissions ?? []) {
      if (u.type !== "setMode") continue;
      mode = u.mode;
      update(id, { mode });
      note({ modeSwitched: mode, during: tool_name });
    }
    return d?.behavior === "allow";
  };

  let rpc = 0;
  const mcp = async (method, params) => {
    const res = await fetch(mcpUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: ++rpc, method, params }),
    });
    const text = await res.text();
    const body = text.startsWith("event:") || text.startsWith("data:") ? JSON.parse(text.split("\n").find((l) => l.startsWith("data:")).slice(5)) : JSON.parse(text);
    return body;
  };
  const tool = async (name, input) => {
    if (!(await pre(`mcp__desk__${name}`, input))) return { out: null, isError: true };
    await mcp("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "fake-claude", version: "0" } });
    const r = await mcp("tools/call", { name, arguments: input });
    const out = r.result?.structuredContent ?? r.result?.content?.[0]?.text ?? r.error;
    inbox += JSON.stringify(out ?? "");
    note({ tool: name, input, out, isError: !!r.result?.isError });
    log(id, `tool ${name} ${r.result?.isError ? "ERROR " : ""}${JSON.stringify(out).slice(0, 200)}`);
    await hook("PostToolUse", { tool_name: `mcp__desk__${name}`, tool_input: input, tool_response: out });
    return { out, isError: !!r.result?.isError };
  };
  /** True when the edit ran. */
  const edit = async (file) => {
    const path = join(a.cwd, file);
    if (!(await pre("Edit", { file_path: path }))) return false;
    appendFileSync(path, `\nEdited by the fake session at ${new Date().toISOString()}\n`);
    await hook("PostToolUse", { tool_name: "Edit", tool_input: { file_path: path, old_string: "", new_string: "x" }, tool_response: { filePath: path } });
    return true;
  };
  const bash = async (command) => {
    if (!(await pre("Bash", { command, description: command }))) return note({ denied: command });
    return hook("PostToolUse", { tool_name: "Bash", tool_input: { command, description: command }, tool_response: { stdout: "ok" } });
  };
  const read = async (file) => {
    const path = join(a.cwd, file);
    if (!(await pre("Read", { file_path: path }))) return;
    return hook("PostToolUse", { tool_name: "Read", tool_input: { file_path: path }, tool_response: { type: "text" } });
  };
  const stop = async () => {
    for (let i = 0; i < 3; i++) {
      const r = await hook("Stop", { stop_hook_active: i > 0, last_assistant_message: "done" });
      if (r.decision !== "block") return { blocked: i > 0, reason: null };
      note({ gate: r.reason });
      // Act on the reason, as a model would.
      if (/after picture/.test(r.reason) && scenario.startsWith("shots:")) {
        await tool("desk_shot", { url: scenario.slice(6), when: "after", task: "Change the page" });
        await tool("desk_finish", { summary: "Changed the page. Took the after picture.", tests: "pass" });
      } else if (/without reporting/.test(r.reason)) {
        await tool("desk_finish", { summary: "Finished after the desk reminded me to report.", tests: "none" });
      } else if (/Message from the person/.test(r.reason)) {
        await tool("desk_task", { task: "Follow up on the message", status: "started" });
        await tool("desk_task", { task: "Follow up on the message", status: "done", files: ["README.md"] });
        await tool("desk_finish", { summary: "Handled your message.", tests: "none" });
      }
    }
    return { blocked: true };
  };
  const end = () => update(id, { state: "blocked", status: "idle", waitingFor: undefined, runner: undefined });

  // On a real `--bg` start (2.1.283) no SessionStart reached the desk, so the
  // desk learns the real session id from `claude agents`. Send it on resume only.
  const BUILD = { command: "npm run build", description: "Build the project" };
  const ccDir = join(process.env.CLAUDE_CONFIG_DIR ?? join(DIR, "claude-config"), "projects", "fake-project");
  const ccTranscript = join(ccDir, `${a.sessionId}.jsonl`);
  if (resumed && a.copyOf) await pause(1500);
  else if (resumed) await hook("SessionStart", { source: "resume" });
  if (resumed) {
    note({ resumedWith: a.prompt });
    await pause(speed);
    if (scenario === "stranded") {
      // The stop interrupted the waiting call, as Claude Code records it.
      appendFileSync(ccTranscript, JSON.stringify({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "toolu_fake_build", content: "interrupted" }] } }) + "\n");
      const r = /approved/.test(a.prompt) ? await hook("PermissionRequest", { tool_name: "Bash", tool_input: BUILD }) : null;
      note({ rerun: r });
      if (r?.hookSpecificOutput?.decision?.behavior === "allow") await bash(BUILD.command);
      await tool("desk_finish", { summary: r ? `The build ran: ${r.hookSpecificOutput?.decision?.behavior}.` : "Skipped the build.", tests: "none" });
    } else if (scenario.startsWith("edit:")) {
      // --- claims --- Resumed with "free now" (its turn had ended) or another message.
      const file = scenario.slice(5);
      const edited = a.prompt.includes(`${file} is free now`) && (await edit(file));
      if (edited) note({ editedAfterFree: file });
      await tool("desk_task", { task: `Change ${file}`, status: "done", files: edited ? [file] : [] });
      await tool("desk_finish", { summary: edited ? `Changed ${file} once it was free.` : "Handled your message.", tests: "none" });
    } else if (scenario === "ask" || scenario === "slow") {
      await tool("desk_task", { task: "Write the README section", status: "done", files: ["README.md"], checks_met: [1, 2] });
      await tool("desk_finish", { summary: `Wrote the section, as you answered: ${a.prompt.split("\n")[0].slice(0, 80)}`, tests: "none" });
    } else {
      await tool("desk_task", { task: "Follow up on the message", status: "started" });
      await edit("README.md");
      await tool("desk_task", { task: "Follow up on the message", status: "done", files: ["README.md"] });
      await tool("desk_finish", { summary: "Handled your message.", tests: "none" });
    }
    await stop();
    end();
    return;
  }

  // --- claims ---
  if (scenario.startsWith("edit:")) {
    const file = scenario.slice(5);
    const task = `Change ${file}`;
    await tool("desk_begin", {
      goal: `Change ${file} and keep the rest of the project tidy.`,
      checks: [`${file} is changed`],
      tasks: [
        { title: task, visible: false },
        { title: "Tidy the notes", visible: false },
      ],
    });
    await tool("desk_task", { task, status: "started", doing: `Changing ${file}`, approach: `Edits ${file}, then keeps working on it for a while.` });
    let edited = await edit(file);
    // "free now" can ride back on any desk tool response, not only on hooks.
    let freeHeard = false;
    const listen = (r) => {
      if (JSON.stringify(r?.out ?? "").includes(`${file} is free now`)) freeHeard = true;
      return r;
    };
    if (!edited) {
      // As rules.md says: look up the file and the session editing it.
      listen(await tool("desk_recall", { query: `who is editing ${file}`, files: [file] }));
      listen(await tool("desk_task", { task, status: "blocked", note: `Waits for ${file}` }));
      listen(await tool("desk_task", {
        task: "Tidy the notes",
        status: "started",
        doing: "Tidying the notes while it waits",
        approach: `Another session is editing ${file}; it comes back to it when the desk says it is free.`,
      }));
    }
    for (let i = 0; i < 2400; i++) {
      await pause(Math.max(250, speed));
      const heard = JSON.stringify((i % 4 === 3 ? await read("README.md") : await bash(`echo step ${i}`)) ?? "");
      if (freeHeard || heard.includes(`${file} is free now`)) {
        freeHeard = false;
        await tool("desk_task", { task, status: "started", note: `Editing ${file}`, doing: `Changing ${file}`, approach: `${file} is free now; it makes its change.` });
        if (await edit(file)) {
          note({ editedAfterFree: file });
          edited = true;
        }
      }
      if (/wrap up/i.test(heard)) {
        await tool("desk_task", { task, status: "done", files: edited ? [file] : [] });
        await tool("desk_task", { task: "Tidy the notes", status: "done" });
        await tool("desk_finish", { summary: edited ? `Changed ${file}.` : `Could not change ${file}: another session was editing it.`, tests: "none" });
        break;
      }
    }
    await stop();
    end();
    return;
  }

  // --- claims --- Several files: one task each (tasks:) or one task for all (one-task:).
  if (scenario.startsWith("tasks:") || scenario.startsWith("one-task:")) {
    const files = scenario.slice(scenario.indexOf(":") + 1).split(",");
    const plan = scenario.startsWith("one-task:")
      ? [{ title: `Change ${files.join(" and ")}`, files, next: 0 }]
      : files.map((f) => ({ title: `Change ${f}`, files: [f], next: 0 }));
    await tool("desk_begin", {
      goal: `Change ${files.join(" and ")}.`,
      checks: files.map((f) => `${f} is changed`),
      tasks: plan.map((t) => ({ title: t.title, visible: false })),
    });
    // Steps a file is kept after its edit, so another session runs into it; longer for later tasks.
    const hold = (t) => 16 + 8 * plan.indexOf(t);
    let steps = 0;
    const step = async () => {
      await pause(Math.max(250, speed));
      if (steps++ % 4 === 3) await read(files[0]);
      else await bash(`echo step ${steps}`);
    };
    /** True once the desk has said the file is free (and forget that it did). */
    const heardFree = (f) => {
      const said = `${f} is free now`;
      if (!inbox.includes(said)) return false;
      inbox = inbox.split(said).join("");
      return true;
    };
    const todo = [...plan];
    const aside = [];
    while ((todo.length || aside.length) && steps < 2400) {
      const back = aside.findIndex((t) => heardFree(t.files[t.next]));
      const t = back >= 0 ? aside.splice(back, 1)[0] : todo.shift();
      if (!t) {
        await step(); // nothing to do but wait for a file
        continue;
      }
      await tool("desk_task", { task: t.title, status: "started", doing: `Changing ${t.files.join(" and ")}`, approach: "Edits the files one at a time." });
      let refused = false;
      while (t.next < t.files.length) {
        const f = t.files[t.next];
        if (!(await edit(f))) {
          // As rules.md says: look the file up, then do other tasks until it is yours.
          await tool("desk_recall", { query: `who is editing ${f}`, files: [f] });
          refused = true;
          break;
        }
        note({ edited: f });
        t.next++;
        for (let i = 0; i < hold(t); i++) {
          await step();
          // Like a real session: told a file it put aside is free, it makes that one-file change
          // straight away, without starting that task again, and reports it done.
          const now = aside.findIndex((x) => x.files.length === 1 && heardFree(x.files[x.next]));
          if (now < 0) continue;
          const [o] = aside.splice(now, 1);
          if (!(await edit(o.files[0]))) {
            aside.push(o);
            continue;
          }
          note({ edited: o.files[0], during: t.title });
          o.next++;
          await tool("desk_task", { task: o.title, status: "done", files: o.files });
          i = 0; // then goes on with this one
        }
      }
      if (refused) {
        if (todo.length) await tool("desk_task", { task: t.title, status: "blocked", note: `Waits for ${t.files[t.next]}` });
        aside.push(t);
        continue;
      }
      await tool("desk_task", { task: t.title, status: "done", files: t.files });
    }
    await tool("desk_finish", { summary: todo.length || aside.length ? "Gave up waiting for a file." : `Changed ${files.join(" and ")}.`, tests: "none" });
    await stop();
    end();
    return;
  }

  const begin = await tool("desk_begin", {
    goal: "Make the README explain the project in one paragraph.",
    checks: ["The README has an intro paragraph", "The wording was chosen by the person"],
    tasks: [{ title: scenario.startsWith("shots:") ? "Change the page" : "Write the README section", visible: scenario.startsWith("shots:") }],
  });
  note({ contextNotes: begin.out?.context_notes, workingNow: begin.out?.working_now });
  await pause(speed);

  if (scenario.startsWith("recall:")) {
    const r = await tool("desk_recall", { query: scenario.slice("recall:".length), files: ["README.md"] });
    note({ recall: r.out });
    await tool("desk_task", { task: "Write the README section", status: "done", files: ["README.md"] });
    await tool("desk_finish", { summary: "Looked up earlier work first.", tests: "none" });
    await stop();
    end();
    return;
  }

  if (scenario === "permission") {
    await tool("desk_task", { task: "Write the README section", status: "started", doing: "Running the build", approach: "It needs to run a shell command first." });
    update(id, { state: "blocked", status: "waiting", waitingFor: "permission prompt" });
    const r = await hook("PermissionRequest", {
      tool_name: "Bash",
      tool_input: BUILD,
      permission_suggestions: [{ type: "addRules", rules: [{ toolName: "Bash", ruleContent: "npm run build" }], behavior: "allow", destination: "localSettings" }],
    });
    note({ permission: r });
    update(id, { state: "working", status: "busy", waitingFor: undefined });
    await bash(r?.hookSpecificOutput?.decision?.updatedInput?.command ?? BUILD.command);
    await tool("desk_task", { task: "Write the README section", status: "done", files: ["README.md"] });
    await tool("desk_finish", { summary: `Permission was ${r?.hookSpecificOutput?.decision?.behavior ?? "not answered"}.`, tests: "none" });
    await stop();
    end();
    return;
  }

  if (scenario === "stranded") {
    await tool("desk_task", { task: "Write the README section", status: "started", doing: "Running the build", approach: "It needs to run a shell command first." });
    // Claude Code's own dialog holds the prompt: only the transcript shows the call.
    mkdirSync(ccDir, { recursive: true });
    appendFileSync(ccTranscript, JSON.stringify({ type: "assistant", message: { content: [{ type: "tool_use", id: "toolu_fake_build", name: "Bash", input: BUILD }] } }) + "\n");
    update(id, { state: "blocked", status: "waiting", waitingFor: "permission prompt" });
    await pause(600_000); // until `claude stop`
    return;
  }

  if (scenario.startsWith("shots:")) {
    const url = scenario.slice(6);
    await tool("desk_shot", { url, when: "before", task: "Change the page" });
    await tool("desk_task", { task: "Change the page", status: "started", doing: "Changing the page", approach: "Edits the HTML." });
    await edit("index.html");
    await tool("desk_task", { task: "Change the page", status: "done", files: ["index.html"] });
    await tool("desk_finish", { summary: "Changed the page.", tests: "pass" });
    await stop();
    end();
    return;
  }

  await tool("desk_task", {
    task: "Write the README section",
    status: "started",
    doing: "Writing the README introduction",
    approach: "It drafts one paragraph from the code and asks you to pick the tone.",
  });
  for (const f of ["README.md", "README.md"]) {
    await pause(speed);
    await edit(f);
  }
  await bash("ls");
  await tool("desk_found", { title: "Typo in the licence file", fixed: false, goal: "Fix the typo in LICENSE.", description: "The year is written as 20226." });
  await tool("desk_suggest", { title: "Add a contributing guide", goal: "Make it easy for others to help.", description: "A short CONTRIBUTING.md with how to run tests." });

  if (scenario === "slow") {
    for (let i = 0; i < 400; i++) {
      await pause(250);
      if (i % 4 === 3) await read("README.md");
      else await bash(`echo step ${i}`);
    }
  }

  if (scenario === "finish") {
    await tool("desk_task", { task: "Write the README section", status: "done", files: ["README.md"] });
    await tool("desk_finish", { summary: "Wrote the intro paragraph.", tests: "none" });
    await stop();
    end();
    return;
  }

  if (scenario === "skip-finish") {
    await tool("desk_task", { task: "Write the README section", status: "done", files: ["README.md"] });
    await stop();
    end();
    return;
  }

  const asked = await tool("desk_ask", {
    question: "Formal or friendly tone for the README?",
    context: "The code comments are informal, but the project is used by companies.",
    options: [
      { title: "Friendly", consequence: "Matches the code comments." },
      { title: "Formal", consequence: "Reads better for companies." },
    ],
    recommended: "Friendly",
    task: "Write the README section",
  });
  // Like a real session: if the answer is already in the response, carry on with it.
  const early = asked.out?.message_from_person;
  if (early) {
    note({ answeredInAsk: early });
    await tool("desk_task", { task: "Write the README section", status: "done", files: ["README.md"], checks_met: [1, 2] });
    await tool("desk_finish", { summary: `Wrote the section, as you answered: ${early.split("\n")[0].slice(0, 80)}`, tests: "none" });
  }
  await stop();
  end();
}
