# School A2P registration: the real Twilio client (T3c)

Status: built behind the existing off switch; nothing reaches Twilio until David approves switching it on.
Owner ask: David, 2026-12-04 ("Should I start building both, the school registration step and a bring my number
option?" — "yes"). Builds on [SCHOOL_OWN_SENDERS.md](SCHOOL_OWN_SENDERS.md) §4.3 steps 6-7 (T3a, migration 0553) and
[A2P_AI_REGISTRATION.md](A2P_AI_REGISTRATION.md) (the AI-drafted answers the school owner confirms).

## What already existed

- 0553 `hon.school_a2p_registrations`: owner submits the confirmed draft + business facts, an HQ owner approves each
  submission (`SUBMIT_APPROVED`), the communication worker claims it and records progress; only an approved campaign
  on the school's own Messaging Service switches its sender `ACTIVE`.
- `SchoolA2pWorker` (`apps/api/src/communication/delivery/school-a2p.ts`) with a fake client. Production wired a client
  that is never ready, so no school could actually register.

## What this piece adds

`TwilioRestA2pClient` (`apps/api/src/communication/delivery/twilio-a2p-rest.ts`), following Twilio's
"A2P 10DLC – Standard and Low-Volume Standard Brand Onboarding Guide for ISVs" (read 2026-12-04):

| Worker step | Twilio calls (on the school's own subaccount) |
|---|---|
| `customerProfile` | Trust Hub `CustomerProfiles` (policy `RNdfbf3fae0e1107f8aded0e7cead80bf5`); `EndUsers` `customer_profile_business_information` and `authorized_representative_1`; `Addresses` + `SupportingDocuments` `customer_profile_address`; attach those and HON's Primary Customer Profile; `Evaluations`; `Status=pending-review` |
| `a2pProfile` | `TrustProducts` (policy `RNb0d4771c2c98518d916a3d4cd70a8f8b`); `EndUsers` `us_a2p_messaging_profile_information` (`company_type` private / non-profit); attach it and the customer profile; evaluate; submit |
| `brand` | `POST /v1/a2p/BrandRegistrations` (billed, school's one-time fee). Low-Volume Standard sends `SkipAutomaticSecVet=true`. |
| `campaign` | `POST /v1/Services/{school MG}/Compliance/Usa2p` (billed; vetting + monthly fee, HON pays monthly). Low-Volume brands use `LOW_VOLUME`; otherwise the draft's use case. Samples, description, message flow, privacy/terms URLs, HON's school-named STOP/HELP replies and keywords come from the owner-confirmed draft. |

Field mapping: legal name, EIN as `12-3456789`, `business_type` (Corporation / Limited Liability Corporation /
Partnership / Non-profit Corporation / Co-operative), `business_industry` EDUCATION (NOT_FOR_PROFIT for non-profits),
`business_identity` direct_customer, `USA_AND_CANADA`, website from the draft; representative's exact title in
`business_title` and Twilio's closest `job_position` (owner/president/founder → CEO, else GM/VP/CFO/Director/Other).

### Safety rules

- **Off switch.** READY only when `HON_TWILIO_A2P_SUBMIT_APPROVED` is exactly `true` **and**
  `TWILIO_PRIMARY_CUSTOMER_PROFILE_SID` (HON's approved ISV Primary Customer Profile, `BU…`) **and**
  `HON_TWILIO_A2P_NOTIFY_EMAIL` (an address HON owns for Twilio's status emails) are set. Not ready, it makes no request.
  The worker also needs `HON_SCHOOL_A2P_INTERVAL_SECONDS` + the worker database URL, and every registration needs an
  HQ owner's approval row first.
- **Never twice.** Each object is read before it is created: by the SID HON already recorded on the registration
  (now handed to the client as `facts.known`), else by HON's fixed name `hon-school-<schoolId>-<part>` (no school or
  owner name in Twilio names), else created. A create whose answer is lost is `UNKNOWN`; the next attempt finds it.
  More than one match is `FAILED` with a `DUPLICATE_*` code for HQ.
- **No fee for a bad form.** Campaign fields are checked against Twilio's limits (description 40-4096, flow 40-2048,
  2-5 samples of 20-1024, HELP/STOP 20-320) before the billed call; a bad field fails with `CAMPAIGN_FIELD_INVALID`.
  A Trust Hub evaluation that is not `compliant` fails (`CUSTOMER_PROFILE_INCOMPLETE` / `A2P_PROFILE_INCOMPLETE`)
  before anything is submitted.
- **Pacing.** Brand and campaign requests are at least 1.1 s apart (Twilio: one a second).
- **One campaign per school service.** A campaign for another brand already on the school's service is refused
  (`SERVICE_HAS_OTHER_CAMPAIGN`).

### Worker change

Twilio's guide submits the customer profile and the trust product and goes straight on to the brand without waiting
for their approval (the brand review waits for them). The worker now does the same: a profile or trust product under
review no longer stops the step; a rejection still fails the registration. Before, every review would have cost an
extra six-hour wait.

**Fee risk (review note).** Because the worker no longer waits for the profiles' approval, the billed brand request can
be sent while a profile is still in review. If Twilio later rejects that profile, the one-time brand fee may already be
spent. That is Twilio's own recommended order; HQ sees the failure code and the owner fixes the facts and re-submits.

## Not in this piece

- Charging the school its one-time fees (piece B, needs David). Twilio bills HON's account; costs are visible in
  Twilio until the cost lines (T4) land.
- Twilio status callbacks; the worker re-reads every six hours instead.
- Moving an existing number into HON ("bring my number"): its own piece (migration 0743).

## Before switching on (David)

1. Confirm HON's Primary Customer Profile in Twilio Trust Hub is the ISV type ("ISV Reseller or Partner"); the
   approved HQ profile was created for HON's own texting and may need a separate ISV profile.
2. Set `TWILIO_PRIMARY_CUSTOMER_PROFILE_SID`, `HON_TWILIO_A2P_NOTIFY_EMAIL`, `HON_SCHOOL_A2P_INTERVAL_SECONDS`, then
   `HON_TWILIO_A2P_SUBMIT_APPROVED=true` on hon-api (with the provisioning switch already on for numbers).
3. Recheck Twilio's current A2P fees.
