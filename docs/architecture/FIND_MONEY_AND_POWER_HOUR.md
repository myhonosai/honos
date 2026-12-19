# Find money and Power hour (migration 0810)

Status: spec, 2026-12-19. Asked for by David ("Yes on 2", 2026-12-19) after the coordinator's competitor review: a "Find money"
list of money the school can still collect or keep, and a daily call list ("Power hour") for staff, on the school dashboard
and in the HON daily briefing email. Builds only on reads HON already has; nothing new is stored.

## What staff see

**School Home, under "Money at a glance": a "Find money" card.** Four lines, each with a count (and an amount where money is
known) and a "Show" toggle listing the people:

| Section | Who is on it | Amount shown |
| --- | --- | --- |
| Past due | billing accounts with an ISSUED invoice past its due time and an unpaid balance (0240 rule) | unpaid past-due balance per currency |
| Renewals | memberships whose term ends in the next 30 days and has not renewed (0686 `school_renewals_due` OPEN), plus terms that ended in the last 30 days without renewing (LAPSED) | the plan price when the 0175 plan selection has one |
| Trials not joined | OPEN leads whose last TRIAL appointment in the last 30 days was COMPLETED or NO_SHOW, where nobody joined: the lead's person, their family members and children enrolled from the lead hold no non-draft membership | none |
| Students at risk | Maya's 0259 HIGH and MEDIUM students | none |

**Power hour: today's call list**, below it. Up to 20 people, one row per person, ranked:

1. Past due (largest balance first)
2. Trials not joined (completed trial first, then no-shows; most recent first)
3. Renewals lapsed in the last 30 days (most recent first)
4. Renewals due in the next 14 days (soonest first)
5. Students at risk HIGH (highest score first)
6. Renewals due in 15 to 30 days
7. Students at risk MEDIUM

A person on more than one list appears once, at their best rank, with every reason shown ("Past due $240 · Renewal May 3").
Each row has a suggested opener (fixed text per first reason), the phone number when the reader can see contacts (`people.read`), a Call link
(`tel:`), and "Open contact" (the existing contact card, `/staff/people?person=<id>`). Staff can tick "Called" on a row; the
tick is kept in the browser for that school and day only (nothing is written to the server in this version).

**Daily briefing email (0756).** Four more figures after the existing eight (12 is the email's limit): "Past due"
(amount, e.g. "$1,240.00 (6 families)"), "Renewals in 30 days", "Trials to follow up", "Students at risk". Counts and totals
only, as today: no names in email.

## Who sees what

One read, `hon.read_school_find_money(subject, input)`, for a direct human staff member (browser session, no Action Engine
request, no delegation, not HQ, no family role) at the session school, with the school and organization ACTIVE and a live HON
entitlement (ESSENTIAL, CORE or COMPLETE, the 0331 reports rule). Each section has its own permission, proved separately:

| Section | Needs |
| --- | --- |
| Past due | the 0240 tuition reader rule (`hon.require_tuition_reader`) |
| Renewals | `billing.membership.read` |
| Trials not joined | `crm.lead.read` |
| Students at risk | Maya's own read (`retention.review.read` + COMPLETE entitlement), called as-is |
| Phone numbers in the call list | `people.read` (the 0521 contacts rule) |

A section the reader may not see comes back `{"available": false}` with no rows or counts, and the call list leaves those
people out; the reader can tell "hidden" from "none". A reader who can see none of the four sections gets 42501
`FIND_MONEY_FORBIDDEN`. Authority is proved again after the read (same answer for every section) or nothing is returned.

The briefing figures are built at queue time only after the recipient's own Command Center read succeeded (0756 rule,
`reporting.view`), exactly like the existing Revenue figure. The new figures are school totals (no names).

## Contract (`FIND_MONEY_V1`)

```
{ schemaVersion: 'FIND_MONEY_V1', asOf, localToday,
  pastDue:   { available: true, count, totals: [{currency, balanceMinor, count}], items: [PastDue] } | { available: false },
  renewals:  { available: true, dueCount, lapsedCount, items: [Renewal] } | { available: false },
  trials:    { available: true, count, items: [Trial] } | { available: false },
  atRisk:    { available: true, highCount, mediumCount, items: [AtRisk] } | { available: false },
  callList:  [Call] (0..20), phonesShown: boolean }
PastDue  = { personId, name, balanceMinor, currency, invoiceCount, oldestDueOn, daysLate }
Renewal  = { personId, name, membershipId, endsOn, daysLeft (negative when lapsed), status: 'DUE'|'LAPSED', priceMinor|null, currency|null }
Trial    = { personId, leadId, name, trialOn, outcome: 'COMPLETED'|'NO_SHOW' }
AtRisk   = { personId, name, membershipId, level: 'HIGH'|'MEDIUM', score, suggestedNextStep }
Call     = { personId, name, phone|null, reasons: [Reason] (1..4), opener }
Reason   = { kind: 'PAST_DUE'|'TRIAL'|'RENEWAL_LAPSED'|'RENEWAL_DUE'|'AT_RISK', ...the section row's key numbers }
opener   = 'COLLECT_BALANCE'|'BOOK_ENROLLMENT_TALK'|'REBOOK_TRIAL'|'WIN_BACK'|'RENEWAL_TALK'|'CHECK_IN'
```

Section lists hold at most 25 rows each (the counts are complete). Input is `{}`; any key is refused. Dates are school-local
`YYYY-MM-DD`. The API is `GET organizations/:org/schools/:school/find-money` (browser only, no idempotency key, no query
keys), validated by a closed contract validator in `packages/contracts` in both API and web.

## Not in this version

- No AI. The opener is fixed text; Maya's existing check-in drafts (0649) stay where they are.
- Nothing is sent, charged or scheduled. "Called" ticks stay in the browser.
- No HQ or Organization CRM roll-up (a later piece could sum locations).
- Unpaid checkout links and upgrades are not counted.

## Deploy

0810 adds one read and redefines `hon.school_briefing_daily_figures` (same signature). Apply 0810 before hon-api; hon-api before
hon-web. The new endpoint and card are additive: an old web never calls it; the new web shows "Could not be loaded" until the
API is live. No flags.
