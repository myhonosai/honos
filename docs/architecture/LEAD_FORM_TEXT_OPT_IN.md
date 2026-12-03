# Lead form text opt-in to A2P 10DLC standard (TX1)

Status: built, 2026-12-03 (migration 0728). Owner ask (David, 2026-12-03): "make lead form able to make it to a2p standard for opt in",
pointing at GoHighLevel's guide. Builds on IC1 (0634, `INTAKE_CONTACT_CONSENT.md`) and A2P step 2 (school privacy
and terms pages, `school-site-policies.ts`).

## Why the current form fails review

Today the published form has one unticked box: "Text me about my enquiry and classes from {school} ...". That box
mixes service texts (the enquiry) with marketing (classes/offers). GoHighLevel (help articles 155000007237 and
48001229784, read 2026-12-03) and Twilio error 30913 reject an opt-in that combines marketing and non-marketing
consent. The box also has no privacy policy or terms link, and the staff page still says "A form enquiry does not give
permission to send marketing messages", which is out of date since IC1.

## Requirements (from GHL 2026 guide)

1. Two separate checkboxes when both kinds are sent: non-marketing (service) and marketing. Either, both or neither.
2. Both unticked by default and optional. Submitting never depends on them, even with a phone number entered.
3. Each box names the business, the message types (matching the campaign description), "Message frequency varies",
   "Message & data rates may apply", HELP and STOP, and "Consent is not a condition of purchase".
4. Privacy policy and Terms links visible on the form, readable before submit.
5. Privacy policy contains the carrier non-sharing clause; terms contain carrier liability, frequency, STOP/HELP.
6. Outbound messaging follows only the boxes the person ticked.
7. Keep proof of what the person saw and chose.

## Design

### Wording (version `TX1-2026-12-03`, single source: the database)
`hon.lead_form_text_consent_wording(kind, school)` renders the exact text. `read_published_form` returns it, the web
form shows it verbatim, and the consent capture stores the same rendered text. Nothing is typed twice.

- Service box: "I agree to receive text messages from {school} about my enquiry, trial class bookings, class reminders
  and account updates at the number provided. Message frequency varies. Message & data rates may apply. Reply HELP for
  help, STOP to opt out. Consent is not a condition of purchase."
- Marketing box: "I agree to receive marketing text messages from {school} about special offers, promotions, events and
  new classes at the number provided. Message frequency varies. Message & data rates may apply. Reply HELP for help,
  STOP to opt out. Consent is not a condition of purchase."
- Under both: links "Privacy policy" and "Terms". When the school has a published website they go to
  `/sites/<address>/privacy` and `/terms`; otherwise to `/forms/<publicId>/privacy` and `/terms`, which render the same
  `buildSchoolSitePolicy` text with the school name.
- {school} is the school's name in HON. It must match the brand or DBA registered with carriers (A2P thread).

### Submission
- New optional booleans `textServiceOptIn`, `textMarketingOptIn` and string `textConsentVersion`.
- A tick counts only with a mobile number and when `textConsentVersion` equals the current version; otherwise the tick
  is dropped (nothing recorded, the lead is still accepted). Legacy `textOptIn` from an old open page is kept as IC1
  (service-only from now on: the conservative reading).
- Either tick records SMS consent (`record_intake_consent`, method LEAD_FORM, unchanged rules: never overwrite, an
  earlier opt-out wins). The capture stores `text_marketing` true/false and evidence: form id/version, wording version,
  the exact rendered text of each ticked box, privacy/terms URLs, and the submitter's IP address and browser (owner
  decision 2026-12-03 04:54Z "Keep IP and browser"). The API reads the IP at the trusted proxy position
  (`HON_PUBLIC_CLIENT_IP_HOPS`, same as the booking links; no setting, no IP) and passes both through the new runtime
  entry point `hon.submit_public_form_with_client`; they live in a transaction-local setting read only by the deferred
  consent trigger and are never written to the lead, receipt, audit or outbox. The old 3-argument entry point still
  works (no client facts) so a rolling deploy is safe.

### Honouring the choice
- `hon.communication_consent_captures.text_marketing boolean NULL` (NULL = not asked: staff add, imports, kiosk,
  earlier forms keep today's behaviour).
- SMS blasts: a contact whose SMS consent was captured from a lead form with `text_marketing = false` is `NO_CONSENT`
  for SMS blasts. Email is unchanged. STOP still stops everything (0248).

### Where the boxes appear
- HON's form page `/forms/<publicId>` and the lead form inside the school's published website (which before had no text
  box and no email wording; both now show the same boxes and the email sentence).
- The family referral page keeps its IC1 single box for now (follow-up).

### Staff page
The out-of-date "A form enquiry does not give permission to send marketing messages" note is replaced by a plain
explanation of the two boxes, what is recorded, that service-only people are left out of text blasts, and to publish
the school website so the policy pages show its phone and email.

### Policy pages
The privacy policy gains the carrier non-sharing clause in the exact words carriers look for ("No mobile information
will be shared with third parties/affiliates for marketing/promotional purposes. ..."); "Last updated" moves to
2026-12-03. Without a published website the form links to `/forms/<publicId>/privacy` and `/terms`, the same text with
the school's name and no contact lines.

## Out of scope (follow-ups)
Kiosk / QR form split (same pattern), family referral page, showing "service only" on the contact card, purpose on
automations and Chad follow-ups (today they still text anyone with text consent, including service-only people), a blast "service announcement"
purpose that may reach service-only contacts, letting staff change a contact's marketing choice, Meta lead forms.

## Tests
DB proof: wording render, read_published_form fields + links, validator (types, version mismatch drops, no mobile
drops), capture rows for each tick combination, prior opt-out still wins, blast resolve excludes service-only for SMS
and not EMAIL, ACLs. Web unit: form renders both boxes unticked, sends flags only when ticked, links present; staff
preview. Contracts: reader accepts new fields strictly.
