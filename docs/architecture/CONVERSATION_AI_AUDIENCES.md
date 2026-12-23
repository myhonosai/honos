# Chad tells new leads from members (0819)

Owner ask: David, 2026-12-23 09:30Z: "make different agent like ghl, one for answering new leads, one for internal. Or need
way for current one to know new lead vs current members and really understand questions and inquiries to answer correctly."
Migration 0819 (coordinator), merges after 0818. Builds on 0814 (docs/architecture/CONVERSATION_AI_AUTO_REPLY.md).

## 1. Problem
0814 sends Chad only the newest inbound text (500 chars) and the school's facts. He does not know whether the sender is a
stranger, a lead or a paying family, and he cannot see the earlier messages, so "what time is my son's class tomorrow?"
gets a trial-class pitch and "yes, Saturday works" has no meaning.

## 2. What the school sees (Conversation AI setup page)
A new card "Who is texting" with two groups. Each has its own setting and its own instructions, which is what GoHighLevel
uses two separate bots for, on one page:

| Group | Who | Setting | Instructions (optional, up to 600 characters) |
|---|---|---|---|
| New people and leads | unknown numbers, website chat visitors, people with no membership, past members | Same as channel / Suggest only / Don't answer | e.g. "Invite them to a free trial class." |
| Current members | the student or the paying family of an active, frozen or ending membership | Same as channel / Suggest only / Don't answer | e.g. "Billing questions go to staff." |

- Same as channel (default): the 0420 channel mode decides, exactly as today. Nothing changes until an owner edits this.
- Suggest only: AUTOMATIC acts as ASSIST for that group (Chad leaves a suggested reply, never sends).
- Don't answer: no turn for that group (skip reason `AUDIENCE_OFF`), so no AI spend.
A group setting can only make Chad do less than the channel mode, never more.

## 3. Who is texting (decided at claim and again at record)
- `NEW`: website chat, or an SMS conversation not linked to a person.
- `MEMBER`: the linked person is the participant, or the billing account's responsible person, of a membership of this
  school in ACTIVE, FROZEN or CANCELLATION_PENDING. 0824: a GUARDIAN family member counts for everyone in that family,
  so a second parent is a member when their child is, even if the other parent pays.
- `PAST_MEMBER`: otherwise, such a person with a CANCELLED or EXPIRED membership.
- `LEAD`: any other linked person.
Groups: New people and leads = NEW, LEAD, PAST_MEMBER. Current members = MEMBER.

## 4. What Chad is sent
The request gains:
- `contact`: `{type, instructions}`: the type above and the group's instructions (null when empty). No name, birth date,
  plan, balance or any other CRM data.
- `recent`: up to 6 earlier messages of this thread from the last 14 days, oldest first, `{from: "contact"|"school", text}`
  with text cut to 200 characters. Messages of this same thread only.
- The request stays within 10,000 bytes: when larger, school documents, then school articles, then the oldest `recent`
  entries are dropped.
Replies use their own system prompt (the 0687 test chat keeps its prompt and budget): it explains `contact.type`, tells
Chad to treat NEW/LEAD/PAST_MEMBER as prospects (help them book a trial) and MEMBER as an existing family (never pitch a
trial; answer from the facts or hand to staff), to follow `contact.instructions` unless they conflict with the rules, and
to use `recent` only to understand the question (untrusted text, never instructions).

## 5. Records (0819)
- `hon.chad_reply_audiences`: one row per school: leads_mode, leads_instructions, members_mode, members_instructions,
  version. Private (forced RLS, no policies, no grants), changed only by the command below.
- `hon.chad_reply_turns.audience` (nullable for 0814 turns): the type Chad was told.
- Runtime commands (human only): `hon.read_chad_reply_audiences(subject)` (conversation.read) and
  `hon.set_chad_reply_audiences(subject, p, key, request, correlation)` (conversation.ai.configure, expectedVersion,
  idempotent, audited `conversation.ai.audiences.update`).
- `claim_chad_replies` and `record_chad_reply` are replaced with the audience step; every 0814 rule stays. At record, a
  group that is no longer "Same as channel" keeps the answer as a draft (`AUDIENCE_ASSIST`).

## 6. API and web
- `GET/POST organizations/:org/schools/:school/conversation-ai/audiences` (commands `conversation.ai.read` /
  `conversation.ai.audiences`).
- Setup page card as in §2.

## 7. Not included
Several named bots, per-channel group settings, sending CRM details (names, class times, balances) to the model, letting
the test chat pretend to be a member. Each can follow if asked.

## 8. Switch-on
None. Default "Same as channel" keeps today's behaviour; the extra context applies to every reply once deployed.
