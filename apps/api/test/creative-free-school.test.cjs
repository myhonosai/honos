const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { request: httpRequest } = require('node:http');
require('reflect-metadata');
const { Test } = require('@nestjs/testing');
const { json } = require('express');
const { CreativeFreeSchoolHqController, CreativeFreeSchoolService } = require('../dist/saas-billing/creative-free-school.controller.js');
const { SaasBillingService } = require('../dist/saas-billing/saas-billing.service.js');
const { SaasCommandGuard, SaasReadGuard } = require('../dist/saas-billing/saas-billing.guards.js');
const { HonIdentityGuard } = require('../dist/foundation/hon-identity.guard.js');
const { RuntimeDatabaseService } = require('../dist/foundation/runtime-database.service.js');
const contracts = require('@hon/contracts');

// 0726 Creative Studio on free-access schools: the HQ owner mode (OFF, HQ_CREDITS, HON_OWN) is a closed HQ human command.
const U = () => randomUUID(), T = '2026-11-01T00:00:00.000Z', T2 = '2026-12-01T00:00:00.000Z';
const REASON = 'HON own school, no creative credit limit';
const input = (patch = {}) => ({ schoolId: U(), mode: 'HON_OWN', reason: REASON, expectedVersion: 0, ...patch });
const status = (patch = {}) => ({ organizationId: U(), schoolId: U(), exceptionId: U(), schoolName: 'Synthetic Dojo', exceptionStartsAt: T, exceptionExpiresAt: T2,
  mode: 'OFF', modeLive: false, programActive: false, grantedCreditsAvailable: 0, version: 0, reason: null, updatedAt: null, ...patch });
const on = (patch = {}) => status({ mode: 'HQ_CREDITS', modeLive: true, version: 1, reason: REASON, updatedAt: T, grantedCreditsAvailable: 1500, ...patch });
const list = (schools, patch = {}) => ({ schools, asOf: T, ...patch });

test('0726 contracts: three modes, a reason, a version; consistent rows; HON_OWN lot and balance shapes', () => {
  assert.deepEqual(contracts.CREATIVE_FREE_SCHOOL_MODES, ['OFF', 'HQ_CREDITS', 'HON_OWN']);
  for (const mode of contracts.CREATIVE_FREE_SCHOOL_MODES) assert.equal(contracts.validateCreativeFreeSchoolInput(input({ mode })).mode, mode);
  for (const bad of [{ schoolId: 'school' }, { mode: 'UNLIMITED' }, { mode: null }, { reason: 'short' }, { reason: ` ${REASON}` }, { expectedVersion: -1 },
    { organizationId: U() }, { credits: 100 }])
    assert.throws(() => contracts.validateCreativeFreeSchoolInput(input(bad)), JSON.stringify(bad));
  assert.equal(contracts.validateCreativeFreeSchoolList(list([status(), on(), on({ mode: 'HON_OWN' }), status({ mode: 'HON_OWN', version: 2, reason: REASON, updatedAt: T })])).schools.length, 4);
  for (const bad of [status({ modeLive: true }), on({ mode: 'OFF' }), status({ version: 1 }), status({ reason: REASON }), status({ mode: 'HQ_CREDITS' }),
    status({ grantedCreditsAvailable: -1 }), status({ exceptionExpiresAt: T }), { ...status(), extra: 1 }, status({ schoolName: '' })])
    assert.throws(() => contracts.validateCreativeFreeSchoolList(list([bad])), JSON.stringify(bad));
  const dup = status(); assert.throws(() => contracts.validateCreativeFreeSchoolList(list([dup, dup])));
  const receipt = { schoolId: U(), organizationId: U(), mode: 'OFF', version: 2, replayed: false };
  assert.equal(contracts.validateCreativeFreeSchoolReceipt(receipt).version, 2);
  for (const bad of [{ version: 0 }, { mode: 'X' }, { extra: 1 }, { replayed: undefined }])
    assert.throws(() => contracts.validateCreativeFreeSchoolReceipt({ ...receipt, ...bad }), JSON.stringify(bad));
  // The wallet lists HON_OWN last, only when the school has that lot.
  const kind = (k, n = 0) => ({ kind: k, grantedCredits: n, availableCredits: n, heldCredits: 0, consumedCredits: 0, expiredCredits: 0, debitedCredits: 0 });
  const four = ['INCLUDED_MONTHLY', 'ADJUSTMENT', 'PROMOTIONAL', 'PURCHASED_TOPUP'].map(k => kind(k));
  contracts.validateSaasCreativeBalance({ availableCredits: 1e9, heldCredits: 0, byKind: [...four, kind('HON_OWN', 1e9)] });
  contracts.validateSaasCreativeBalance({ availableCredits: 0, heldCredits: 0, byKind: [four[0], kind('TRIAL'), ...four.slice(1), kind('HON_OWN')] });
  assert.throws(() => contracts.validateSaasCreativeBalance({ availableCredits: 0, heldCredits: 0, byKind: [kind('HON_OWN'), ...four] }));
  assert.throws(() => contracts.validateSaasCreativeBalance({ availableCredits: 0, heldCredits: 0, byKind: [...four, kind('HON_OWN'), kind('HON_OWN')] }));
});

