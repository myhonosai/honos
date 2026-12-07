# HON weekly briefing (migration 0257 settings, 0756 email sender)

Status: spec + plan, 2026-11-11. Owner: "Instead of call let's do sms and email and its optional."
Comms-stream guidance (2026-11-11 09:48Z) is folded in.

## Goal

Each Monday morning, school time, a short summary of the school's numbers is sent to staff who opted in, by email and/or
text. It is built from the Command Center facts with **no AI call**, it is off by default, and every recipient can turn
it off. Nothing sends until the email/SMS providers are connected and `HON_EMAIL_SEND_APPROVED` /
`HON_SMS_SEND_APPROVED` are on.

## Slice A: 0257 (email settings and preview; sends nothing itself)

- **Settings, per school:** `enabled` (default false) and the send hour (default 8, allowed 6-11, school time, Mondays).
  Changed only by the OWNER (`ai.school_briefing.manage`, owner only). Idempotent by key, audited with values only.
- **My briefing, per staff member:** an email switch for themselves only, sent to their own account email. Turning it on
  needs `reporting.view` at the school (the Command Center permission), because the briefing shows those numbers. No
  lead, family or student is ever a recipient. SMS is reserved: it comes in 0258 with phone verification by code, which
  needs texting to work first.
- **Builder:** `hon.school_briefing_email(metrics, school name)` is a pure fixed template over the Command Center facts.
  Counts only, never names; a metric that is not available reads "not available yet". The closing line explains how to
  stop.
- **Preview:** `read_school_briefing_preview` shows the reader's own email exactly as it would look today, built from
  `read_school_command_center` with the reader's own authority. It sends nothing.
- **Web:** a "Weekly briefing" card on the full HON workspace: the owner's on/off switch and hour, "Email me", and the
  preview.

## Slice B: 0756, built (email only, weekly and daily)

**Daily (owner, 2026-12-06):** each staff member can also turn on "Email me daily" (own command
`set_my_daily_school_briefing`, `POST …/hon/briefing/daily`; on needs reporting.view, off never does). Every day at the
owner's hour it covers yesterday's school day: new leads, new sign-ups (membership terms started), cancellations (the
cancellation audit row), revenue (recorded tuition payments plus online payments that succeeded; operational totals as in
the 0331 reports), appointments booked, check-ins (present, late or make-up at classes that started that day), new Google
reviews and open tasks. Each issue stores `figures` ({label, value} pairs, checked by `school_briefing_figures_ok`); the
API draws the HTML card from them (`school-briefing-email.ts`, every value escaped) with a "View your dashboard" button to
`HON_PUBLIC_ORIGIN/staff/dashboard`. Weekly emails get the same card from the 0257 lines.

**Go-live switch:** nothing is queued or sent until `HON_SCHOOL_BRIEFING_SEND_APPROVED=true` is set on hon-api (owner
approval at deploy; the old card said nothing was sent, so schools that already turned it on would otherwise start
receiving). The claim also re-checks Command Center access with the person's own authority (SKIPPED NO_ACCESS).

The 0258 slot was never used; the sender shipped as 0756. SMS stays reserved for a later slice with phone verification.

- **Table** `hon.school_briefing_issues`: one row per organization, school, staff member and Monday (`week_date`, unique).
  Status QUEUED, SENDING, SENT, FAILED, UNKNOWN or SKIPPED (reason NO_ACCESS, NO_EMAIL, OFF, LATE or BUILD_FAILED). Forced RLS, no
  grants to any login role; a guard trigger allows only QUEUED→SENDING/SKIPPED and SENDING→QUEUED/SENT/FAILED/UNKNOWN,
  settled rows never change, no delete or truncate.
- **Queue** `queue_due_school_briefings(limit)` (worker only): for schools with the switch on, school and organization
  ACTIVE, on Monday between the chosen hour and six hours later (school time), each subscriber with Email me on gets one
  row. The subject and body are built from `read_school_command_center` **with that subscriber's own authority**, so an
  email never shows more than the person could open. Lost permission or an inactive account → SKIPPED NO_ACCESS; no
  valid account email → SKIPPED NO_EMAIL; any other error while building one row → SKIPPED BUILD_FAILED, so one bad row never
  stalls the tick. An advisory lock keeps two workers from double-queueing.
- **Claim / record** `claim_school_briefing_issues` / `record_school_briefing_result` (worker only, the 0249 lease
  pattern): 60-second leases, at most 3 attempts with backoff, an expired lease becomes UNKNOWN and is never resent.
  Claim re-checks the switch, the subscription and ACTIVE school and organization (else SKIPPED OFF), drops rows older
  than 12 hours (SKIPPED LATE) and re-reads the address (else SKIPPED NO_EMAIL). Granted only to
  `hon_communication_worker` in infra 013.
- **API worker** `SchoolBriefingDispatcher` runs in `CommunicationDispatchScheduler.tick` when the EMAIL adapter is READY.
  It sends with purpose INTERNAL and `statusCallback: false`, so school receipt webhooks ignore it and nothing touches
  `communication_consents` or the 0243 delivery tables.
- **Read** `read_school_briefing_history(subject)` (runtime; same READ rule as the card): the last four weeks' counts
  per Monday (sent, waiting, not sent, skipped; no names or addresses) and the reader's own latest status.
  `GET …/hon/briefing/history`, shown on the Weekly briefing card. Not open to the staff mobile app.
- **Proof** `packages/database/scripts/test-school-briefing-sender.mjs` (130 checks).
- **Go-live:** set `HON_SCHOOL_BRIEFING_SEND_APPROVED=true` on hon-api after the owner's OK. Then a school's briefing goes
  out only after its owner turns it on and a staff member turns on Email me (weekly) or Email me daily.

## Owner decisions (defaults used)

- Day and time: Monday 08:00 school time, editable hour.
- Content: new leads, trials, testing events, renewals due, unanswered inquiries, attendance trend, revenue (counts
  only).
- Who may subscribe: any staff member with the Command Center permission (reporting.view), for themselves only; anyone can always turn their own email off.
- Texting cost: follows the open comms Decision 4 (who pays for texting).
