# HQ trial emails (0744)

Five automatic HQ emails to each trial school's owners during the 14-day HON OS trial, each with that school's own progress.
Spec: marketing plan gap list item 2 (trial emails).

| Step | When (from `hon_os_trial_enrollments.starts_at`) | Sent only if |
| --- | --- | --- |
| DAY0 Welcome | at start | school active, trial not ended |
| DAY2 Bring in your students | +2 days | same |
| DAY5 First check-in | +5 days | same |
| DAY10 What HON did for you | +10 days | same, and no plan chosen yet |
| DAY13 Choose a plan | +13 days | same, and no plan chosen yet |

## How it works

- **Switch.** `hon.hq_trial_email_settings` (one row) is **off by default**. Only the HQ owner turns it on or off
  (`set_hq_trial_emails`, version-checked and idempotent). HQ people holding ONBOARDING can read it.
- **Worker.** The HQ message dispatcher calls `hon.queue_due_hq_trial_emails(50)` (communication worker role only) before
  each claim. While the switch is off it writes nothing. For each due step it records exactly one row in
  `hon.hq_trial_emails` (unique per enrollment, school and step; immutable): QUEUED with one `hq_messages` row
  (purpose ONBOARDING, EMAIL, `trial_email_step` set) and one delivery per owner who can get email, or SKIPPED with a reason:
  LATE (more than 36 hours past due, so turning the switch on never sends a backlog), INACTIVE, PAID (DAY10/DAY13 only),
  ENDED, NO_RECIPIENT.
- **Content.** `hq_trial_email_render` writes EN/KO/ES text with counts only (programs, classes, plans, students, leads,
  trial classes, new leads, check-ins, messages sent, questions). No student, family or lead names. Language: the founding
  owner's preference, then the school default, then English. Delivery uses the existing HQ claim, so unsubscribe and
  suppression apply.
- **Footer (owner, 2026-12-07).** The SendGrid sender ends every HQ ONBOARDING email (trial emails included) with
  "You get this because your school is trying or using HON OS." and "HON OS, <address>", where the address is
  HON_MAILING_ADDRESS when valid, otherwise 546 W. Las Tunas Dr. San Gabriel CA 91776. SendGrid adds its unsubscribe
  link. The previews screen shows the footer. DAY13 already states the 30-day full refund on the first plan payment.
- **Screen.** HQ > Texts and email > Trial emails (`/hq/communications/trial-emails`): the switch with a confirm step,
  all 15 previews with sample numbers, and the last 100 steps with plain skip reasons. HQ inbox shows "Trial email" on
  these messages.

## Turning it on

After deploy (0744 applied before hon-api), the HQ owner reads the previews and presses **Turn on trial emails**. Nothing
else needs to change: the dispatcher already runs. Turning it off stops new steps at once; deliveries already handed over
still go out.

## Proof

`packages/database/scripts/test-hq-trial-emails.mjs` (communication-delivery fixture), `apps/api/test/hq-trial-emails.test.cjs`,
`apps/web/test/hq-trial-emails-ui.test.tsx`.
