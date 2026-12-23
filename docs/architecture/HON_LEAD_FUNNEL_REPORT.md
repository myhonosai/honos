# Lead funnel report (0822)

Owner: David, 2026-12-23, "Ok build recommendations" (DojoChamp comparison, item 3: a funnel report from lead to intro to
trial to member, by source and by staff member).

## Spec

A school owner or manager with `reporting.view` opens **Reports > Lead funnel** (`/staff/reports/funnel`) and sees, for the
leads that came in during the last 30, 90 (default), 180 or 365 days:

| Step | Counts a lead when |
|---|---|
| Leads | it was created in the period |
| Intro booked | it has an appointment that was not cancelled, or it was won |
| Came to a trial | it has an appointment marked attended (COMPLETED), or it was won |
| Became members | it was won |

Each step counts leads that reached it or a later step, so the funnel never grows. Each step shows its share of the step
before it.

- **By source:** the lead's own source code, else its attribution's (0073), else `UNKNOWN` (the 0765 rule, without
  campaigns). Top 50 by leads; totals always cover every lead.
- **By staff member:** whoever booked the lead's first appointment that was not cancelled. A staff member (HUMAN_USER)
  shows by display name; any other booker (online booking, automations, HON) is one "Online or by HON" row. Leads never
  booked are not in this table. Top 50 by intros.
- Counts and staff display names only: no lead names, contact details or person ids.
- Read only. Nothing is written, sent, charged or scheduled. No AI.

Out of scope: per-campaign funnels (Campaign revenue covers campaigns), time-to-step, exports.

## Authority and boundary

`hon.read_lead_funnel_report(subject, input)`: STABLE SECURITY DEFINER, `search_path=pg_catalog,hon`, EXECUTE for
`hon_runtime` only. Authority is `hon.require_school_reports_actor` (0331): a direct human at the session school with live
`reporting.view`, an active school, organization and HON entitlement; HQ, family and automated callers are refused. Input is
`{}` or `{days: 30|90|180|365}`; anything else is `VALIDATION_FAILED`.

API: `GET /v1/organizations/:org/schools/:school/reports/lead-funnel?days=` (`LeadFunnelReportController`, same guards as the
other school reports; idempotency keys refused). The answer is checked by the closed contract `verifyLeadFunnelReport`
(exact keys, steps never grow, source rows add up to the totals, online row has no name) in hon-api and again in hon-web.

**Deploy note:** a new route and response shape; apply 0822 before hon-api, and deploy hon-web with or after hon-api.

## Plan

1. Migration 0822 + 010 grant + 011 exact verification (sha256 body pin, posture, grants).
2. DB proof `test-lead-funnel-report-integrity.mjs` (crm-lead-close fixture, signed HTTP): authority, exact totals/sources/staff
   over 30/90/180 days, school isolation, live revocation, posture, 011 section.
3. Contracts `lead-funnel-report.ts`; API controller + service + unit tests.
4. Web page, menu entry under Analytics, en/ko/es copy; UI, contract and transport tests.
