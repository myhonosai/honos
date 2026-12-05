'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');
const { TwilioRestNumberClient, FakeTwilioNumberClient, schoolServiceFriendlyName } = require('../dist/communication/delivery/twilio-numbers.js');
const { SchoolNumberTransferWorker, TRANSFER_CHECK_SECONDS, TRANSFER_RETRY_SECONDS } = require('../dist/communication/delivery/school-number-transfer.js');
const { SchoolNumberTransferService } = require('../dist/communication/delivery/school-number-transfer.service.js');
const { SchoolNumberTransferHqController, validateTransferDecision, validateTransferUpdate } = require('../dist/communication/delivery/school-number-transfer.controller.js');
const { TwilioSubaccountVault, FakeTwilioProvisioningClient, TwilioProvisioningError } = require('../dist/communication/delivery/twilio-subaccounts.js');
const { validateSchoolNumberTransferRequest, verifySchoolNumberTransfer, schoolNumberTransferSupportText } = require('@hon/contracts');

const parent = `AC${'c'.repeat(32)}`;
const losing = `AC${'1'.repeat(32)}`;
const org = '33333333-3333-4333-8333-333333333333';
const school = '44444444-4444-4444-8444-444444444444';
const transferId = '66666666-6666-4666-8666-666666666666';
const lease = '77777777-7777-4777-8777-777777777777';
const phone = '+18055550111';
const origin = 'https://api.hon.example';

function transfer(over = {}) {
  return { transferId, schoolId: school, phoneE164: phone, losingAccountSid: losing, gainingAccountSid: null, status: 'REQUESTED', decisionNote: null,
    decidedAt: null, ownerFiledAt: null, hqFiledAt: null, hqTicket: null, failureCode: null, numberArrived: false, version: 1,
    createdAt: '2026-12-04T05:00:00Z', updatedAt: '2026-12-04T05:00:00Z', ...over };
}
function fakeDatabase(answers = {}) {
  const calls = [];
  const client = {
    async query(sql, values) {
      calls.push({ sql, values });
      if (sql.includes('request_school_number_transfer')) {
        if (answers.error) throw answers.error;
        return { rows: [{ data: transfer({ phoneE164: JSON.parse(values[1]).phoneE164 }) }] };
      }
      if (sql.includes('read_school_number_transfers')) return { rows: [{ data: answers.list ?? { transfers: [transfer()] } }] };
      if (sql.includes('cancel_school_number_transfer')) return { rows: [{ data: transfer({ status: 'CANCELLED', version: 2 }) }] };
      if (sql.includes('mark_school_number_transfer_filed')) return { rows: [{ data: transfer({ status: 'WAITING', ownerFiledAt: '2026-12-04T06:00:00Z', version: 4 }) }] };
      return { rows: [] };
    },
  };
  return { calls, withTenantTransaction: async (_context, fn) => fn(client) };
}
const context = (over = {}) => ({ organizationId: org, schoolId: school, principalId: 'p', principalType: 'HUMAN_USER', source: 'HUMAN_UI',
  externalSubject: 'subject-1', requestId: 'r', correlationId: 'r', idempotencyKey: '', ...over });

function workerStore(claims) {
  const accounts = new Map();
  const recorded = [];
  return {
    recorded, accounts,
    isConfigured: () => true,
    async beginSchoolTwilioAccount(schoolId) {
      const row = accounts.get(schoolId);
      if (row?.accountSid) return { state: 'ACTIVE', accountSid: row.accountSid };
      accounts.set(schoolId, { claim: 'claim-1' });
      return { state: 'CLAIMED', claimToken: 'claim-1' };
    },
    async completeSchoolTwilioAccount(schoolId, _claim, accountSid, sealed, keyId) { accounts.set(schoolId, { accountSid, sealed, keyId }); return { accountSid }; },
    async readTwilioWebhookAccount(accountSid) {
      const [schoolId, row] = [...accounts.entries()].find(([, r]) => r.accountSid === accountSid) ?? [];
      return row ? { schoolId, organizationId: org, sealedAuthToken: row.sealed, vaultKeyId: row.keyId } : null;
    },
    async claimSchoolNumberTransfers() { return claims.splice(0); },
    async recordSchoolNumberTransfer(result) {
      recorded.push(result);
      if (result.leaseToken === 'lost') throw new Error('TRANSFER_LEASE_LOST');
      return { status: result.outcome, version: 2 };
    },
  };
}
const claim = (over = {}) => ({ transferId, leaseToken: lease, schoolId: school, organizationId: org, phoneE164: phone, gainingAccountSid: null, attempt: 1, outcomeUnknown: false, ...over });
const setup = (provisioning, vault) => ({ provisioning, vault: () => vault, origin: () => origin });

