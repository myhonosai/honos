const { test } = require('node:test');
const assert = require('node:assert/strict');
const contracts = require('@hon/contracts');
const { ParentAutoAlertsService, translateParentAutoAlertError } = require('../dist/announcements/parent-auto-alerts.service.js');

// 0800 automatic parent app alerts: four switches, closed inputs and exact projections; nothing is sent from the API.
const A = '11111111-1111-4111-8111-111111111111', B = '22222222-2222-4222-8222-222222222222', C = '33333333-3333-4333-8333-333333333333';
const off = { invoiceIssued: false, paymentReceived: false, beltResult: false, classReminder: false };
const sent = { invoiceIssued: 0, paymentReceived: 2, beltResult: 0, classReminder: 5 };
const settings = (patch = {}) => ({ ...off, version: 0, updatedAt: null, sentLast7Days: { ...off, ...sent }, ...patch });

test('0800 switch input is closed', () => {
  const input = { ...off, classReminder: true, expectedVersion: 0 };
  assert.deepEqual(contracts.validateSetParentAutoAlertSettingsInput(input), input);
  for (const bad of [{ ...off }, { ...input, classReminder: 'yes' }, { ...input, expectedVersion: -1 }, { ...input, expectedVersion: 1.5 }, { ...input, extra: true }, null, []]) {
    assert.throws(() => contracts.validateSetParentAutoAlertSettingsInput(bad), undefined, JSON.stringify(bad));
  }
});

test('0800 settings are verified exactly, and a save must answer the switches asked for', () => {
  assert.deepEqual(contracts.verifyParentAutoAlertSettings(settings()), settings());
  const saved = settings({ classReminder: true, version: 1, updatedAt: '2026-12-16T00:00:00.000Z' });
  assert.deepEqual(contracts.verifyParentAutoAlertSettings(saved, { ...off, classReminder: true, expectedVersion: 0 }), saved);
  assert.throws(() => contracts.verifyParentAutoAlertSettings(saved, { ...off, expectedVersion: 0 }));
  assert.throws(() => contracts.verifyParentAutoAlertSettings(saved, { ...off, classReminder: true, expectedVersion: 1 }));
  for (const bad of [settings({ classReminder: true }), settings({ updatedAt: '2026-12-16T00:00:00.000Z' }), settings({ version: 1 }),
    settings({ sentLast7Days: { ...sent, beltResult: -1 } }), settings({ sentLast7Days: { ...sent, refunds: 1 } }), { ...settings(), schoolId: A }]) {
    assert.throws(() => contracts.verifyParentAutoAlertSettings(bad), undefined, JSON.stringify(bad));
  }
});

test('0800 service refuses before any database call', async () => {
  let calls = 0;
  const database = new Proxy({}, { get: () => () => { calls += 1; throw new Error('database must not be reached'); } });
  const service = new ParentAutoAlertsService(database);
  const staff = { organizationId: A, schoolId: B, principalId: C, principalType: 'HUMAN_USER', source: 'HUMAN_UI', externalSubject: 'subject', requestId: A, correlationId: A, idempotencyKey: 'k' };
  await assert.rejects(() => service.read(staff), (e) => e.response.code === 'IDEMPOTENCY_KEY_NOT_ACCEPTED');
  await assert.rejects(() => service.read({ ...staff, idempotencyKey: '', source: 'AI_AGENT' }), (e) => e.response.code === 'HUMAN_COMMAND_REQUIRED');
  await assert.rejects(() => service.read({ ...staff, idempotencyKey: '', externalSubject: '' }), (e) => e.response.code === 'PARENT_ALERTS_FORBIDDEN');
  await assert.rejects(() => service.set({ ...staff, idempotencyKey: '' }, { ...off, expectedVersion: 0 }), (e) => e.response.code === 'IDEMPOTENCY_KEY_REQUIRED');
  await assert.rejects(() => service.set({ ...staff, delegatedByPrincipalId: A }, { ...off, expectedVersion: 0 }), (e) => e.response.code === 'HUMAN_COMMAND_REQUIRED');
  await assert.rejects(() => service.set(staff, { ...off }), (e) => e.response.code === 'VALIDATION_FAILED');
  assert.equal(calls, 0);
});

test('0800 database errors map to closed codes', () => {
  const code = (message, sqlState) => { try { translateParentAutoAlertError(Object.assign(new Error(message), { code: sqlState })); } catch (e) { return [e.getStatus(), e.response.code]; } };
  assert.deepEqual(code('VERSION_CONFLICT', '40001'), [409, 'VERSION_CONFLICT']);
  assert.deepEqual(code('PARENT_ALERTS_FORBIDDEN', '42501'), [403, 'PARENT_ALERTS_FORBIDDEN']);
  assert.deepEqual(code('anything', '42501'), [403, 'PARENT_ALERTS_FORBIDDEN']);
  assert.deepEqual(code('VALIDATION_FAILED', '22023'), [400, 'VALIDATION_FAILED']);
  assert.deepEqual(code('connection lost', '08006'), [503, 'PARENT_ALERTS_UNAVAILABLE']);
});
