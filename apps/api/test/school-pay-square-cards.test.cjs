const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { randomBytes } = require('node:crypto');

// SQ-2 (0816): Square saved cards and charges use the school's sealed OAuth token. These tests cover the credential reads
// (staff, runner, card link), renewal with re-sealing (never on a card link), and the Square card attach paths.
const load = (file) => import(path.join(__dirname, `../dist/school-payments/${file}.js`));

const CONN = '11111111-1111-4111-8111-111111111111';
const PAYER = '22222222-2222-4222-8222-222222222222';
const SETUP = '33333333-3333-4333-8333-333333333333';
const TOKEN = 'a'.repeat(43);
const VAULT = { HON_SCHOOL_PAY_VAULT_KEY: randomBytes(32).toString('base64'), HON_SCHOOL_PAY_VAULT_KEY_ID: 'proof-1' };
const context = { organizationId: '44444444-4444-4444-8444-444444444444', schoolId: '55555555-5555-4555-8555-555555555555', principalId: '66666666-6666-4666-8666-666666666666',
  principalType: 'HUMAN_USER', source: 'HUMAN_UI', externalSubject: 'auth0|staff', idempotencyKey: 'k1', requestId: '77777777-7777-4777-8777-777777777777', correlationId: '77777777-7777-4777-8777-777777777777' };

/** A fake runtime database: records every statement, answers the credential read with `row`. */
function fakeDatabase(row) {
  const statements = [];
  const client = { async query(sql, values) { statements.push({ sql, values }); return /read_school_pay_(use|runner)_credential|rotate_/.test(sql) ? { rows: [{ data: row() }] } : { rows: [] }; } };
  return {
    statements,
    async withTenantReadOnlyTransaction(_ctx, run) { return run(client); },
    async withTenantTransaction(_ctx, run) { return run(client); },
    async callSchoolPayCardLink(statement, values) { statements.push({ sql: `cardlink:${statement}`, values }); return row(); },
    async runSchoolPayOnceCall(sql, values) { statements.push({ sql, values }); return row(); },
  };
}

async function sealedRow(vault, credential, overrides = {}) {
  return { connectionId: CONN, providerCode: 'SQUARE', accountRef: 'MLA', mode: 'LIVE', keyId: vault.keyId, credentialVersion: 3, accessExpiresAt: credential.accessExpiresAt,
    sealed: vault.seal({ connectionId: CONN, providerCode: 'SQUARE', accountRef: 'MLA' }, credential), ...overrides };
}

