# AI team group chat (Team chat on the school Dashboard)

Status: source only, not deployed. Fake/stand-in providers only; the real runtime stays behind
`OPENROUTER_PAID_CALL_APPROVED`. Browser speech only (as Ask HON voice, PR #389); no paid voice.

## Owner ask (David, 2026-11-17)

"Yes" to voice for the other agents. "Where in dashboard I can speak to all of them or take turns as we change
topics. But best is group chat setting so all plans can be planned together with agents."

## What it is

A **Team chat** card on the school Dashboard (Home), in Big Button, Modern and Classic. It is one HON conversation
shown as a group chat:

- **Everyone** (default): one question goes to HON and then to every specialist who can answer in text for this
  person now (Claire, Alex, Jordan, Lena, each only when readiness offers them). Each answer appears as that teammate's
  chat message with their portrait and name.
- **Take turns**: tap a teammate (or start a message with "@Jordan" / say "Jordan, ...") and the next messages go to
  that teammate only, until you pick someone else. Topic changes are just picking another teammate.
- **Make a plan together**: after the team answered, one tap asks HON (detailed answer) to combine what everyone said
  into one plan that names which teammate each point comes from. This needs migration 0451 (below).
- **Voice for every agent**: tap-to-talk sends the spoken question exactly like a typed one; each answer is read
  aloud in the browser with the teammate's name first ("Jordan says: ...") and a slightly different browser voice per
  teammate. "Hey HON" hands-free works as in Ask HON (on-device recognition only).

Marcus, Chad, Kai and Maya are shown as team members. They do not chat in text yet: Marcus and Chad write drafts for
one campaign or lead, Kai prepares classes, Maya answers about one at-risk student. Their card says where to ask them
(HON suggests them; confirming opens their draft flow as today). Letting Chad and Marcus answer plain questions is a
later backend piece (needs its own migration number).

## Rules (unchanged security)

- Every message is an ordinary turn on the existing `POST .../hon/conversations/:id/turns`: the server re-checks the
  person, school, capability, AI access, HQ pause, per-school cost ceiling and budget lock for each one. "Everyone" is
  several ordinary turns (2026-11-28: one after another took ~37 s live for five answers). HON is asked first; once its
  turn settles the specialists are asked at the same time (about two answers' time). HON goes first because
  `prepare_hon_reply` gives HON the six turns before its own: specialist turns of the same round created first would fill
  that window with the same question and push out the previous round. Each turn has its own idempotency key and
  exact-retry on an unknown outcome, and a retry resends only to the teammates who have not answered. Each answer appears as it arrives. The server already serializes turn creation on the conversation row
  (`FOR UPDATE`), so parallel turns get distinct sequence numbers. Nothing is sent, scheduled or changed by any agent.
- HON knows HON OS itself (2026-11-28): its prompt ends with a fixed product guide (`HON_OS_PRODUCT_GUIDE`: the team
  chat, voice, "Make a plan together", the menu headings). The specialists answer a question about HON OS in one or
  two sentences and hand it to HON.
- Input size (2026-11-28): the pre-send check estimates tokens as half the UTF-8 bytes plus 128 (was: bytes). With six
  team turns of history a follow-up to HON and every "Make a plan together" were over the byte rule and refused before
  sending. The database still refuses to show any answer whose reported input tokens exceed the plan's budget: that call
  is paid (the real cost is written to the ledger) and then shown as failed (RESULT_BUDGET_EXCEEDED).
- The AI team is included in HON OS; nothing is charged per message. The existing internal $0.08/call ceiling and
  per-school limits apply to every turn.
- The browser decides nothing: who may answer comes from the server's readiness.

## Backend: migration 0451 (HON reads the team's answers)

Before 0451 HON's history showed a specialist's turn only as `delegatedTo` (never the answer), so HON could not
combine the team's views. 0451 changes `hon.prepare_hon_reply` (0284 body plus this change only):

1. HON's history is the last 6 turns (was 3). An earlier COMPLETED Claire, Alex, Jordan or Lena answer is included as
   `answer` (first 900 characters) next to `delegatedTo`, only while `hon.hon_reply_source_allowed` says this person
   may see it now.
2. The permissions behind the included answers are stored on HON's invocation (`source_permissions`), re-checked at
   the live clock before anything leaves prepare, and conceal HON's plan later if any lapses (the 0260 rule).
3. `available_sources` marks `specialistResults` when team answers were included.
4. Maya's answers (one named student's record) and the draft specialists' work never reach HON as text; HON rows may
   never carry Maya's retention or tuition permissions (table check).

The HON system prompt explains that `delegatedTo` + `answer` entries are teammates' answers and how to build a plan.

Evidence: AI-0 INV-44 (new) and INV-36 (updated: HON now sees visible team answers).

## Plan (slices)

1. **0451 backend** (this PR): prepare change, table check, prompt, AI-0 INV-44.
2. **Team chat web** (next PR): `hon-team-chat.tsx` card on Home for all three modes, Everyone/Take turns,
   Make a plan together, member strip with readiness, voice per agent (agent voice profiles in `hon-voice.ts`),
   en/ko/es copy, unit tests and browser screenshots.
3. **Later**: Chad and Marcus plain-question answers (new migration), Maya aggregate answers.

## Voice choices per teammate (0460)

Owner ask (2026-11-17): "choose voice for all AI agents, give few choices each".

- **Choices:** three free browser voices per teammate (HON, Claire, Alex, Jordan, Lena, Marcus, Chad, Maya, Kai). Choice 1 is the voice each teammate already had; choices 2 and 3 change pitch, pace and which of the device's own voices is used (`HON_AGENT_VOICE_OPTIONS` in `hon-voice.ts`, labels Usual / Warm / Bright / Deep / Calm / Lively in en/ko/es). The device decides which voices it has, so the same choice can sound different on each phone or computer.
- **Saved to the account:** `hon.principal_agent_voice_preferences` (migration 0460): one row per person, school and teammate, `voice_choice` 1-3, forced RLS per school, runtime SELECT/INSERT/UPDATE only. `GET/PUT /v1/organizations/:org/schools/:school/agent-voices` with the personal interface-preference permissions (`settings.interface_theme.read/update`), the scope from the verified identity, an Idempotency-Key per change, audit + outbox. No row means choice 1.
- **Where:** "Choose voices" in the Team chat card: each teammate's three voices with a ▶ to hear a sample first (nothing is saved by hearing). A change shows at once and is saved; if saving fails the previous voice comes back with a note. Only the newest request may change what is shown.
- **Used by:** the team chat reads each answer in the chosen voice; Ask HON reads HON's answers in HON's chosen voice.
- **Not:** no paid or cloud voice, no provider, no AI call, no spend. Paid natural voices stay off until the owner approves them.

## HQ team chat (owner ask 2026-11-28)

"HQ HON doesn't even show team chat ... set it up like the school CRM dashboard, let me talk to the team on the
dashboard." The HQ Home dashboard now has **Talk to your team** under the command stage
(`apps/web/src/components/hq-hon/hq-team-chat.tsx`, model `hq-team-chat-model.ts`):

- Members: HON and the six HQ executives (Chase, Mia, Ethan, Olivia, Ryan, Sophia). Who can be asked comes only from
  the server's `availableAgents` (0264); the others show greyed out. With no provider connected or no HQ AI budget set
  the chat says so and shows no composer.
- "Everyone" (or a message starting "Everyone, …") asks every allowed agent; a name ("Mia, …") asks one. Each is an
  ordinary HQ Ask HON question (`POST /api/v1/hq/hon/turns`, STANDARD) with its own Idempotency-Key. HQ allows three
  questions answering at once (0263/0519 `HQ_HON_TOO_MANY_IN_PROGRESS`), so a round asks three at a time; each answer
  appears as it arrives. Retry asks only the agents without an answer: an UNKNOWN or CHANGED attempt keeps its key
  (replayed, never asked twice), a definitive refusal asks again with a new key.
- The chat shows only this person's own questions (the HQ conversation is shared; other HQ people's questions stay on
  the executive pages). The same question to several agents within two minutes is one "you" bubble.
