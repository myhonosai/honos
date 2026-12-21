# Live Square for tuition (SQ-LIVE)

Owner ask (David, 2026-12-21): "I want a way to connect Square as well", next to live Stripe Connect tuition.

## Where things stand (main 63d11eb)

- Live tuition runs on Stripe Connect only (0784). `schoolPaymentAdaptersFromEnvironment` in live mode serves Stripe and
  marks Square NOT_CONFIGURED, and refuses to start if any Square sandbox setting is present. The DB CHECK on
  `hon.school_pay_connections` allows `mode='LIVE'` only for `STRIPE_CONNECT`, and `start_school_payment_connection`
  refuses SQUARE while the tuition switch is LIVE.
- The Square adapter (`SquareSandboxAdapter`) is sandbox only and does **connect + status + renew + revoke** only.
  Saving a card, charging a saved card and one-time payments all refuse with NOT_CONFIGURED (only the in-process
  simulator does them). So Square never collected tuition, even in test. Removing the sandbox keys took nothing away.

## Goal

A school can connect its own Square seller account in live mode and collect tuition through it exactly like Stripe:
save a family's card (staff page and family card link), autopay and staff charges of the saved card, and one-time
payments (checkout links, kiosk, POS). Stripe and Square run side by side in the same live API. Money goes straight to
the school's Square account. HON takes no fee.

## Rules kept

- Card numbers never touch HON: Square's Web Payments SDK tokenizes in the browser, HON stores only Square's card id,
  brand, last four and expiry from an authenticated Square read.
- Per-school Square tokens stay sealed in the 0320 vault; only the API unseals them, only for the call that needs them.
- One mode per API process: a live API runs live Stripe and live Square; any test/sandbox key beside them is refused at
  start. The HQ tuition switch (`TAKE_REAL_TUITION_LIVE` / `STOP_LIVE_TUITION`) governs both providers.
- Nothing live turns on by merging: live Square needs David's Square production app, its credentials on hon-api, a deploy
  and the existing tuition switch, each with his OK.

## Design

### 1. Database (one migration, number from the coordinator)

- `school_pay_connections_mode_check`: `mode='TEST' OR provider_code IN ('STRIPE_CONNECT','SQUARE')`.
- `start_school_payment_connection`: in LIVE mode allow `STRIPE_CONNECT` and `SQUARE`. Body otherwise unchanged; the
  011 body pin is re-recorded.
- No new tables. Square webhooks are not part of v1 (see 5).

### 2. Adapter: one `SquareAdapter`, mode TEST or LIVE

- Host by mode: TEST `connect.squareupsandbox.com`, LIVE `connect.squareup.com`. Application id/secret format checked
  per mode (`sandbox-sq0idb-`/`sandbox-sq0csb-` vs `sq0idp-`/`sq0csp-`); the wrong kind is refused at construction.
- Scopes add `ORDERS_READ ORDERS_WRITE` (payment links create orders). Existing sandbox connections keep working for what
  they had; a school reconnects to grant the new scopes.
- The adapter interface gains an optional `credential` on the saved-method, charge and one-time calls (Stripe ignores it).
  The services read and unseal the connection's credential (renewing first when due, as status already does).
- `ensureCustomer`: `POST /v2/customers` with `reference_id = billingAccountId`, idempotency key from it.
- `beginMethodSetup`: no hosted Square page exists, so the setup URL is HON's own return page with
  `squareCard=1&setup=…&state=…`. That page shows the Square card form. `setupRef = setupId`.
- New `attachCard({accountRef, customerRef, setupRef, sourceToken, verificationToken, credential})`:
  `POST /v2/cards` with `card.customer_id`, `card.reference_id = setupRef`, idempotency key from setupRef.
- `retrieveMethodSetup`: `GET /v2/cards?customer_id=…` and pick the enabled card whose `reference_id = setupRef`
  (brand, last 4, expiry). No card yet = SETUP_INCOMPLETE.