test('0816/0817 credentials: none for Stripe; staff, runner, card link and one-time payment read, renew and re-seal; any mismatch sends nothing', async () => {
  const { SchoolPayCredentials } = await load('school-pay-credential-use');
  const { schoolPaymentVaultFromEnvironment } = await load('school-payment-vault');
  const { SimulatedSquareAdapter, SimulatedStripeConnectAdapter } = await load('school-payment-adapter');
  const vault = schoolPaymentVaultFromEnvironment(VAULT);
  const fresh = { accessToken: 'simacc_fresh', refreshToken: 'simref_1', accessExpiresAt: '2027-02-01T00:00:00.000Z' };
  const old = { accessToken: 'simacc_old', refreshToken: 'simref_1', accessExpiresAt: '2026-12-22T00:00:00.000Z' };
  const square = new SimulatedSquareAdapter(); square.now = () => new Date('2026-12-21T00:00:00Z');

  const none = new SchoolPayCredentials(fakeDatabase(() => assert.fail('no read')), vault);
  assert.equal(await none.forCall(new SimulatedStripeConnectAdapter(), { kind: 'STAFF', context, purpose: 'METHOD' }, 'acct_1'), undefined, 'Stripe needs no school token');
  await assert.rejects(new SchoolPayCredentials(fakeDatabase(() => null), null).forCall(square, { kind: 'STAFF', context, purpose: 'METHOD' }, 'MLA'),
    (e) => e.outcome === 'PRE_SEND' && e.reason === 'NOT_CONFIGURED', 'no vault key: nothing is sent');

  let row = await sealedRow(vault, fresh);
  const db = fakeDatabase(() => row);
  const staff = new SchoolPayCredentials(db, vault);
  assert.deepEqual(await staff.forCall(square, { kind: 'STAFF', context, purpose: 'METHOD' }, 'MLA'), fresh);
  assert.match(db.statements.at(-1).sql, /hon\.read_school_pay_use_credential\(\$1,\$2,\$3,\$4\)/);
  assert.deepEqual(db.statements.at(-1).values, ['auth0|staff', 'SQUARE', 'MLA', 'METHOD']);
  assert.ok(!db.statements.some((s) => /rotate/.test(s.sql)), 'a fresh token is not renewed');

  row = await sealedRow(vault, old);
  const renewed = await staff.forCall(square, { kind: 'STAFF', context, purpose: 'CHARGE' }, 'MLA');
  assert.notEqual(renewed.accessToken, old.accessToken);
  const rotate = db.statements.at(-1);
  assert.match(rotate.sql, /hon\.rotate_school_pay_use_credential\(\$1,\$2,\$3,\$4,\$5::jsonb,\$6::uuid,\$7::uuid\)/);
  const body = JSON.parse(rotate.values[4]);
  assert.deepEqual(Object.keys(body).sort(), ['accessExpiresAt', 'expectedCredentialVersion', 'keyId', 'sealed']);
  assert.equal(body.expectedCredentialVersion, 3);
  assert.deepEqual(vault.open({ connectionId: CONN, providerCode: 'SQUARE', accountRef: 'MLA' }, body.keyId, body.sealed), renewed, 'the renewed token is sealed for the same connection');
  assert.doesNotMatch(JSON.stringify(db.statements), /simacc_/, 'no plaintext token reaches the database');

  const runnerDb = fakeDatabase(() => row);
  await new SchoolPayCredentials(runnerDb, vault).forCall(square, { kind: 'RUNNER', organizationId: context.organizationId, schoolId: context.schoolId }, 'MLA');
  assert.deepEqual(runnerDb.statements.filter((s) => /hon\./.test(s.sql) && !/set_config/.test(s.sql)).map((s) => s.sql.match(/hon\.(\w+)/)[1]),
    ['read_school_pay_runner_credential', 'rotate_school_pay_runner_credential']);

  // 0817: an open card link and an open one-time payment renew a token close to expiry through their own entry points.
  const linkDb = fakeDatabase(() => row);
  assert.notEqual((await new SchoolPayCredentials(linkDb, vault).forCall(square, { kind: 'CARD_LINK', token: TOKEN }, 'MLA')).accessToken, old.accessToken);
  assert.deepEqual(linkDb.statements.map((s) => s.sql), ['cardlink:credential', 'cardlink:rotate_credential']);
  assert.equal(linkDb.statements[1].values[0], TOKEN);
  assert.equal(JSON.parse(linkDb.statements[1].values[1]).expectedCredentialVersion, 3);
  const PAYMENT = '55555555-5555-4555-8555-555555555555', onceDb = fakeDatabase(() => row);
  assert.notEqual((await new SchoolPayCredentials(onceDb, vault).forCall(square, { kind: 'ONCE', paymentId: PAYMENT }, 'MLA')).accessToken, old.accessToken);
  assert.deepEqual(onceDb.statements.map((s) => [s.sql, s.values[0]]), [['SELECT hon.read_school_pay_once_credential($1::uuid) AS data', PAYMENT],
    ['SELECT hon.rotate_school_pay_once_credential($1::uuid,$2::jsonb) AS data', PAYMENT]]);
  assert.doesNotMatch(onceDb.statements[1].values[1], new RegExp(old.refreshToken), 'only the sealed token is stored');
  row = await sealedRow(vault, fresh);
  const freshDb = fakeDatabase(() => row);
  await new SchoolPayCredentials(freshDb, vault).forCall(square, { kind: 'ONCE', paymentId: PAYMENT }, 'MLA');
  assert.equal(freshDb.statements.length, 1, 'a fresh token is only read');
  row = await sealedRow(vault, old);

  for (const bad of [{ accountRef: 'MLB' }, { providerCode: 'STRIPE_CONNECT' }, { credentialVersion: 0 }, { connectionId: '99999999-9999-4999-8999-999999999999' }, { extra: 1 }]) {
    row = { ...(await sealedRow(vault, fresh)), ...bad };
    await assert.rejects(staff.forCall(square, { kind: 'STAFF', context, purpose: 'METHOD' }, 'MLA'), (e) => e.outcome === 'PRE_SEND', JSON.stringify(bad));
  }
});

