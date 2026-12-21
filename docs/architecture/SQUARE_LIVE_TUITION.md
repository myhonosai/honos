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
- SQ-2 (0816): Square needs the school's own OAuth token for every card and payment call, and 0320 lets only an owner read
  it. 0816 adds narrow reads of the sealed credential, by provider and account, for staff with `school_pay.method.manage`
  (METHOD) or `school_pay.autopay.manage` (CHARGE), for the 0760 autopay runner, and (read only, never renewed) for an
  open unexpired card link's own card-link connection; staff and the runner may store a renewed token (version + 1,
  audited without the secret). The database never sees plaintext.
- SQ-3 (0817): a one-time payment reads (and renews) the sealed token of its own connection while it is OPEN or
  PROCESSING (`read/rotate_school_pay_once_credential(payment)`, audited as 0529's code-owned recorder), and an open card
  link may now renew its connection's token too (`rotate_school_pay_card_link_credential`, audited as 0788's card link
  principal), so a school that only takes one-time payments or card-link updates never runs out of a live token.

### 2. Adapter: one `SquareAdapter`, mode TEST or LIVE

- Host by mode: TEST `connect.squareupsandbox.com`, LIVE `connect.squareup.com`. Application id/secret format checked
  per mode (`sandbox-sq0idb-`/`sandbox-sq0csb-` vs `sq0idp-`/`sq0csp-`); the wrong kind is refused at construction.
- Scopes add `ORDERS_READ ORDERS_WRITE` (payment links create orders). Existing sandbox connections keep working for what
  they had; a school reconnects to grant the new scopes.
- The adapter interface gains an optional `credential` on the saved-method, charge and one-time calls (Stripe ignores it).
  The services read and unseal the connection's credential (renewing first when due, as status already does).
- Square idempotency keys are at most 45 characters: `hon-<kind>-<32 hex of the id>`.
- `ensureCustomer`: `POST /v2/customers` with `reference_id = billingAccountId`, idempotency key from it.
- `beginMethodSetup` (cards only): no hosted Square page exists, so the setup URL is HON's own return page with the
  usual `setup`/`state` plus `squareCard=production|sandbox`, `squareApp` (public application id) and `squareLocation` (the
  seller's first active card location, from `GET /v2/locations`). That page shows the Square card form.
  `setupRef = sqsetup_<setupId hex>`.
- New `attachCard({accountRef, customerRef, setupRef, sourceId, credential})`:
  `POST /v2/cards` with `card.customer_id`, `card.reference_id = setupRef`, idempotency key from setupRef (one card try
  per setup; a refused card starts a new setup).
- `retrieveMethodSetup`: `GET /v2/cards?customer_id=…&reference_id=…` and pick the enabled card whose `reference_id = setupRef`
  (brand, last 4, expiry). No card yet = SETUP_INCOMPLETE.
- `detachMethod`: `POST /v2/cards/{id}/disable`.
- `chargeOffSession`: `POST /v2/payments` with `source_id = card id`, `customer_id`, `autocomplete: true`,
  `reference_id = attemptId`, `customer_details` merchant-initiated (not customer-initiated, not keyed in), idempotency
  key `hon-c-<attempt hex>`, no location (Square's default location; `findCharge` lists the same).
  COMPLETED = SUCCEEDED, APPROVED/PENDING = PROCESSING, FAILED with a decline code = FAILED (mapped to the existing
  failure classes); anything ambiguous throws UNKNOWN.
- `findCharge`: `GET /v2/payments?begin_time=<createdAt-10m>&end_time=<createdAt+1d>` paged (at most 10 pages, else UNKNOWN), match
  `reference_id = attemptId` and amount; two matches are UNKNOWN.
- Manifest: LIVE Square in SQ-1 had no card abilities (connect only). From SQ-2 it has `storedCard` and
  `offSessionRecurring`; SQ-3 adds `oneTimeCard`; `refunds` is not built.
- One-time payments (SQ-3, surface HOSTED only): `POST /v2/online-checkout/payment-links` with an `order` on the seller's
  card location (one line: the payment's label and amount, `reference_id = paymentId`), `checkout_options.redirect_url`
  back to HON, no tipping, the payer's email prefilled, idempotency key `hon-o-<payment hex>`. The session reference is
  `<link id>:<order id>`; the page must be on `square.link` (LIVE) or `sandbox.square.link` (TEST).
  `findOneTimePayment`: `GET /v2/orders/{order}` (reference, amount and currency must be the payment's); no tender =
  OPEN (or EXPIRED once the order is CANCELED); one tender = `GET /v2/payments/{id}`: COMPLETED = SUCCEEDED,
  APPROVED/PENDING = PROCESSING; anything else is UNKNOWN. `expireOneTimePayment`: `DELETE` the link (404 = already
  gone; Square cancels the unpaid order).

### 3. API

- Env (live): `HON_TUITION_SQUARE_LIVE_APP_ID`, `HON_TUITION_SQUARE_LIVE_APP_SECRET` (+ existing vault key). Live mode
  builds `SquareAdapter('LIVE')` when both are set; Square stays NOT_CONFIGURED otherwise. Sandbox settings beside live
  are still refused.
- New `POST …/payers/:billingAccountId/method-setups/:setupId/square-card` (staff, command
  `school_pay.method.square_card`, body `{sourceId}`) and `POST public/card-links/:token/square-card` (family, body
  `{setupId, sourceId}`, answers ATTACHED/DECLINED/GONE/INVALID/UNAVAILABLE). Only a PENDING setup the caller may already
  finish takes a card; the one-time state is still checked by the finish step, which stays as it is.
- `SchoolPayCredentials.forCall` opens the token for the method, card-link, charge and one-time payment services and the
  runner (renewing first when due). A one-time payment whose token cannot be read or renewed is UNKNOWN, never "nothing
  was created". A charge whose token cannot be opened is FAILED NOT_SENT (fresh) or stays
  open (reconcile).

### 4. Web

- The staff method-setup return page and the family `/card/` page render the Square card form (Square Web Payments SDK
  from `web.squarecdn.com` or `sandbox.web.squarecdn.com`, chosen by `squareCard`) and post the token. The application
  and location ids come from the return address the server wrote; a forged one only points the form at another Square
  app, whose token the school's own Square token cannot use.
- One-time payments need no web change: checkout, kiosk, parent invoice and point of sale already open the processor's
  hosted page (`url`) for HOSTED. The family page
  then finishes by itself; the staff page shows the usual Finish saving. The web app sets no script CSP today, so no
  header change is needed.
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
