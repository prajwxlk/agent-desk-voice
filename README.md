# Agent desk

One screen for every Claude Code session you run: what each one needs from you, and proof of what it changed. Claude Code runs the sessions, the open-source [Native](https://github.com/withnative/native) engine keeps what must last, and a Next.js app is the screen. `PLAN.md` is the spec; `docs/build-log.md` says what was built and checked.

## Start

You need git, Node 20 or later, Rust through [rustup](https://rustup.rs) (the engine pins its own toolchain), and Claude Code with background sessions (`claude agents --json` should print a list).

```bash
npm run desk:setup
```

First run only. It checks the tools, installs dependencies, clones the engine into `vendor/native` at the commit in `desk/engine.json`, builds it (about ten minutes), creates `data/native.db` and checks that a record survives a restart, and makes sure Playwright has a Chromium.

```bash
npm run desk
```

Every day. Builds the engine only if the pinned commit changed, starts the desk server on `127.0.0.1:4311` and the web app on `127.0.0.1:4310`, and opens the browser. Ctrl+C stops all three. Add `-- --prod` to serve a production build of the web app, `-- --no-open` to skip the browser.

To see the design's sample sessions:

```bash
npm run desk:seed
```

`-- --reset` replaces old samples; `-- --pricing working` or `-- --pricing finished` shows "Rebuild the pricing page" in its other states. Sample projects cannot run sessions.

## First real session

1. On Home, click **+** next to Projects (or **New project** in the New session dialog). Start a fresh repo in `projects/`, clone a URL into it, or link a folder anywhere on disk.
2. **Claude Code must trust the project folder once.** The first time, run `claude` in that folder and accept the trust prompt. If you forget, the session shows under Needs you with the command to copy and a **Try again** button.
3. **New session**: describe the task, pick the project and where it runs. *Here* edits the folder directly; *New worktree* lets Claude Code move into `.claude/worktrees/` before editing; *Cloud* launches `claude --cloud` and links out (cloud sessions cannot report to a desk on your machine). *Permission mode* picks *Manual*, *Accept edits* or *Auto*, as in Claude Code.

The session appears under Running with its live activity line, moves to Needs you when it asks something, and to Ready to review when it calls `desk_finish`.

**Permission mode on a running session.** The *Mode* menu on a session's page switches it at any time, as Shift+Tab does in Claude Code. During a turn the switch reaches the session at its next step (a switch to a stricter mode makes that next step wait for you); between turns it applies when the session next runs.

**Permission prompts.** Every prompt Claude Code would show in its dialog shows under Needs you with the dialog's choices: *Allow*, *Yes, and don't ask again for …*, *Edit command*, and *Deny* with a note on what to do instead. The desk holds a prompt for up to 24 hours. If Claude Code's own dialog holds it (the desk restarted while it waited, for example), the desk reads the waiting step from the transcript and still offers Allow and Deny: answering stops the session and resumes it with your answer.

## Voice

Talk to your sessions while you watch the cards. Click **Talk** on Home, next to New session:

- "What's going on?" gets a two-sentence update across every session.
- "Let's go through them one by one": the card it is talking about is highlighted and opened.
- When a session finishes or needs a decision, it tells you out loud; answer by voice and the answer goes to that session.
- "Allow it", "tell the pricing one to keep monthly as default", "start a session in RankHive to fix the footer links".

An orb at the bottom of Home shows it listening, thinking and speaking; click it (or press Space) to mute, Esc ends. It needs an OpenAI key. Put it in `.env.local` at the top of the repo (ignored by git; the desk server reads it when `npm run desk` starts it):

```bash
OPENAI_API_KEY=sk-...
# optional
DESK_VOICE_MODEL=gpt-realtime-2.1-mini
DESK_VOICE_BUDGET_USD=20
```

`gpt-realtime-2.1-mini` costs about a third of the default `gpt-realtime-2.1`. Voice stops at a spending limit, $20 by default: the desk adds up the cost of every answer in `data/voice-usage.jsonl`, hangs up when the total reaches the limit, and refuses new conversations until you raise it. The page shows this conversation's cost, the total against the limit, and the time from when you stop talking to when it starts answering. `docs/voice.md` has the design and API.

## Demo mode

A desk full of made-up work, for trying voice mode or recording a demo. No real project is touched and no real Claude Code runs: a fake Claude Code (the one the tests use) plays scripted sessions in three dummy projects (Acme Store, Weather Widget, Marketing Site).

```bash
npm run desk:demo                 # the desk at http://127.0.0.1:4310 in demo mode
npm run desk:demo -- --reset      # wipe the demo and start the show again
DEMO_SPEED=2 npm run desk:demo    # everything twice as fast
```

Over about four minutes, sessions start one by one and work through their tasks live: one asks where the Apple Pay button goes, one asks to run `npm run db:migrate`, one finishes with a pull request, one asks which pricing headline to use, one stops on an API error, and a new one starts after two and a half minutes. Answer, allow or message them from the desk or by voice and they carry on and finish. A session you start yourself in a demo project plays a short generic script. The terminal prints what happens when, and each change as it happens.

It uses its own folders, `data-demo/` and `demo-projects/` (both ignored by git), never `data/`. Stop the normal desk first: demo mode uses the same ports and the same web app folder. Ctrl+C stops the demo and its fake sessions; without `--reset`, the next run opens the same desk and does not replay the show. Voice keeps its own spending total in `data-demo/voice-usage.jsonl` (kept across `--reset`). The scripts are in `desk/demo/scenarios.mjs`.

## Where things live

```text
agent-desk/
  PLAN.md               the spec
  desk/
    engine.json         the Native commit, Rust toolchain and tool surface the desk uses
    desk.config.json    permission mode, merge behaviour, model, poll interval
    agent/rules.md      appended to every session's system prompt
    agent/settings.json hooks and permissions for every session (the desk copies it per session)
    server/             the desk server (Node + TypeScript, run with tsx)
    web/                the Next.js app
    scripts/            npm run desk, desk:setup, desk:seed, desk:backup, desk:demo
    demo/               demo mode's dummy projects and session scripts
  docs/
    native-mapping.md   how each concept is stored in Native, with real example records
    build-log.md        what each milestone built and the checks that prove it
    terminal-parity.md  each thing Claude Code's terminal does, and how the desk does it
  design/
    source/             the design boards' source
    screens/            screenshots of the running desk at 1440 by 900
  vendor/native/        the engine, cloned by desk:setup (not committed)
  data/                 native.db, shots/, backups/, per-session settings (not committed)
  projects/             your projects, each its own git repo (not committed)
  data-demo/, demo-projects/   demo mode's own data and dummy projects (not committed)
```

## Settings (`desk/desk.config.json`)

| Key | Default | Meaning |
| --- | --- | --- |
| `permissionMode` | `acceptEdits` | Default permission mode for new sessions; New session and the session page can pick another. Edits run; shell commands ask, and you answer under Needs you. `auto` or `bypassPermissions` stop fewer times. Auto needs a model that supports it (not Haiku); otherwise Claude Code runs the session in Manual. |
| `merge` | `open` | **Merge the pull request** opens the PR page. Set `gh` to have the desk run `gh pr merge`. |
| `model` | (Claude Code's default) | Model for desk-started sessions, for example `sonnet`. |
| `pollMs` | `2000` | How often the desk reads `claude agents --json`. |
| `runtime` | `host` | `host`: each session runs in a session host the desk drives live (Console, slash commands, Esc, mode and model, every prompt answered from the desk). `bg`: the older `claude --bg` sessions. |
| `hostIdleMinutes` | `60` | A session host with nothing to do exits after this long; the next message starts it again. |

## Backups

```bash
npm run desk:backup
```

Writes `data/backups/<time>/` with a verified single-file snapshot of the database (through Native's `export_snapshot`, never a copy of the live file) and the before/after pictures. To restore, stop the desk and copy them back into `data/`.

## Checks

```bash
npm test
```

Runs unit tests and end-to-end tests: the real desk server and Native engine on a throwaway database, with a fake `claude` (`desk/server/test/fake-claude.mjs`) that acts out sessions through the desk tools and hooks. Covers starting, asking, answering, messages, the stop gate, before/after pictures, starting parked items, permission prompts (including prompts held only in Claude Code's dialog), switching the permission mode mid-turn, context notes, file claims in Native (a second session's edit refused, "free now", Let it edit, release after a restart), backups and recovery after a restart. `host.e2e.test.ts` runs the same fake through the real Agent SDK for host sessions: the Console, slash commands, Esc, Shift+Tab, Claude Code's own questions and plan approval, a desk restart mid-turn, and the Claude Code screen's MCP and plugin calls.

```bash
npm run typecheck
```

Also useful while working on the desk:

- `node node_modules/tsx/dist/cli.mjs desk/server/scripts/real-claude-smoke.ts haiku` runs one real Claude Code session (print mode, a few cents) wired the way the desk wires background sessions, on a throwaway desk, and prints what reached it.
- `node desk/server/scripts/screens.mjs <dir>` takes screenshots of the running desk and checks for page scrolling.
- `node desk/server/scripts/ui-demo.mjs <dir>` drives the UI through a whole session: new project, new session, question, answer, review.

## How it fits together

The web app talks only to the desk server, with one exception: in voice mode the browser streams audio to OpenAI directly, with a short-lived key the desk server makes (`docs/voice.md`). The desk server is the only process that opens the database: it owns the Native engine (`mcp-stdio`, one writer per database file, enforced with a pid lock in `data/`), starts a session host per session (a small detached process that drives Claude Code through the Agent SDK and outlives desk restarts), runs `claude` subcommands for MCP servers, plugins and sign-in, serves the eight desk tools to sessions over MCP at a per-session address, and receives their hooks. Sessions never see Native's own tools. Anything that must outlive a session is a Native record; live state (the activity line, whether the CLI says a session is working) comes from Claude Code and is never stored.

The engine is AGPL-3.0-only and runs unmodified as a separate process. Get proper advice before distributing anything built on it.
