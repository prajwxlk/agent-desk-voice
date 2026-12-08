# Voice mode

Talk to your Claude Code sessions instead of reading the desk. Ask "what's going on?" and hear a short update. When a session finishes or needs a decision, the desk says so out loud; answer by voice and the answer goes to that session.

It is a layer over the desk's existing actions: nothing about how sessions run changes.

## How it fits

```text
browser (Home) ── WebRTC audio + "oai-events" data channel ──► OpenAI Realtime (gpt-realtime-2.1)
      │                                                          │ function calls
      │ POST /api/voice/session (short-lived key)                ▼
      │ POST /api/voice/tool  ◄── the page relays each call ── back as function_call_output
      │ GET  /api/voice/alert/:id  ◄── desk alert on /api/stream
      ▼
desk server (desk/server/src/voice.ts) ── DeskView / DeskActions / PermissionBroker
```

- The OpenAI key stays in the desk server (`OPENAI_API_KEY`). The browser gets a client secret that expires in 10 minutes and talks to OpenAI directly for audio, because routing audio through the desk server adds delay. This is the one place the web app talks to something other than the desk server.
- The model never sees the desk directly. It calls six tools; the page passes each call to `POST /api/voice/tool`, and the desk server runs it with the same actions the UI uses.

## Settings

| Env var | Default | |
| --- | --- | --- |
| `OPENAI_API_KEY` | none | Required for voice. Never logged or sent to the browser. |
| `DESK_VOICE_MODEL` | `gpt-realtime-2.1` | `gpt-realtime-2.1-mini` costs about a third; use it while developing. |
| `DESK_VOICE_VOICE` | `marin` | |
| `DESK_VOICE_BUDGET_USD` | `20` | Spending limit in USD, across all conversations. |
| `DESK_VOICE_USAGE_FILE` | `data/voice-usage.jsonl` | Where the running total is kept. Demo mode points it at the normal desk's file, so both share one limit. |
| `DESK_OPENAI_BASE` | `https://api.openai.com/v1` | Tests point it at a fake. |

Put them in `.env.local` at the top of the repo. The desk server loads it when it runs as the desk (not in tests). It is ignored by git.

## Server API (`desk/server/src/voice.ts`, mounted at `/api/voice`, behind `localOnly`)

### `POST /api/voice/session`

Calls `POST {DESK_OPENAI_BASE}/realtime/client_secrets` with:

```json
{
  "expires_after": { "anchor": "created_at", "seconds": 600 },
  "session": {
    "type": "realtime",
    "model": "<DESK_VOICE_MODEL>",
    "instructions": "<see Instructions>",
    "tools": ["<see Tools>"],
    "tool_choice": "auto",
    "audio": {
      "input": {
        "turn_detection": { "type": "semantic_vad", "eagerness": "high" },
        "transcription": { "model": "gpt-4o-mini-transcribe" }
      },
      "output": { "voice": "<DESK_VOICE_VOICE>" }
    }
  }
}
```

Returns `200 { value, expiresAt, model, voice, prices }`:
- `value` is OpenAI's top-level `value` (the client secret); `expiresAt` is OpenAI's `expires_at` (Unix seconds).
- `prices` is USD per 1M tokens for the model: `{ audioIn, cachedAudioIn, audioOut, textIn, cachedTextIn, textOut }`.
  - `gpt-realtime-2.1`: 32, 0.40, 64, 4, 0.40, 24
  - `gpt-realtime-2.1-mini`: 10, 0.30, 20, 0.60, 0.06, 2.40
  - any other model: the `gpt-realtime-2.1` prices.

It also returns `spent` and `budget` (USD).

Errors:
- No key: `503 { error: "Voice needs an OpenAI key: set OPENAI_API_KEY and restart the desk." }`.
- Spending limit reached: `402 { error: "Voice has used $X of its $Y limit. …", spent, budget }`, without calling OpenAI.
- OpenAI refuses: `502 { error: <OpenAI's error.message, or the status> }`.

