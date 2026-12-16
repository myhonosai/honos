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