test('transfer worker: the first run makes the school subaccount and waits; nothing is bought and Twilio Support is never contacted', async () => {
  const vault = new TwilioSubaccountVault(randomBytes(32), 'test-1');
  const numbers = new FakeTwilioNumberClient();
  const store = workerStore([claim()]);
  const summary = await new SchoolNumberTransferWorker(store, numbers, setup(new FakeTwilioProvisioningClient(), vault)).runOnce();
  assert.deepEqual(summary, { claimed: 1, waiting: 1, connected: 0, failed: 0, unknown: 0, retry: 0, leaseLost: 0 });
  const sub = store.accounts.get(school).accountSid;
  assert.deepEqual(store.recorded[0], { transferId, leaseToken: lease, outcome: 'WAITING', accountSid: sub, waitSeconds: TRANSFER_CHECK_SECONDS });
  assert.equal(TRANSFER_CHECK_SECONDS, 10800);
  assert.deepEqual(numbers.calls, ['findNumber']);
});

test('transfer worker: once Twilio moved the number it gets HON\'s voice URL and the school service, and is recorded CONNECTED', async () => {
  const vault = new TwilioSubaccountVault(randomBytes(32), 'test-1');
  const numbers = new FakeTwilioNumberClient();
  const claims = [claim()];
  const store = workerStore(claims);
  const worker = new SchoolNumberTransferWorker(store, numbers, setup(new FakeTwilioProvisioningClient(), vault));
  await worker.runOnce();
  const sub = store.accounts.get(school).accountSid;
  const numberSid = numbers.arrive(sub, phone);
  claims.push(claim({ gainingAccountSid: sub }));
  assert.equal((await worker.runOnce()).connected, 1);
  const result = store.recorded[1];
  assert.equal(result.outcome, 'CONNECTED');
  assert.equal(result.numberSid, numberSid);
  assert.equal(result.accountSid, sub);
  assert.equal(numbers.voiceUrls.get(numberSid), `${origin}/v1/communications/webhooks/twilio/voice`);
  const service = numbers.services.get(sub).get(schoolServiceFriendlyName(school));
  assert.equal(result.serviceSid, service.sid);
  assert.ok(service.numbers.has(numberSid));
  assert.ok(!numbers.calls.includes('buy'), 'a transfer never buys');
});

test('transfer worker: a lost add is UNKNOWN; the next run reuses the service and finishes without duplicates', async () => {
  const vault = new TwilioSubaccountVault(randomBytes(32), 'test-1');
  const numbers = new FakeTwilioNumberClient({ lose: ['service', 'add'] });
  const claims = [claim()];
  const store = workerStore(claims);
  const worker = new SchoolNumberTransferWorker(store, numbers, setup(new FakeTwilioProvisioningClient(), vault));
  await worker.runOnce();
  const sub = store.accounts.get(school).accountSid;
  numbers.arrive(sub, phone);
  for (let i = 0; i < 3; i += 1) { claims.push(claim({ gainingAccountSid: sub, attempt: i + 1, outcomeUnknown: i > 0 })); await worker.runOnce(); }
  assert.deepEqual(store.recorded.map((r) => r.outcome), ['WAITING', 'UNKNOWN', 'UNKNOWN', 'CONNECTED']);
  assert.equal(numbers.calls.filter((c) => c === 'createService').length, 1);
  assert.equal(numbers.calls.filter((c) => c === 'addNumber').length, 1);
});

