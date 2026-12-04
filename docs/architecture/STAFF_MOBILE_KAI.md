# HON Staff app — Kai lesson drafts (spec)

Status: built 2026-12-04. Owner ask: David, 2026-12-04 ("Why isn't other agents available? Also specially kai should
be available"). Builds on S2 (`STAFF_MOBILE_HON.md`): Kai already had its switch (`ai.agent.kai.use`, 0635) but the app
listed Kai as "on the web for now". **Security-material: widens the staff app route allow-list; goes on the pre-launch
risk list with S0-S4.** No migration, no new server behaviour: the app reuses the web Kai routes unchanged.

## What the person sees
- HON tab, "Your AI team": chips HON, then Kai (when Kai is on for them), then the analysis agents.
- Tapping Kai shows Kai's lesson-draft panel instead of the question box: pick one of the school's published curricula,
  optionally say what Kai should focus on (1,200 characters, no student names), tap "Write the draft".
- The draft card shows its status in plain words, the draft title and text, Refresh and (when the server allows) Try
  again. While the draft waits for approval it says a different staff member must approve it in Approvals on the web,
  and offers "Save to Teaching studio (after approval)".
- Marcus, Chad and Maya stay web-only for now (they draft for a named campaign, lead or student).

## Routes added to `STAFF_MOBILE_ROUTES` (exact methods, anchored)
| Method | Path | Why |
|---|---|---|
| GET | `/v1/staff/teaching-assistant/curricula` | the published curricula to choose from |
| POST | `/v1/staff/teaching-assistant` | ask Kai for a draft (Idempotency-Key UUID) |
| GET | `/v1/staff/teaching-assistant/:uuid` | refresh one draft |
| POST | `/v1/staff/teaching-assistant/:uuid/retry`, `/save-approved` | try again; save an approved draft (body `{}`) |

Not added: `GET .../mine` (list of past drafts stays web), teaching studio, curriculum editing, approvals and
action requests. A family session still gets 403 for all of them.

## Security boundary (unchanged server rules)
- The server resolves the school from the person (`resolveTeachingAssistantScope`); nothing from the app picks it.
- `TeachingAssistantHumanUiGuard` native rule: no Origin, no Sec-Fetch-Site, exact `X-HON-Human-Command:
  teaching-assistant`, JSON body.
- The planner checks agent `kai`, so the request needs both `ai.agent.kai.use` and `teaching.assistant.use`, plus the
  Complete entitlement and S4 spend guards.
- Approval is a different staff member on the web; the author can never approve their own draft. Kai never records
  progress, ranks or test results.
- The app checks every answer closed (exact fields, same school, curriculum and draft id) and shows nothing otherwise.
  A request whose outcome is unknown keeps its key, so tapping again cannot make two drafts.

## Evidence
- `apps/api/test/staff-mobile-kai.test.cjs`: allowed routes, refused look-alikes (`mine`, studio, approvals), family
  refused, guard native/web rules.
- `apps/staff-mobile/test/kai.test.tsx`: response checks, client headers and keys, the panel's flows.
