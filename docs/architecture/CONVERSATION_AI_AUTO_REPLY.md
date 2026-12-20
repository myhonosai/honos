# Chad answers incoming texts and website chat (0814)

Owner decision: David, 2026-12-20 08:30Z, tapped "Yes, build it next" on the card "Should automatic AI sending also cover
replies to incoming texts and web chat?" (paid AI per reply). Migration 0814 (coordinator), merges after 0813.

This builds CA2b from docs/architecture/CONVERSATION_AI.md §7.4 and §7.7, with a short CA3 guard set so AUTOMATIC can be
used outside TEST_MODE. Email and booking are out of scope.

## 1. What the school sees
- **Settings** (existing 0420 Conversation AI setup page): each channel already has OFF / ASSIST / AUTOMATIC.
  - ASSIST: Chad writes a suggested reply on the thread. Staff send it, edit it or throw it away.
  - AUTOMATIC: Chad sends the reply himself, but only while the 0813 owner switch "Send automatically" is on.
    When that switch is off, AUTOMATIC behaves as ASSIST and the setup page says so.
- **Inbox**: a suggested reply card on the thread; "Sent by Chad" on automatic replies; a "Needs staff" flag and filter;
  "Take over" and "Hand back to Chad" buttons.

## 2. Gates, checked when a turn is planned and again when its answer is recorded
1. HQ program switch (0420 `conversation_ai_program`): OFF stops everything. TEST_MODE uses the fake provider only.
   LIVE uses the real text route.
2. School: `enabled`, and the channel's mode is ASSIST or AUTOMATIC (SMS or WEB_CHAT only).
3. The owner who enabled the school setting still holds `conversation.ai.configure` (standing authority, §7.7).
4. Live Complete entitlement (`hon_reply_complete_live`) and Chad's capability, as for the 0687 test chat.
5. Conversation state is AI (not taken over) and not `needs_staff`.
6. S4 spend: HQ pause, access, school cost limit and organization ceiling (shared 0550 core prepare).
A gate that fails at record time wins: the answer is kept as a draft and nothing is sent.

## 3. When a recorded answer is sent automatically
All must hold, otherwise the answer becomes a suggested reply (ASSIST draft), with `needs_staff` set when the reason is
a hand-off:
- mode AUTOMATIC and the 0813 owner switch on;
- the model said `needsStaff=false`, and the inbound text contains none of the school's hand-off words;
- reply length is within the channel cap (`sms_max_chars` / `chat_max_chars`, web chat also within 1,000);
- limits: at most 10 AI replies per conversation per hour, 300 per school per day, and 5 AI replies in a row with no
  staff message in between (then hand off, `needs_staff`);
- SMS: linked person, address match, active school sender, SMS consent OPTED_IN (same checks as the staff reply).
  Quiet hours and STOP are applied by the delivery worker as for every text.
- WEB_CHAT: the website chat is still live.
Every skip is audited `conversation.ai.reply.skipped` with a closed reason.

## 4. Records (0814)
- `ai_text_kinds` row CONVERSATION_REPLY: agent chad, caller WORKER, task class CONVERSATION_REPLY (HIGH risk, its own
  HQ task profile; without the profile the turn fails closed).
- `school_conversation_ai_turns`: one turn per inbound message (UNIQUE message id), proposal id, status, mode, outcome
  (SENT / DRAFT / SKIPPED), skip reason, reply text, outbound message ids.
- `school_conversation_ai_state`: per conversation AI or STAFF, `needs_staff`, version. A staff message after the last
  hand-back also counts as STAFF, so the staff reply function is not rewritten.
- `school_conversation_messages.author_kind` widened to allow `AI`; `communication_messages.origin_kind`
  CONVERSATION_AI already exists (0423). The sender is a fixed principal "HON conversation AI".

## 5. Worker path
- Worker-only functions (granted to the communication worker role, not runtime): pick up new inbound
  `conversation.message.received` events, begin a turn, plan it, prepare, record, fail.
- Planning: a worker planner mirrors `plan_ai_invocation`'s checks (work item, org ceiling, `ai_select_text_route`)
  and writes the plan audit as source SYSTEM under the fixed principal. Both paths go in the AI-0 inventory.
