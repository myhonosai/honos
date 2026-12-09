const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { SchoolSupportService } = require('../dist/support/school-support.service.js');
const contracts = require('@hon/contracts');

// Mocked boundary tests for 0777 Cancel or pause HON OS. The owner-only rule, one open request and the HQ case are proven
// against PostgreSQL by test-school-hon-cancel.mjs.
const scope = { organizationId: randomUUID(), schoolId: randomUUID(), principalId: randomUUID() };
const context = (patch = {}) => ({ ...scope, principalType: 'HUMAN_USER', source: 'HUMAN_UI', requestId: randomUUID(), correlationId: randomUUID(), idempotencyKey: 'cancel-key', externalSubject: 'verified-human', ...patch });
const status = (value, code) => (error) => { assert.equal(error.getStatus(), value); if (code) assert.equal(error.getResponse().code, code); return true; };
const pause = { kind: 'PAUSE', reason: 'SEASONAL', note: null, pauseMonths: 2 };
const record = (patch = {}) => ({ cancelRequestId: randomUUID(), supportRequestId: randomUUID(), kind: 'PAUSE', reason: 'SEASONAL', pauseMonths: 2, pauseMonthlyUsd: 29,
  status: 'OPEN', createdAt: '2026-12-09T22:00:00.000Z', ...patch });
const state = (patch = {}) => ({ canRequest: true, open: null, requests: [], pauseMonthlyUsd: 29, asOf: '2026-12-09T22:00:00.000Z', ...patch });
function fixture(options = {}) {
  const queries = [];
  const db = {
    async transaction(c, work, readOnly) {
      return work({ query: async (sql, args = []) => {
        queries.push({ sql, args, readOnly });
        if (/^SET LOCAL/.test(sql) || /set_config\('app\.hon_source','HUMAN_UI'/.test(sql)) return { rows: [] };
        if (options.error) throw options.error;
        if (/read_school_hon_cancel/.test(sql)) return { rows: [{ data: options.read ?? state() }] };
        if (/request_school_hon_cancel/.test(sql)) return { rows: [{ data: options.save ?? { record: record(), replayed: false } }] };
        throw new Error('Unexpected SQL: ' + sql);
      } });
    },
    withTenantTransaction(c, work) { return this.transaction(c, work, false); },
    withTenantReadOnlyTransaction(c, work) { return this.transaction(c, work, true); },
  };
  return { db, queries };
}

test('contracts: exact input keys, pause needs 1-3 months, others none; state and receipt refuse drift', () => {
  assert.deepEqual(contracts.validateHonCancelInput(pause), pause);
  assert.deepEqual(contracts.validateHonCancelInput({ kind: 'CANCEL', reason: 'CLOSING', note: 'Retiring', pauseMonths: null }).kind, 'CANCEL');
  for (const bad of [{ ...pause, extra: 1 }, { ...pause, pauseMonths: 4 }, { ...pause, pauseMonths: null }, { ...pause, kind: 'TALK' }, { ...pause, reason: 'BORED' },
    { ...pause, note: '' }, { ...pause, note: 'x'.repeat(501) }, (({ note, ...rest }) => rest)(pause)])
    assert.throws(() => contracts.validateHonCancelInput(bad), JSON.stringify(bad));
  assert.equal(contracts.HON_PAUSE_MONTHLY_USD, 29); assert.equal(contracts.HON_CANCEL_COMMAND, 'hon.cancel.request');
  assert.ok(contracts.verifyHonCancelState(state()));
  const open = record();
  assert.ok(contracts.verifyHonCancelState(state({ open, requests: [open, record({ status: 'CLOSED', kind: 'TALK', reason: 'OTHER', pauseMonths: null, pauseMonthlyUsd: null })] })));
  for (const bad of [state({ extra: 1 }), state({ requests: [open] }), state({ canRequest: 'yes' })])
    assert.throws(() => contracts.verifyHonCancelState(bad), JSON.stringify(bad));
  assert.throws(() => contracts.verifyHonCancelRequest({ ...record(), extra: 1 }));
  assert.throws(() => contracts.verifyHonCancelRequest(record({ kind: 'CANCEL' })));
});

test('state is one read-only call; request sends the exact body, key and ids', async () => {
  const f = fixture(), svc = new SchoolSupportService(f.db);
  assert.equal((await svc.cancelState(context({ idempotencyKey: '' }))).pauseMonthlyUsd, 29);
  assert.equal(f.queries.find(q => q.sql.includes('read_school_hon_cancel')).readOnly, true);
  const c = context(), done = await svc.requestCancel(c, pause);
  assert.equal(done.request.kind, 'PAUSE'); assert.equal(done.replayed, false);
  const call = f.queries.find(q => q.sql.includes('request_school_hon_cancel'));
  assert.equal(call.readOnly, false); assert.deepEqual(JSON.parse(call.args[1]), pause); assert.deepEqual(call.args.slice(2), ['cancel-key', c.requestId, c.correlationId]);
});

test('refuses bad input before the database and maps database refusals', async () => {
  const f = fixture(), svc = new SchoolSupportService(f.db);
  await assert.rejects(svc.requestCancel(context(), { ...pause, pauseMonths: 9 }), status(400, 'SUPPORT_INVALID'));
  assert.equal(f.queries.length, 0);
  const open = Object.assign(new Error('HON_CANCEL_ALREADY_OPEN'), { code: '23514' });
  await assert.rejects(new SchoolSupportService(fixture({ error: open }).db).requestCancel(context(), pause), status(409, 'HON_CANCEL_ALREADY_OPEN'));
  const owner = Object.assign(new Error('SUPPORT_FORBIDDEN'), { code: '42501' });
  await assert.rejects(new SchoolSupportService(fixture({ error: owner }).db).requestCancel(context(), pause), status(403, 'SUPPORT_FORBIDDEN'));
  await assert.rejects(new SchoolSupportService(fixture({ save: { record: record({ pauseMonths: 3 }), replayed: false } }).db).requestCancel(context(), pause), status(503));
  await assert.rejects(new SchoolSupportService(fixture({ read: { ...state(), extra: 1 } }).db).cancelState(context({ idempotencyKey: '' })), status(503));
});
