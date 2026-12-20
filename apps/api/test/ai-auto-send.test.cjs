const { test } = require('node:test'); const assert = require('node:assert/strict');
const { AiAutoSendController } = require('../dist/ai-auto-send/ai-auto-send.controller.js');
const { AiAutoSendService } = require('../dist/ai-auto-send/ai-auto-send.service.js');
const { validateAiAutoSendInput, verifyAiAutoSendSettings, validateChadAutoSend, validateMayaAutoSend, splitAutoSend } = require('@hon/contracts');

const org = '11111111-1111-4111-8111-111111111111', school = '22222222-2222-4222-8222-222222222222';
const settings = { enabled: true, version: 2, changedAt: '2026-12-20T08:00:00.000Z', changedBy: 'Sample Owner', canChange: true };
const request = (query = {}) => ({ honIdentity: { externalSubject: 'unit-subject' }, query });

test('the switch, the change and both "send automatically" choices are closed', () => {
  assert.deepEqual(verifyAiAutoSendSettings(settings), settings);
  for (const bad of [{ ...settings, extra: 1 }, { ...settings, enabled: 'yes' }, { ...settings, version: -1 }, { ...settings, changedAt: 'today' }]) assert.throws(() => verifyAiAutoSendSettings(bad));
  assert.deepEqual(validateAiAutoSendInput({ enabled: true, expectedVersion: 0 }), { enabled: true, expectedVersion: 0 });
  for (const bad of [{ enabled: true }, { enabled: 1, expectedVersion: 0 }, { enabled: true, expectedVersion: 1.5 }, { enabled: true, expectedVersion: 0, schoolId: school }]) assert.throws(() => validateAiAutoSendInput(bad));
  assert.deepEqual(validateChadAutoSend({ channel: 'SMS', sendAt: null }), { channel: 'SMS', sendAt: null });
  for (const bad of [{ channel: 'FAX', sendAt: null }, { channel: 'SMS' }, { channel: 'EMAIL', sendAt: 'tomorrow' }, { channel: 'SMS', sendAt: null, to: 'x' }]) assert.throws(() => validateChadAutoSend(bad));
  assert.deepEqual(validateMayaAutoSend({ recipient: 'BILLING_CONTACT', sendAt: '2026-12-21T17:00:00.000Z' }).recipient, 'BILLING_CONTACT');
  for (const bad of [{ recipient: 'ANYONE', sendAt: null }, { recipient: 'STUDENT' }, null]) assert.throws(() => validateMayaAutoSend(bad));
  assert.deepEqual(splitAutoSend({ a: 1 }), { rest: { a: 1 }, autoSend: undefined });
  assert.deepEqual(splitAutoSend({ a: 1, autoSend: { channel: 'SMS', sendAt: null } }), { rest: { a: 1 }, autoSend: { channel: 'SMS', sendAt: null } });
});

test('reading takes no key; changing needs one and the owner permission; scope must match the URL', async () => {
  const asked = []; const service = { read: async () => settings, set: async (_c, input) => ({ settings, replayed: false, input }) };
  const database = { resolveAuthorizedScope: async (_s, schoolId, permission) => { asked.push(permission); return permission === 'retention.review.read' || permission === 'ai.auto_send.configure' ? { organizationId: org, schoolId } : null; } };
  const c = new AiAutoSendController(database, service);
  await assert.rejects(c.read(org, school, 'k', request()), e => e.getResponse().code === 'IDEMPOTENCY_KEY_NOT_ACCEPTED');
  await assert.rejects(c.read(org, school, undefined, request({ x: '1' })), e => e.getResponse().code === 'AI_AUTO_SEND_INVALID');
  assert.deepEqual((await c.read(org, school, undefined, request())).data, settings);
  assert.deepEqual(asked, ['ai.auto_send.configure']);
  await assert.rejects(c.set(org, school, undefined, { enabled: true, expectedVersion: 2 }, request()), e => e.getResponse().code === 'IDEMPOTENCY_KEY_REQUIRED');
  await assert.rejects(c.set(org, school, ' ', { enabled: true, expectedVersion: 2 }, request()), e => e.getResponse().code === 'IDEMPOTENCY_KEY_REQUIRED');
  assert.equal((await c.set(org, school, 'key-1', { enabled: true, expectedVersion: 2 }, request())).data.replayed, false);
  // Staff without the owner permission (only Maya) can read but never change it.
  const staffDb = { resolveAuthorizedScope: async (_s, schoolId, permission) => permission === 'retention.review.read' ? { organizationId: org, schoolId } : null };
  const staff = new AiAutoSendController(staffDb, service);
  assert.equal((await staff.read(org, school, undefined, request())).data.enabled, true);
  await assert.rejects(staff.set(org, school, 'key-2', { enabled: false, expectedVersion: 2 }, request()), e => e.getResponse().code === 'AI_AUTO_SEND_FORBIDDEN');
  // A scope for another organization is refused.
  const other = new AiAutoSendController({ resolveAuthorizedScope: async (_s, schoolId) => ({ organizationId: school, schoolId }) }, service);
  await assert.rejects(other.read(org, school, undefined, request()), e => e.getResponse().code === 'AI_AUTO_SEND_FORBIDDEN');
});

test('the service refuses non-human callers and maps database refusals', async () => {
  const human = { principalType: 'HUMAN_USER', source: 'HUMAN_UI', externalSubject: 'unit-subject', idempotencyKey: 'k' };
  const failing = code => new AiAutoSendService({ withTenantTransaction: async () => { throw Object.assign(new Error(code === '40001' ? 'AI_AUTO_SEND_STALE' : 'x'), { code }); } });
  await assert.rejects(failing('42501').read({ ...human, source: 'AGENT' }), e => e.getResponse().code === 'HUMAN_COMMAND_REQUIRED');
  await assert.rejects(failing('42501').set(human, { enabled: true, expectedVersion: 0 }), e => e.getStatus() === 403);
  await assert.rejects(failing('40001').set(human, { enabled: true, expectedVersion: 0 }), e => e.getStatus() === 409);
  await assert.rejects(failing('XX000').read(human), e => e.getStatus() === 503);
  await assert.rejects(failing('42501').set(human, { enabled: 'on' }), e => e.getResponse().code === 'AI_AUTO_SEND_INVALID');
});
