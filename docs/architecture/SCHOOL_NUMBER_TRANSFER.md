# Bring my number: move a school's existing Twilio number into HON (0743)

Status: spec + build (backend 0743, then screens). Owner ask: David, 2026-12-04, for schools that already text from
their own Twilio account (Ideal Martial Arts is the first). Recommended path chosen with David: move the number into
the school's HON subaccount, so families keep the same number and HON sees texting costs. Connecting a school's own
Twilio login is not built (not recommended; only if David asks).

## How Twilio moves a number between accounts (checked 2026-12-04)

- Between two separate Twilio accounts there is no API: Twilio Support moves the number on request. The request names
  the number, the losing account SID and the gaining account SID. When the two accounts have different owners, **each
  owner files an identical request** (the school from its own Twilio login, HON from its parent account, which owns
  the school's subaccount).
- The person filing must be Owner, Administrator or Developer on the account (US numbers).
- The number arrives **without its settings**: webhooks, Messaging Service, opt-outs and the A2P registration are not
  carried over. The school registers texting again under HON (one-time brand + vetting fee, paid by the school; HON
  pays the monthly campaign fee, David 2026-11-14).

Sources: Twilio Support "Moving Twilio phone numbers to another Twilio account" (article 223135327).

## Flow in HON

1. **Owner asks** (Settings > Texting number > "Bring my number"): the number, their Twilio Account SID (`AC…`, not a
   secret), and a confirmation that they are an Owner/Admin on that account and understand that settings and texting
   registration start over. Nothing is sent anywhere.
2. **HQ owner approves** (per transfer, like number purchases). Approval lets the worker make the school's HON
   subaccount if it has none (free, no number bought).
3. **Worker prepares** (only with `HON_TWILIO_PROVISIONING_APPROVED`): ensures the subaccount, records its SID as the
   gaining account, and moves the transfer to `WAITING`. The owner's page now shows the exact request text to send to
   Twilio Support from their own account; HQ sees the same text to file from HON's parent account.
4. **Both sides say they filed**: the owner taps "I sent it"; the HQ owner records "HON filed" with the Twilio ticket
   number. These are records only; HON never contacts Twilio Support.
5. **Worker checks** every three hours whether the number is on the school's subaccount. It never buys anything. When
   the number arrives it sets the number's voice webhook to HON, puts it in the school's Messaging Service (made if
   needed) and records `CONNECTED`: the number becomes the school's sender, **switched off** until its texting
   registration is approved, exactly like a bought number.
6. **Owner registers texting** with the existing registration step (now real, T3c).

States: `REQUESTED → APPROVED → WORKING ⇄ WAITING → CONNECTED`; `REJECTED`, `CANCELLED` (owner, before connected),
`FAILED` (code; HQ can give up a stuck `WAITING` transfer with a note).

## Rules

- One open transfer per school and per number; refused when the school already has its own HON number, has a number
  order open or unsettled. A transfer that connects after the school got another HON number fails with
  `SCHOOL_NUMBER_EXISTS` (nothing overwritten).
- Worker-only claim/record functions, lease and attempt counting like 0352; a `WAITING` check that finds nothing resets
  the attempt count. The gaining account SID never changes once recorded and must be the school's own ACTIVE subaccount.
- Owner functions re-prove the direct human with `communication.sender.manage` and an active plan (0352's check). HQ
  functions need `require_saas_hq_actor` (owner for changes). Forced RLS, no table privileges for runtime or worker.
- Audit rows for every state change. Nothing is charged; the number's monthly price is Twilio's, billed to HON like a
  bought number.

## API

- Owner (`communication.sender.manage`, browser commands `communication.number_transfer.request|cancel|filed`):
  `GET/POST /v1/organizations/:org/schools/:school/communications/numbers/transfers`,
  `POST …/transfers/:id/cancel`, `POST …/transfers/:id/filed` (body `{ expectedVersion }`).
- HQ: `GET /v1/hq/saas/school-number-transfers?status=`, `POST …/:id/decision` (`APPROVE`/`REJECT` + note),
  `POST …/:id/update` (`FILED` + ticket, or `GIVE_UP` + reason).
- Worker: `SchoolNumberTransferWorker` with `HON_SCHOOL_NUMBER_TRANSFER_INTERVAL_SECONDS` (60-3600) and the worker
  database URL; same readiness as the purchase worker. Checks every 3 hours while waiting, 15 minutes after a retry.
- The request text the owner sends Twilio Support is `schoolNumberTransferSupportText` in `@hon/contracts`.

## Not built

- Connecting a school's own Twilio login (BYO account).
- Porting from another carrier (Twilio's Port In); can be added later on the same table.
