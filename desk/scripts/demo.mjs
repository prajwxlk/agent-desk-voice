#!/usr/bin/env node
// npm run desk:demo: the desk in demo mode, for recording. Its own data folder (data-demo/)
// and dummy projects (demo-projects/), and a fake Claude Code instead of the real one: no
// real project is touched and no real session runs. Once the desk is up, a short show plays
// on Home: sessions start, work, ask, hit a permission prompt, stop, finish with a PR.
// Answer them from the UI or by voice; they carry on and finish.
//
// Flags:
//   --reset        wipe data-demo/ and demo-projects/ first, for a fresh show
//   --no-open      do not open the browser
//   --prod         serve the production build of the web app
//   --server-only  run only the desk server (drive it through its API)
//
// DEMO_SPEED=2 plays everything twice as fast (0.5: half as fast). Ports: DESK_WEB_PORT, DESK_SERVER_PORT.
// Ctrl+C stops the desk and its fake sessions.
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { ROOT, SERVER_PORT, WEB_PORT, c, step, ok, warn, fail, waitForHttp, needsEngineBuild } from "./lib.mjs";
import { DEMO_PROJECTS } from "../demo/projects.mjs";
import { SCENARIOS, demoSpeed, timeline } from "../demo/player.mjs";

const args = process.argv.slice(2);
const has = (f) => args.includes(f);
const DATA = join(ROOT, "data-demo");
const PROJECTS = join(ROOT, "demo-projects");
const FAKE = join(ROOT, "desk", "server", "test", "fake-claude.mjs");
const API = `http://127.0.0.1:${SERVER_PORT}/api`;
const WEB = `http://127.0.0.1:${WEB_PORT}`;
const speed = demoSpeed();

const env = {
  ...process.env,
  DESK_DATA_DIR: DATA,
  DESK_PROJECTS_DIR: PROJECTS,
  // The fake Claude Code from the tests, for the CLI and for desk-driven sessions.
  DESK_CLAUDE_BIN: FAKE,
  DESK_SESSION_CLAUDE_BIN: FAKE,
  DESK_RUNTIME: "host",
  FAKE_CLAUDE_DIR: join(DATA, "fake-claude"),
  FAKE_CLAUDE_DEFAULT: "demo",
  DEMO_SPEED: String(speed),
  // Claude Code's own settings, MCP servers and skills: a throwaway folder, never ~/.claude.
  CLAUDE_CONFIG_DIR: join(DATA, "claude-config"),
  // Voice spends real money: one running total and one limit with the normal desk.
  DESK_VOICE_USAGE_FILE: join(ROOT, "data", "voice-usage.jsonl"),
};

const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e?.code === "EPERM";
  }
};
const readPid = (file) => {
  try {
    return Number(JSON.parse(readFileSync(file, "utf8")).pid ?? 0);
  } catch {
    try {
      return Number(readFileSync(file, "utf8").trim()) || 0;
    } catch {
      return 0;
    }
  }
};

/** Stop the demo's session hosts (each runs one fake session) and wait for them to go. */
async function stopSessions() {
  const dir = join(DATA, "sessions");
  if (!existsSync(dir)) return 0;
  const pids = readdirSync(dir)
    .map((id) => readPid(join(dir, id, "host.json")))
    .filter((pid) => pid && alive(pid));
  for (const pid of pids) {
    try {
      process.kill(pid, "SIGTERM");
    } catch {}
  }
  const deadline = Date.now() + 8000;
  while (pids.some(alive) && Date.now() < deadline) await new Promise((r) => setTimeout(r, 200));
  for (const pid of pids.filter(alive)) {
    try {
      process.kill(pid, "SIGKILL");
    } catch {}
  }
  return pids.length;
}

function wipe() {
  // Voice's running total lives in data/ (DESK_VOICE_USAGE_FILE), so a reset never zeroes it.
  for (const dir of [DATA, PROJECTS]) if (dirname(dir) === ROOT) rmSync(dir, { recursive: true, force: true });
}

