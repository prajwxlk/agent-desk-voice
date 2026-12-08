# Agent desk: notes for sessions that work on the desk itself

Read `PLAN.md` first. It is the spec. `README.md` says how to run things. `docs/session-handover.md` has the full history of the session that built it: every decision, engine and Claude Code fact, bug fixed, what is verified and what is not, and the next steps. Read it before changing anything.

## Layout

- `desk/server` is the only process that talks to the Native engine and to the `claude` CLI. Node + TypeScript, run with `tsx`, no build step.
- `desk/web` is the Next.js UI. It only talks to the desk server, through the `/api` rewrite. No file or CLI access from the web app. The one exception is voice mode (the Talk button on Home): the browser streams audio to OpenAI Realtime with a short-lived key from `POST /api/voice/session`. The OpenAI key itself stays in the desk server. See `docs/voice.md`.
- `desk/server/src/voice.ts` is the voice API: it makes the short-lived key, builds the spoken brief, and runs the model's tool calls through the same actions the UI uses.
- `desk/agent` holds what every desk-started session is launched with: `rules.md` (appended to the system prompt) and `settings.json` (hooks and permissions).
- `desk/scripts` holds the `npm run desk*` scripts. Node only, no bash, so they run on macOS, Linux and Windows.
- `vendor/native` is a clone of the engine at the commit in `desk/engine.json`. Never edit it. It is AGPL-3.0-only and runs unmodified as a separate process.
- `data/` holds the database, screenshots and backups. Never commit it.

## Rules that keep the desk safe

- Only the desk server starts the engine. Never register `mcp-stdio` in a Claude Code config for `data/native.db`: the engine allows one writer per database file.
- Only `desk/server/src/native/repo.ts` knows Native type and kind names. Everything else uses its typed functions.
- Only `desk/server/src/claude.ts` runs the `claude` CLI, and only `desk/server/src/host/` runs sessions through the Agent SDK (`driver.ts` starts and talks to the hosts).
- Live, short-lived state (session state, the activity line) comes from Claude Code and is never stored. Anything that must outlive a session goes into Native.

## Checks

- `npm test` runs unit tests and end-to-end tests: the real desk server and Native engine on a throwaway database, with a fake `claude` (`desk/server/test/fake-claude.mjs`). It needs the engine built.
- `npm run typecheck` type-checks both packages.