test('transfer worker: switch off, missing vault or origin claims nothing and calls Twilio zero times', async () => {
  const vault = new TwilioSubaccountVault(randomBytes(32), 'test-1');
  for (const [numbers, provisioning, v, o] of [
    [new FakeTwilioNumberClient({ ready: false }), new FakeTwilioProvisioningClient(), vault, origin],
    [new FakeTwilioNumberClient(), { readiness: () => 'CONFIGURATION_REQUIRED' }, vault, origin],
    [new FakeTwilioNumberClient(), new FakeTwilioProvisioningClient(), null, origin],
    [new FakeTwilioNumberClient(), new FakeTwilioProvisioningClient(), vault, undefined],
  ]) {
    const claims = [claim()];
    const summary = await new SchoolNumberTransferWorker(workerStore(claims), numbers, { provisioning, vault: () => v, origin: () => o }).runOnce();
    assert.equal(summary.claimed, 0);
    assert.equal(claims.length, 1, 'nothing was claimed');
    assert.deepEqual(numbers.calls, []);
  }
});

test('transfer worker: Twilio unreachable is RETRY in 15 minutes; a refusal is FAILED; another subaccount is a mismatch; a lost lease is counted', async () => {
  const vault = new TwilioSubaccountVault(randomBytes(32), 'test-1');
  const numbers = new FakeTwilioNumberClient();
  numbers.findIncomingNumber = async () => { throw new TwilioProvisioningError('RETRYABLE', 'PROVIDER_UNREACHABLE'); };
  let store = workerStore([claim()]);
  await new SchoolNumberTransferWorker(store, numbers, setup(new FakeTwilioProvisioningClient(), vault)).runOnce();
  assert.deepEqual(store.recorded[0], { transferId, leaseToken: lease, outcome: 'RETRY', failureCode: 'PROVIDER_UNREACHABLE', waitSeconds: TRANSFER_RETRY_SECONDS });
  numbers.findIncomingNumber = async () => { throw new TwilioProvisioningError('FAILED', 'PROVIDER_REJECTED'); };
  store = workerStore([claim()]);
  await new SchoolNumberTransferWorker(store, numbers, setup(new FakeTwilioProvisioningClient(), vault)).runOnce();
  assert.equal(store.recorded[0].outcome, 'FAILED');
  assert.equal(store.recorded[0].failureCode, 'PROVIDER_REJECTED');
  assert.match(store.recorded[0].accountSid, /^AC[0-9a-f]{32}$/);
  store = workerStore([claim({ gainingAccountSid: `AC${'9'.repeat(32)}` })]);
  await new SchoolNumberTransferWorker(store, new FakeTwilioNumberClient(), setup(new FakeTwilioProvisioningClient(), vault)).runOnce();
  assert.deepEqual(store.recorded[0], { transferId, leaseToken: lease, outcome: 'FAILED', failureCode: 'TWILIO_ACCOUNT_MISMATCH' });
  store = workerStore([claim({ leaseToken: 'lost' })]);
  assert.equal((await new SchoolNumberTransferWorker(store, new FakeTwilioNumberClient(), setup(new FakeTwilioProvisioningClient(), vault)).runOnce()).leaseLost, 1);
});