test('0816/0817 sources: runtime functions, Square attach routes, no secret in telemetry', () => {
  const sql = fs.readFileSync(path.join(__dirname, '../../../packages/database/migrations/0816_school_pay_square_credential_use.sql'), 'utf8');
  assert.match(sql, /GRANT EXECUTE ON FUNCTION hon\.read_school_pay_use_credential\(text,text,text,text\),hon\.rotate_school_pay_use_credential\(text,text,text,text,jsonb,uuid,uuid\),\s*hon\.read_school_pay_runner_credential\(text,text\),hon\.rotate_school_pay_runner_credential\(text,text,jsonb,uuid\),\s*hon\.read_school_pay_card_link_credential\(text\) TO hon_runtime/);
  const once = fs.readFileSync(path.join(__dirname, '../../../packages/database/migrations/0817_school_pay_square_once_credential.sql'), 'utf8');
  assert.match(once, /GRANT EXECUTE ON FUNCTION hon\.read_school_pay_once_credential\(uuid\),hon\.rotate_school_pay_once_credential\(uuid,jsonb\),\s*hon\.rotate_school_pay_card_link_credential\(text,jsonb\) TO hon_runtime/);
  assert.doesNotMatch(once, /GRANT EXECUTE ON FUNCTION hon\.school_pay_once_credential_payment/);
  const use = fs.readFileSync(path.join(__dirname, '../src/school-payments/school-pay-credential-use.ts'), 'utf8');
  assert.doesNotMatch(use, /emitTelemetry|console\./);
  const links = fs.readFileSync(path.join(__dirname, '../src/school-payments/school-pay-card-link.controller.ts'), 'utf8');
  assert.match(links, /@Post\(':token\/square-card'\)/);
});

test('0816 card link Square attach: the token is the only key; pending setups only; a refused card is DECLINED', async () => {
  const { SchoolPayCardLinkService } = await load('school-pay-card-link.service');
  const { SchoolPaymentProviderError } = await load('school-payment-adapter');
  const attached = [];
  const square = { providerCode: 'SQUARE', mode: 'LIVE', credentialKind: 'NONE', readiness: () => 'READY',
    async attachCard(input) { attached.push(input); if (input.sourceId === 'cnon:declined') throw new SchoolPaymentProviderError('FAILED', 'PROVIDER_REJECTED'); } };
  let setup = { state: 'PENDING', setupId: SETUP, version: 1, setupRef: 'sqsetup_1', providerCode: 'SQUARE', mode: 'LIVE', accountRef: 'MLA', customerRef: 'CUST1' };
  const database = { async callSchoolPayCardLink(statement) { assert.equal(statement, 'setup'); return setup; } };
  const service = new SchoolPayCardLinkService(database, new Map([['SQUARE', square]]));
  assert.equal(await service.attachSquareCard('bad', { setupId: SETUP, sourceId: 'cnon:ok12345' }), 'GONE');
  assert.equal(await service.attachSquareCard(TOKEN, { setupId: SETUP, sourceId: 'cnon:ok12345', extra: 1 }), 'INVALID');
  assert.equal(await service.attachSquareCard(TOKEN, { setupId: 'x', sourceId: 'cnon:ok12345' }), 'INVALID');
  assert.equal(await service.attachSquareCard(TOKEN, { setupId: SETUP, sourceId: 'no spaces allowed' }), 'INVALID');
  assert.equal(await service.attachSquareCard(TOKEN, { setupId: SETUP, sourceId: 'cnon:ok12345' }), 'ATTACHED');
  assert.deepEqual(attached.at(-1), { accountRef: 'MLA', customerRef: 'CUST1', setupRef: 'sqsetup_1', sourceId: 'cnon:ok12345' });
  assert.equal(await service.attachSquareCard(TOKEN, { setupId: SETUP, sourceId: 'cnon:declined' }), 'DECLINED');
  setup = { ...setup, state: 'COMPLETED' };
  assert.equal(await service.attachSquareCard(TOKEN, { setupId: SETUP, sourceId: 'cnon:ok12345' }), 'GONE', 'a finished setup takes no card');
  setup = { state: 'USED' };
  assert.equal(await service.attachSquareCard(TOKEN, { setupId: SETUP, sourceId: 'cnon:ok12345' }), 'GONE');
  const stripeOnly = new SchoolPayCardLinkService({ async callSchoolPayCardLink() { return { ...setup, state: 'PENDING', setupId: SETUP, version: 1, setupRef: 'seti_1', providerCode: 'STRIPE_CONNECT', mode: 'LIVE', accountRef: 'acct_1', customerRef: 'cus_1' }; } },
    new Map([['STRIPE_CONNECT', { providerCode: 'STRIPE_CONNECT', mode: 'LIVE', credentialKind: 'NONE', readiness: () => 'READY' }]]));
  assert.equal(await stripeOnly.attachSquareCard(TOKEN, { setupId: SETUP, sourceId: 'cnon:ok12345' }), 'UNAVAILABLE', 'hosted-page providers have no attach step');
});