### `POST /api/voice/tool` `{ name, args }`

Returns `200 { output: string, focus?: string | null }`. The page passes `output` unchanged as the function call's output.

`focus` tells Home which card to highlight and open:
- A session id when the tool was about one session: `get_session`, `answer_question`, `answer_permission`, `message_session`, and `start_session` (the new session).
- `null` for `get_brief`, which clears the highlight.
- Absent when there is nothing to change, for example when no session matched.
- If the action fails (no such session, no open question, desk refused), it still returns 200. The `output` says what went wrong in one plain sentence the model can repeat.
- An unknown tool name or a malformed body returns 400.
- After an action, like the other session actions: `alerts.quiet(id)`, `hub.changed({type:"session", sessionId})`, `hub.changed({type:"sessions"})`.

### `GET /api/voice/alert/:id?kind=needs|done`

Returns `{ text }`: one or two sentences for the model to say.
- `needs` with a question: the session's short title, the question, the options, and the recommended option.
- `needs` with a permission prompt: what it wants to run.
- `done`: the title and its summary or PR line.

### `POST /api/voice/usage` `{ model, usage }` / `GET /api/voice/usage`

The page posts each `response.done` usage. The desk prices it with `voicePrices(model)` and appends `{at, model, cost, usage}` to `data/voice-usage.jsonl`. It counts cached tokens as cached only when `cached_tokens_details` says which kind they are, so the estimate errs high. Input transcription is billed apart by OpenAI and is not counted.

- `POST` returns `{ cost, spent, budget, over }`, plus `error` when `over`. The page hangs up with that error when `over` is true.
- `GET` returns `{ spent, budget, over }`.

### `POST /api/voice/latency` `{ ms, serverMs?, model }` / `GET /api/voice/latency`

`POST` appends `{at, ms, serverMs, model}` as one JSON line to `data/voice-latency.jsonl`. It rejects values outside 0 < ms < 60000.

`GET` returns `{ count, p50, p95, mean }` for `ms`.

## Tools

The `session` argument may be:
- the session id;
- the 7-hex ref;
- or words from the title or project ("the pricing one").

The server resolves it in this order: exact id, ref prefix, then the best word overlap with title + project, ignoring short stopwords. If there is no match or a tie, the output asks which one, naming up to three titles.

| Tool | Arguments | Does |
| --- | --- | --- |
| `get_brief` | none | Every session not closed, grouped in this order: Needs you, Running, Ready to review. Each line has the short title, the project, and the state. Needs-you lines also have the question with numbered options and the recommended option, or what is blocking. Running lines have "Now: …" and progress. Review lines have the summary or PR line. Under about 1,500 characters. |
| `get_session` | `session` | One session in more detail: goal, progress, now, latest, changes, question or blocked. Its card is highlighted and opened on Home, so the model calls it for each session when going through them one at a time. |
| `answer_question` | `session`, `answer` | Answers the session's open question. `answer` can be an option title, its number ("2"), or free text. Matching is case-insensitive on the title, and the number picks that option. |
| `answer_permission` | `session`, `decision` (`allow` or `deny`), `note?` | Allows or denies the session's pending permission prompt through the PermissionBroker. |
| `message_session` | `session`, `text` | `actions.message`: the desk delivers it now or when the turn ends. |
| `start_session` | `task`, `project` | Matches the project by name. The session runs in a new worktree (`place: "worktree"`). Sample projects are refused with a sentence. |

The brief is built by a pure function `voiceBrief(cards)`, and session matching by `resolveSession(cards, ref)`. Both are exported for unit tests.

## Instructions (summary; the full text lives in `voice.ts`)

