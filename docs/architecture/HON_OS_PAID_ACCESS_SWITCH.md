# HON OS paid access switch (migration 0809, B2)

Owner decision 2026-12-16 ("Yes, build paid access"): a verified **live** plan payment turns the school's plan on, and a
lapse turns it off. Built on the schedule access path (0235 activation, 0279 founder, 0306 lifetime, 0324 renewals, 0709
lifetime switch) and the HQ live payment program (0783 plans, 0784 tuition). Ships **OFF**; turning it on is a separate
owner step in HQ > Revenue > Payments.

## The setting

- `hon.saas_live_payment_program.paid_access_status` (`OFF` | `ON`), default `OFF`. Changed only by
  `hon.set_saas_live_payment_program` (live human `HON_HQ_OWNER`, expected version, authorization reference, audited as
  `saas.payments.live_program`), with actions `TURN_ON_PAID_ACCESS` (type `PAYMENTS_TURN_PLANS_ON`) and
  `TURN_OFF_PAID_ACCESS` (type `STOP_PAID_ACCESS`). One setting changes per version (guard trigger).
- Turning it on is refused unless plans take real payments (`SAAS_PAID_ACCESS_NEEDS_LIVE`, 422), and the API refuses unless
  it runs the live Stripe plan keys (`SAAS_LIVE_PAYMENTS_NOT_CONFIGURED`, 503). Turning it off needs neither.
- The 0170 `hon.saas_access_program` row, its `CHECK (status = 'INACTIVE')` and its callers are untouched.
  `hon.saas_access_program_active()` is now "0170 row ACTIVE **or** this setting ON", so the schedule access path
  (activation, renewal extension, HQ retry, restore) follows the setting. The 0709 lifetime switch does not check the program,
  so a school already on a paid plan can still switch to lifetime while the setting is OFF (real live money, same as today).

## Behaviour while ON

| Case | Result |
| --- | --- |
| Verified LIVE payment, school awaiting its first payment | Plan on: entitlement `COMPLETE ACTIVE` until paid period end + 7 days; access state `PAYMENT_ACTIVE` (source `SCHEDULE_BINDING`). |
| Verified LIVE payment, existing school with no access state, entitlement `ACTIVE` (HQ set up, trial) | Same, and its first access state is recorded as `PAYMENT_ACTIVE`. |
| Same, entitlement `SUSPENDED` and the school registered itself (0241) | Same. |
| Same, `SUSPENDED` and never registered | Held for HQ review (`ACCESS_STATE_NOT_ELIGIBLE`). |
| A test-mode binding's payment | Held (`TEST_PAYMENT_NO_ACCESS`). Test money never turns a plan on under the setting. |
| Renewal | Extends access to the new period end + 7 days. |
| No renewal | Access ends by the clock at period end + 7 days (unchanged). |
| Open exception, billing review, founder spot or lifetime sale missing, wrong amount, period not started/elapsed | Held for review (unchanged checks). |

The 0230 lifecycle guard still refuses new access states while a schedule binding is open, with one exception: the
`PAYMENT_ACTIVE` state for the organization's own `ACTIVE` binding (and no other open binding), which is what the
existing-school activation writes.

The old hosted checkout (0172/0183, always test mode) activates only under the 0170 row, never under this setting.

## Turning it OFF (emergency stop)

Payments keep settling, but none turns a plan on or extends one; each is held for HQ review. Schools keep the window they
already paid for. Turning it on again lets HQ retry the held first activations (`access-retry`).

**Runbook: keep an OFF window shorter than the 7-day grace.** A renewal held while OFF does not move `paid_through`, so a
paying school's access ends at its last applied period end plus 7 days. After turning it back on, the next renewal lands as a
`PAID_PERIOD_GAP` review, and the HQ retry covers only first activations (an HQ re-apply for renewals is a follow-up).

## HQ screen

HQ > Revenue > Payments has a **Paid access** card: On/Off, schools on a paid plan (`paidAccessSchools`), paid plans waiting
for review (`accessReviewsOpen`), and the switch (blocked until plans take real payments on a live-key server).

## Not in this piece (follow-ups)

- Four HQ display reads still read the 0170 row directly and show the old program as inactive even when the setting is on:
  `read_saas_school_billing_account` (0182), `read_saas_trial_governance` (0187), `read_saas_access_readiness_from_hq` (0192),
  `read_saas_exception_policy` (0222). Display only; no decision depends on them.
- No web button yet for the HQ access retry (the API route exists).
- The past-due suspension worker (0324) has no caller; lapse works by the clock.
- 011 checks the replaced money-path bodies by substring, not by md5 body pin (follow-up).
- Schools with an open access exception must have it ended by HQ before a payment can turn their plan on.

## Proof

`packages/database/scripts/test-saas-paid-access-switch-integrity.mjs` (champions-club fixture, in-process Stripe-shaped stub,
no network): 6 scenario groups covering the switch, each activation case, test money, renewals, the emergency stop and the
old checkout route. 011 has a "Paid access switch exact verification (0809)" section.
