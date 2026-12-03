# Google reviews and review requests (through Zernio)

Status: spec and plan, 2026-12-03. Owner request (David, 2026-12-03, GHL audit follow-up): "review would be great. i
believe zernio provide this". The audit line: "asking for Google reviews after a class or rank test, tracking them and
replying with AI. This fits martial arts well; the natural moment is right after a belt test."

Builds on the school's Google Business Profile connection (0455, [SOCIAL_POSTING_INBOX_ADS.md](SOCIAL_POSTING_INBOX_ADS.md),
[SCHOOL_ADS_MARKETING.md](SCHOOL_ADS_MARKETING.md) §9), the shared AI text proposals (0550,
[AI_TEXT_PROPOSALS.md](AI_TEXT_PROPOSALS.md)) and the ordinary communication queue.

Nothing here posts a reply on Google or sends a text or email until David turns it on. Tests use the deterministic fake.

## 1. Goal

1. **See reviews.** The school's Google reviews show in HON: stars, words, who wrote them, when, and the reply Google
   shows. Average rating, how many, and how many still need a reply.
2. **Reply with AI.** Marcus drafts a reply to one review; a person edits it and sends it. Nothing is sent by AI.
3. **Ask for reviews.** Right after a belt test promotion (and optionally after a student's Nth class) HON lists the
   student as "ready to ask". A person sends the school's own review request by text or email with the school's Google
   review link. (Piece R2.)

## 2. Pieces

| PR | Piece | Migration |
|---|---|---|
| R1 | Google reviews: the Reviews switch on a Google Business Profile, review sync from Zernio, Marcus reply drafts, staff-sent replies | 0735 |
| R1-web | Marketing > Reviews page (list, filters, reply, Write with Marcus) and the Reviews switch on Social accounts; 3 languages | none |
| R2 | Review requests: review link and message, "ready to ask" after promotions and classes, staff-sent requests through the communication queue | 0736 |
| R2-web | Ask for reviews tab | none |

## 3. Rules for every piece

- **Exact school.** Forced RLS, definer entry points only, `hon_runtime` EXECUTE on entry points and no table privilege.
  A provider account id or review id from Zernio is matched only through the school's own connected account.
- **Who.** Reading and replying use the existing `marketing.social.inbox` permission (answering the school's public
  social messages; OWNER has it, staff assignable). Turning the Reviews switch on or off uses `marketing.social.manage`.
  Same 0331 direct-human actor check, re-checked after writes. HQ, family, student, delegated and agent callers refused.
- **People send, AI drafts.** Every reply and request is a human command with an idempotency key.
- **Off-by-default switches** on the API server:
  | Switch | Allows |
  |---|---|
  | (none new) reading | Reading reviews from Zernio needs only the connect switch already on (`HON_ZERNIO_CONNECT_APPROVED`) and the school's Reviews switch. Read-only. |
  | `HON_ZERNIO_REVIEW_REPLY_APPROVED` | Posting a reply on Google |
  | `HON_REVIEW_REQUEST_SEND_APPROVED` | (R2) Queuing review request texts and emails |
- **Unknown is not success.** A reply whose answer was lost is UNKNOWN and never resent; a person settles it.
- **Minimal data.** No Google user id is stored. Review text is public on Google, but HON keeps it school-private and
  never writes it to audit or outbox.

## 4. R1 design (0735): Google reviews

### 4.1 The Reviews switch

A Google Business Profile's `inbox_enabled` switch becomes its **Reviews** switch (0455 kept it off by table check).
0735 replaces the table check: a Google Business Profile may have `inbox_enabled`, never `ads_enabled`. The inbox webhook
(0435) accepts only FACEBOOK and INSTAGRAM, so the switch never lets DMs in on a Google account. The contract and the
Social accounts page show it as "Reviews".

### 4.2 Records

- `hon.school_google_reviews`: one per (account, provider review id): `rating` 1 to 5, `reviewer_name` (≤120, "Google
  user" when missing), `body` (≤4,096, null for a star-only review), `reviewed_at`, `google_reply` (≤4,096, what Google
  shows now) and `google_reply_at`, `first_seen_at`, `version`. Updated by sync when Google's copy changes.
- `hon.school_google_review_replies`: one per reply HON sends: `body` (1 to 4,000), `status` (`SENDING`, `SENT`,
  `FAILED`, `UNKNOWN`) under a 60-second lease, `sent_by`, `resolved_by`, `version`. At most one SENDING per review.
- `hon.school_google_review_syncs`: one per sync run per school (rate limit and "last checked").
- Commands reuse `hon.school_social_commands` (new operations `REVIEW_SYNC`, `REVIEW_REPLY`, `REVIEW_RESOLVE`).

### 4.3 Flow

1. **Sync** `POST …/marketing/reviews/sync`: DB starts a sync (at most once a minute per school; a repeat inside the
   minute answers the last result and calls nothing) and returns the school's CONNECTED Google Business Profiles with
   Reviews on. The API asks Zernio for each account's reviews (newest first, at most 200 per account, 4 pages of 50) and
   records them with `record_school_google_reviews`: new reviews are inserted, changed ones updated, nothing deleted (a
   review Google removed stays, marked by nothing; later piece). A Zernio failure on one account is reported, never
   treated as "no reviews".
2. **List** `GET …/marketing/reviews?filter=ALL|NEEDS_REPLY|LOW&before=`: 50 per page, newest first, with summary
   (average, count, needs reply, last checked), `replyEnabled` and `aiAvailable`.
3. **Reply** `POST …/reviews/:id/reply {text}`: refused with nothing recorded while `HON_ZERNIO_REVIEW_REPLY_APPROVED` is
   off (`REVIEW_REPLY_NOT_ENABLED`). DB checks the account is still CONNECTED with Reviews on and no other reply is in
   flight, records SENDING with a lease and returns what Zernio needs. The API calls Zernio once (idempotency key = HON's
   reply id) and records SENT (Google's reply becomes this text), FAILED or UNKNOWN. Replying again replaces Google's
   reply (Google keeps one owner reply per review).
4. **Resolve** `POST …/review-replies/:id/resolve {outcome: SENT | NOT_SENT, expectedVersion}`: a person who checked
   Google settles an UNKNOWN reply. HON never resends.
5. **Write with Marcus** `POST …/reviews/:id/draft {note?}`: a new AI text kind `REVIEW_REPLY` (marcus,
   DRAFT_MARKETING, 3,000 / 800 tokens, 20,000 micro-USD, usage label MARKETING). Marcus sees the stars, the review text
   (≤1,500 characters), the reviewer's first name, the school name and an optional staff note (≤300). He answers
   `{reply}` (≤1,000 characters, no links, emails or phone numbers, never a promise of money, never names a student or
   family). The draft only fills the reply box. Gates: `marketing.social.inbox`, `ai.invocation.plan`, Marcus switched on
   for the person (`ai.agent.marcus.use`) and a Complete plan, like the design drafts (0705). Included AI (no credits).

### 4.4 Zernio assumptions (docs.zernio.com is blocked from the build container; confirm before the switch)

From Zernio's public docs index (search, 2026-12-03): `GET /v1/inbox/reviews` (cursor paginated) lists reviews;
`POST /v1/inbox/reviews/{reviewId}/reply` replies and replaces an earlier reply; a Google-only
`GET /v1/accounts/{accountId}/gmb-reviews` also exists; a `review.new` webhook exists. Field names are not confirmed. The
adapter isolates them:

1. List: `GET /inbox/reviews?accountId=…&limit=50&cursor=…` answering `{reviews|data: [...], nextCursor|pagination.nextCursor}`;
   each review `{id|_id|reviewId, rating|starRating (number or ONE..FIVE), text|comment, reviewer|author {name|displayName},
   createdAt|createTime, reply|reviewReply {text|comment, createdAt|updateTime}}`. A review without an id or a rating is
   skipped; an answer with no list is UNKNOWN.
2. Reply: `POST /inbox/reviews/{reviewId}/reply {accountId, message}` answering 2xx. Any 2xx is SENT.
3. The review id is the short id (not the full Google resource name); ids up to 200 characters `[0-9A-Za-z_:.\-/]`.

### 4.5 Later

- `review.new` webhook to show new reviews without pressing Check now (needs the event added in Zernio).
- Delete a reply; a review Google removed.

## 5. R2 design (0736): review requests

- **Settings** (one row per school, `marketing.social.manage`): `review_link` (https on `g.page`, `google.com`,
  `search.google.com` or `maps.app.goo.gl`), the text (≤320 with `[First name]` and `[Review link]`), the email subject
  and body, `after_promotion` on/off, `after_classes` (off, or 10 / 20 / 50 classes), `channel` (TEXT, EMAIL, TEXT_THEN_EMAIL).
- **Ready to ask**: students promoted (an APPROVED promotion decision) in the last 14 days, or who just reached the class
  count, with consent on a channel, not asked in the last 180 days and not already marked "don't ask". Computed on read.
- **Send** `POST …/reviews/requests {studentIds[1..50]}` (`marketing.social.inbox` + `communication.message.queue`):
  refused while `HON_REVIEW_REQUEST_SEND_APPROVED` is off. Each request queues one message through the ordinary
  communication queue (new origin `REVIEW_REQUEST`), so the delivery worker's consent, address, quiet hours, sender and
  STOP checks apply. One request per student per 180 days. **Skip** marks a student not to ask.

## 6. What David changes when a piece is approved

- R1 reading: nothing new (the Zernio key and connect switch are already on). The school turns Reviews on for its
  Google Business Profile in Marketing > Social accounts. Confirm the §4.4 field names against Zernio's docs.
- R1 replies: set `HON_ZERNIO_REVIEW_REPLY_APPROVED=true` on `hon-api`. The Zernio key must allow the inbox/reviews scope.
- R2: set `HON_REVIEW_REQUEST_SEND_APPROVED=true` on `hon-api` after the A2P/email checks the other sends use.

## 7. Tests

- DB proof `test-school-google-reviews.mjs`: switch rules, sync insert/update/rate limit, other school's account
  ignored, reply once through the fake with lease/UNKNOWN/resolve, refusals with nothing written, Marcus draft on the
  shared AI table (one plan, one counted fake call, facts limited), ACLs, identifier-only audit.
- API unit tests: adapter parsing of the assumed shapes, readiness switches, fake.
- Web tests and browser checks in English, Korean and Spanish, desktop and phone.