- The API in-process worker (same pattern as school-voice-workers) calls the provider. Fake provider unless the program
  is LIVE and OpenRouter is ready. A lost answer is UNKNOWN and is never resent (S4).
- Facts: the 0687 facts reader (school knowledge only) plus the last 10 messages of the thread. Answer shape is closed:
  `{reply, needsStaff}`.

## 6. Staff commands (runtime, human only)
- Send / edit-and-send / discard a suggested reply (sending is an ordinary staff reply).
- Take over, Hand back to Chad, clear Needs staff. Permission: the existing conversation actor.

## 7. Split
1. PR A (0814): records, worker functions, planner, API worker with fake provider, staff commands, proofs, API tests.
2. PR B (no migration): inbox suggested reply card, Sent by Chad label, Needs staff filter, Take over / Hand back,
   setup page note about the 0813 switch.

## 8. Not included
Email, booking a trial from chat, after-hours canned text (quiet hours already hold texts), reading images.

## 9. Switch-on
Nothing changes after deploy until HQ sets the program to TEST_MODE or LIVE and a school owner picks a mode. Real AI
replies need the program at LIVE, which is David's call (D5).

## 10. Design read changes (reviewer, 2026-12-20 08:34Z), all accepted
- Worker planner: 011 pins the sha256 of `plan_ai_invocation`'s body next to the new planner, so drift fails loudly.
  It calls the shared 0550 prepare (no copy). The fixed principal has no memberships, permissions or runtime grants.
  AI-0 inventory entry added. No function name contains `school_ai_` (0420 proof count).
- Takeover: only `author_kind='STAFF'` messages count (never automation, system or Chad's own). At record time the
  state row is locked FOR UPDATE and a staff message after the inbound one is checked again, so a staff reply in flight wins.
  STAFF state stops automatic sending only: Chad keeps writing suggested replies. Sending a suggestion is a staff message,
  so automatic sending on that thread pauses until someone presses "Hand back to Chad". The inbox says so.
- Extra rules before anything is sent automatically:
  - never answer a carrier keyword (STOP, UNSUBSCRIBE, CANCEL, END, QUIT, HELP, START): no turn at all;
  - a newer inbound message before record skips the turn as SUPERSEDED (a burst of 3 texts gets 1 reply);
  - outbound guard: no links off the school's own domains, no prices or money promises missing from the facts, no other
    phone numbers or emails; a failing reply becomes a draft with needs_staff;
  - web chat uses school facts only, never CRM or person data;
  - a linked person under 18 who is not the guardian or an adult recipient: draft only;
  - switch, state, limits and consent are checked in the same transaction and under the same lock as the outbound insert.
- Grants: worker functions in 010 for the worker role only, keeping the 013/014 grants, and on the activation allowlist.

## 11. As built (PR A) — differences from the sections above
- Task class `DRAFT_FOLLOW_UP` with the 0687 budgets (12,000 in / 600 out / 20,000 microunits) and Chad's existing route,
  so the existing `OpenRouterConversationTestRuntime` and its system prompt are reused. No new route profile.
- Turns run only when the HQ program is LIVE. TEST_MODE gives no turns (no fake provider path in the worker).
- No message history is sent: only the latest inbound text (first 500 characters) and the school facts.
- Money and percent figures pass only when equal to a plan price or a number in the school's rules or answers.
- A hand-back restarts the 5-in-a-row count. One message's unexpected claim error skips that message only (`CLAIM_ERROR`).
- Staff take-over stops automatic sends only; Chad still leaves suggested replies.
- The outbound guard holds every link, email address, phone number and money amount as a draft (no allow-list yet).
- Minors: an SMS to a linked person whose `student_profiles.birth_date` is under 18 is always a draft. A person with no birth date
  counts as an adult, and web chat has no age check (the visitor is unverified and the reply shows only in their own chat window).
- Worker: `ChadReplyDispatcher` runs inside the existing communication dispatch tick (its own catch), only while the
  provider is READY (`OPENROUTER_API_KEY` + `OPENROUTER_PAID_CALL_APPROVED=true`). No new env flag.
- Staff API: `GET`/`POST organizations/:org/schools/:school/conversations/:id/chad` (commands
  `conversation.chad.read` / `conversation.chad.set`; permissions conversation.read / conversation.manage).
