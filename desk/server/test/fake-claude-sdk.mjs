/**
 * The fake `claude` in stream-json mode: what the Agent SDK runs. It speaks the
 * SDK's control protocol on stdin/stdout (initialize, interrupt,
 * set_permission_mode, set_model, mcp_status, get_context_usage, rewind_files,
 * can_use_tool) and acts out the same scenarios as the background fake, posting
 * real hooks and calling the real desk tools, while emitting SDK messages
 * (init, assistant, user, result, session_state_changed) for the Console.
 *
 * Extra scenarios here:
 *   ask-user   asks two questions with AskUserQuestion, then finishes with the answers
 *   plan       waits for plan approval (ExitPlanMode), then works in the mode picked
 *
 * Demo scenarios (`npm run desk:demo`): a "[demo:<name>]" tag, or in demo mode
 * (FAKE_CLAUDE_DEFAULT=demo) any prompt, plays a script from desk/demo/scenarios.mjs.
 *
 * Slash commands: /compact, /context, /cost, /usage, /clear, /model x, /mcp,
 * /theme (not available), skills and anything else go to the "model".
 * State: $FAKE_CLAUDE_DIR/sdk-sessions.json and <short id>.transcript.jsonl.
 */
import { createInterface } from "node:readline";
import { randomUUID } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { isDemoMode, listFiles, pickDemo, playFirstTurn, playFollowUp } from "../../demo/player.mjs";

const COMMANDS = [
  { name: "compact", description: "Clear conversation history but keep a summary in context", argumentHint: "<optional custom summarization instructions>", builtin: true },
  { name: "clear", description: "Clear conversation history and free up context", argumentHint: "", builtin: true },
  { name: "context", description: "Show current context usage", argumentHint: "", builtin: true },
  { name: "cost", description: "Show the total cost and duration of the current session", argumentHint: "", builtin: true },
  { name: "usage", description: "Show plan usage limits", argumentHint: "", builtin: true },
  { name: "model", description: "Set the AI model for Claude Code", argumentHint: "[model]", builtin: true },
  { name: "mcp", description: "Manage MCP servers", argumentHint: "[reconnect|enable|disable <server>]", builtin: true },
  { name: "init", description: "Initialize a new CLAUDE.md file with codebase documentation", argumentHint: "", builtin: true },
  { name: "review", description: "Review a pull request", argumentHint: "", builtin: true },
  { name: "theme", description: "Change the theme", argumentHint: "", builtin: true },
  { name: "fake-skill", description: "A skill the fake knows", argumentHint: "[what]" },
  { name: "fakeplug:hello", description: "A plugin command", argumentHint: "" },
  { name: "mcp__fake__prompt", description: "An MCP prompt", argumentHint: "<topic>" },
];
const MODELS = [
  { value: "default", displayName: "Default (recommended)", description: "The model Claude Code picks" },
  { value: "fake-opus", displayName: "Fake Opus", description: "The big one" },
  { value: "fake-haiku", displayName: "Fake Haiku", description: "The quick one" },
];

// In demo mode it looks like an ordinary Claude Code: no "fake" in what the desk shows.
const DEMO = isDemoMode();
const ID = DEMO
  ? {
      version: "2.1.332",
      model: "sonnet",
      commands: COMMANDS.filter((c) => c.builtin),
      models: [MODELS[0], { value: "opus", displayName: "Opus", description: "For complex work" }, { value: "sonnet", displayName: "Sonnet", description: "For everyday tasks" }, { value: "haiku", displayName: "Haiku", description: "Fastest for quick answers" }],
      account: { email: "dev@acme.example", subscriptionType: "max" },
      skills: [],
      plugins: [],
    }
  : { version: "2.1.332-fake", model: "fake-sonnet", commands: COMMANDS, models: MODELS, account: { email: "fake@example.com", subscriptionType: "fake" }, skills: ["fake-skill"], plugins: [{ name: "fakeplug", path: "/tmp/fakeplug" }] };

const INTERRUPT = new Error("interrupted");

