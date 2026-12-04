# HON Staff app — voice chat (spec)

Status: built 2026-12-04. Owner ask: David, 2026-12-04 ("I want chat flow to be like chatgpt voice. Ongoing chat not
just reading text"). Uses the agent voices David chose on 2026-11-22 (Gemini, one fixed voice per agent) and the staff
speech service 0652 (PR #628, limits David approved: 30 clips per 10 minutes, 200 per day per person). No migration and
no server behaviour change. **Security-material: widens the staff app route allow-list; goes on the pre-launch risk list
with S0-S4 and Kai.**

## What the person sees
- HON tab, under the question box: **Talk** (when the phone has a speech service) next to **Ask**.
- Tap Talk and speak. The words appear in the box as they are heard. When the person stops talking the question is asked
  exactly like a typed one, the answer appears in the chat and is read aloud in that agent's own voice, and then the
  microphone opens again for the next question, like a phone call.
- While listening: "Listening… tap when done". While waiting: "{Agent} is thinking…". While reading: "{Agent} is
  speaking… tap to interrupt" (stops reading and listens). **End** stops at any time.
- Voice chat ends when the person goes quiet, taps End, switches agent, leaves the tab, the app goes to the background, a question fails (the words stay
  in the box to retry with Ask), or after 20 questions in a row ("Voice chat paused. Tap Talk to keep going.").
- Kai's lesson-draft panel has no voice chat (it is a form, not a conversation).

## Voices
- Listening is the phone's own speech service (Apple or Google, `expo-speech-recognition`); HON gets only the text.
- Reading: the agent's own voice from `POST .../agents/:agent/speech` when the status says `NATURAL`; otherwise, or for an
  answer over 600 characters, a limit, a slow clip (3 s + 12 ms per character) or any failure, the phone's own voice
  (`expo-speech`) reads the same words. A clip is asked for once with a fresh key and never retried. The clip is written to
  the app's private cache only while it plays and deleted after (`expo-audio`, `expo-file-system`).
- What is read: the answer with list marks, emphasis and links removed; the server also never speaks emails or ids.

## Routes added to `STAFF_MOBILE_ROUTES`
| Method | Path |
|---|---|
| GET, POST | `/v1/organizations/:org/schools/:school/agents/(hon|claire|alex|jordan|lena)/speech` |

Only the agents the app can ask. Kai, Marcus, Chad and Maya speech stay web-only. The controller re-decides
`ai.agent.<agent>.use` at the school on every call; the database re-checks Complete, the S4 spend controls and the
limits. Native rule (`AgentSpeechReadHumanUiGuard` / `AgentSpeechSpeakHumanUiGuard` over `CurriculumHumanUiGuard`): a
POST has no Origin and no Sec-Fetch-Site, the exact `X-HON-Human-Command: agent.speech.speak`, and JSON.

## App permissions
`app.json` adds the `expo-speech-recognition` and `expo-audio` plugins with the microphone and speech recognition
explanations; background playback and recording stay off. A new build is needed.

## Evidence
- `apps/api/test/staff-mobile-voice.test.cjs`: allowed routes, refused agents and look-alikes, family refused, guards.
- `apps/staff-mobile/test/voice.test.tsx`: client headers and refusals, natural voice fallbacks, the talk loop, End,
  switching agent, failures, denied microphone, no voice on the phone.
