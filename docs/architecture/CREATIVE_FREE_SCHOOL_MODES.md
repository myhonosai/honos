# Creative Studio on free-access schools (migration 0726)

Owner decision, David, 2026-12-03 04:42Z: "Ideal Martial arts have no limit since it is mine. But any other school i give
for free, i still want to be able to assign creative credit without payment to limit the usage".

## What changes

Before 0726, a school on an HQ access exception could never make images, videos or avatars (`AI_EXCEPTION_NO_AI` for
`CREATIVE_MEDIA`, AI-D1, kept by 0353). Now the HQ owner chooses one mode per exception school on the HQ access page:

| Mode | Meaning |
|---|---|
| `OFF` (default) | Refused, exactly as before. |
| `HQ_CREDITS` | The school spends only creative credits HQ grants it with no payment (the existing 0202 HQ grant, kind PROMOTIONAL or ADJUSTMENT, reason required). Spending stops at zero; HQ can grant more. |
| `HON_OWN` | HON's own school: no credit limit. One `HON_OWN` lot of 1,000,000,000 credits (never sold, never expiring) opens the first time and is spendable only while the mode is `HON_OWN`. |

A mode applies only while the school's access exception is live (granted, started, unexpired, still owning the entitlement).
Ending or revoking the exception stops Creative Studio at once; a renewed exception for the same school resumes the chosen
mode. Credits already granted stay in the wallet.

## Still applies, unchanged

- The creative program must be ACTIVE with published rates (HQ Creative credits page).
- HQ organization/platform pauses.
- The 0288 school pause, where it is enforced today: at 0354 job submit (Higgsfield jobs) and in the 0690 website/design
  AI path, which pass the school explicitly. The three-argument decision used by the other creative entry points has no
  school, so a paused school is not stopped there (unchanged by 0726).
- A second school in the same organization without its own live exception and mode stays refused: the three-argument
  decision passes for the organization, but eligibility is per school (proof F7).
- The 0354 per-provider daily dollar limits and per-school daily counts.
- Every request is still priced and recorded in credits at the published rates (HON_OWN included), so usage stays visible.
- Paid, trial and registered schools: decisions and eligibility read exactly as before.

## Database

- `hon.saas_creative_free_schools` (one row per school, versioned) and `hon.saas_creative_free_school_commands`
  (append-only audit + idempotency). Forced RLS, no policies, no runtime grants.
- `hon.saas_creative_free_mode(school)`: the live mode or NULL.
- Replaced: `ai_org_spend_allowed_for_school` (CREATIVE_MEDIA passes for a live mode; a NULL school, as the three-argument
  0195 decision passes from the creative entry points, passes when any school of the organization has a live mode, and the
  per-school eligibility that follows admits only that school), `saas_creative_eligibility` (exception window, index 0, no
  subscription), `saas_creative_lot_available` (HON_OWN gated by mode), `saas_creative_lot_rank` (HON_OWN last),
  `saas_creative_balance_json` (HON_OWN listed last only when present).
- Entry points for `hon_runtime`: `command_saas_creative_free_school(subject, {schoolId, mode, reason, expectedVersion}, key)`
  (HQ owner only) and `read_saas_creative_free_schools_from_hq(subject)` (HQ owner and billing operators).

## API and web

- `GET /v1/hq/creative/free-schools`, `POST /v1/hq/creative/free-schools` (human command `creative-free-school`).
- HQ access page: "Creative Studio on free-access schools" section; "Give credits" links to the HQ Creative credits page.
- School Creative Studio shows "No limit" while an HON_OWN lot is spendable.

## Note

AI website edits (0690) and design drafts (0706) also price in creative credits, so on an `HQ_CREDITS` school they spend
the granted credits too (they still need agent AI allowed there, 0353).
