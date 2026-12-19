const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { SchoolPosService } = require('../dist/pos/school-pos.service.js');

// Mocked boundary tests for 0803 tuition at the register and receipt assign. Authority, bills, amounts and the evidence
// guard are proven against PostgreSQL by test-pos-tuition-integrity.mjs.
const status = (value, code) => (error) => { assert.equal(error.getStatus(), value); if (code) assert.equal(error.getResponse().code, code); return true; };
const req = { honIdentity: { externalSubject: 'subject-1' } };
const school = randomUUID(), person = randomUUID(), invoice = randomUUID(), sale = randomUUID(), payment = randomUUID();
function fakeDatabase(answer) {
  const calls = [];
  return { calls, async callSchoolPos(op, params) { calls.push({ op, params }); if (answer instanceof Error) throw answer; return typeof answer === 'function' ? answer(op, params) : answer; } };
}
const sqlError = (message, code) => Object.assign(new Error(message), { code });
const body = (o = {}) => ({ schoolId: school, personId: person, invoiceId: invoice, expectedInvoiceVersion: 2, amountMinor: 4000, currency: 'USD', method: 'CASH', reference: null, note: null, ...o });
const bill = (o = {}) => ({ invoiceId: invoice, billingAccountId: randomUUID(), membershipId: null, payerName: 'Pat Lee', status: 'ISSUED', version: 3, currency: 'USD',
  totalMinor: 10000, paidMinor: 4000, balanceMinor: 6000, dueAt: null, overdue: false, forName: null, cardPaymentOpen: false, ...o });
const receipt = (o = {}) => ({ paymentId: payment, receiptNumber: 'POS-20261216-0001', paidAt: '2026-12-16T18:00:00.000Z', localDate: '2026-12-16', invoiceId: invoice,
  customer: { personId: person, name: 'Pat Lee' }, currency: 'USD', amountMinor: 4000, method: 'CASH', reference: null, voided: false, takenBy: 'Front desk', ...o });

test('a desk payment goes to the database with the session subject, the exact key and a closed body; the answer must match it', async () => {
  const key = randomUUID();
  const db = fakeDatabase({ payment: receipt(), bill: bill(), replayed: false });
  const out = await new SchoolPosService(db).recordTuition(req, body(), key);
  assert.equal(out.payment.receiptNumber, 'POS-20261216-0001');
  assert.deepEqual(db.calls, [{ op: 'tuitionRecord', params: ['subject-1', JSON.stringify(body()), key] }]);
  for (const wrong of [{ payment: receipt({ amountMinor: 4001 }), bill: bill(), replayed: false }, { payment: receipt({ customer: { personId: randomUUID(), name: 'X' } }), bill: bill(), replayed: false },
    { payment: receipt(), bill: bill({ invoiceId: randomUUID() }), replayed: false }, { payment: receipt(), bill: bill({ extra: 1 }), replayed: false }])
    await assert.rejects(() => new SchoolPosService(fakeDatabase(wrong)).recordTuition(req, body(), key), status(503, 'POS_UNAVAILABLE'));
});

test('bad desk payments never reach the database', async () => {
  const db = fakeDatabase({});
  const service = new SchoolPosService(db);
  for (const bad of [body({ method: 'BANK_TRANSFER' }), body({ amountMinor: 0 }), body({ currency: 'usd' }), body({ reference: ' x' }), { ...body(), extra: 1 }, body({ invoiceId: 'nope' })])
    await assert.rejects(() => service.recordTuition(req, bad, randomUUID()), status(400, 'POS_INVALID'));
  await assert.rejects(() => service.recordTuition(req, body(), 'not-a-key'), status(400, 'POS_INVALID'));
  assert.equal(db.calls.length, 0);
});

test('database refusals become exact answers; a card payment race reads like the pre-check', async () => {
  const cases = [['POS_BILL_CHANGED', '40001', 409], ['POS_BILL_CARD_PAYMENT_OPEN', '40001', 409], ['SCHOOL_PAY_CHARGE_IN_PROGRESS', '55000', 409],
    ['PARENT_INVOICE_PAY_IN_PROGRESS', '55000', 409], ['POS_TUITION_TOO_MUCH', '22023', 400], ['POS_NOT_FOUND', 'P0002', 404], ['POS_FORBIDDEN', '42501', 403],
    ['POS_SALE_ALREADY_ASSIGNED', '40001', 409], ['POS_KEY_REUSED', '23505', 409]];
  for (const [message, code, http] of cases) {
    const expected = message.endsWith('_IN_PROGRESS') ? 'POS_BILL_CARD_PAYMENT_OPEN' : message;
    await assert.rejects(() => new SchoolPosService(fakeDatabase(sqlError(message, code))).recordTuition(req, body(), randomUUID()), (e) => {
      status(http, expected)(e); if (http === 409) assert.equal(e.getResponse().outcome, 'NOT_SUBMITTED'); return true; });
  }
  await assert.rejects(() => new SchoolPosService(fakeDatabase(sqlError('SCHOOL_PAY_CHARGE_IN_PROGRESS', 'XX000'))).recordTuition(req, body(), randomUUID()), status(503, 'POS_UNAVAILABLE'));
});

test('the bills read names the school and contact and must answer for that contact with open bills only', async () => {
  const db = fakeDatabase({ personId: person, name: 'Pat Lee', bills: [bill({ paidMinor: 0, balanceMinor: 10000, version: 1 })] });
  assert.equal((await new SchoolPosService(db).tuition(req, school, person)).bills.length, 1);
  assert.deepEqual(db.calls, [{ op: 'tuition', params: ['subject-1', school, person] }]);
  for (const wrong of [{ personId: randomUUID(), name: 'Pat Lee', bills: [] }, { personId: person, name: 'Pat Lee', bills: [bill({ status: 'PAID', paidMinor: 10000, balanceMinor: 0 })] }])
    await assert.rejects(() => new SchoolPosService(fakeDatabase(wrong)).tuition(req, school, person), status(503, 'POS_UNAVAILABLE'));
  await assert.rejects(() => new SchoolPosService(fakeDatabase({})).tuition(req, school, 'x'), status(400, 'POS_INVALID'));
});

test('receipts read checks the date range; assign sends a closed body and the receipt must carry that contact', async () => {
  const db = fakeDatabase({ from: '2026-12-16', to: '2026-12-16', payments: [receipt({ voided: true })] });
  assert.equal((await new SchoolPosService(db).tuitionPayments(req, school, '2026-12-16', '2026-12-16')).payments[0].voided, true);
  await assert.rejects(() => new SchoolPosService(fakeDatabase({})).tuitionPayments(req, school, '2026-12-16', '2026-12-01'), status(400, 'POS_INVALID'));
  const key = randomUUID(), input = { schoolId: school, saleId: sale, personId: person };
  const wrongSale = fakeDatabase({ sale: { saleId: sale }, replayed: false });
  await assert.rejects(() => new SchoolPosService(wrongSale).assign(req, input, key), status(503, 'POS_UNAVAILABLE'));
  assert.deepEqual(wrongSale.calls, [{ op: 'assign', params: ['subject-1', JSON.stringify(input), key] }]);
  await assert.rejects(() => new SchoolPosService(fakeDatabase({})).assign(req, { ...input, walkInName: null }, key), status(400, 'POS_INVALID'));
});