const send = (url, { method = 'GET', headers = {}, body } = {}) => new Promise((resolve, reject) => {
  const req = httpRequest(url, { method, headers }, res => { const chunks = []; res.on('data', c => chunks.push(c)); res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString() })); });
  req.on('error', reject); req.end(body);
});
async function appWith(callSaasBilling) {
  const module = await Test.createTestingModule({ controllers: [CreativeFreeSchoolHqController],
    providers: [CreativeFreeSchoolService, SaasBillingService, SaasReadGuard, SaasCommandGuard, { provide: RuntimeDatabaseService, useValue: { callSaasBilling } }] })
    .overrideGuard(HonIdentityGuard).useValue({ canActivate(context) { context.switchToHttp().getRequest().honIdentity = { externalSubject: 'verified-human' }; return true; } }).compile();
  const app = module.createNestApplication({ bodyParser: false });
  app.use(json({ strict: true })); app.setGlobalPrefix('v1'); await app.listen(0, '127.0.0.1');
  return { app, base: `http://127.0.0.1:${app.getHttpServer().address().port}/v1` };
}

test('HTTP: the free-school creative mode is an exact HQ human command; the database decides authority; refusals never reach it', async () => {
  const previous = process.env.HON_PUBLIC_ORIGIN; process.env.HON_PUBLIC_ORIGIN = 'https://hon.example';
  const calls = [], school = U(), path = '/hq/creative/free-schools';
  const human = (command = contracts.SAAS_COMMANDS.creativeFreeSchool) => ({ 'content-type': 'application/json', origin: 'https://hon.example', 'x-hon-human-command': command,
    'sec-fetch-site': 'same-origin', 'sec-fetch-mode': 'same-origin', 'sec-fetch-dest': 'empty', 'idempotency-key': randomUUID() });
  let next = null, drift = false, wrongMode = false;
  const { app, base } = await appWith(async (operation, params) => {
    calls.push([operation, params]);
    if (next) { const e = new Error(next.message); e.code = next.code; next = null; throw e; }
    if (operation === 'readCreativeFreeSchools') return drift ? list([status({ modeLive: true })]) : list([status({ schoolId: school })]);
    if (operation === 'commandCreativeFreeSchool') { const i = JSON.parse(params[1]); return { schoolId: i.schoolId, organizationId: U(), mode: wrongMode ? 'OFF' : i.mode, version: i.expectedVersion + 1, replayed: false }; }
    throw new Error('unexpected');
  });
  try {
    const read = await send(`${base}${path}`);
    assert.equal(read.status, 200, read.body); assert.match(read.headers['cache-control'], /no-store/);
    assert.equal(JSON.parse(read.body).data.schools[0].schoolId, school);
    assert.deepEqual(calls.at(-1), ['readCreativeFreeSchools', ['verified-human']]);
    drift = true; assert.equal((await send(`${base}${path}`)).status, 503, 'a live OFF mode is drift, never shown'); drift = false;
    const body = JSON.stringify(input({ schoolId: school })), headers = human();
    const done = await send(`${base}${path}`, { method: 'POST', headers, body });
    assert.equal(done.status, 200, done.body); assert.deepEqual([JSON.parse(done.body).data.mode, JSON.parse(done.body).data.version], ['HON_OWN', 1]);
    assert.deepEqual(calls.at(-1), ['commandCreativeFreeSchool', ['verified-human', body, headers['idempotency-key']]]);
    wrongMode = true; assert.equal((await send(`${base}${path}`, { method: 'POST', headers: human(), body })).status, 503, 'a receipt for another mode is drift'); wrongMode = false;
    for (const [message, code, status, expected] of [['SAAS_FORBIDDEN', '42501', 403, 'SAAS_FORBIDDEN'], ['SAAS_KEY_REUSED', '23505', 409, 'IDEMPOTENCY_KEY_REUSED'],
      ['SAAS_VERSION_CONFLICT', '40001', 409, 'SAAS_VERSION_CONFLICT'], ['SAAS_UNAVAILABLE', 'P0002', 404, 'SAAS_UNAVAILABLE'],
      ['AI_EXCEPTION_NOT_LIVE', '23514', 422, 'AI_EXCEPTION_NOT_LIVE'], ['CREATIVE_FREE_SCHOOL_NOT_SET', '23514', 422, 'CREATIVE_FREE_SCHOOL_NOT_SET'],
      ['INVALID_SAAS_INPUT', '22023', 400, 'INVALID_SAAS_INPUT'], ['private detail', 'XX000', 503, 'SAAS_UNAVAILABLE']]) {
      next = { message, code };
      const r = await send(`${base}${path}`, { method: 'POST', headers: human(), body });
      assert.deepEqual([r.status, JSON.parse(r.body).code], [status, expected], message);
      assert.doesNotMatch(r.body, /private detail/);
    }
    next = { message: 'SAAS_FORBIDDEN', code: '42501' };
    assert.equal((await send(`${base}${path}`)).status, 403, 'a non-HQ reader is refused by the database');
    const n = calls.length;
    const { 'idempotency-key': _key, ...noKey } = human();
    for (const [h, payload, label] of [
      [human(contracts.SAAS_COMMANDS.aiExceptionAllowance), body, 'wrong command header'],
      [{ ...human(), origin: 'https://evil.example' }, body, 'foreign origin'],
      [{ ...human(), 'sec-fetch-site': 'cross-site' }, body, 'cross-site'],
      [noKey, body, 'no idempotency key'],
      [human(), JSON.stringify({ ...input(), actorId: U() }), 'browser names the actor'],
      [human(), JSON.stringify(input({ organizationId: U() })), 'browser names the organization'],
      [human(), JSON.stringify(input({ mode: 'UNLIMITED' })), 'unknown mode'],
      [human(), JSON.stringify(input({ reason: 'short' })), 'short reason']])
      assert.ok([400, 403].includes((await send(`${base}${path}`, { method: 'POST', headers: h, body: payload })).status), label);
    assert.equal((await send(`${base}${path}?schoolId=${school}`)).status, 400, 'reads take no query');
    for (const method of ['PATCH', 'DELETE', 'PUT'])
      assert.equal((await send(`${base}${path}`, { method, headers: human(), body })).status, 404, method);
    assert.equal(calls.length, n, 'refused requests never reach the database');
  } finally { await app.close(); if (previous === undefined) delete process.env.HON_PUBLIC_ORIGIN; else process.env.HON_PUBLIC_ORIGIN = previous; }
});
