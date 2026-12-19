# Referrals v2, parent app announcements v2, automatic parent notifications, Meta lead feedback

Owner asks (David, 2026-12-15):

- "i notice there isn't a page for refferal, and page to set up notification or announcement to parent app"
- "on referral, it should also have tracking on parent app for parents to see and sharable link to send or invite friends.
  and it should show when they book a trial and sign up or not"
- Manus CRM gap item 13 approved: tell Facebook (Meta Conversions API) which leads became students.

## What already exists (main a11cb9a)

| Area | Built | Gap |
| --- | --- | --- |
| Referrals 0604 | Staff page `/staff/marketing/referrals`: program on/off, lead form, reward, friend offer, rules, share message, referral list, reward decisions. Parent app More > Refer a friend: personal share link, counts, per-referral status. Public `/refer/<code>`. | Page is a sub-route of Marketing that is easy to miss. Status is only Interested / Joined / Didn't join: no trial step. No leaderboard. |
| Announcements 0576/0601/0658 | Staff post title + text to every family, take down, optional phone alert per post. Parent app Home shows them. | No pictures, no audience, no scheduling, no pin. |
| Parent phone alerts | Announcements and staff replies, only when staff tick the box (David's 2026-11-23 choice). | No automatic alerts (invoice, payment, belt result, class reminder) and no place to see or switch them. |
| Meta | Ads and lead intake via Zernio (0445, 0250). | Nothing tells Meta which leads joined. |

## Piece 1: referral tracking v2 (migration 0798)

- **Steps.** Each referral gets one step, computed at read time, newest truth wins:
  `JOINED` (lead WON) > `NOT_JOINED` (lead LOST/ARCHIVED) > `TRIAL_DONE` (a TRIAL appointment COMPLETED) >
  `TRIAL_BOOKED` (a TRIAL appointment SCHEDULED) > `INTERESTED`. A NO_SHOW or CANCELLED trial counts as `INTERESTED`
  for families; staff also see `trialMissed`.
- **Staff read** adds `step`, `trialAt` (next or last trial start) and `familyKey` (opaque, stable per family within the
  read) to each referral, and a `leaderboard`: top 10 families by joined, then referred, counted over all of the school's
  referrals (self referrals excluded), with family display name only.
- **Parent read** adds `step` per referral and `trialBooked` to counts. No friend name, no trial time (privacy). Served on a
  new route `GET /v1/parent/referrals/progress` so installed app builds that strictly verify the old shape keep working;
  the old route returns the 0604 shape unchanged.
- **Web.** Referrals page: progress steps per referral, leaderboard, a preview of what families see and share, and the link
  is promoted on Marketing overview. Parent app: step badges (Referred > Trial booked > Trial done > Joined) and a
  Share/Invite button that uses the phone share sheet with the school's share message and link (exists; restyled).
- No money moves. Rewards stay a record only (0604 F1).

## Piece 2: announcements v2 (0799)

- **Pictures:** 0-4 READY pictures from the school media library (0628), shown in the app through the existing public
  media link. **Audience:** everyone, or families with a student in chosen programs (1-10) and/or with an active
  membership. **Schedule:** publish now, or at a chosen time up to 60 days ahead; families never see it before then; the
  phone alert (if ticked) goes out at that time. **Pin:** at most 3 pinned, shown first in the app; pin/unpin is a
  versioned command. Existing posts keep working (everyone, no pictures, published at post time, not pinned).
- Staff page is restructured: Compose (preview as the phone shows it), Scheduled, Live, Taken down.

**As built (0799):**
- Audience is one of `ALL`, `MEMBERS` (a family member holds an ACTIVE, FROZEN or CANCELLATION_PENDING membership whose
  term has not ended) or `PROGRAMS` (1-10 of the school's own programs, matched through the membership's plan version;
  a membership with no plan selection, such as a switching import, matches by its plan code's current version).
  A cancelled program is refused for a new post, checked after the replay check so a retry still replays.
  It is checked at every family read and, for phone alerts, at fan-out and again at lease (`NOT_LIVE` skip).
- New columns on `hon.school_announcements` (`visible_from`, `audience`, `picture_ids`, `pinned_at`) have defaults, so 0752
  and every earlier writer are unchanged. The guard allows one more change: pin/unpin while PUBLISHED, version + 1.
- Routes: `GET /v1/parent/announcements/v2` (pinned first, pictures as `${HON_PUBLIC_ORIGIN}/m/<token>`; none when the
  origin is unset), `GET .../announcements/v2` (staff, with programs and `pinnedLimit`), `POST .../announcements/:id/pin`
  (`school_announcements.pin`). The 0576 family read keeps its shape and gains only the visibility and audience filters.
  Posting accepts the optional keys `visibleFrom`, `audience`, `pictureIds`, `pinned`; without them the fingerprint and
  receipt are exactly 0658's. A PUBLISHED announcement may now be past version 1 (pinning), so the 0576 staff verifier
  accepts that.
- Errors: `SCHOOL_ANNOUNCEMENTS_SCHEDULE_INVALID`, `SCHOOL_ANNOUNCEMENTS_PICTURE_NOT_READY`, `SCHOOL_ANNOUNCEMENTS_PIN_LIMIT`.
- The parent app reads v2 and falls back to the 0576 read when the server has no v2 route (not when signed out or offline).

## Piece 3: automatic parent notifications (0800)

- Per-school switches, all **off** by default: new invoice, payment received, belt result posted, class reminder
  (2 hours before a booked class). Text on the phone never carries amounts, names or results: e.g.
  "<School>: you have a new invoice in the app." Tapping opens the matching app screen.
- The page also shows the per-send alerts (announcements, message replies) as "you choose each time", so staff see the
  whole picture in one place: **Parent app > Notifications**.
- Sends still need `HON_PARENT_PUSH_APPROVED` (already on in production since David's 2026-11-21 card), so turning a
  switch on in a school is what starts sends for that school.

**As built (0800):**
- Tables `hon.parent_auto_alert_settings` (one row per school; a switch is on when its `*_since` time is set, so only
  things after it went on are alerted) and `hon.parent_auto_alerts` (one per kind, source and family; fanned out once).
  `parent_push_deliveries.auto_alert_id` is the third kind of delivery item.
- The 0601 worker claim finds new alerts itself (no new worker function): an ISSUED invoice created in the last 24 hours
  (invoices have no issue time; 0558 issues in the same command, 0322/0760 insert issued), an unvoided payment record,
  a belt result PASSED / NOT_PASSED / DEFERRED, a BOOKED class starting within 2 hours (not cancelled). Families come
  from the membership's or student's STUDENT family member; only that family's live phones get it.
- At lease: switch turned off = `SWITCHED_OFF`; invoice no longer ISSUED, payment voided, result taken back, booking
  or class cancelled = `WITHDRAWN`; past 24 hours or after the class starts = `STALE`; person left the family = `NOT_LIVE`.
- Phone: school name + one fixed line; data `{ type: 'school_update', screen: 'home' | 'schedule' }` (no ids). Installed
  app builds ignore the unknown type (the tap just opens the app); new builds open Schedule for a class reminder.
- Staff: `GET|POST /v1/organizations/:org/schools/:school/parent-alerts` (`parent_alerts.read` / `parent_alerts.set`,
  family_messages.manage, versioned, idempotent, audited, ids-only outbox), page `/staff/family-messages/notifications`
  in the Parent app menu, with counts sent in the last 7 days.
- Review follow-ups (2026-12-16): a belt result is keyed on when it was given, kept in
  `hon.parent_auto_alert_belt_results` by an AFTER INSERT / UPDATE OF result trigger on `testing_candidates`
  (`updated_at` moves on any later edit, so a late edit to an old result is not a new result; results given before 0800
  are never alerted). Alerts whose 24 hours ran out before fan-out are closed (`fanned_out_at` set, no delivery).

## Piece 4: Meta Conversions API lead feedback (0801)

- Per school: Meta dataset (pixel) id + access token kept in the existing secret vault, entered by the owner on the
  Ads page, never in chat. Off until the school saves a token and turns it on, and globally off until
  `HON_META_CAPI_APPROVED=true`.
- When a lead that came from a Meta lead ad (has a Meta lead id) moves to a chosen stage (default: joined) an event is
  queued and a worker posts it to `graph.facebook.com/<version>/<dataset>/events` with `action_source=system_generated`,
  `custom_data.event_source=crm`, `lead_event_source=HON OS`, the Meta `lead_id`, and SHA-256 hashed email/phone only.
  Retries with backoff; result shown per school (sent / failed / last error).

**As built (0801):** differs from the plan above where noted.
- Tables `hon.school_meta_capi_settings` (dataset id, sealed token, key id, last 4 characters, `enabled_since`,
  version) and `hon.school_meta_capi_events` (one `Joined` event per lead; QUEUED / SENDING / SENT / FAILED / SKIPPED,
  at most 3 attempts, leases). Both private, forced RLS, forward-only guards.
- The token is sealed in the API (AES-256-GCM, key `HON_META_CAPI_VAULT_KEY` 32 bytes base64 + `HON_META_CAPI_VAULT_KEY_ID`,
  bound to school and dataset) before it reaches the database, and is never returned; staff enter it on
  **Marketing > Meta conversions** (`/staff/marketing/meta-conversions`, under Ads). A new dataset id needs the token
  again. Without a vault key the server refuses to store a token (`META_CAPI_NOT_CONFIGURED`).
- Stage is fixed to "joined" (lead status WON) for now. Only leads from a Meta lead ad (a 0250 Zernio receipt with a
  numeric Meta lead id) that join after the school turned it on, within 7 days, are sent. The body carries
  `user_data.lead_id` only: no hashed email or phone, which Meta does not need when the lead id is present.
- Worker: `hon.claim_school_meta_capi_events` / `hon.record_school_meta_capi_send` on `hon_communication_worker` only;
  the API worker does nothing (not even claim) unless `HON_META_CAPI_APPROVED=true`, the vault key and
  `HON_COMMUNICATION_WORKER_DATABASE_URL` are set; loop interval `HON_META_CAPI_INTERVAL_SECONDS` (30-3600); Graph
  version `HON_META_GRAPH_VERSION` (default v23.0). Rate limits and Meta server errors retry; a bad token or missing
  permission fails at once; a lead no longer WON, an event over 7 days old or the switch turned off is skipped.
- Staff: `GET|POST /v1/organizations/:org/schools/:school/meta-conversions` (`marketing.meta_capi.read` /
  `marketing.meta_capi.save`, marketing.social.ads, versioned, idempotent; the fingerprint uses the token's sha256,
  audit and outbox carry flags only). Page shows sent / waiting / skipped / failed in 7 days and the last problem.
- Worker batches: 10 events, 150 s lease; an event with under 15 s of lease left waits for the next run.
- Key rotation: one key id, so a new vault key means every school enters its token again (old ones fail `TOKEN_NOT_OPENED`).
- Before `HON_META_CAPI_APPROVED=true`: the privacy page's service providers must name Meta for conversion events.
- Turn-on (owner): set the vault key on hon-api, apply 0801 (+010/013 blocks), the school saves dataset + token and
  ticks the box, then David approves `HON_META_CAPI_APPROVED=true` and the interval.

## Order and safety

Small PRs in ascending migration order. Every command has exact-request idempotency, audit rows and ids-only outbox
events; runtime gets EXECUTE on entry points only; new forced-RLS tables go in `verify-rls.mjs`. Nothing deploys, no real
Meta call is made, and no switch is turned on without David.