test('REST number client: configureNumber sets only HON\'s voice URL on the moved number; switched off it calls nothing', async () => {
  const sent = [];
  const transport = async (url, init) => { sent.push({ url, init }); return new Response(JSON.stringify({ sid: `PN${'a'.repeat(32)}` }), { status: 200 }); };
  const env = { TWILIO_ACCOUNT_SID: parent, TWILIO_AUTH_TOKEN: 'parent-token', HON_TWILIO_PROVISIONING_APPROVED: 'true' };
  const sub = { accountSid: `AC${'b'.repeat(32)}`, authToken: 'sub-token' };
  await new TwilioRestNumberClient(() => env, transport).configureNumber(sub, `PN${'a'.repeat(32)}`, `${origin}/v1/communications/webhooks/twilio/voice`);
  assert.equal(sent[0].url, `https://api.twilio.com/2010-04-01/Accounts/${sub.accountSid}/IncomingPhoneNumbers/PN${'a'.repeat(32)}.json`);
  assert.equal(sent[0].init.method, 'POST');
  assert.deepEqual(Object.fromEntries(new URLSearchParams(sent[0].init.body)), { VoiceUrl: `${origin}/v1/communications/webhooks/twilio/voice`, VoiceMethod: 'POST' });
  await assert.rejects(new TwilioRestNumberClient(() => env, transport).configureNumber(sub, 'PN1', 'x'), (e) => e.code === 'INVALID_NUMBER');
  await assert.rejects(new TwilioRestNumberClient(() => ({ ...env, HON_TWILIO_PROVISIONING_APPROVED: 'false' }), transport).configureNumber(sub, `PN${'a'.repeat(32)}`, 'x'),
    (e) => e.code === 'PROVISIONING_NOT_READY');
  assert.equal(sent.length, 1);
});

test('owner request: exact body only, sent to the 0743 function with the key; nothing calls Twilio', async () => {
  const good = { phoneE164: phone, losingAccountSid: losing, confirmed: true };
  assert.deepEqual(validateSchoolNumberTransferRequest(good), good);
  for (const bad of [null, {}, { ...good, confirmed: false }, { ...good, confirmed: 'true' }, { ...good, losingAccountSid: 'AC12' }, { ...good, losingAccountSid: `AC${'A'.repeat(32)}` },
    { ...good, phoneE164: '8055550111' }, { ...good, schoolId: school }]) assert.throws(() => validateSchoolNumberTransferRequest(bad));
  const database = fakeDatabase();
  const service = new SchoolNumberTransferService(database);
  const result = await service.request(context({ idempotencyKey: 'transfer-key-1' }), good);
  assert.equal(result.status, 'REQUESTED');
  const call = database.calls.find((c) => c.sql.includes('request_school_number_transfer'));
  assert.deepEqual(call.values, ['subject-1', JSON.stringify(good), 'transfer-key-1']);
  await assert.rejects(service.request(context({ idempotencyKey: 'transfer-key-1' }), { ...good, confirmed: false }), (e) => e.getResponse().code === 'INVALID_NUMBER_TRANSFER');
  await assert.rejects(service.request(context(), good), (e) => e.getResponse().code === 'SENDER_MANAGE_FORBIDDEN');
  const before = database.calls.length;
  service.parentAccountSid = () => losing;
  await assert.rejects(service.request(context({ idempotencyKey: 'transfer-key-p' }), good), (e) => e.getResponse().code === 'NUMBER_ALREADY_IN_HON');
  assert.equal(database.calls.length, before, 'HON\'s parent account is refused before the database');
  await assert.rejects(service.request(context({ idempotencyKey: 'k1', principalType: 'AI_AGENT' }), good), (e) => e.getStatus() === 403);
});

test('owner request: database refusals become clear answers; list, cancel and filed are verified', async () => {
  const refuse = (message, code) => new SchoolNumberTransferService(fakeDatabase({ error: Object.assign(new Error(message), { code }) }))
    .request(context({ idempotencyKey: 'transfer-key-2' }), { phoneE164: phone, losingAccountSid: losing, confirmed: true });
  await assert.rejects(refuse('NUMBER_ALREADY_IN_HON', '55000'), (e) => e.getStatus() === 409 && e.getResponse().code === 'NUMBER_ALREADY_IN_HON');
  await assert.rejects(refuse('NUMBER_ORDER_OPEN', '55000'), (e) => e.getResponse().code === 'NUMBER_ORDER_OPEN');
  await assert.rejects(refuse('SENDER_MANAGE_FORBIDDEN', '42501'), (e) => e.getStatus() === 403);
  await assert.rejects(refuse('boom', 'XX000'), (e) => e.getStatus() === 503);
  const service = new SchoolNumberTransferService(fakeDatabase());
  assert.equal((await service.list(context())).length, 1);
  assert.equal((await service.cancel(context({ idempotencyKey: 'transfer-key-3' }), transferId, { expectedVersion: 1 })).status, 'CANCELLED');
  assert.ok((await service.markFiled(context({ idempotencyKey: 'transfer-key-4' }), transferId, { expectedVersion: 3 })).ownerFiledAt);
  await assert.rejects(service.cancel(context({ idempotencyKey: 'transfer-key-5' }), transferId, { expectedVersion: 0 }), (e) => e.getStatus() === 400);
  await assert.rejects(new SchoolNumberTransferService(fakeDatabase({ list: { transfers: [{ ...transfer(), extra: 1 }] } })).list(context()), (e) => e.getStatus() === 503);
});

