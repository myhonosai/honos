# Owner adds a location after subscribing (migration 0812, stacked on 0811 / PR #888) — spec

Owner decisions (David, 2026-12-19 17:52Z card; 17:52Z message: "add button on school and organization crm to add location"): the **owner** adds a location in Organization CRM, sees the new
total, confirms; Stripe adds the extra-location charge **prorated for the rest of the current period**. Closing a
location works in reverse as a **credit on the next bill**.

## Today
- Only HQ adds a location (`hon.add_school_location_from_hq_human`, 0737/0745). Org CRM new-location triggers
  (0747/0748) copy group content to the new school.
- 0811 locks `requirements.lockedPriceMinor` at binding; every paid period must equal it (`AMOUNT_MISMATCH`).
  The locked amount never changes, so a later location is never billed.

## Design
1. `hon.saas_schedule_location_changes` (immutable evidence, forced RLS): binding, kind ADD|CLOSE, school (new or
   closed), from_count, to_count, unit price (0811 price at the binding's offer kind), new recurring total,
   status PENDING_PROVIDER -> APPLIED | FAILED, provider reference (Stripe subscription item / invoice), keys.
2. Effective locked amount = binding lockedPriceMinor + sum of APPLIED changes x unit. Paid-period and renewal
   amount checks (0783 path) compare against the effective amount for the period start, not the original lock.
   Proration invoices (Stripe `billing_reason = subscription_update`) are recorded as a location-change payment,
   never as a paid period, and never move paid-through.
3. Owner command `request_saas_location_change(subject, org, input)`: group owner (0745) or holder of
   billing.hon.purchase at every location; binding ACTIVE, recurring (lifetime refused); input carries the new
   school name/slug/timezone (ADD) or school id (CLOSE) and `expectedRecurringTotalMinor` (must equal the new total,
   else SAAS_LOCATION_PRICE_CONFIRMATION_REQUIRED). One pending change per binding.
4. API: after the PENDING row, Stripe (test or live per binding mode, idempotency key = change id):
   Bindings hold a Stripe subscription SCHEDULE (created from the subscription), so the change is a schedule update of
   the current phase's items (base x1, "Extra locations" x N; read the phase's existing price ids back first),
   restating the phase start/end. ADD: `proration_behavior=always_invoice` (Stripe invoices the prorated part now; the
   invoice id is recorded on the change). CLOSE: `proration_behavior=none` (the charge drops from the next bill, no
   part-month refund: keeps every renewal amount exactly checkable; tell David).
   Proration invoices (`billing_reason=subscription_update`, matched to a recorded change) are acknowledged by the
   webhook and never reach ingest as a period. A failed proration payment is shown to the owner and HQ; it never
   suspends the plan (only renewals do, 0324).
   Then `complete_saas_location_change` records the outcome. ADD creates the school ACTIVE only on APPLIED
   (reusing the 0737/0745 creation path so Org CRM triggers and group-owner grants run). CLOSE archives the school
   only on APPLIED. FAILED / unknown: nothing created, owner sees "nothing was charged" or "checking".
5. "Add a location" button in BOTH School CRM (Settings > Locations, for the school's owner, so a one-location school
   can open its second location and become a group) and Organization CRM > Locations (group owner). Same form, same
   command. A one-location plan has no extra-location Stripe line yet, so the first ADD creates that item. The form shows "New total: $X / month (was $Y). Today you pay $Z for
   the rest of this month." (Z from a Stripe upcoming-invoice preview, shown as an estimate) and a confirm box.
   "Close a location" shows the new total and the credit note.
6. Creative credits: unchanged from 0811 (new ACTIVE school gets its lot at the next window open).
7. Proofs: DB proof (add, close, stale total, lifetime refused, non-owner refused, failed provider creates nothing,
   proration invoice is not a period, renewal at new total passes, old total now AMOUNT_MISMATCH); adapter unit
   tests with the in-process Stripe stub; web tests.

## Safety
- Live mode follows the binding; no live Stripe call in tests; live charging switches untouched.
- Founder billing area: merges only with David's explicit OK, after 0811.
- Deploy window: migration + hon-api + hon-web together (closed contracts).

## As built

- Routes (school purchaser): `GET /api/v1/schools/:schoolId/hon-os-subscription-schedule-bindings/locations` and `POST` the same path
  (human command `saas-hon-os-location-change`, `Idempotency-Key`). Body `{kind:'ADD',schoolName,schoolSlug,timezone,expectedRecurringTotalMinor}`
  or `{kind:'CLOSE',schoolId,expectedRecurringTotalMinor}`; the total is `null` when nothing is billed.
- Stripe (`changeLocations`): releases HON's own one-phase checkout schedule if still attached, then updates the subscription's
  "Extra locations" item (created with a product on the first extra). ADD: `proration_behavior=always_invoice` +
  `payment_behavior=error_if_incomplete` (a decline is a 402 and Stripe changes nothing, recorded FAILED PAYMENT_FAILED).
  CLOSE: `proration_behavior=none`, never a refund. Idempotency key `hon-location-<changeId>`; a count already at target is read back.
- Who: a live group owner of the organization (0745), or a person with `billing.hon.purchase` at every ACTIVE location
  (`hon.saas_require_location_changer`). A purchaser at one location only is refused (independent review P2-1).
- Unknown provider outcome: the change stays PENDING_PROVIDER (one per organization). "Check again"
  (`POST .../locations/:changeId/resume`, `hon.resume_saas_location_change`) lets any allowed person, on any device, send the
  stored instruction again under the same change key and record the answer; the same request with the same key also still works.
- Count drift: a billed plan's count (checkout `locations.count` plus applied changes) must equal the ACTIVE count, else
  `SAAS_LOCATION_COUNT_MISMATCH` (HQ settles it). A Stripe count that is neither the before nor the after count means the call
  sent nothing: recorded FAILED `CHANGED_BEFORE_PROVIDER`, so nothing stays pending forever.
- `applied_at` is the provider's change time (the ADD's proration invoice time, or the CLOSE just sent; the request time when a
  change is only read back), clamped between the request and now, so the renewal after it is checked against the new total.
- Close: refused while the location has open tuition autopay plans (`SAAS_LOCATION_CLOSE_AUTOPAY_ACTIVE`); the form shows how many
  memberships stop with the location.
- An unbilled organization in effect (trial, HQ exception) can now add locations itself (up to 20); before only HQ could.
- Webhook: an `invoice.paid` with `billing_reason=subscription_update` is acknowledged only once its change records it (503 until then),
  never ingested as a paid period; a failed one is ignored (the ADD was refused).
- Screens: School CRM Settings > Location and Organization CRM Locations both show "Add a location" and Close, the new total, and
  the prorated / no-refund wording.

## Known limits

- A location archived another way (for example by HQ) is still billed until the owner's plan is changed; only owner changes
  through this path adjust the Stripe line.
- Lifetime plans have no extra-location price yet (0811 refuses group lifetime purchases).
