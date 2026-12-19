# Bill and credit each extra location (migration 0811) — spec

Owner decisions (David, 2026-12-19, thread "Show extra location pricing and calculator"):
- Each extra location: **$197/mo, $1,659/yr** ("for now"; more tiers later once founder spots finish).
- Founder discount applies to **every** location: extra location **$157.60/mo, $1,182/yr** for founder plans.
- Each location gets its **own 12,000 creative credits a month**.

## What the code does today (main 688fb07)
- One HON OS subscription per organization. The schedule path (0230 → 0783) locks one price
  (`requirements.lockedPriceMinor`, from the accepted offer) at binding; Stripe Checkout charges that one amount
  (one line item); every paid-period event must equal it (`AMOUNT_MISMATCH` otherwise).
- No extra-location price exists anywhere. A group with 3 locations would pay for one.
- Creative credits: `saas_creative_open_window` (0683) grants each active school its own `INCLUDED_MONTHLY` lot
  (12,000, `saas_creative_program.monthly_included_credits`) per window, **but only for organizations with a
  `saas_subscriptions` row** (the old v1 checkout). The schedule path — the one live Stripe plans use — never creates
  that row, so **schools paying through the schedule path got no included creative credits at all**. 0811 fixes this.
  0156 `saas_credit_allowances` is the separate AI premium-credit allowance (per subscription), not Creative Studio.
- Trial creative grant (0683) is for the signing-up school only.

## Scope of 0811 (piece 1)
1. `hon.saas_extra_location_prices` (HQ-owned, forced RLS, immutable rows, versioned by `effective_from`): seeded
   REGULAR_MONTHLY 19,700 · REGULAR_ANNUAL 165,900 · FOUNDER_MONTHLY 15,760 · FOUNDER_ANNUAL 118,200 (cents).
2. `hon.saas_schedule_requirements(g)` v3: counts the organization's ACTIVE schools at binding time.
   - 1 location: requirements **unchanged** (same keys, same digest shape) — single-school schools see no difference.
   - N > 1 and recurring: adds `locations` {count, extraCount, basePriceMinor, extraLocationPriceMinor} and sets
     `lockedPriceMinor = base + extraCount × extra`. Because every existing check (Stripe amount, paid-period
     `AMOUNT_MISMATCH`, welcome credit, founder allocation) already compares against `lockedPriceMinor`, the whole
     charge is enforced without touching those functions.
   - N > 1 and lifetime (ONE_TIME): refused `SAAS_LOCATION_PRICE_UNAVAILABLE` (no owner price for lifetime extras yet).
   - No price row for the offer kind: refused `SAAS_LOCATION_PRICE_UNAVAILABLE` (never charges one location for many).
3. Informed consent: when N > 1 the binding start must carry `expectedLockedPriceMinor` equal to the computed total,
   else `SAAS_LOCATION_PRICE_CONFIRMATION_REQUIRED` (422). A location added between the school's read and start gives a
   mismatch, never a silent higher charge.
4. New read `hon.read_saas_school_location_pricing(subject, school)` (purchaser or billing viewer of that school):
   active location count, extra count, and the extra price for each offer kind. API
   `GET /v1/schools/:school/hon-os-subscription-schedule-bindings/location-pricing`. Contract validator (closed).
5. Stripe Checkout (test + live adapter): with `locations`, two line items — "HON OS (monthly)" × 1 at the base price
   and "Extra location" × extraCount at the unit price. Total still equals `lockedPriceMinor` (checked before send).
6. School Subscribe page: shows "N locations: base + extras × price = total / month" before the agree box and sends
   `expectedLockedPriceMinor`.
7. Creative credits for schedule-path plans: `saas_creative_lots.binding_id` (a lot cites exactly one subscription or
   one binding); `hon.saas_creative_schedule_window` gives a monthly window (yearly plans too) while the binding is
   ACTIVE with a verified paid period covering now and access is PAYMENT_ACTIVE; `saas_creative_eligibility` and
   `saas_creative_open_window` use it, so every active location of a paid group gets its own 12,000 a month (one grant
   per location and window). Website/design/email AI price reads treat an unopened schedule window as pending.
8. Proof `test-saas-location-billing-integrity.mjs` (champions-club fixture, 9 groups) + adapter unit tests + web
   tests. The older schedule-billing proof's second school is now ARCHIVED so its single-location path is unchanged.

## Not in this piece (piece 2, listed for David)
- Adding or closing a location **after** subscribing: the locked charge stays at the count from checkout until a
  "change locations" flow updates the Stripe subscription (quantity + proration) and records a new locked amount.
  Until then HQ should not add locations to a paying group without a manual Stripe change.
- Lifetime extra-location price (owner decision).
- HQ screen to change extra-location prices (rows change only by migration for now).
- Known gap until piece 2: a location added after subscribing gets its creative credits but is not billed.

## Safety
- Live charging stays as it is (OFF switches untouched); no Stripe call in tests; no deploy.
- Founder billing area: merges only with David's explicit OK, in queue order after 0810.
- Deploy window: new optional `locations` key in binding requirements and the new read need migration + hon-api +
  hon-web together (closed contract validators).
