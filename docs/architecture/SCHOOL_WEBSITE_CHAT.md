# School website chat bubble (CA4, migration 0733)

Owner request (David, 2026-12-03, GHL audit follow-up): a simple chat widget on the school website whose messages land
in the school's inbox. Surveys and quizzes are not wanted now. This is piece **CA4** of `CONVERSATION_AI.md` and
**WB7** of `SCHOOL_WEBSITE_BUILDER.md`.

## 1. What the visitor and the school see

- **Turning it on.** The owner adds the existing **Chat** section (0361 type `CHAT`, fields `heading` and `body`) to any
  page of the website and publishes. No new setting: the published copy holding a `CHAT` section *is* the switch. Removing
  the section and publishing turns it off; open chats stop accepting new visitor messages at once.
- **The bubble.** On every page of the published site (`/sites/<slug>`), a round button sits at the bottom right (above
  the phone call bar). It opens a small panel titled with the section heading ("Chat with us" when blank) and showing the
  section body as the school's greeting.
- **Starting.** The visitor gives a first name (required), an email or a mobile number (at least one, so the school can
  follow up if they leave) and their first message, and ticks nothing else. A honeypot field catches simple bots.
- **Chatting.** Messages from the visitor appear at once; replies from the school appear in the panel within a few seconds
  while it is open (the page checks every 5 seconds while open, every 60 seconds while closed, and stops after 30 minutes
  without activity). Replies show the school's name, never a staff member's name. The chat survives page changes and
  reloads on the same browser for 30 days after the last message; "Start a new chat" forgets it.
- **The school.** Each chat is one conversation in the existing inbox (0364 store, channel `WEB_CHAT`), so the combined
  texts and social inbox lists it with a "Website chat" label. The list shows the visitor's name until staff link a
  person. The contact panel shows what the visitor typed (name, email, mobile). Staff reply with the same reply box;
  the reply goes back into the visitor's panel (no text message, no email, so no texting consent is needed: the visitor
  started this chat and the reply goes only to it). Assign, tag, close, link and **Create lead** work as for texts; a lead
  created from a chat uses the visitor's email and mobile and the source `WEBSITE_CHAT`, and records no automatic
  marketing consent.
- **Matching (never automatic).** The visitor's email and mobile are typed, not verified, so a chat always starts
  unlinked (unlike texts, where the carrier vouches for the number). When exactly one person of the school has the
  visitor's email (case-insensitive) or, failing that, exactly one has the visitor's mobile, the staff contact panel shows
  that person and their newest open lead as a *possible match*; staff link it with the existing link command. The visitor
  never sees the match. (Independent review, 2026-12-03: auto-linking would let anyone who knows a parent's email chat
  as that parent.)

Not in this piece: AI (Chad) answering chats (needs the AI turn engine CA2b/CA3, not built yet), a copy-paste snippet for
schools' own non-HON websites, file uploads, typing indicators, email notifications to staff.

## 2. Security model

- **Public, no account.** Three public endpoints under `/v1/public/sites/<slug>/chat`, strict transport like 0075 public
  forms and 0361 sites: canonical paths only, no query string, JSON at most 4 KB with duplicate keys refused, no cookies.
- **Visitor session.** Starting a chat makes a random 32-byte token in the API (`crypto.randomBytes`), returned once to
  the browser (kept in `localStorage` per site address) and stored only as its SHA-256 hash. Every later call sends it in
  the `X-Hon-Chat-Token` header. A token reaches exactly one conversation; it cannot read or write any other.
- **What a token reads.** Only that chat's messages: direction, body and time. Never staff names, other conversations,
  tags, links, the CRM record or the contact panel.
- **Switch re-checked on every call.** The site must be PUBLISHED with a `CHAT` section, and the organization and school
  ACTIVE and entitled (the 0361 published-site rule). Otherwise `UNAVAILABLE` with nothing written.
- **Limits (in SQL, under the school's conversation lock).** New chats: 30 per school per hour and 3 per visitor address
  (email or mobile) per school per hour. Messages: 300 inbound per school per hour (shared with texts, 0364), 30 per chat
  per hour and 8 per chat per minute. Message body 1 to 1,000 characters, control characters dropped. Sessions expire 30
  days after the last visitor message. The API keeps its fixed-memory burst guard (300 public chat requests per minute).
- **Idempotency.** Each visitor message carries a client UUID; the stored provider id is `WC` + md5(session, client id),
  so a retried send is `REPLAYED`, never doubled.
- **Database.** One new table `hon.school_web_chat_sessions` (forced deny-all RLS, no client table privilege). Three new
  runtime entry points (`start_school_web_chat`, `send_school_web_chat`, `read_school_web_chat`), SECURITY DEFINER, no
  tenant settings needed; staff functions keep their 0364 checks. Messages stay append-only. Audit and outbox carry ids
  only (`conversation.message.received` with channel `WEB_CHAT`).
- **Staff reply.** `reply_school_conversation` keeps every 0364 check for SMS. For `WEB_CHAT` it needs
  `conversation.manage` and a version, stores the outbound message without a 0047 message (delivery `ACCEPTED`, then
  `DELIVERED` once the visitor's panel has fetched it) and refuses when the chat switch is off (`CONVERSATION_CHAT_OFF`).

## 3. Pieces

1. **0733 backend PR**: migration (table, three public functions, WEB_CHAT in reply / create lead / row and contact
   JSON, constraint change so a web chat reply has no 0047 message), API public controller + transport + service,
   contracts, DB proof `test-school-web-chat.mjs`, API tests, 010/011 pins.
2. **Bubble and inbox** (same PR after review): the bubble on `/sites/<slug>`, the preview note for the Chat section, the
   inbox reply box open for `WEB_CHAT` while the chat is on, the visitor details in the contact panel, and a
   "Link to this person" button for the possible match (after the combined inbox PR #730 merged).

## 4. Tests

DB proof: switch off (no CHAT section, unpublished, lapsed school) refuses with nothing written; start creates one
session, conversation and message; nothing links automatically, possible match by email then phone (none for two people or another school) shown to staff only, staff link it; token reads only its chat;
wrong or expired token refused; replay by client id; every rate limit; staff list shows the chat; staff reply lands in
the visitor read and needs conversation.manage; reply refused after the section is removed; create lead from a chat;
append-only; exact runtime ACL; 011 section. API: transport refusals, token header shape, token never logged, results
mapped to status codes. Web: bubble start, send, poll, expired token reset, preview shows a note only.
