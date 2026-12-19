const { test } = require('node:test');
const assert = require('node:assert/strict');
require('reflect-metadata');
const { GUARDS_METADATA, PATH_METADATA } = require('@nestjs/common/constants');
const { verifyFindMoney } = require('@hon/contracts');
const { FindMoneyController, FindMoneyReadHumanUiGuard, FIND_MONEY_SCOPE_PERMISSIONS } = require('../dist/find-money/find-money.controller.js');
const { FindMoneyService, translateFindMoneyError } = require('../dist/find-money/find-money.service.js');
const { HonIdentityGuard } = require('../dist/foundation/hon-identity.guard.js');

const organizationId = '44444444-4444-4444-8444-444444444444';
const schoolId = '11111111-1111-4111-8111-111111111111';
const principalId = '33333333-3333-4333-8333-333333333333';
const p1 = '22222222-2222-4222-8222-222222222222';
const p2 = '55555555-5555-4555-8555-555555555555';
const m1 = '66666666-6666-4666-8666-666666666666';
const l1 = '77777777-7777-4777-8777-777777777777';
const expectStatus = (expected, code) => error => { assert.equal(error.getStatus(), expected); if (code) assert.equal(error.getResponse().code, code); return true; };

function raw() {
  return {
    schemaVersion: 'FIND_MONEY_V1', asOf: '2026-12-19T18:00:00.000Z', localToday: '2026-12-19', phonesShown: true,
    pastDue: { available: true, count: 1, totals: [{ currency: 'USD', balanceMinor: 5000, count: 1 }],
      items: [{ personId: p1, name: 'Ben Synthetic', balanceMinor: 5000, currency: 'USD', invoiceCount: 1, oldestDueOn: '2026-12-09', daysLate: 10 }] },
    renewals: { available: true, dueCount: 1, lapsedCount: 0,
      items: [{ personId: p1, name: 'Ben Synthetic', membershipId: m1, endsOn: '2026-12-24', daysLeft: 5, status: 'DUE', priceMinor: null, currency: null }] },
    trials: { available: true, count: 1, items: [{ personId: p2, leadId: l1, name: 'Finn Synthetic', trialOn: '2026-12-16', outcome: 'COMPLETED' }] },
    atRisk: { available: false },
    callList: [
      { personId: p1, name: 'Ben Synthetic', phone: '+15550000001', opener: 'COLLECT_BALANCE',
        reasons: [{ kind: 'PAST_DUE', balanceMinor: 5000, currency: 'USD', daysLate: 10 }, { kind: 'RENEWAL_DUE', endsOn: '2026-12-24', daysLeft: 5 }] },
      { personId: p2, name: 'Finn Synthetic', phone: null, opener: 'BOOK_ENROLLMENT_TALK', reasons: [{ kind: 'TRIAL', outcome: 'COMPLETED', trialOn: '2026-12-16' }] },
    ],
  };
}

test('the Find money contract accepts only self-consistent rows', () => {
  const ok = verifyFindMoney(raw());
  assert.equal(ok.callList.length, 2); assert.equal(ok.atRisk.available, false);
  const broken = [
    x => { x.callList[0].opener = 'CHECK_IN'; },                                   // opener follows the first reason
    x => { x.callList.push({ ...x.callList[0] }); },                               // one row per person
    x => { x.callList[1].reasons = [{ kind: 'AT_RISK', level: 'HIGH', score: 70 }]; x.callList[1].opener = 'CHECK_IN'; }, // hidden section
    x => { x.phonesShown = false; },                                               // phones only with the trials (contacts) permission
    x => { x.callList[0].phone = '555'; },
    x => { x.atRisk = { available: false, count: 0 }; },                           // a hidden section carries nothing
    x => { x.pastDue.count = 2; },                                                 // totals add up
    x => { x.renewals.items[0].daysLeft = -1; },                                   // a due renewal is not in the past
    x => { x.pastDue.items[0].email = 'x@example.test'; },
    x => { x.callList[0].reasons = []; },
    x => { x.schemaVersion = 'V2'; },
  ];
  for (const change of broken) { const value = raw(); change(value); assert.throws(() => verifyFindMoney(value)); }
});

