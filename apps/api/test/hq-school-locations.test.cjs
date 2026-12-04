const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { request: httpRequest } = require('node:http');
require('reflect-metadata');
const { Test } = require('@nestjs/testing');
const { ValidationPipe } = require('@nestjs/common');
const { HqOnboardingController } = require('../dist/hq/hq-onboarding.controller.js');
const { HqOnboardingService, verifyLocationReceipt, locationFailure } = require('../dist/hq/hq-onboarding.service.js');
const { HqSchoolLocationHumanGuard, HqSchoolProvisioningHumanGuard } = require('../dist/hq/hq-school-provisioning-human.guard.js');
const { HonIdentityGuard } = require('../dist/foundation/hon-identity.guard.js');
const { RuntimeDatabaseService } = require('../dist/foundation/runtime-database.service.js');

// 0737 "Add a location": a new school in an existing organization, from HQ.
const principal = randomUUID(), org = randomUUID();
const receipt = (extra = {}) => ({ organizationId: org, schoolId: randomUUID(), schoolName: 'Synthetic West', locationCount: 2, replayed: false, actorPrincipalId: principal, ...extra });
const body = { schoolName: 'Synthetic West', schoolSlug: 'synthetic-west', timezone: 'America/Los_Angeles' };
const status = expected => error => error.getStatus?.() === expected;

test('closed location receipt: exact fields, same organization, actor echo bound to the expected principal', () => {
  const ok = receipt();
  assert.deepEqual(verifyLocationReceipt(ok, org.toUpperCase(), principal.toUpperCase()), ok);
  for (const bad of [null, [], 'x', { ...ok, extra: 1 }, (({ actorPrincipalId, ...rest }) => rest)(ok), { ...ok, actorPrincipalId: randomUUID() },
    { ...ok, organizationId: randomUUID() }, { ...ok, schoolId: 'nope' }, { ...ok, replayed: 'false' }, { ...ok, locationCount: 1 }, { ...ok, locationCount: 21 },
    { ...ok, locationCount: 2.5 }, { ...ok, schoolName: '' }, { ...ok, schoolName: 'Bad​name' }, { ...ok, schoolName: 'x'.repeat(121) }]) {
    assert.throws(() => verifyLocationReceipt(bad, org, principal), status(503));
  }
});

test('database failures map to closed codes without detail', () => {
  const code = (c, m = 'private-school-SQL') => { try { locationFailure(Object.assign(new Error(m), { code: c })); } catch (e) { return [e.getStatus(), e.getResponse().code, JSON.stringify(e.getResponse()).includes('private')]; } };
  assert.deepEqual(code('42501', 'HQ_EXPECTED_PRINCIPAL_MISMATCH'), [409, 'HQ_EXPECTED_PRINCIPAL_MISMATCH', false]);
  assert.deepEqual(code('22023', 'HQ_LOCATION_LIMIT'), [409, 'HQ_LOCATION_LIMIT', false]);
  assert.deepEqual(code('23505', 'HQ_LOCATION_KEY_REUSED'), [409, 'HQ_PROVISIONING_CONFLICT', false]);
  for (const [c, http, out] of [['42501', 403, 'HQ_PROVISIONING_FORBIDDEN'], ['P0002', 404, 'HQ_LOCATION_ORGANIZATION_UNAVAILABLE'], ['23505', 409, 'HQ_LOCATION_SLUG_TAKEN'],
    ['55P03', 409, 'HQ_PROVISIONING_IN_PROGRESS'], ['22023', 400, 'HQ_PROVISIONING_INPUT_INVALID'], ['XX000', 503, 'HQ_LOCATION_UNAVAILABLE'], [undefined, 503, 'HQ_LOCATION_UNAVAILABLE']]) {
    assert.deepEqual(code(c), [http, out, false]);
  }
});

test('service sends closed, normalized input with the expected principal; bad input never reaches the database', async () => {
  const calls = [];
  const service = new HqOnboardingService({ addSchoolLocationFromHq: async command => { calls.push(command); return receipt(); } });
  const key = randomUUID();
  await service.addLocation({ externalSubject: 'verified-human' }, org.toUpperCase(), { ...body, schoolName: ' Synthetic West ', schoolSlug: ' Synthetic-West ' }, key, principal.toUpperCase());
  assert.deepEqual(calls[0].input, body); assert.equal(calls[0].organizationId, org); assert.equal(calls[0].expectedPrincipalId, principal);
  assert.equal(calls[0].externalSubject, 'verified-human'); assert.equal(calls[0].idempotencyKey, key); assert.equal(calls[0].requestId, calls[0].correlationId);
  for (const bad of [{ ...body, extra: 1 }, { schoolName: 'x', schoolSlug: 'x' }, { ...body, schoolName: '' }, { ...body, schoolName: 'a\nb' }, { ...body, schoolSlug: 'a b' },
    { ...body, schoolSlug: 'a--b' }, { ...body, timezone: '' }, { ...body, schoolName: 7 }, null, []]) {
    await assert.rejects(() => service.addLocation({ externalSubject: 'h' }, org, bad, key, principal), status(400), JSON.stringify(bad));
  }
  await assert.rejects(() => service.addLocation({ externalSubject: 'h' }, 'nope', body, key, principal), status(400));
  await assert.rejects(() => service.addLocation({ externalSubject: 'h' }, org, body, key, 'nope'), status(400));
  assert.equal(calls.length, 1);
  const drift = new HqOnboardingService({ addSchoolLocationFromHq: async () => receipt({ organizationId: randomUUID() }) });
  await assert.rejects(() => drift.addLocation({ externalSubject: 'h' }, org, body, key, principal), status(503));
});

