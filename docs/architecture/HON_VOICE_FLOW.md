# HON voice conversation flow ("like ChatGPT voice")

Owner ask 2026-12-04 (David): "all ai conversation should like flow of talking not just reading each answer ... Like chatgpt voice".

## Audit (main adbff17)

| Surface | Today | Gap to a flowing conversation |
| --- | --- | --- |
| Web Ask HON, team chat, HQ HON, HQ team chat (`hon-voice.ts`, `hon-voice-controls.tsx`) | Tap to talk, answer read aloud, 8 s follow-up window, optional on-device "Hey HON" | Conversation ends after 8 s of silence; you cannot talk over an answer (only tap "Stop talking"); 10 spoken questions in a row |
| Answers (`hon-reply-provider-runtime.ts`, 0210/0260/0263) | STANDARD / DETAILED written answers, read up to 600 characters | Answers are written for the screen, so voice reads long paragraphs; no short spoken style |
| HON Staff app (`apps/staff-mobile/src/Hon.tsx`) | Voice chat loops listen → answer → listen, 20 in a row | No interrupt by talking |
| Eian (`apps/parent-mobile/src/eian`) | Tap mic, answer read, listens again, 10 in a row | No interrupt by talking |
| Natural voices (0652 Gemini, 0638 Eian) | One clip per answer, browser/phone voice fallback | Unchanged; clip limits (30 / 10 min, 200 / day) stay |

True realtime speech-to-speech (OpenAI Realtime, Gemini Live) needs a new paid provider and sends live audio to it; that is an owner decision (card 2026-12-04). OpenRouter has no realtime endpoint.

## Pieces

1. **V1 conversation mode, web (this PR, frontend only, no migration).**
   - After an answer HON keeps listening for 30 quiet seconds (`conversationQuietMs`), reopening the microphone when the browser closes it in a pause (at most 12 times a stretch). "Thank you" / "that's all" or **End conversation** finishes it.
   - While an answer is read the microphone stays on. Speech that is an interrupt word ("wait", "hold on", "stop", Korean and Spanish equivalents) or at least two words mostly *not* in the answer stops HON at once; the same recognition session becomes the listening one, so the first words are kept. Echo of HON's own answer never interrupts (`isBargeIn`). "Wait" alone only stops and listens; "stop" ends the conversation.
   - 20 spoken questions in a row (same as the HON Staff app) before a tap is needed.
   - Unchanged: every question goes through the same `send` as typing (same server checks); hands-free "Hey HON" still needs on-device recognition; no audio leaves the browser except through the browser's own speech service; natural voice clips and limits unchanged.
2. **V2 short spoken answers (same PR, no migration).** A spoken question is sent with `X-HON-Reply-Style: SPOKEN` (any other value is refused with `INVALID_HON_REPLY_STYLE`). The API passes `spoken: true` to the reply runtime for that one reply, which appends `HON_SPOKEN_GUIDANCE` last to the system prompt: one to three short sentences, most useful fact first, no lists or markdown, offer more instead of listing it. It overrides length and layout instructions, never the facts rules. Mode, budgets, facts, access and spend are unchanged, nothing is stored, and continuations stay written. Covers HON, the analysts (Claire, Alex, Jordan, Lena, Maya) and the team chat. HQ HON is not covered yet: the SaaS command guard refuses any extra `X-HON-` header, so it needs its own small change.
3. **V3 Staff app and Eian (same PR).** HON Staff app voice chat sends `X-HON-Reply-Style: SPOKEN` (short spoken answers) and, like Eian, keeps listening through a short pause after an answer (`QUIET_LISTENS = 2` extra silent listens, each ended by the phone's own pause detection) before the chat ends. Interrupting by talking on phones is left for Gemini Live, which handles echo on the device; today a tap still stops the answer and listens.
4. **Gemini Live realtime (David chose it on the card 2026-12-04).** Migration 0742: realtime session records and a per-school minutes limit, off switch, Google AI key from David, staff and HQ first; Eian stays on today's voice.

## Security boundary

No new endpoint, permission, provider or spend path in V1 or V2. V2 adds one request header that only selects between two fixed server prompts. The microphone is open only during a conversation the person started by tapping, shown by the orb and status line, and closes on End, "thank you", 30 quiet seconds, the 20-question limit, leaving the panel or the screensaver (`shutdown`).

## Tests

`apps/api/test/hon-spoken-reply.test.cjs` (prompt only on a first answer, same budgets, header validation, reply service passes it only for a real `true`), `apps/api/test/hon-conversation.test.cjs` (spoken reaches the reply service; typed does not), `apps/web/test/hon-conversation-ui.test.tsx` (header sent and kept on retry).


`apps/web/test/hon-voice.test.ts` "conversation flow": echo vs real speech, interrupt keeps the words, "wait" listens, "stop" ends, microphone reopened in pauses, quiet stretch ends it, stop/shutdown close the microphone, and the controller without `flow` is unchanged.
