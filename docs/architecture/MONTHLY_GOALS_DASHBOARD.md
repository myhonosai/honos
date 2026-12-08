# Monthly goals on the school dashboard (migration 0767)

Owner (David, 2026-12-08, with a screenshot of the Manus CRM "Monthly Revenue Goal" card): "I didn't see this on school
dashboard. It should have this with appointment, renewal, upgrade goals as option to make. Organization should be able to
make this and sent to locations."

Builds on the G1 goal planner (0686, [MONTHLY_GOAL_PLANNER.md](MONTHLY_GOAL_PLANNER.md)): same school-time-zone months, the
same collected-money definition and the same renewals-due helper. Read-only over money: nothing is charged, sent or scheduled.

## Spec

### What the school sees (Home dashboard card "Monthly goals")

- **Revenue goal** (like Manus): goal input + Save, *Collected this month* "of $goal", *Still needed* with "$x per remaining
  week", *Current pace* (On pace / Behind / Goal met) "$x ahead of / behind today's target", progress bar.
  Note: "Earlier weeks' results are rolled into the remaining weekly targets. Your monthly goal stays the same."
- **Optional goals** the school chooses to add: **Appointments**, **Renewals**, **Upgrades**. Each shows done / goal, still
  needed and per remaining week, pace and a progress bar. "Add a goal" offers only the ones not set; each can be removed.
- A suggested revenue goal (average collected over the last 3 complete months, the 0686 rule) when none is set.
- A goal the organization sent shows "Set by <organization>". Locked: the location cannot change or remove it. Starting
  point: the location can change it (the organization's number stays visible as "Organization goal").
- Readers: `reporting.view` (the 0331 rule). Setting goals: `planning.revenue.manage` (owners by default). Others see the
  card read-only; staff without `reporting.view` do not see it.

### Definitions (school time zone, month to now)

| Goal | Counts |
|---|---|
| Revenue | Money collected: recorded payments + succeeded online payments - refunds (0331/0686), in the goal's currency |
| Appointments | Appointments booked (created) this month and not cancelled (0686 "appointments booked") |
| Renewals | Memberships renewed this month (0686 helper outcome RENEWED with the renewal time in the month: an extension or a new membership of the same student and program) |
| Upgrades | Memberships started this month whose monthly value is higher than the same student's earlier membership at the school that was still running or ended within 60 days (monthly value: weekly x 52/12, monthly, annual / 12, paid in full / term months; same currency) |

Pace: today's target = goal x (today's day of month / days in month), the Manus rule. Still needed = goal - done (not
below 0). Weeks left = ceil(days left including today / 7). Per remaining week = still needed / weeks left, so earlier
weeks roll into the remaining weeks. Status: MET when done >= goal; ON_PACE when done >= today's target; else BEHIND;
a past month is MET or MISSED; a future month NOT_STARTED.

### Organization CRM (group owner)

A new library kind **Monthly goals** on the 0746 engine: a name, a month, and any of revenue (with currency),
appointments, renewals, upgrades. Sent to every or chosen location, Locked or Starting point, optionally to new
locations. Update re-sends to the locations that have it (month cannot change); Stop leaves each location its goals,
which become the location's own. A location whose goal for that month and type came from another active group item is
skipped (`GOALS_BELONG_TO_ANOTHER_ITEM`). Starting point keeps a location's existing or changed number and shows the
newer organization number as waiting (`NEWER_VERSION_WAITING`).

## Plan

1. **0767 database**: `hon.school_monthly_goals` (one row per school, month, goal type; private, forced RLS),
   `hon.school_monthly_goal_requests` (idempotency receipts, immutable). Runtime entry points:
   `hon.read_school_monthly_goals(subject, input)` and `hon.save_school_monthly_goal(subject, input, key, request,
   correlation)`. Organization CRM: kind `MONTHLY_GOALS`, delivery column `monthly_goal_school_id`,
   `hon.organization_crm_monthly_goals_content`, `hon.organization_crm_deliver_monthly_goals`, and the dispatcher /
   content / item JSON functions re-created with the new branch. Audit on every write. 010/011 sections, verify-rls,
   activation allowlist, checksums. Proof `test-monthly-goals-integrity.mjs`.
2. **Contracts + API**: `packages/contracts/src/school-monthly-goals.ts`; `GET/POST
   /v1/organizations/:org/schools/:school/planning/monthly-goals`; Organization CRM command and item validators accept
   `MONTHLY_GOALS`.
3. **Web**: `components/monthly-goals/` card on School Home (after the KPI tiles); Organization CRM "Monthly goals"
   section to create, update, send and stop goal items. Unit tests for the math, card states and Organization form.

No new permission, no AI call, no message, no payment change.