- Voice: the microphone asks the team; each answer is read with the agent's name first, each executive in a school
  team voice of their own (`HQ_TEAM_VOICE`). Browser speech only, as the HON orb.
- HQ HON's prompt ends with `HQ_PRODUCT_GUIDE` (the HQ team chat and the HQ menu); executives answer questions about HQ
  itself in one or two sentences and hand them to HON.
- No "Make a plan together" in HQ yet: HQ HON does not read the executives' answers (that needs its own migration).

Browser proof: `HON_ORB_ASK_BROWSER_LOCAL=1 HON_ORB_ASK_BROWSER_RESULTS=<dir> HON_ORB_ONLY="HQ team chat" node apps/web/scripts/hon-orb-ask-browser.mjs`.

## Marcus, Chad, Maya and Kai (0806, owner ask 2026-12-18)

David asked when Marcus, Chad, Maya and Kai could join the chat (they showed "Not in chat yet"). They could not: the
team chat seats only teammates who answer a plain question in text, and those four only made drafts (Maya answered
about one student). 0806 gives each a read-only text answer over their own area, built like Alex, Jordan and Lena
(0260): one DETAILED single-step reply, task class ANALYZE, no history, never continued, suggested or confirmed from a
suggestion, and nothing is drafted, sent or changed from the chat.

