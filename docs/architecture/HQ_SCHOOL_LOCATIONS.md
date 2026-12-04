# HQ school locations (0739)

Owner request (David, 2026-12-04): a demo account with one login, every location, and side-by-side reports, to show
multi-location owners the R2 reports (0332, PR #328).

## Why a new command
Every way a school was made (0185/0208 HQ provisioning, 0183 onboarding, 0241 public sign-up) creates a new organization, so
no organization could hold a second school and 0332 could never list more than one location.

## Add a location
- `POST /v1/hq/organizations/:organizationId/schools` with exactly `{ schoolName, schoolSlug, timezone }`.
- Same gate as creating a school: same-origin direct-human request with `X-HON-Human-Command: hq-school-location-add`, a UUID
  `Idempotency-Key`, and `X-HON-Expected-Principal` (the HQ principal the screen verified). The API also requires
  `hq.onboarding.manage` scope; the database (`hon.add_school_location_from_hq_human`) re-decides the 0208 provisioning
  authority before any write and after the last one, and refuses a different actor (`HQ_EXPECTED_PRINCIPAL_MISMATCH`).
- The organization must be ACTIVE with the OWNER system role and 1 to 19 ACTIVE schools (20 is the 0332 side-by-side limit).
  A slug the organization already uses is refused (`HQ_LOCATION_SLUG_TAKEN`).
- Writes: the school (ACTIVE), the HQ actor's OWNER seat (as at provisioning), one `hq.school.location.add` audit row and one
  `school.location_added` outbox row. Entitlement, plan, credits and payments are per organization and are not touched.
- School owners get the new location through the existing owner invitation (0191/0223), which already accepts a person who owns
  another school of the same organization. Their reports then list both locations side by side.
- UI: the HQ school page (HQ owner only) has a Locations card that lists the organization's locations and adds one; after
  adding it links to the new location and to Owner invitations.

## Demo data per location
`hon.school_demo_data_write` keeps the 0729 set at the organization's first ACTIVE school (by created_at, id). Each later
location loads fewer families, adult students and leads: 20/8/15, then 16/6/12, 12/4/9, then never below 10/4/6. Everything
else in 0729 is unchanged, so single-school demo data is identical to before.

Proof: `packages/database/scripts/test-hq-school-locations-integrity.mjs` (champions-club fixture).