- `detachMethod`: `POST /v2/cards/{id}/disable`.
- `chargeOffSession`: `POST /v2/payments` with `source_id = card id`, `customer_id`, `location_id` (the seller's main
  active card location), `autocomplete: true`, `reference_id = attemptId`, idempotency key `hon-school-pay-charge-<id>`.
  COMPLETED = SUCCEEDED, APPROVED/PENDING = PROCESSING, FAILED with a decline code = FAILED (mapped to the existing
  failure classes); anything ambiguous throws UNKNOWN.
- `findCharge`: `GET /v2/payments?begin_time=<createdAt-5m>&location_id=…` paged, match `reference_id = attemptId` and amount.
- One-time payments (surface HOSTED only): `POST /v2/online-checkout/payment-links` `quick_pay` (name, price, location),
  `payment_note` and order `reference_id = paymentId`, redirect back to HON. `findOneTimePayment`: retrieve the link,
  then the order (`/v2/orders/{id}`); a COMPLETED tender = paid. `expireOneTimePayment`: `DELETE` the link.

### 3. API

- Env (live): `HON_TUITION_SQUARE_LIVE_APP_ID`, `HON_TUITION_SQUARE_LIVE_APP_SECRET` (+ existing vault key). Live mode
  builds `SquareAdapter('LIVE')` when both are set; Square stays NOT_CONFIGURED otherwise. Sandbox settings beside live
  are still refused.
- New `POST …/payers/:billingAccountId/method-setups/:setupId/square-card` (staff) and
  `POST public/card-links/:token/square-card` (family): body `{state, sourceToken, verificationToken?}`; checks the
  one-time state against the stored hash before calling Square, then `attachCard`. The finish step stays as it is.
- The setup start answer carries the public Square application id and location id the card form needs.

### 4. Web

- The staff method-setup return page and the family `/card/` page render the Square card form (Square Web Payments SDK
  from `web.squarecdn.com` or `sandbox.web.squarecdn.com` by mode) when `squareCard=1`, post the token, then run the
  normal finish. CSP gains the Square SDK hosts.
- Payment processor settings already list Square; the connect button works once the API serves the live adapter.

### 5. Left out of v1 (named, not hidden)

- Square webhooks: card charges answer synchronously and the runner's `findCharge` reconcile settles anything
  ambiguous. A `payment.updated` webhook can follow if reconcile proves slow.
- Bank debit (ACH) on Square, refunds through HON, Square Subscriptions.

## Build order (small PRs)

1. **SQ-1** migration + live env wiring + `SquareAdapter` (connect/status for TEST and LIVE). Schools can connect live
   Square; collecting still refuses cleanly.
2. **SQ-2** saved cards + off-session charges (adapter, attach endpoints, web card form, credential pass-through).
3. **SQ-3** one-time payment links (checkout, kiosk, POS).

Each with tests over a recording transport (exact Square request shapes and answer mapping) and the DB proofs.

## Owner steps after merge (each with David's OK)

1. Create the Square **production** application in the Square Developer Dashboard (HON OS LLC). On its OAuth page set the
   production redirect URL to `https://app.myhonos.com/staff/billing/payment-processors` (HON's processor return page)
   and request production access if Square asks. HON asks for `MERCHANT_PROFILE_READ PAYMENTS_READ PAYMENTS_WRITE
   CUSTOMERS_READ CUSTOMERS_WRITE ORDERS_READ ORDERS_WRITE`; the school sees and approves these on Square's page.
2. Paste `HON_TUITION_SQUARE_LIVE_APP_ID` and `HON_TUITION_SQUARE_LIVE_APP_SECRET` on hon-api (Save only), then deploy.
   Until SQ-2 is deployed a live Square connection shows no card abilities (connect only): it is never offered for saved
   cards, card links or as the default.
3. Connect Ideal Martial Arts' own Square account as the first school and run one small real card payment.
