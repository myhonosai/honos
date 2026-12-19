# Point of Sale: tuition at the register and receipt assign (0803)

Owner approval: David approved the Manus CRM gap list on 2026-12-15 23:33Z, item 11 ("Take a tuition payment at the desk").
Migration number 0803 from the coordinator (merges after 0802).

## What staff can do

1. **Tuition tab on the Point of Sale page.** Find the contact who is paying (the parent or the student). Their open
   bills show, oldest due first: every ISSUED invoice with something left to pay where the contact is the payer (the
   billing account's responsible person) or the member (the membership's participant). Each bill shows who it is for,
   its due date, past due, what is already paid and what is left. Pick one, type the amount received (the full balance
   is filled in), pick cash, check, the school's own card terminal or other, add a reference or note, and take it. A
   receipt with a POS receipt number prints. The Tuition tab also lists the tuition taken today.
2. **Assign a receipt to a contact.** In History, a receipt sold to a walk-in (or with no name) shows "Assign to a
   contact". Pick the contact and the receipt is theirs. This can happen once; the walk-in name is replaced.

HON moves no money. Card payments by HON (autopay, the family pay page) stay where they are; a bill with one of those
in progress is shown as held and cannot take a desk payment.

## Rules (database decides)

- Authority (review P2 on #881): **taking tuition** (showing a contact's bills, recording a payment, listing tuition
  receipts) needs POS authority (`hon.pos_actor`: pos.sell or pos.manage) **and** the sensitive 0240 permission
  `billing.invoice.payment.record`, both live at the exact school with paid access (`hon.pos_tuition_actor`). pos.sell is
  non-sensitive (0612), so on its own it never shows bills or marks them paid. Recording checks it again after the last
  write. The Tuition tab shows only once the server allows it. **Assigning a receipt** needs POS authority only.
  Voiding a payment stays a Billing action with the 0240 permission.
- `hon.record_pos_tuition_payment(subject, input, key)`, input exactly
  `{schoolId, personId, invoiceId, expectedInvoiceVersion, amountMinor, currency, method, reference, note}`:
  - the bill must belong to this school and to this contact (payer or member), be ISSUED at the expected version, be in
    the given currency, have no card payment in progress (0337 autopay attempt open or 0530 family payment open), and
    the amount must be 1..what is left;
  - writes one `hon.invoice_payment_records` row (received on the school's today, the staff member as actor), moves the
    invoice version, marks it PAID when covered (the 0240 status guard and the 0337/0530 guards still run), emits the
    same `billing.invoice.payment_recorded` outbox event the Billing page does, and writes one
    `hon.pos_tuition_payments` receipt row numbered from the register's counter (`POS-YYYYMMDD-NNNN`, shared with item
    sales);
  - POS idempotency (`hon.pos_begin`/`hon.pos_finish`, operation `tuition`): exact replay returns the saved answer, a
    reused key with another body is refused, and authority is decided again after the last write.
- `hon.assign_pos_sale_person(subject, {schoolId, saleId, personId}, key)`: only a sale with no contact; sets the contact
  and clears the walk-in name. The POS evidence guard now allows exactly that change on `hon.pos_sales` and nothing
  else. The audit keeps ids and whether there was a walk-in name, never the name.
- Reads: `hon.read_pos_tuition(subject, school, person)` (at most 50 bills) and
  `hon.read_pos_tuition_payments(subject, school, from, to)` (at most 366 days, 500 receipts, a Billing void shown as
  `voided`).
- `hon.pos_tuition_payments` is private (forced RLS, no runtime table privilege) and never changes.

## API

| Method | Path | Notes |
| --- | --- | --- |
| GET | `school/schools/:schoolId/pos/tuition/:personId` | open bills for a contact |
| GET | `school/schools/:schoolId/pos/tuition-payments/:from/:to` | tuition receipts |
| POST | `school/pos/tuition-payments` | POS human command + Idempotency-Key |
| POST | `school/pos/assign` | POS human command + Idempotency-Key |

Refusals: 409 `POS_BILL_CHANGED`, 409 `POS_BILL_CARD_PAYMENT_OPEN` (also when a card payment races the write), 400
`POS_TUITION_TOO_MUCH`, 409 `POS_SALE_ALREADY_ASSIGNED`, 404 `POS_NOT_FOUND`, 403 `POS_FORBIDDEN`.

## Deploy

0803 before hon-api, then hon-web. No flag. Contracts add new response types only; no existing response changes keys.

## Proof

`packages/database/scripts/test-pos-tuition-integrity.mjs` (champions-club fixture), API `apps/api/test/pos-tuition.test.cjs`,
web `apps/web/test/pos-tuition-ui.test.tsx`.