| Teammate | Needs (begin) | Facts (re-checked in the reader, `sourcePermissions`) |
| --- | --- | --- |
| Marcus | marketing.assistant.use + staff switch | + marketing.campaign.read: the 0641 marketing facts for the last 30 days (counts; campaign/form names are staff text) |
| Chad | crm.assistant.follow_up_draft + switch | + crm.lead.read: lead pipeline counts (open by stage and age, new, won/lost, overdue or due follow-ups, no activity 7 days, by source) |
| Kai | teaching.assistant.use + switch | published curricula (ranks, required requirements, active students, students per rank, testing in the next 30 days) + Jordan's operations section with schedule.session.manage |
| Maya | retention.review.read + switch | the whole at-risk list as counts (by level, factor, state, suggested step) + the tuition reader permission when tuition was checked |

- The request shape is a bare delegation `{ agentKey }`; Marcus `campaignId`, Kai `curriculumId`, Chad `leadId` and
  Maya `membershipId` stay what they were (drafts, or Maya's one-student answer). Maya's one-student answers still never
  reach HON.
- No person, contact, membership or lead id leaves the database. A lapse of any permission behind an answer conceals it
  (and HON's plan built on it) until restored.
- HON's "Make a plan together" reads their visible answers (0451 rule) and carries their permissions.
- HQ usage counts them under MARKETING, CHAD_FOLLOW_UP, TEACHING and RETENTION. A Kai plan may now be ANALYZE.
- Web: all nine are listed; a teammate is shown "Not available" only when readiness says so. Who answers a question
  (HON as coordinator, routing to the right teammate) is the 0808 piece ("Fix team chat voice echo and crosstalk").
- Proof: AI-0 INV-45 (test-ai-spend-authority-baseline.mjs).

## Teammates read the earlier chat (0808, owner ask 2026-12-17/18)

David's live test: "they not really seeing each other". HON leads and the teammate whose area a question is answers it
(web routing, #877), but until 0808 only HON read the conversation (0451); every other teammate got its own facts and
the question only, so a follow-up ("and those leads?") or a hand-off from HON reached someone who had not seen the chat.

- `prepare_hon_reply` gives every teammate's chat answer (`hon.hon_reply_reads_chat`: HON plus each answer HON itself may
  read, `hon.hon_team_answer`: Claire, Alex, Jordan, Lena, Marcus, Chad, Kai and Maya's whole-list answers) the same
  history HON gets, under the same rules: the last 6 turns, each question (400 characters), HON's answers (600) only while
  visible and, when reporting-derived, while reporting.view is held, a teammate's answer (900) only while
  `hon_reply_source_allowed` shows it to this person now. Maya's one-student answers get no history and never enter one.
  A teammate's first answer in a conversation has no `history` key.
- The permissions behind what it read are stored after its own (`source_permissions`) and re-checked at the live clock;
  a reporting-derived history needs reporting.view and marks the row `used_reporting`. So a later lapse of any of them
  conceals the teammate's answer, exactly as it conceals HON's plan. Every team member's row may carry the team's closed
  permission set (Claire's too), nothing outside it.
- API: when the facts carry a non-empty history the teammate's prompt says so ("School facts and earlier team chat",
  `HON_ANALYST_HISTORY_GUIDANCE`: use it to understand the question and build on it, do not repeat it, "Recorded facts"
  still lists only its own values). HON's prompt and HQ are unchanged.
- Proof: AI-0 INV-46 (INV-31, INV-32, INV-36, INV-44 and INV-45 updated where they said "no history").
