const { test } = require('node:test');
const assert = require('node:assert/strict');
const { SimpleInvoiceService } = require('../dist/billing/simple-invoice.service.js');
const { InvoiceDeliveryRecordHumanUiGuard } = require('../dist/billing/membership-activation-human-ui.guard.js');

// 0789: tax on the create command and the delivery history calls.
const ORG = '11111111-1111-4111-8111-111111111111', SCHOOL = '22222222-2222-4222-8222-222222222222';
const INV = '33333333-3333-4333-8333-333333333333', ACCOUNT = '44444444-4444-4444-8444-444444444444', PERSON = '55555555-5555-4555-8555-555555555555';
const MSG = '66666666-6666-4666-8666-666666666666';
const input = { billingAccountId: ACCOUNT, dueDate: '2026-12-03', issue: true, tax: { label: 'Sales tax', rateBp: 775 },
  items: [{ description: 'Monthly tuition', quantity: 1, unitAmountMinor: 12900, taxable: true }, { description: 'Belt test fee', quantity: 2, unitAmountMinor: 500, taxable: false }] };
const detail = (over = {}) => ({
  invoice: { invoiceId: INV, billingAccountId: ACCOUNT, membershipId: null, payerName: 'Jordan Rivera', status: 'ISSUED', version: 2, currency: 'USD', totalMinor: 14900, paidMinor: 0,
    balanceMinor: 14900, dueAt: '2026-12-04T07:59:59.000Z', overdue: false, createdAt: '2026-11-19T05:00:00.000Z' },
  number: '33333333', localToday: '2026-11-18', timezone: 'America/Los_Angeles', canIssue: true,
  items: [{ position: 1, description: 'Monthly tuition', quantity: 1, unitAmountMinor: 12900, amountMinor: 12900, taxable: true },
    { position: 2, description: 'Belt test fee', quantity: 2, unitAmountMinor: 500, amountMinor: 1000 }],
  note: null, billTo: { personId: PERSON, name: 'Jordan Rivera', email: null, phone: null }, from: { schoolName: 'Example Dojo', addressLines: [], phone: null, email: null },
  howToPay: { inApp: false, otherWays: null }, tax: { label: 'Sales tax', rateBp: 775, taxableMinor: 12900, amountMinor: 1000 }, ...over });
const delivery = { messageId: MSG, channel: 'EMAIL', recordedAt: '2026-11-19T18:00:00.000Z', status: 'QUEUED', failureCode: null };
const context = (over = {}) => ({ organizationId: ORG, schoolId: SCHOOL, principalId: PERSON, principalType: 'HUMAN_USER', requestId: INV, correlationId: INV,
  idempotencyKey: 'key-1', source: 'HUMAN_UI', externalSubject: 'staff-subject', ...over });
function fakes(answer) {
  const calls = [];
  const client = { async query(sql, values) { calls.push([sql, values]); if (/hon\.(create_simple_invoice|record_invoice_delivery|read_school_invoice_deliveries)/.test(sql)) {
    if (answer instanceof Error) throw answer; return { rows: [{ data: answer }] }; } return { rows: [] }; } };
  const database = { withTenantTransaction: async (_c, fn) => fn(client), withTenantReadOnlyTransaction: async (_c, fn) => fn(client) };
  return { service: new SimpleInvoiceService(database), calls };
}
const code = (e) => e.getResponse().code;

test('create with tax: the tax is sent to the database and the receipt must carry exactly that tax', async () => {
  const { service, calls } = fakes({ receipt: detail(), replayed: false });
  assert.equal((await service.create(context(), input)).invoice.tax.amountMinor, 1000);
  assert.deepEqual(JSON.parse(calls.find(([sql]) => sql.includes('create_simple_invoice'))[1][1]).tax, { label: 'Sales tax', rateBp: 775 });
  for (const bad of [detail({ tax: undefined }), detail({ tax: { label: 'VAT', rateBp: 775, taxableMinor: 12900, amountMinor: 1000 } })]) {
    const body = JSON.parse(JSON.stringify(bad));
    await assert.rejects(fakes({ receipt: body, replayed: false }).service.create(context(), input), (e) => code(e) === 'SIMPLE_INVOICES_UNAVAILABLE');
  }
  await assert.rejects(fakes({ receipt: detail(), replayed: false }).service.create(context(), { ...input, tax: { label: 'Sales tax', rateBp: 9000 } }), (e) => code(e) === 'VALIDATION_FAILED');
});

test('deliveries: a read with no key; a record with the key-less database call, the invoice and message, and a matching receipt', async () => {
  const read = fakes({ invoiceId: INV, deliveries: [delivery] });
  assert.equal((await read.service.deliveries(context({ idempotencyKey: '' }), INV)).deliveries.length, 1);
  await assert.rejects(read.service.deliveries(context(), INV), (e) => code(e) === 'IDEMPOTENCY_KEY_NOT_ACCEPTED');
  const rec = fakes({ invoiceId: INV, delivery, replayed: false });
  assert.equal((await rec.service.recordDelivery(context(), INV, { messageId: MSG })).delivery.messageId, MSG);
  const call = rec.calls.find(([sql]) => sql.includes('record_invoice_delivery'));
  assert.deepEqual([call[1][0], JSON.parse(call[1][1])], ['staff-subject', { invoiceId: INV, messageId: MSG }]);
  await assert.rejects(fakes({ invoiceId: INV, delivery: { ...delivery, messageId: PERSON }, replayed: false }).service.recordDelivery(context(), INV, { messageId: MSG }),
    (e) => code(e) === 'SIMPLE_INVOICES_UNAVAILABLE');
  for (const bad of [{}, { messageId: 'x' }, { messageId: MSG, extra: 1 }]) {
    const f = fakes({});
    await assert.rejects(f.service.recordDelivery(context(), INV, bad), (e) => code(e) === 'VALIDATION_FAILED'); assert.equal(f.calls.length, 0);
  }
  await assert.rejects(fakes({}).service.recordDelivery(context({ idempotencyKey: '' }), INV, { messageId: MSG }), (e) => code(e) === 'IDEMPOTENCY_KEY_REQUIRED');
  await assert.rejects(fakes(Object.assign(new Error('INVOICE_DELIVERY_NOT_RECORDABLE'), { code: '22023' })).service.recordDelivery(context(), INV, { messageId: MSG }),
    (e) => e.getStatus() === 409 && code(e) === 'INVOICE_DELIVERY_NOT_RECORDABLE');
  assert.equal(new InvoiceDeliveryRecordHumanUiGuard().command, 'billing.invoice.delivery.record');
});