- You are the voice of Agent desk, a chief of staff for the person's Claude Code sessions. The person is busy and probably not looking at a screen.
- Say at most two short sentences per turn, and start with what needs the person.
- Name sessions by a short version of their title. Never read ids, refs, file paths, URLs or Markdown aloud.
- Never guess a session's state. Call `get_brief` (or `get_session`) first.
- For a decision, say the question, the options in a few words each, and the recommended one, then ask which.
- After an action, confirm in a few words ("Sent." / "Done, it's carrying on.").
- Before `start_session`, say the task back in one line and start it unless the person objects. Before `answer_permission`, say what the command is.
- A system message starting with `Desk alert:` is news from the desk. Tell the person in one sentence, and ask the question if there is one.

## Web (Home: `components/voice/`, `lib/voice.ts`)

Voice lives on Home only, so the person can watch the cards update while they talk. There is no separate page.

- **Talk button:** "Talk" with a mic icon in the Home header, left of New session. It changes to "Connecting…", then "End" with a live dot. Esc ends, unless a dialog, menu or preview is open, or you are typing. Leaving Home ends the call. A failed start shows as a toast.
- **Orb** (`voice-orb.tsx`): floats at the bottom centre of Home while live. Its flowing gradients follow the state and the audio level:
  - listening: cyan and teal, swells with the mic;
  - thinking: a slow lavender swirl;
  - speaking: blue, cyan and violet, swells with the voice;
  - muted: grey, with a mic-off icon;
  - connecting: a gentle pulse.

  A caption bubble above it shows what you said and what it said, and fades after a quiet spell. Its tooltip shows p50 latency, this conversation's cost, and "Spent $X of $Y". Click the orb (or press Space) to mute. With prefers-reduced-motion the orb stays still.
- **Focus:** `VoiceSnapshot.focus` follows the `focus` in tool replies. The session an alert is about also takes focus. The focused card on Home gets a ring and a soft halo, scrolls into view, and opens in place: the question with its options and an answer box, or Goal, Now, Latest and Changes. Cards are matched by session id, so the highlight follows a card that changes column.
- **Connect:**
  1. `POST /api/voice/session`.
  2. Create an `RTCPeerConnection`, add the mic track, and create the data channel `oai-events`.
  3. Make an offer and `POST https://api.openai.com/v1/realtime/calls` with `Authorization: Bearer <value>` and `Content-Type: application/sdp`.
  4. Set the answer as the remote description and play the remote audio track.
- **Tool calls:**
  1. On `response.function_call_arguments.done`, `POST /api/voice/tool {name, args: JSON.parse(arguments)}`.
  2. Send `conversation.item.create {item: {type: "function_call_output", call_id, output}}`.
  3. On that response's `response.done`, send one `response.create` if any outputs were sent.
- **Alerts:**
  - `useDeskStream` exposes `onDeskAlert(fn)`. While voice is live, it does not beep.
  - On an alert, the page fetches `/api/voice/alert/:id?kind=`. If a response is running or the person is speaking, it waits until they stop.
  - It then sends `conversation.item.create {item: {type: "message", role: "system", content: [{type: "input_text", text: "Desk alert: …"}]}}` and `response.create`.
- **Latency:**
  - Put an `AnalyserNode` on the mic and on the remote audio.
  - Record the last time the mic level was above the speech threshold.
  - After `input_audio_buffer.speech_stopped`, the first time the remote level crosses the threshold gives `ms = now − last mic speech`.
  - `serverMs` = arrival of `output_audio_buffer.started` − arrival of `speech_stopped`.
  - `POST /api/voice/latency`. Turns started by alerts are not measured.
- **Cost:** sum `response.done.response.usage` with the `prices` from the session response, and post each usage to `/api/voice/usage`. The orb tooltip shows "Spent $X of $Y" from the desk's reply, and the page hangs up when it says `over`. Uncached tokens = tokens − cached tokens (`cached_tokens_details.audio_tokens` / `.text_tokens`). Input transcription is billed separately and is not counted.
- **Transcripts:**
  - What you said comes from `conversation.item.input_audio_transcription.completed`.
  - What it said comes from `response.output_audio_transcript.done`.
