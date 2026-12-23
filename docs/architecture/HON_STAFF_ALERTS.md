# Instant staff alerts for new leads and messages (0780)

Owner goal (2026-12-10): a paying school must hear about a new lead or a new message right away, the way GoHighLevel's
"internal notification" and mobile push do. Ranked #3 in /mnt/project-files/backlog/RANKED_VS_GHL_2026-12-10.md.

## Spec

**What triggers an alert**

| Kind | When | Who gets it |
|---|---|---|
| `NEW_LEAD` | A lead is created from outside the school: website/public lead form (`PUBLIC_API`), Meta lead ads (`ZERNIO_META`), Google Ads lead forms (`GOOGLE_ADS`), walk-in kiosk (`WALK_IN_KIOSK`), parent app (`FAMILY_APP`). Leads staff add by hand, imports (even when the file's source column says Google Ads or the like), demo data and leads made from a conversation are not alerted (a person did it, or a message alert already covers it). | Everyone at the school with the lead alert on who can read people there. |
| `NEW_MESSAGE` | A text (SMS) or website chat message comes in (inbound row in `school_conversation_messages`). Email conversations are not alerted (email stays separate, David 2026-12-03). | If the conversation is assigned: only the assignee (if they keep message alerts on). Otherwise everyone at the school with the message alert on who can read conversations there. |

**Not spamming.** A message alert is queued at most once per conversation and person every 15 minutes (a back-and-forth chat is
one email, not twenty). Each school queues at most 60 lead alerts and 60 message alerts per hour; past that, no more
alerts of that kind are queued that hour (the lead or message itself is always saved), so a form attack or a burst of Meta leads
cannot flood the owner's inbox, and a burst of texts never crowds out lead alerts. Nobody gets an alert older than 2 hours (`LATE`).

**Who is on by default.** A school OWNER is on for both kinds until they switch it off. Everyone else is off until they switch
it on. Each person sets only their own two switches, on the Texts page ("Alert me") and the Leads page; turning one on needs the
permission that kind needs (people.read for leads, conversation.read for messages), turning off never does.

**What the email says.** Subject "New lead: Jane Doe" / "New text from Jane Doe" / "New website chat from Jane Doe". Body: school
name, contact name, where it came from (lead source in plain words, or the channel) and, for a message, the first 160 characters
of it, plus one button: "Open in HON" (the contact card for a lead, the Texts inbox for a message). Sent to the person's own sign-in
address, read at send time and never stored. No family is ever messaged.

**Switch.** Nothing sends until `HON_STAFF_ALERT_EMAIL_APPROVED=true` on hon-api (David's OK at switch-on, like other senders).
Rows still queue while it is off and go stale after 2 hours, so turning it on never sends a backlog.

**Later (not in 0780):** text alerts to the staff member's phone (needs verified phone, 0258 reservation), push to the HON Staff app,
AI answering chats.

## Plan

1. Migration 0780: `staff_alert_preferences` (per person and school, two booleans, versioned) + own-person command
   `set_my_staff_alerts` with request/idempotency table and audit; read `read_my_staff_alerts`; queue table `staff_alert_emails`
   (guarded like 0769's `contact_task_emails`); AFTER INSERT triggers on `crm_leads` and `school_conversation_messages` that call
   a definer queue function (an alert problem never blocks the lead or the message: errors become a warning); worker-only
   `claim_staff_alert_emails` / `record_staff_alert_email_result` that re-check access, paid access, preference and address at
   claim time.
2. infra: 010 grants/RLS block, 011 posture + exact checks, 013 worker grants, verify-rls table list, checksums + manifest.
3. API: `StaffAlertEmailDispatcher` in the communication worker loop (pattern of `ContactTaskEmailDispatcher`), HTML card,
   `GET/POST /v1/staff-alerts/me` on the school scope.
4. Web: "Alert me by email" switches on the Texts page and Leads page.
5. Tests: DB proof script (queue rules, defaults, throttle, rate limit, skip reasons, grants), API dispatcher + controller tests,
   web UI test.

# 0795: more alert events (bookings, failed payments, expiring memberships, promotions)

Owner approved item 5 of the Manus CRM gap list on 2026-12-15 (Manus Settings › Notifications lists New Booking, Membership
Expiring, Payment Due, Rank Promotion; there they were saved in the browser only, here they really send).

## Spec

| Kind | When | Who gets it | Needs |
|---|---|---|---|
| `NEW_BOOKING` | A family books: a class from the parent app (`class_bookings` source `PARENT_APP`, `BOOKED`), a booking type time or an event slot (public link or parent app). Staff-made bookings never alert. | Everyone with the switch on | `schedule.session.read` |
| `PAYMENT_FAILED` | An autopay or staff charge attempt ends `FAILED`. | Everyone with the switch on, except the person who made that charge | `school_pay.read` |
| `MEMBERSHIP_EXPIRING` | An `ACTIVE` membership ends within 7 days (school-local end date) and nobody renewed it (no other `ACTIVE`/`DRAFT` membership for that person at the school that is open-ended or ends later). Once per membership, end date and person. | Everyone with the switch on | `billing.membership.read` |
| `PROMOTION` | A promotion decision becomes `PROMOTED` (belt test page or Promotions page). | Everyone with the switch on, except the instructor who decided | `people.read` |

- **Switches.** Four more per-person switches next to the 0780 two. A school OWNER is on for all of them until they turn one
  off; everyone else is off. All six are on Settings › Staff alerts (`/staff/settings/staff-alerts`); Leads and Texts keep
  showing their own two. Turning a switch on needs its permission; turning one off never does. The command still accepts the
  0780 two-switch input (the other four stay as they are) so an older web keeps working during a deploy.
- **Expiring memberships** have no event to hang a trigger on, so the communication worker's claim runs a sweep at most every
  15 minutes (one row in `hon.staff_alert_sweeps` serializes it); 500 soonest memberships per sweep.
- **Claim re-checks** (as 0780) plus `RESOLVED`: the booking was cancelled, the payment no longer FAILED or a later attempt
  in the same cycle succeeded, the membership was renewed/ended/its end date moved, the promotion was reversed.
- **Emails.** "New booking: Mia Lopez" (what and when, school time) → Open the schedule; "Payment failed: Dana Payer" (amount,
  reason in plain words) → `/staff/billing/autopay`; "Membership ending soon: Ava" (plan, end date) → contact card;
  "Promoted: Leo Kim" (new belt, previous belt) → contact card.
- **Limits** as 0780: 60 per kind per school per hour, 2-hour expiry, nothing sends until `HON_STAFF_ALERT_EMAIL_APPROVED=true`.
- **Deploy window.** The read now returns six switches and six permission flags; contracts are closed, so migration 0795,
  hon-api and hon-web go out together (an old web shows "Alert settings could not be loaded" until the new web is live).

## Plan (done in this PR)

1. Migration 0795: four nullable preference columns, six-switch view/command, `staff_alert_emails` record columns and
   constraints, record queue `staff_alert_queue_record` with ON CONFLICT dedupe, AFTER triggers on `class_bookings`,
   `school_booking_type_bookings`, `school_event_bookings`, `school_pay_charge_attempts`, `promotion_decisions`, the expiring
   sweep, claim rewrite. infra 010/011 blocks, verify-rls table list, 0177 memberships-reader allowlist.
2. API: kind union widened, HTML card per kind, fixed paths `/staff/schedule` and `/staff/billing/autopay` added, scope
   resolves on any of the five permissions.
3. Web: six-switch contract, Settings › Staff alerts page and summary card.
4. Tests: `test-staff-alert-events.mjs` (97 checks), 0780 proof adapted to six switches, API card/controller tests, web UI test.

# 0820: text alerts for new leads and a no-reply escalation

Owner said "build" on 2026-12-23 (DojoChamp lead management review, item 1): the staff member on shift gets a text the moment
an outside lead arrives, and the owner is told when nobody has answered a few minutes later.

## Spec

- **Own mobile number, verified.** Each staff member adds their own mobile on Settings › Staff alerts. HON texts a 6-digit
  code from the school's texting number; they type it in. The code is made when the text is sent (never stored in plain text,
  only its hash), lasts 10 minutes, allows 5 tries, and at most 3 codes are queued per person (20 per school) per hour. Only a verified
  number ever gets alerts. Changing or removing the number clears the verification.
- **One switch: "Text me about new leads"** (per person and school, off by default for everyone, including owners). Turning
  it on needs people.read; turning it off never needs anything. Stored with the number in `hon.staff_alert_phones`, so the
  0780/0795 email switches and their command are untouched.
- **New lead text.** The same outside leads as the 0780 email (website form, Meta, Google, kiosk, family app; never staff-made,
  imported, demo or conversation leads) queue `NEW_LEAD` for everyone **on shift right now** at the school (a SCHEDULED shift
  covering now, or clocked in and not out yet) with a verified number, the switch on and people.read. Text:
  `HON: New lead at <school>: <first name + last initial> (<source>). Reply fast: <link to the contact card>`.
- **No-reply escalation.** 10 minutes after such a lead arrives, if nobody has answered it, every school OWNER with a verified
  number and the switch on gets `NO_REPLY`: `HON: Nobody has answered <name> yet (<source>, 10 min ago). <link>`. Answered means
  any of: a person (a HUMAN_USER, not Chad or an automation) sent the lead's contact a text or email, called them, or changed
  the lead (stage move, close, follow-up: any audited HUMAN_UI action on the lead); or the lead is no longer OPEN. Each lead is
  checked once (`hon.staff_alert_lead_checks`), by a sweep in the worker claim, for leads 10 minutes to 2 hours old. No
  escalation text is sent between 9 pm and 8 am school time (recorded as QUIET; the email alert already covers it).
- **Limits.** 60 alert texts per school per hour (both kinds together). An alert is not sent once it is 30 minutes old; a code
  not once it is 10 minutes old. Three tries with backoff, a lost lease is UNKNOWN and never resent.
- **Sending.** From the school's ACTIVE texting number (0248) through the same Twilio adapter as school texts, as an internal
  text with no status callback. No ACTIVE number: SKIPPED `NO_SENDER`. A staff member who texts STOP to the school number is
  blocked by Twilio's built-in opt-out (the send then fails). HON does not record that STOP yet, so the switch stays on and
  later alert texts fail (FAILED) until the staff member turns the switch off in HON.
- **Switch.** Nothing is texted unless `HON_STAFF_ALERT_TEXT_APPROVED=true` **and** the SMS adapter is ready
  (`HON_SMS_SEND_APPROVED`). Off until David's OK. Rows still queue while it is off and go stale, so turning it on never sends
  a backlog. No family is ever texted; nothing is charged; no AI is called.

## Plan

1. Migration 0820: `staff_alert_phones` (guarded, versioned), `staff_alert_texts` queue (guarded like `staff_alert_emails`),
   `staff_alert_lead_checks`; own-person read/set/verify commands (idempotent, audited, internal outbox event); AFTER INSERT
   trigger on `crm_leads` (same WHEN as 0780) queuing on-shift texts; worker-only `claim_staff_alert_texts` (runs the
   escalation sweep under an advisory lock, builds the code/text) and `record_staff_alert_text_result`.
2. infra 010/011/013 blocks, verify-rls list, checksums + staging manifest.
3. API: `StaffAlertTextDispatcher` in the communication worker loop; `GET/POST .../staff-alerts/me/phone` and
   `POST /v1/staff-alerts/me/phone/verify`.
4. Web: "Text me" card on Settings › Staff alerts (number, code, switch).
5. Tests: DB proof `test-staff-alert-texts.mjs`, API dispatcher + controller tests, web UI test.