function git(cwd, ...a) {
  const r = spawnSync("git", ["-c", "user.name=Acme Dev", "-c", "user.email=dev@acme.example", "-c", "commit.gpgsign=false", ...a], { cwd, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${a[0]} failed in ${cwd}: ${(r.stderr || r.stdout || "").trim()}`);
}

/** The dummy projects: small git repos, made once. */
function makeProjects() {
  mkdirSync(PROJECTS, { recursive: true });
  for (const p of DEMO_PROJECTS) {
    const dir = join(PROJECTS, p.slug);
    if (existsSync(join(dir, ".git"))) continue;
    rmSync(dir, { recursive: true, force: true });
    for (const [file, text] of Object.entries({ ".gitignore": "node_modules/\n.env\n", ...p.files })) {
      mkdirSync(dirname(join(dir, file)), { recursive: true });
      writeFileSync(join(dir, file), text);
    }
    git(dir, "init", "-q", "-b", "main");
    git(dir, "add", "-A");
    git(dir, "commit", "-q", "-m", `Start ${p.name}`);
  }
}

async function api(path, body) {
  const res = await fetch(`${API}${path}`, body === undefined ? {} : { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const out = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`${path}: ${out.error ?? res.status}`);
  return out;
}

/** Register the dummy projects with the desk. Returns slug → project id. */
async function registerProjects() {
  const known = await api("/projects");
  const ids = {};
  for (const p of DEMO_PROJECTS) {
    const path = join(PROJECTS, p.slug);
    ids[p.slug] = known.find((k) => k.path === path)?.id ?? (await api("/projects", { mode: "link", name: p.name, path })).id;
  }
  return ids;
}

const clock = (sec) => `${Math.floor(sec / 60)}:${String(Math.floor(sec % 60)).padStart(2, "0")}`;

function banner(url) {
  const name = (slug) => DEMO_PROJECTS.find((p) => p.slug === slug)?.name;
  const lines = [];
  for (const s of SCENARIOS) {
    lines.push([s.startAt / speed, `${s.title} (${name(s.project)}) starts`]);
    for (const t of timeline(s)) lines.push([t.at, `  ${s.title}: ${t.what}`]);
  }
  lines.sort((a, b) => a[0] - b[0]);
  console.log(`
${c.bold("Demo mode")}  ${url}
  Fake Claude Code sessions in dummy projects (${c.dim("demo-projects/")}), data in ${c.dim("data-demo/")}.
  Nothing real runs. Answer from the desk or by voice; sessions carry on and finish.
  New sessions you start in a demo project play a short made-up script.
  ${c.dim(`Speed ${speed}x (DEMO_SPEED). Ctrl+C stops it; npm run desk:demo -- --reset starts over.`)}

${c.bold("What happens")} ${c.dim("(roughly)")}
${lines.map(([t, what]) => `  ${c.dim(clock(t))}  ${what}`).join("\n")}
`);
}

/** Print each card's change of state, so the presenter knows when to act. */
function narrate(t0) {
  const seen = new Map();
  const timer = setInterval(async () => {
    let cards = [];
    try {
      cards = (await api("/sessions")).cards;
    } catch {
      return;
    }
    for (const card of cards) {
      const key = `${card.state}|${card.stateLine}`;
      const before = seen.get(card.id);
      if (before === key || (before === undefined && card.state === "starting")) continue;
      seen.set(card.id, key);
      if (card.state === "working" && before?.startsWith("working|")) continue;
      const col = { needs: c.yellow("needs you"), running: c.blue("running"), review: c.green("ready to review") }[card.column] ?? card.column;
      console.log(`  ${c.dim(clock((Date.now() - t0) / 1000))}  ${card.title}: ${col} · ${card.stateLine}`);
    }
  }, 1500);
  timer.unref();
}

async function show(ids) {
  const existing = (await api("/sessions")).cards.filter((x) => !x.sample);
  if (existing.length) {
    warn(`This demo desk already has ${existing.length} sessions, so the show does not start again. Run npm run desk:demo -- --reset for a fresh one.`);
    return;
  }
  const t0 = Date.now();
  narrate(t0);
  for (const s of [...SCENARIOS].sort((a, b) => a.startAt - b.startAt)) {
    const timer = setTimeout(async () => {
      try {
        await api("/sessions", { task: s.task, projectId: ids[s.project], place: "worktree" });
      } catch (e) {
        fail(`Could not start "${s.title}": ${e.message}`);
      }
    }, (s.startAt * 1000) / speed);
    timer.unref();
  }
}

let child;
let stopping = false;
async function stop(code = 0) {
  if (stopping) return;
  stopping = true;
  if (child && child.exitCode === null) {
    child.kill("SIGINT");
    await new Promise((r) => {
      child.once("exit", r);
      setTimeout(r, 12_000).unref();
    });
  }
  const n = await stopSessions();
  if (n) console.log(`  stopped ${n} fake session${n === 1 ? "" : "s"}`);
  process.exit(code);
}
process.on("SIGINT", () => void stop(0));
process.on("SIGTERM", () => void stop(0));

async function main() {
  console.log(c.bold("Agent desk: demo mode"));
  const lock = join(DATA, "desk-server.pid");
  const pid = existsSync(lock) ? readPid(lock) : 0;
  if (pid && alive(pid)) {
    fail(`A demo desk is already running (pid ${pid}). Stop it first.`);
    process.exit(1);
  }
  // Never talk to another desk (its data is real): the demo's ports must be free.
  const busy = async (url) => fetch(url, { signal: AbortSignal.timeout(1500) }).then(() => true, () => false);
  const serverOnly = has("--server-only");
  for (const [port, url] of [[SERVER_PORT, `${API}/health`], ...(serverOnly ? [] : [[WEB_PORT, WEB]])]) {
    if (await busy(url)) {
      fail(`Something already answers on 127.0.0.1:${port}, probably the normal desk. Stop it first: demo mode uses the same ports.`);
      process.exit(1);
    }
  }
  if (has("--reset")) {
    const n = await stopSessions();
    wipe();
    ok(`wiped data-demo/ and demo-projects/${n ? ` (stopped ${n} leftover fake sessions)` : ""}`);
  }
  makeProjects();
  ok(`dummy projects in demo-projects/: ${DEMO_PROJECTS.map((p) => p.name).join(", ")}`);

  if (serverOnly) {
    if (needsEngineBuild()) {
      fail("The Native engine is not built. Run npm run desk:setup (or npm run desk once) first.");
      process.exit(1);
    }
    step(`Starting the desk server on 127.0.0.1:${SERVER_PORT}`);
    child = spawn(process.execPath, [join(ROOT, "node_modules", "tsx", "dist", "cli.mjs"), join(ROOT, "desk", "server", "src", "main.ts")], { cwd: ROOT, env, stdio: "inherit" });
  } else {
    const pass = args.filter((a) => a === "--no-open" || a === "--prod");
    child = spawn(process.execPath, [join(ROOT, "desk", "scripts", "desk.mjs"), ...pass], { cwd: ROOT, env, stdio: "inherit" });
  }
  child.on("exit", (code) => {
    if (!stopping) void stop(code ?? 1);
  });

  if (!(await waitForHttp(`${API}/health`, 180_000))) {
    fail("The desk server did not come up.");
    return stop(1);
  }
  const ids = await registerProjects();
  ok("dummy projects added to the desk");
  // Start the show once the page can show it.
  if (!serverOnly && !(await waitForHttp(WEB, 180_000))) {
    fail("The web app did not come up.");
    return stop(1);
  }
  banner(serverOnly ? API : WEB);
  await show(ids);
}

main().catch((e) => {
  fail(e.message);
  void stop(1);
});
