# HON Staff app: SOPs

Owner ask (2026-12-05, via the Organization CRM thread): staff can read the school's SOPs in the HON Staff app.

## What the app does

- A **SOPs** tab (fifth tab, after Texts) lists the location's active SOPs, grouped by category (A to Z), titles A to Z.
- A panel at the top says how many SOPs the person still has to read: an SOP is **To read** when it is active and the
  person has not acknowledged its current version (new, or updated since they signed it).
- Opening one shows the category, title, version, last update and the full text, and **I have read this** for the version
  on screen. After signing it says "You read this on <date>".
- Archived SOPs are left out of the app. Writing, editing, archiving and restoring SOPs, the staff read counts and the
  group's SOP views stay on the web.

## API (0751, PR #779) and the staff allow-list

| Route | Method | Command | Notes |
| --- | --- | --- | --- |
| `/v1/organizations/:o/schools/:s/sops` | GET | (read guard `school.sop.read`) | Verified with `verifySchoolSopList`. |
| `/v1/organizations/:o/schools/:s/sops/:sopId` | GET | (read guard) | `verifySchoolSopRead`; the app also checks the answer is the SOP it asked for. |
| `/v1/organizations/:o/schools/:s/sops/:sopId/acknowledge` | POST | `school.sop.acknowledge` | Body `{ version }`, no Idempotency-Key (the server refuses one); `verifySchoolSopAcknowledgement` checks SOP id and version. |

These three are added to `STAFF_MOBILE_ROUTES` with exact methods. `POST .../sops` (write) and every other SOP path stay
refused for a staff bearer session (`MOBILE_SESSION_SCOPE`). The SOP guards extend the curriculum human-UI guard: a native
GET with no Origin and no Sec-Fetch-Site passes; the acknowledge POST needs the exact command header and JSON.

The database re-proves `school.view` on each read and, on acknowledge, that the person is one of the location's eligible
staff (a live grant there, no family access).

## Outcomes the app shows

| Server | App |
| --- | --- |
| 409 `SOP_NOT_CURRENT` | "This SOP was just updated. Please read the new version." and the SOP is read again, so the new version can be signed. |
| 403 | "Only staff at this school can sign SOPs." |
| 400/404/422 | "This SOP could not be signed. Go back and open it again." |
| other / unreadable receipt | "We could not confirm that was saved. Try again." (acknowledging twice is the same acknowledgement) |
| 401 | The session ends, as on every other tab. |

The routes are live only after a deploy that applies migration 0751.