export async function runSdk(args, { DIR, log }) {
  const opt = (name) => {
    const i = args.indexOf(name);
    if (i >= 0) return args[i + 1];
    const p = args.find((a) => a.startsWith(`${name}=`));
    return p ? p.slice(name.length + 1) : undefined;
  };
  const resumeId = opt("--resume");
  let sessionId = resumeId ?? opt("--session-id") ?? randomUUID();
  let mode = opt("--permission-mode") ?? "default";
  let model = opt("--model") ?? ID.model;
  const settingsPath = opt("--settings");
  const mcpConfig = JSON.parse(opt("--mcp-config") ?? "{}");
  const cwd = process.cwd();
  const speed = Number(process.env.FAKE_CLAUDE_STEP_MS ?? 150);
  const settings = settingsPath && existsSync(settingsPath) ? JSON.parse(readFileSync(settingsPath, "utf8")) : {};
  const hookUrl = settings.hooks?.PostToolUse?.[0]?.hooks?.[0]?.url;
  const mcpUrl = mcpConfig.mcpServers?.desk?.url;

  const short = () => sessionId.slice(0, 8);
  const note = (o) => appendFileSync(join(DIR, `${short()}.transcript.jsonl`), JSON.stringify(o) + "\n");
  const recFile = join(DIR, "sdk-sessions.json");
  const rec = (patch) => {
    const all = existsSync(recFile) ? JSON.parse(readFileSync(recFile, "utf8")) : {};
    const cur = all[sessionId] ?? { sessionId, cwd, prompts: [], starts: 0 };
    all[sessionId] = { ...cur, ...patch(cur) };
    // Several sessions share this file: replace it whole, so none reads it half written.
    const tmp = `${recFile}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(all, null, 2));
    renameSync(tmp, recFile);
    return all[sessionId];
  };
  const record = rec((r) => ({
    starts: r.starts + 1,
    mode,
    model,
    resumed: !!resumeId,
    pid: process.pid,
    settings: settingsPath,
    resumeInterruptedTurn: process.env.CLAUDE_CODE_RESUME_INTERRUPTED_TURN === "1",
  }));
  let firstPrompt = record.firstPrompt;

  // ---------------------------------------------------------------- protocol
  const out = (o) => process.stdout.write(JSON.stringify(o) + "\n");
  const base = () => ({ uuid: randomUUID(), session_id: sessionId });
  let reqN = 0;
  const waiting = new Map();
  const askHost = (request) =>
    new Promise((resolve) => {
      const id = `fake-${++reqN}`;
      waiting.set(id, resolve);
      out({ type: "control_request", request_id: id, request });
    });
  const respond = (request_id, response) => out({ type: "control_response", response: { subtype: "success", request_id, response } });

  const queue = [];
  let wake;
  let closed = false;
  let interrupted = false;
  const rl = createInterface({ input: process.stdin });
  rl.on("line", (line) => {
    let m;
    try {
      m = JSON.parse(line);
    } catch {
      return;
    }
    if (m.type === "control_response") {
      const r = m.response;
      const w = waiting.get(r?.request_id);
      if (w) {
        waiting.delete(r.request_id);
        w(r.response ?? {});
      }
      return;
    }
    if (m.type === "control_request") return control(m.request_id, m.request ?? {});
    if (m.type === "user") {
      queue.push(m);
      wake?.();
    }
  });
  rl.on("close", () => {
    closed = true;
    wake?.();
  });

  function control(id, req) {
    switch (req.subtype) {
      case "initialize":
        rec(() => ({ appendSystemPrompt: (req.appendSystemPrompt ?? "").slice(0, 80) }));
        return respond(id, { commands: ID.commands, agents: [], output_style: "default", available_output_styles: ["default"], models: ID.models, account: ID.account });
      case "interrupt":
        interrupted = true;
        note({ interrupted: true });
        return respond(id, {});
      case "set_permission_mode":
        mode = req.mode === "manual" ? "default" : req.mode;
        rec(() => ({ mode }));
        note({ modeSet: mode });
        respond(id, { mode });
        return out({ type: "system", subtype: "status", status: null, permissionMode: mode, ...base() });
      case "set_model":
        model = req.model ?? ID.model;
        rec(() => ({ model }));
        note({ modelSet: model });
        return respond(id, {});
      case "mcp_status":
        return respond(id, { mcpServers: Object.keys(mcpConfig.mcpServers ?? {}).map((name) => ({ name, status: "connected", scope: "dynamic" })) });
      case "mcp_reconnect":
      case "mcp_toggle":
        note({ mcp: req.subtype, server: req.serverName, enabled: req.enabled });
        return respond(id, {});
      case "get_context_usage":
        return respond(id, { totalTokens: 12000, maxTokens: 200000, percentage: 6, model, categories: [{ name: "Messages", tokens: 9000 }] });
      case "rewind_files":
        note({ rewind: req.user_message_id, dryRun: !!req.dry_run });
        return respond(id, { canRewind: true, filesChanged: ["README.md"], insertions: 0, deletions: 2 });
      case "reload_plugins":
      case "reload_skills":
        note({ reload: req.subtype });
        return respond(id, {});
      default:
        return respond(id, {});
    }
  }

  const next = () =>
    new Promise((resolve) => {
      const take = () => {
        if (queue.length) return resolve(queue.shift());
        if (closed) return resolve(null);
        wake = () => {
          wake = undefined;
          take();
        };
      };
      take();
    });

  const pause = async (ms) => {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      if (interrupted) throw INTERRUPT;
      await new Promise((r) => setTimeout(r, Math.min(25, end - Date.now())));
    }
    if (interrupted) throw INTERRUPT;
  };

  // ---------------------------------------------------------------- what the "model" does
  const hook = async (event, extra = {}) => {
    if (!hookUrl) return {};
    // Like Claude Code, a hook that cannot be reached is not an error for the session.
    let text = "";
    try {
      const res = await fetch(hookUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ session_id: sessionId, cwd, hook_event_name: event, permission_mode: mode, transcript_path: join(DIR, `${short()}.transcript.jsonl`), ...extra }),
      });
      text = await res.text();
    } catch {
      note({ hook: event, unreachable: true });
      return {};
    }
    const body = text ? JSON.parse(text) : {};
    note({ hook: event, out: body });
    log(short(), `hook ${event} -> ${text.slice(0, 200)}`);
    return body;
  };
  const say = (text) => {
    const words = text.split(" ");
    out({ type: "stream_event", event: { type: "message_start" }, parent_tool_use_id: null, ...base() });
    for (let i = 0; i < words.length; i += 3)
      out({ type: "stream_event", event: { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: (i ? " " : "") + words.slice(i, i + 3).join(" ") } }, parent_tool_use_id: null, ...base() });
    out({ type: "assistant", message: { role: "assistant", content: [{ type: "text", text }] }, parent_tool_use_id: null, ...base() });
  };
  const toolCall = (name, input) => {
    const id = `toolu_${randomUUID().replace(/-/g, "").slice(0, 16)}`;
    out({ type: "assistant", message: { role: "assistant", content: [{ type: "tool_use", id, name, input }] }, parent_tool_use_id: null, ...base() });
    return (result, isError = false) =>
      out({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content: typeof result === "string" ? result : JSON.stringify(result ?? {}).slice(0, 600), is_error: isError }] }, parent_tool_use_id: null, ...base() });
  };
  let rpc = 0;
  const mcp = async (method, params) => {
    // Like Claude Code, an MCP server that cannot be reached gives the model an error, not a crash.
    try {
      const res = await fetch(mcpUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
        body: JSON.stringify({ jsonrpc: "2.0", id: ++rpc, method, params }),
      });
      const text = await res.text();
      return text.startsWith("event:") || text.startsWith("data:") ? JSON.parse(text.split("\n").find((l) => l.startsWith("data:")).slice(5)) : JSON.parse(text);
    } catch (e) {
      return { error: { message: String(e?.message ?? e) } };
    }
  };
  const tool = async (name, input) => {
    if (interrupted) throw INTERRUPT;
    const done = toolCall(`mcp__desk__${name}`, input);
    await mcp("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "fake-claude", version: "0" } });
    const r = await mcp("tools/call", { name, arguments: input });
    const o = r.result?.structuredContent ?? r.result?.content?.[0]?.text ?? r.error;
    done(o, !!r.result?.isError);
    note({ tool: name, input, out: o, isError: !!r.result?.isError });
    await hook("PostToolUse", { tool_name: `mcp__desk__${name}`, tool_input: input, tool_response: o });
    return { out: o, isError: !!r.result?.isError };
  };
  const edit = async (file) => {
    if (interrupted) throw INTERRUPT;
    const path = join(cwd, file);
    const done = toolCall("Edit", { file_path: path, old_string: "", new_string: "x" });
    appendFileSync(path, `\nEdited by the fake session at ${new Date().toISOString()}\n`);
    done(`The file ${path} has been updated.`);
    await hook("PostToolUse", { tool_name: "Edit", tool_input: { file_path: path, old_string: "", new_string: "x" }, tool_response: { filePath: path } });
  };
  /** A tool call that needs the person's permission in this mode: ask the host (canUseTool). */
  const canUse = async (toolName, input, suggestions = []) => {
    const done = toolCall(toolName, input);
    note({ asking: toolName });
    const r = await askHost({ subtype: "can_use_tool", tool_name: toolName, input, tool_use_id: `toolu_perm_${reqN}`, permission_suggestions: suggestions });
    note({ permission: toolName, answer: r });
    for (const u of r.updatedPermissions ?? []) if (u.type === "setMode") mode = u.mode === "manual" ? "default" : u.mode;
    done(r.behavior === "allow" ? "ok" : (r.message ?? "denied"), r.behavior !== "allow");
    return r;
  };
  const bash = async (command) => {
    if (interrupted) throw INTERRUPT;
    const done = toolCall("Bash", { command, description: command });
    done("ok");
    await hook("PostToolUse", { tool_name: "Bash", tool_input: { command, description: command }, tool_response: { stdout: "ok" } });
  };
  // ---------------------------------------------------------------- demo scenarios (desk/demo)
  let demo = null;
  const demoFile = () => join(DIR, `${sessionId}.demo.json`);
  /** A tool call that needs no permission: shown in the Console, reported with PostToolUse. */
  const demoCall = async (name, input, result, response) => {
    if (interrupted) throw INTERRUPT;
    toolCall(name, input)(result);
    return hook("PostToolUse", { tool_name: name, tool_input: input, tool_response: response ?? { stdout: result } });
  };
  const demoWrite = async (name, file, text, append) => {
    const path = join(cwd, file);
    mkdirSync(dirname(path), { recursive: true });
    if (append) appendFileSync(path, text);
    else writeFileSync(path, text);
    const input = append ? { file_path: path, old_string: "", new_string: text } : { file_path: path, content: text };
    return demoCall(name, input, `The file ${path} has been ${append ? "updated" : "created"}.`, { filePath: path });
  };
  const demoIo = {
    say,
    pause,
    tool,
    read: (file) => {
      const path = join(cwd, file);
      return demoCall("Read", { file_path: path }, existsSync(path) ? readFileSync(path, "utf8").slice(0, 600) : "", { type: "text" });
    },
    grep: (pattern) => demoCall("Grep", { pattern }, "Found 3 files"),
    bash: (command, description) => demoCall("Bash", { command, description }, "ok"),
    edit: (file, add) => demoWrite("Edit", file, add, true),
    write: (file, content) => demoWrite("Write", file, content, false),
    permission: async (toolName, input, suggestions) => {
      const r = await canUse(toolName, input, suggestions);
      if (r.behavior === "allow") await hook("PostToolUse", { tool_name: toolName, tool_input: r.updatedInput ?? input, tool_response: { stdout: "ok" } });
      return r;
    },
    memo: {
      get: () => (existsSync(demoFile()) ? JSON.parse(readFileSync(demoFile(), "utf8")) : {}),
      set: (patch) => writeFileSync(demoFile(), JSON.stringify({ ...demoIo.memo.get(), ...patch })),
    },
    files: () => listFiles(cwd),
  };

  const stop = async () => {
    for (let i = 0; i < 3; i++) {
      const r = await hook("Stop", { stop_hook_active: i > 0, last_assistant_message: "done" });
      if (r.decision !== "block") return;
      note({ gate: r.reason });
      if (demo && /Message from the person/.test(r.reason)) await playFollowUp(demo, r.reason, demoIo);
      else if (/without reporting/.test(r.reason)) await tool("desk_finish", { summary: "Finished after the desk reminded me to report.", tests: "none" });
      else if (/Message from the person/.test(r.reason)) {
        await tool("desk_task", { task: "Follow up on the message", status: "started" });
        await tool("desk_task", { task: "Follow up on the message", status: "done", files: ["README.md"] });
        await tool("desk_finish", { summary: "Handled your message.", tests: "none" });
      }
    }
  };

  async function scenario(text) {
    demo = pickDemo(text, () => listFiles(cwd));
    if (demo) return void (await playFirstTurn(demo, demoIo));
    const name = /\[scenario:([^\]]+)\]/.exec(text)?.[1] ?? "ask";
    say("I'll plan the work and report it to the desk.");
    await tool("desk_begin", {
      goal: "Make the README explain the project in one paragraph.",
      checks: ["The README has an intro paragraph", "The wording was chosen by the person"],
      tasks: [{ title: "Write the README section", visible: false }],
    });
    await pause(speed);
    if (name === "plan") {
      const r = await canUse("ExitPlanMode", { plan: "1. Read the README.\n2. Write one intro paragraph.\n3. Report to the desk." });
      if (r.behavior !== "allow") {
        say(`Keeping on planning. ${r.message ?? ""}`);
        return;
      }
      await tool("desk_task", { task: "Write the README section", status: "started", doing: "Writing the README introduction", approach: `Plan approved; working in ${mode} mode.` });
      await edit("README.md");
      await tool("desk_task", { task: "Write the README section", status: "done", files: ["README.md"] });
      await tool("desk_finish", { summary: `Plan approved. Mode after approval: ${mode}.`, tests: "none" });
      return;
    }
    if (name === "ask-user") {
      const questions = [
        { question: "Which colour for the header?", header: "Colour", options: [{ label: "Blue", description: "Calm" }, { label: "Green", description: "Fresh" }], multiSelect: false },
        { question: "Which size?", header: "Size", options: [{ label: "Small" }, { label: "Large" }], multiSelect: false },
      ];
      const r = await canUse("AskUserQuestion", { questions });
      const answers = r.updatedInput?.answers ?? {};
      note({ answers });
      await tool("desk_task", { task: "Write the README section", status: "done", files: ["README.md"] });
      await tool("desk_finish", { summary: `Answers: ${Object.values(answers).join(", ")}`, tests: "none" });
      return;
    }
    if (name === "permission") {
      await tool("desk_task", { task: "Write the README section", status: "started", doing: "Running the build", approach: "It needs to run a shell command first." });
      const r = await canUse("Bash", { command: "npm run build", description: "Build the project" }, [
        { type: "addRules", rules: [{ toolName: "Bash", ruleContent: "npm run build" }], behavior: "allow", destination: "localSettings" },
      ]);
      await tool("desk_task", { task: "Write the README section", status: "done", files: ["README.md"] });
      await tool("desk_finish", { summary: `Permission was ${r.behavior}${r.updatedPermissions?.length ? " (always)" : ""}.`, tests: "none" });
      return;
    }
    await tool("desk_task", { task: "Write the README section", status: "started", doing: "Writing the README introduction", approach: "It drafts one paragraph and asks you to pick the tone." });
    await edit("README.md");
    await bash("ls");
    // As the background fake does: something found on the way, and a suggestion.
    await tool("desk_found", { title: "Typo in the licence file", fixed: false, goal: "Fix the typo in LICENSE.", description: "The year is written as 20226." });
    await tool("desk_suggest", { title: "Add a contributing guide", goal: "Make it easy for others to help.", description: "A short CONTRIBUTING.md with how to run tests." });
    if (name === "slow") {
      for (let i = 0; i < 400; i++) {
        await pause(250);
        await bash(`echo step ${i}`);
      }
    }
    if (name === "finish") {
      await tool("desk_task", { task: "Write the README section", status: "done", files: ["README.md"] });
      await tool("desk_finish", { summary: "Wrote the intro paragraph.", tests: "none" });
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
    const early = asked.out?.message_from_person;
    if (early) {
      await tool("desk_task", { task: "Write the README section", status: "done", files: ["README.md"], checks_met: [1, 2] });
      await tool("desk_finish", { summary: `Wrote the section, as you answered: ${early.split("\n")[0].slice(0, 80)}`, tests: "none" });
    } else say("I asked on the desk; I'll carry on when you answer.");
  }

  async function followUp(text) {
    note({ resumedWith: text });
    demo ??= pickDemo(firstPrompt, () => listFiles(cwd));
    if (demo) return void (await playFollowUp(demo, text, demoIo));
    const name = /\[scenario:([^\]]+)\]/.exec(firstPrompt ?? "")?.[1] ?? "ask";
    await pause(speed);
    if (name === "ask" && /answered your question/.test(text)) {
      await tool("desk_task", { task: "Write the README section", status: "done", files: ["README.md"], checks_met: [1, 2] });
      await tool("desk_finish", { summary: `Wrote the section, as you answered: ${text.split("\n")[0].slice(0, 80)}`, tests: "none" });
      return;
    }
    if (name === "slow" && !/\[then:finish\]/.test(text)) {
      for (let i = 0; i < 400; i++) {
        await pause(250);
        await bash(`echo more ${i}`);
      }
    }
    say(`On it: ${text.slice(0, 80)}`);
    await tool("desk_task", { task: "Follow up on the message", status: "started" });
    await edit("README.md");
    await tool("desk_task", { task: "Follow up on the message", status: "done", files: ["README.md"] });
    await tool("desk_finish", { summary: "Handled your message.", tests: "none" });
  }

  async function slash(text) {
    const [cmd, ...rest] = text.trim().slice(1).split(/\s+/);
    const argText = rest.join(" ");
    note({ command: cmd, args: argText });
    // As Claude Code 2.1.332 streams it: the output as a "<synthetic>" assistant message.
    const local = (content) => out({ type: "assistant", message: { role: "assistant", model: "<synthetic>", content: [{ type: "text", text: content }] }, parent_tool_use_id: null, ...base() });
    switch (cmd) {
      case "compact":
        out({ type: "system", subtype: "status", status: "compacting", ...base() });
        await pause(speed);
        out({ type: "system", subtype: "compact_boundary", compact_metadata: { trigger: "manual", pre_tokens: 52000, post_tokens: 8000 }, ...base() });
        return;
      case "context":
        return local("Context usage: 12k of 200k tokens (6%)");
      case "cost":
      case "usage":
        return local("Total cost: $0.01");
      case "clear": {
        const next = randomUUID();
        out({ type: "conversation_reset", new_conversation_id: next, trigger: "clear", ...base() });
        sessionId = next;
        rec(() => ({ firstPrompt }));
        return;
      }
      case "model":
        model = argText || "default";
        rec(() => ({ model }));
        return local(`Set model to ${model}`);
      case "mcp":
        return local(argText ? `MCP: ${argText} done` : "MCP servers: desk (connected)");
      case "theme":
      case "terminal-setup":
        return local(`/${cmd} isn't available in this environment.`);
      default:
        say(`Ran /${cmd}${argText ? ` with: ${argText}` : ""}`);
    }
  }

  // ---------------------------------------------------------------- the session loop
  let initSent = false;
  let first = !resumeId;
  while (true) {
    const m = await next();
    if (!m) break;
    interrupted = false;
    const content = m.message?.content;
    const text = typeof content === "string" ? content : (content ?? []).filter((b) => b.type === "text").map((b) => b.text).join("\n");
    const images = Array.isArray(content) ? content.filter((b) => b.type === "image").length : 0;
    rec((r) => ({ prompts: [...(r.prompts ?? []), text], ...(images ? { images: (r.images ?? 0) + images } : {}) }));
    note({ prompt: text, images });
    // --replay-user-messages: echo it back with an id (as Claude Code does, not for slash commands).
    if (args.includes("--replay-user-messages") && !text.trim().startsWith("/")) out({ type: "user", message: m.message, parent_tool_use_id: null, isReplay: true, ...base() });
    if (!initSent) {
      initSent = true;
      await hook("SessionStart", { source: resumeId ? "resume" : "startup" }).catch(() => {});
      out({
        type: "system",
        subtype: "init",
        cwd,
        model,
        permissionMode: mode,
        tools: ["Bash", "Edit", "Read", "AskUserQuestion", "ExitPlanMode"],
        mcp_servers: Object.keys(mcpConfig.mcpServers ?? {}).map((name) => ({ name, status: "connected" })),
        slash_commands: ID.commands.map((c) => c.name),
        skills: ID.skills,
        plugins: ID.plugins,
        agents: ["general-purpose"],
        output_style: "default",
        apiKeySource: "none",
        claude_code_version: ID.version,
        ...base(),
      });
    }
    out({ type: "system", subtype: "session_state_changed", state: "running", ...base() });
    const started = Date.now();
    let subtype = "success";
    let failure;
    try {
      if (text.startsWith("/")) await slash(text);
      else if (first) {
        first = false;
        firstPrompt = text;
        rec(() => ({ firstPrompt }));
        await scenario(text);
        await stop();
      } else {
        await followUp(text);
        await stop();
      }
    } catch (e) {
      subtype = "error_during_execution";
      if (e?.demoStop) failure = e.message;
      else if (e !== INTERRUPT) log(short(), `turn failed: ${e?.stack ?? e}`);
      else note({ turnInterrupted: true });
    }
    out({
      type: "result",
      subtype,
      is_error: subtype !== "success",
      duration_ms: Date.now() - started,
      duration_api_ms: 0,
      num_turns: 1,
      result: subtype === "success" ? "done" : (failure ?? "Interrupted"),
      stop_reason: null,
      total_cost_usd: 0.001,
      usage: {},
      modelUsage: {},
      permission_denials: [],
      errors: subtype === "success" ? [] : [failure ?? "Interrupted by the person"],
      ...base(),
    });
    out({ type: "system", subtype: "session_state_changed", state: "idle", ...base() });
  }
}
