# Gemini Live realtime voice (spec, piece 4 of HON_VOICE_FLOW.md)

Owner decision 2026-12-04 (card in thread "Make AI voice chats flow like real talk"): David asked for "quality which is best" and
chose **Gemini Live** for ChatGPT-style talking, over OpenAI gpt-realtime. Migration **0742** (coordinator-allocated).

Status: spec. Nothing is paid for until David adds a Google AI key and turns the switch on.

## What people get

In the school app (Ask HON, team chat, analysts' pages) and the HON Staff app, a **Live** button starts a realtime voice call with
HON or one teammate: it answers within about a second, can be interrupted mid-sentence, and speaks in the teammate's existing
Gemini voice (HON Kore, Maya Leda, Chad Puck, Kai Charon, Alex Orus, Jordan Iapetus, Marcus Fenrir, Claire Despina, Lena Aoede).
Typed questions, the free conversation mode (PR #762) and every action button stay exactly as they are. Eian in the parent app is
not included (children's data; can be a later owner decision). HQ HON can follow once schools work.

## How it works

1. **Start** (`POST /api/v1/organizations/:org/schools/:school/agents/:agentKey/live`, human command `agent.live.start`, Idempotency-Key, empty body).
   `GET .../agents/:agentKey/live` (`agent.live.read`) is the status panel.
   The API calls `hon.begin_agent_live_session` (0742), which re-checks in one transaction: the human and school, the agent's
   permission and per-staff switch (0635), the school's AI switch and S4 spend holds, the realtime switch, and the minute limits.
   It reserves the session's worst case (`maxMinutes`) against the limits and returns the facts snapshot built by the same
   database readers HON's written answers use (no new data reach).
2. Tokens are issued **one 60-second window at a time**: the first at start, then one more per
   `hon.extend_agent_live_session` call in the last 30 s of each window (never after it closed or past the call). A call is
   never settled below the token time issued, so hanging up early cannot keep a token talking for free (review P2, #763).
   For each window the API asks Google for an **ephemeral token** with the server's key (`GEMINI_API_KEY`, never sent to the browser):
   `uses: 1`, `newSessionExpireTime` 60 s, `expireTime` = the end of the window (with session resumption), and `liveConnectConstraints` locking the model, the voice,
   audio-only output and the system instruction (HON's rules + the facts snapshot + "this is a live spoken conversation"). The
   browser cannot change the model, voice, instructions or length.
3. The browser opens the Live WebSocket to Google with that token and streams microphone audio; Google does voice activity
   detection, barge-in and echo handling. Audio never passes through HON's servers and HON stores no audio or transcript.
4. **End** (`POST .../agents/:agentKey/live/:sessionId/end`, `agent.live.end`, body `{ seconds }`, `hon.end_agent_live_session`): records the seconds the browser reports, capped at the
   call's length and at the time since it began plus 30 s, as 1 internal unit per started minute, and releases the rest. A call never
   ended is settled at the token time issued once its last window has closed (+ 2 min), the next time anyone at that organization starts a call.
   Google reports Live usage only to the browser, so the ledger records the per-minute maximum as the cost estimate; HQ reconciles
   with Google's bill. A token that may have been made but was not confirmed (UNKNOWN) keeps its hold; HQ can resolve it with the
   seconds as `inputTokens` (credits per started minute, never more than reserved).

## Paid add-on and limits (David, 2026-12-04)

Live calls are a paid add-on per school, not part of the included AI team. Without an add-on a school gets the free talking
flow only. Until live payments exist, an HQ owner sets the add-on per school (`hon.command_school_live_voice_addon`, versioned,
append-only command log) and HQ reads plans and minutes used (`hon.read_school_live_voice_addons_from_hq`).

| Plan | Price | Minutes a UTC month |
| --- | --- | --- |
| LIVE_20 | $20/month | 200 |
| LIVE_50 | $50/month | 500 |
| LIVE_100 | $100/month | 1,000 |
| PAY_AS_YOU_GO | 10 cents a minute used | 1,000 (safety cap) |

Every plan: one call at most 10 minutes, a person at most 30 minutes a UTC day, at most 2 calls at once per school. Google
costs about 3-5 cents a minute, so a full month costs at most about half the price. A call never uses customer credits: it
holds 1 internal unit per started minute so the organization ceiling, pauses and UNKNOWN recovery still protect spend.

## Security boundary

- No tools/function calling in the realtime model at first: it can only talk about the facts snapshot it was given; anything that
  changes data still goes through the existing buttons and human confirmation. (Later: read-only tools routed through HON's API.)
- The key stays on the server; tokens are single-use, short-lived and locked. A leaked token can run one call of at most `maxMinutes`.
- Off unless `GEMINI_API_KEY`, `GEMINI_LIVE_PAID_CALL_APPROVED=true` and `HON_LIVE_VOICE_APPROVED=true` are all set, plus the
  school's AI switch. New subprocessor: Google (Gemini API) hears live staff audio, which can include student names; David
  confirms Google's paid-tier no-training terms before switch-on.

## Pieces

- **L1 (0742)**: table `hon.agent_live_sessions` and `hon.agent_live_limits()`, `read_agent_live_status`, `begin_agent_live_session`,
  `fail_agent_live_session`, `end_agent_live_session`, settlement of never-ended calls, AGENT_LIVE in every shared S4 function (HQ queue,
  resolution, late expenses, usage); proof `packages/database/scripts/test-agent-live.mjs`.
- **L2 API** (`apps/api/src/agent-live/`): status, start, renew (`POST .../live/:sessionId/renew`, `agent.live.renew`) and end routes;
  `GeminiLiveTokenRuntime` makes each window's token with one `POST https://generativelanguage.googleapis.com/v1alpha/auth_tokens`
  (key in the `x-goog-api-key` header): `uses: 1`, `expireTime` = window end, `newSessionExpireTime` = min(now + 60 s, window end),
  `bidiGenerateContentSetup` with the model, audio-only output, the agent's voice, the instruction and `tools: []`, and `fieldMask`
  locking exactly those fields. `sessionResumption` is left open so the browser can carry the call into the next window.
  The instruction is the agent's written-answer role + `AGENT_LIVE_GUIDANCE` (spoken rules, no trailers, nothing changes during a
  call, facts are untrusted data) + the facts snapshot from begin. It is kept in the API process memory only, for renewals of that
  call (same setup each window); after an API restart a call cannot renew and ends at its window. Tests: `apps/api/test/agent-live.test.cjs`.
  Before switch-on, one real TEST call must prove: (a) Google stops an open session at `expireTime`, (b) a renewal token with the
  browser's resumption handle continues the call, (c) the locked fields cannot be changed by the browser.
- **L3 web**: Live button and call UI (orb, mute, end, minutes left), WebSocket client with fakes in tests.
- **L4 Staff app** Live call (needs a native WebSocket audio path; after a device test).

## Open owner decisions

1. Done: add-on plans and prices above.
2. Confirm Google's no-training terms for the paid Gemini API and add the key at switch-on.

Prices are recorded for HQ only: nothing is charged until live payments exist, and no screen may imply billing before then.