test('the route is direct-human guarded and resolves scope from the session, not the URL', async () => {
  assert.equal(Reflect.getMetadata(PATH_METADATA, FindMoneyController), 'organizations/:organizationId/schools/:schoolId/find-money');
  assert.deepEqual(Reflect.getMetadata(GUARDS_METADATA, FindMoneyController), [HonIdentityGuard]);
  assert.deepEqual(Reflect.getMetadata(GUARDS_METADATA, FindMoneyController.prototype.read), [FindMoneyReadHumanUiGuard]);
  const calls = [];
  const database = { resolveAuthorizedScope: async (...args) => { calls.push(args); return args[2] === 'crm.lead.read' ? { organizationId, schoolId, principalId } : undefined; } };
  const findMoney = { read: async (context) => { calls.push(['read', context]); return raw(); } };
  const controller = new FindMoneyController(database, findMoney);
  const request = { honIdentity: { externalSubject: 'verified-subject' } };
  await controller.read(organizationId, schoolId, undefined, {}, request);
  assert.deepEqual(calls.filter((c) => c[0] === 'verified-subject').map((c) => c[2]), FIND_MONEY_SCOPE_PERMISSIONS.slice(0, FIND_MONEY_SCOPE_PERMISSIONS.indexOf('crm.lead.read') + 1));
  const context = calls.find((c) => c[0] === 'read')[1];
  assert.equal(context.source, 'HUMAN_UI'); assert.equal(context.principalId, principalId); assert.equal(context.idempotencyKey, '');
  await assert.rejects(controller.read(organizationId, schoolId, 'key', {}, request), expectStatus(409, 'IDEMPOTENCY_KEY_NOT_ACCEPTED'));
  await assert.rejects(controller.read(organizationId, schoolId, undefined, { x: '1' }, request), expectStatus(400, 'VALIDATION_FAILED'));
  const other = new FindMoneyController({ resolveAuthorizedScope: async () => ({ organizationId: m1, schoolId, principalId }) }, findMoney);
  await assert.rejects(other.read(organizationId, schoolId, undefined, {}, request), expectStatus(403, 'FIND_MONEY_FORBIDDEN'));
  const none = new FindMoneyController({ resolveAuthorizedScope: async () => undefined }, findMoney);
  await assert.rejects(none.read(organizationId, schoolId, undefined, {}, request), expectStatus(403, 'FIND_MONEY_FORBIDDEN'));
});

test('the service refuses delegated or automated callers and maps database refusals', async () => {
  const base = { organizationId, schoolId, principalId, principalType: 'HUMAN_USER', source: 'HUMAN_UI', externalSubject: 's', idempotencyKey: '', requestId: p1, correlationId: p1 };
  const queries = [];
  const database = { withTenantReadOnlyTransaction: async (_context, run) => run({ query: async (sql, values) => { queries.push(sql); return { rows: [{ data: raw() }] }; } }) };
  const service = new FindMoneyService(database);
  assert.equal((await service.read(base)).schemaVersion, 'FIND_MONEY_V1');
  assert.ok(queries.some((sql) => sql.includes("hon.read_school_find_money($1,'{}'::jsonb)")));
  await assert.rejects(service.read({ ...base, source: 'AI_AGENT' }), expectStatus(403, 'HUMAN_UI_REQUIRED'));
  await assert.rejects(service.read({ ...base, actionRequestId: p2 }), expectStatus(403, 'HUMAN_UI_REQUIRED'));
  await assert.rejects(service.read({ ...base, idempotencyKey: 'k' }), expectStatus(409, 'IDEMPOTENCY_KEY_NOT_ACCEPTED'));
  const bad = new FindMoneyService({ withTenantReadOnlyTransaction: async (_c, run) => run({ query: async () => ({ rows: [{ data: { ...raw(), extra: 1 } }] }) }) });
  await assert.rejects(bad.read(base), expectStatus(503, 'FIND_MONEY_UNAVAILABLE'));
  assert.throws(() => translateFindMoneyError({ code: '42501' }), expectStatus(403, 'FIND_MONEY_FORBIDDEN'));
  assert.throws(() => translateFindMoneyError({ code: '40001' }), expectStatus(409, 'FIND_MONEY_CONFLICT'));
  assert.throws(() => translateFindMoneyError({ code: '22023' }), expectStatus(400, 'VALIDATION_FAILED'));
});