test('database path calls only the bound location function, in its own transaction', async () => {
  const database = new RuntimeDatabaseService(); database.assertRuntimePosture = async () => {};
  const seen = []; const data = receipt(); let released = false;
  database.getPool = () => ({ connect: async () => ({ query: async (sql, args) => { seen.push([sql, args]); return { rows: /add_school_location/.test(sql) ? [{ data }] : [] }; }, release: () => { released = true; } }) });
  const command = { externalSubject: 's', expectedPrincipalId: principal, organizationId: org, input: body, idempotencyKey: randomUUID(), requestId: randomUUID(), correlationId: randomUUID() };
  assert.deepEqual(await database.addSchoolLocationFromHq(command), data);
  assert.deepEqual(seen.map(([sql]) => sql.split(' ')[0]), ['BEGIN', 'SET', 'SELECT', 'COMMIT']);
  assert.match(seen[2][0], /^SELECT hon\.add_school_location_from_hq_human\(\$1,\$2::uuid,\$3::uuid,\$4::jsonb,\$5,\$6::uuid,\$7::uuid\) AS data$/);
  assert.deepEqual(seen[2][1], [command.externalSubject, principal, org, JSON.stringify(body), command.idempotencyKey, command.requestId, command.correlationId]);
  assert(released);
});

test('POST /hq/organizations/:id/schools requires its own direct-human command before identity and the database', async () => {
  const previous = process.env.HON_PUBLIC_ORIGIN; process.env.HON_PUBLIC_ORIGIN = 'https://hon.example';
  const calls = []; let identityCalls = 0; let scope = true; let failure;
  const module = await Test.createTestingModule({ controllers: [HqOnboardingController], providers: [HqOnboardingService, HqSchoolProvisioningHumanGuard, HqSchoolLocationHumanGuard,
    { provide: RuntimeDatabaseService, useValue: { resolveHqOperatorScope: async () => scope ? { principalId: principal } : null,
      addSchoolLocationFromHq: async command => { calls.push(command); if (failure) throw failure; return receipt({ replayed: calls.length === 2 }); } } }] })
    .overrideGuard(HonIdentityGuard).useValue({ canActivate(context) { identityCalls++; context.switchToHttp().getRequest().honIdentity = { externalSubject: 'verified-human' }; return true; } }).compile();
  const app = module.createNestApplication(); app.setGlobalPrefix('v1');
  app.useGlobalPipes(new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true }));
  await app.listen(0, '127.0.0.1');
  const base = `http://127.0.0.1:${app.getHttpServer().address().port}/v1/hq/organizations/${org}/schools`;
  const headers = { 'content-type': 'application/json', origin: 'https://hon.example', 'x-hon-human-command': 'hq-school-location-add', 'x-hon-expected-principal': principal,
    'sec-fetch-site': 'same-origin', 'sec-fetch-mode': 'same-origin', 'sec-fetch-dest': 'empty', 'idempotency-key': randomUUID() };
  const post = (extra = {}, payload = body, url = base) => new Promise((resolve, reject) => {
    const h = { ...headers, ...extra }; for (const k of Object.keys(h)) if (h[k] === undefined) delete h[k];
    const req = httpRequest(url, { method: 'POST', headers: h }, res => { const chunks = []; res.on('data', c => chunks.push(c)); res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, json: chunks.length ? JSON.parse(Buffer.concat(chunks)) : null })); });
    req.on('error', reject); req.end(JSON.stringify(payload));
  });
  try {
    const created = await post(); assert.equal(created.status, 201); assert.match(created.headers['cache-control'], /no-store/);
    assert.equal(created.json.data.organizationId, org); assert.deepEqual(created.json.meta, { replayed: false }); assert.equal(calls[0].expectedPrincipalId, principal);
    const replay = await post(); assert.equal(replay.status, 200); assert.deepEqual(replay.json.meta, { replayed: true });
    const before = calls.length; const identityBefore = identityCalls;
    for (const extra of [{ origin: 'https://attacker.example' }, { 'sec-fetch-site': 'cross-site' }, { 'x-hon-human-command': 'hq-school-provisioning' }, { 'x-hon-human-command': undefined },
      { 'x-hon-principal-type': 'HUMAN_USER' }, { authorization: 'Bearer x' }, { 'content-type': 'text/plain' }]) {
      assert.equal((await post(extra)).status, 403, JSON.stringify(extra));
    }
    assert.equal((await post({ 'x-hon-expected-principal': 'nope' })).status, 400);
    assert.equal((await post({ 'idempotency-key': 'free-text' })).status, 409);
    assert.equal((await post({}, body, base + '?x=1')).status, 400);
    assert.equal(calls.length, before); assert.equal(identityCalls, identityBefore, 'the human gate runs before identity resolution');
    assert.equal((await post({}, body, base.replace(org, 'not-a-uuid'))).status, 400);
    for (const payload of [{ ...body, extra: 1 }, { ...body, schoolSlug: 'Bad Slug' }]) assert.equal((await post({}, payload)).status, 400);
    assert.equal(calls.length, before);
    scope = false; assert.equal((await post()).status, 403); scope = true; assert.equal(calls.length, before);
    failure = Object.assign(new Error('HQ_LOCATION_LIMIT'), { code: '22023' }); assert.equal((await post()).json.code, 'HQ_LOCATION_LIMIT');
    failure = Object.assign(new Error('dup'), { code: '23505' }); assert.equal((await post()).json.code, 'HQ_LOCATION_SLUG_TAKEN');
    failure = undefined;
    process.env.HON_PUBLIC_ORIGIN = ''; assert.equal((await post()).status, 503);
  } finally { await app.close(); if (previous === undefined) delete process.env.HON_PUBLIC_ORIGIN; else process.env.HON_PUBLIC_ORIGIN = previous; }
});
