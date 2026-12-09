# HON book-a-demo form and live founder spots (0775)

Owner decision: David, 2026-12-09 ("Yes, build both"), marketing plan gap list item 5. Spec: `/mnt/project-files/website-demo-form/SPEC.md`.

## What people see
- **myhonos.com**: "Book a demo" in the hero and the final chapter opens `<app>/demo?lang=en|ko|es` (the build sets the page language).
- **Founder banner**: `site.js` reads `GET <app>/api/v1/public/hon/founder-spots` and shows "N of 50 founder spots left" under the
  Founder 50 line. Any failure (CSP, network, drift) leaves the fixed text; the counter element starts `hidden`.
- **app /demo** (hon-web, public, no sign-in, noindex): name, school, email (required), mobile (optional, US/Canada → +1),
  students band, current software, note (500). Two unticked boxes: email news (EMAIL MARKETING) and texts about the demo
  (SMS SERVICE, only with a mobile). Wording version `demo-2026-12`. en/ko/es.
- **HQ → Growth → Prospects → one prospect**: "Website demo requests" lists what they wrote (newest 20). Source label
  "Website demo request". The IP address and browser are kept as consent proof and never sent to the browser.

## Database (0775)
- `hq_prospects.source` gains `WEBSITE_DEMO`.
- `hon.hon_demo_requests`: append-only (`guard_hq_communication_evidence` immutable + no_truncate), forced RLS, no policies, no grants.
- `hon.submit_hon_demo_request(input, key, ip, ua)` → `accepted` | `invalid` | `rate-limited`. Exact keys; idempotency key
  replay returns the same answer, a reused key with other content is `invalid`. Limits under an advisory lock: 5 per IP per hour,
  100 per hour overall; the same email again within 24 hours is `accepted` and writes nothing.
  Matching: email, else phone. New → `WEBSITE_DEMO` prospect in the first visible stage (0715 default). Archived match → reopened.
  A phone held by another prospect stays only on the request row. Consents (0283, source `SIGN_UP_FORM`, disclosure version):
  EMAIL SERVICE opted in (they asked HON to reply), EMAIL MARKETING if ticked, SMS SERVICE if ticked.
- `hon.read_hon_founder_spots()` → `{capacity, remaining}` from the 0279 pool.
- `hon.read_hq_prospect_demo_requests(subject, prospect)` → HQ marketing actors only (`require_hq_marketing_actor`).
- Runtime EXECUTE on those three only; `hon_demo_text` is private. 011 verifies the posture. Both public functions are in
  `OPEN_BY_DESIGN` (B6A) because they take no subject and touch no school.

## API
- `POST /v1/public/hon/demo-requests` (Idempotency-Key 16–100 `[A-Za-z0-9_-]`): 202 / 400 / 429 (Retry-After 3600) / 503,
  body `{result}` only, `Cache-Control: no-store`.
- `GET /v1/public/hon/founder-spots`: `Access-Control-Allow-Origin` = `HON_WEBSITE_ORIGIN` (optional; default
  `https://myhonos.com`), no credentials, `Cache-Control: public, max-age=60`; 503 on failure or drift.
- `GET /v1/hq/prospects/:id/demo-requests`: HQ session, same guard as the prospect read.

## Going live
Apply 0775, then hon-api, then hon-web (David's OK). The website needs a redeploy (David's OK) and, for the counter, its
Content-Security-Policy `connect-src` must add the app origin (`apps/website/HOSTING.md`). Until then the counter stays hidden.

## Not in v1
No email/inbox alert to HQ on a new request, no calendar booking, no disposable-email check. Nothing is sent to the person.
