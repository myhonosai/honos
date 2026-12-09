# Cancel or pause HON OS (0777)

Owner decision (David, 2026-12-09): a school that tries to cancel can **pause instead for up to 3 months at $29 a month**.
Students, leads, classes and settings stay; the founder price is kept; AI, texting and emails stop until the school resumes.
Spec: `/mnt/project-files/cancel-flow/SPEC.md` (project files).

## v1 is a request to HQ, not an automatic change
Live payments are off, and pausing or ending access changes production entitlements. So the page only records the owner's
choice and opens a **BILLING** support case in the HQ support inbox. Nothing is charged, refunded, paused or cancelled by it.
HQ acts by hand and replies on the case; the school sees replies in Help.

## Where
- Staff > Account & usage has a link "Cancel or pause HON OS" to `/staff/account-status/cancel`.
- Three steps (en/ko/es): **Why** (one reason, optional note up to 500), **Before you go** (Pause 1-3 months at $29 / Talk to
  HON first / Cancel anyway), **Check and send**.
- If the organization already has an open request, the page shows it instead of the form ("write back on it in Help").

## Database (`packages/database/migrations/0777_school_hon_cancel_requests.sql`)
- `hon.school_hon_cancel_requests`: one row per request, tied 1:1 to the `school_support_requests` row it opened. Kind
  PAUSE|CANCEL|TALK, reason, pause months (1-3) and the $29 price only for PAUSE. Forced RLS, no table grants, immutable.
- `hon.read_school_hon_cancel(subject)`: any support.request holder of the organization (no entitlement needed, like 0335,
  so a school whose access lapsed can still ask). Returns `canRequest` (school system OWNER), the open request and the last 10.
- `hon.request_school_hon_cancel(subject, input, key, request, correlation)`: school system OWNER only (`SUPPORT_FORBIDDEN`
  otherwise). One open request per organization (`HON_CANCEL_ALREADY_OPEN`, 409), guarded by an advisory lock. Idempotent on
  the key through the 0335 support command (`hon-cancel:<key>`); a replay returns the same row. Audit `hon.cancel.requested`
  without the note. The request's status is the HQ case status.

## API
`GET`/`POST /api/v1/organizations/:org/schools/:school/support-requests/hon-cancel` (human UI; POST needs
`X-HON-Human-Command: hon.cancel.request` and an Idempotency-Key). Contracts: `packages/contracts/src/hon-cancel.ts` (closed).

## Later (v2, needs live payments and David's OK)
A real PAUSED entitlement state (sends refused, sign-in and read-only data kept), a $29 monthly invoice, automatic resume,
and withdraw from the page.

## Tests
`packages/database/scripts/test-school-hon-cancel.mjs` (champions-club), `apps/api/test/hon-cancel.test.cjs`,
`apps/web/test/hon-cancel-ui.test.tsx`.