test('contracts: the transfer shape is strict and the support text names both accounts only once HON made its account', () => {
  assert.deepEqual(verifySchoolNumberTransfer(transfer()), transfer());
  assert.throws(() => verifySchoolNumberTransfer({ ...transfer(), gainingAccountSid: 'AC1' }));
  assert.throws(() => verifySchoolNumberTransfer({ ...transfer(), status: 'MOVING' }));
  assert.equal(schoolNumberTransferSupportText(transfer()), null);
  const gaining = `AC${'b'.repeat(32)}`;
  const text = schoolNumberTransferSupportText(transfer({ gainingAccountSid: gaining }));
  assert.ok(text.includes(phone) && text.includes(losing) && text.includes(gaining));
});

test('HQ: decide and update take exact inputs and go to the 0743 functions; refusals are translated', async () => {
  assert.deepEqual(validateTransferDecision({ decision: 'APPROVE', expectedVersion: 1 }), { decision: 'APPROVE', expectedVersion: 1 });
  assert.throws(() => validateTransferDecision({ decision: 'REJECT', expectedVersion: 1 }), (e) => e.getResponse().code === 'REJECTION_NOTE_REQUIRED');
  assert.deepEqual(validateTransferUpdate({ action: 'FILED', value: ' TW-123 ', expectedVersion: 4 }), { action: 'FILED', value: 'TW-123', expectedVersion: 4 });
  for (const bad of [{ action: 'FILED', value: 'bad ticket!', expectedVersion: 1 }, { action: 'GIVE_UP', value: ' ', expectedVersion: 1 }, { action: 'DONE', value: 'x', expectedVersion: 1 },
    { action: 'FILED', value: 'T1', expectedVersion: 0 }, { action: 'FILED', value: 'T1', expectedVersion: 1, extra: 1 }]) assert.throws(() => validateTransferUpdate(bad));
  const calls = [];
  const database = { callSaasBilling: async (name, params) => { calls.push([name, params]); if (params[2] === 'GIVE_UP') throw Object.assign(new Error('NUMBER_TRANSFER_NOT_WAITING'), { code: '55000' }); return { ok: true }; } };
  const controller = new SchoolNumberTransferHqController(database);
  const req = { honIdentity: { externalSubject: 'hq-subject' } };
  await controller.decide(req, transferId, { decision: 'APPROVE', expectedVersion: 1 });
  await controller.update(req, transferId, { action: 'FILED', value: 'TW-123', expectedVersion: 4 });
  assert.deepEqual(calls, [['decideSchoolNumberTransfer', ['hq-subject', transferId, 'APPROVE', null, '1']], ['updateSchoolNumberTransfer', ['hq-subject', transferId, 'FILED', 'TW-123', '4']]]);
  await assert.rejects(controller.update(req, transferId, { action: 'GIVE_UP', value: 'declined', expectedVersion: 4 }), (e) => e.getResponse().code === 'NUMBER_TRANSFER_NOT_WAITING');
  await assert.rejects(controller.list(req, 'MOVING'), (e) => e.getStatus() === 400);
  await assert.rejects(controller.decide({}, transferId, { decision: 'APPROVE', expectedVersion: 1 }), (e) => e.getStatus() === 403);
});
