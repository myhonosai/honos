/**
 * School payment retry policy and failed-payments proof (B-TUI-2 piece 5c-1, 0759) over signed HTTP (HON session cookie ->
 * HonIdentityGuard + human UI guards + global ValidationPipe + HonExceptionFilter -> SchoolPayAutopayController ->
 * SchoolPayAutopayService -> protected definer functions on the restricted runtime role with forced RLS), next to the 0337
 * charge routes that produce the failures, on the guarded disposable CRM-close fixture only. The processors are the
 * in-process simulators (no network, no credentials). Nothing in 0759 charges anyone. Test mode only; synthetic data; no
 * message is sent and HON takes no fee.
 */
import pg from 'pg';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { CRM_CLOSE_OWNER_ROLE, CRM_CLOSE_RUNTIME_ROLE, crmCloseProofTargets, verifyCrmCloseProofConnection } from './crm-close-proof-target.mjs';

await import('./test-crm-close-proof-target.mjs');
const targets = crmCloseProofTargets(process.env);

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const apiRequire = createRequire(resolve(repo, 'apps/api/package.json'));
apiRequire('reflect-metadata');
const { Test } = apiRequire('@nestjs/testing');
const { ValidationPipe } = apiRequire('@nestjs/common');
const { HttpAdapterHost } = apiRequire('@nestjs/core');
const { issueSession, HON_SESSION_COOKIE } = await import(pathToFileURL(apiRequire.resolve('@hon/auth')).href);
const load = (path) => import(pathToFileURL(resolve(repo, 'apps/api/dist', path)).href);
const { RuntimeDatabaseService } = await load('foundation/runtime-database.service.js');
const { HonIdentityGuard } = await load('foundation/hon-identity.guard.js');
const { HonIdentityService } = await load('foundation/hon-identity.service.js');
const { HonExceptionFilter } = await load('observability/http-telemetry.js');
const { SchoolPaymentController } = await load('school-payments/school-payment.controller.js');
const { SchoolPaymentService } = await load('school-payments/school-payment.service.js');
const { SchoolPayMethodController } = await load('school-payments/school-pay-method.controller.js');
const { SchoolPayMethodService } = await load('school-payments/school-pay-method.service.js');
const { SchoolPayAutopayController } = await load('school-payments/school-pay-autopay.controller.js');
const { SchoolPayAutopayService } = await load('school-payments/school-pay-autopay.service.js');
const { SchoolPayChargeService } = await load('school-payments/school-pay-charge.service.js');
const { SchoolPayChargeController } = await load('school-payments/school-pay-charge.controller.js');
const { SCHOOL_PAYMENT_ADAPTERS, SimulatedStripeConnectAdapter, SimulatedSquareAdapter, UnconfiguredSchoolPaymentAdapter } = await load('school-payments/school-payment-adapter.js');
const { SCHOOL_PAYMENT_VAULT, SchoolPaymentVault } = await load('school-payments/school-payment-vault.js');

const admin = new pg.Client(targets.owner);
await admin.connect();
await verifyCrmCloseProofConnection(admin, CRM_CLOSE_OWNER_ROLE);
const runtime = new pg.Client(targets.runtime);
await runtime.connect();
await verifyCrmCloseProofConnection(runtime, CRM_CLOSE_RUNTIME_ROLE);

const session = { mode: 'OIDC', audience: 'hon-school-pay-retry', secret: randomBytes(32).toString('hex') };
process.env.HON_AUTH_MODE = session.mode; process.env.HON_SESSION_AUDIENCE = session.audience; process.env.HON_SESSION_JWT_SECRET = session.secret;

const LA = 'America/Los_Angeles';
const ids = Object.fromEntries(['organization', 'otherOrganization', 'schoolA', 'schoolB', 'otherSchool'].map((key) => [key, randomUUID()]));
const sql = (text, values = []) => admin.query(text, values);
let checks = 0;
const ok = (condition, message) => { checks += 1; assert.ok(condition, message); };

const stripe = new SimulatedStripeConnectAdapter();
const square = new SimulatedSquareAdapter();
const adapters = new Map([['STRIPE_CONNECT', stripe], ['SQUARE', square]]);
let app, origin;
const database = new RuntimeDatabaseService();

async function startApp() {
  const module = await Test.createTestingModule({
    controllers: [SchoolPaymentController, SchoolPayMethodController, SchoolPayAutopayController, SchoolPayChargeController],
    providers: [HonIdentityGuard, HonIdentityService, SchoolPaymentService, SchoolPayMethodService, SchoolPayAutopayService, SchoolPayChargeService,
      { provide: RuntimeDatabaseService, useValue: database }, { provide: SCHOOL_PAYMENT_ADAPTERS, useValue: adapters }, { provide: SCHOOL_PAYMENT_VAULT, useValue: new SchoolPaymentVault(randomBytes(32), 'proof-0337') }],
  }).compile();
  app = module.createNestApplication({ logger: false });
  app.setGlobalPrefix('v1');
  app.useGlobalPipes(new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true }));
  app.useGlobalFilters(new HonExceptionFilter(app.get(HttpAdapterHost).httpAdapter));
  await app.listen(0, '127.0.0.1');
  origin = `http://127.0.0.1:${app.getHttpServer().address().port}`;
  process.env.HON_PUBLIC_ORIGIN = origin;
}

const COMMAND = {
  read: 'school_pay.autopay.read', enroll: 'school_pay.autopay.enroll', state: 'school_pay.autopay.state', cycle: 'school_pay.autopay.cycle',
  charge: 'school_pay.autopay.charge', reconcile: 'school_pay.autopay.reconcile', retrySet: 'school_pay.retry_policy.set',
  setup: 'school_pay.method.setup', finish: 'school_pay.method.finish',
  connStart: 'school_pay.connection.start', connLink: 'school_pay.connection.onboarding_link', connFinish: 'school_pay.connection.finish',
};
function call(actor, method, path, { body, key = randomUUID(), command, headers = {}, school = actor.school, organization = actor.org } = {}) {
  const target = new URL(`${origin}/v1/organizations/${organization}/schools/${school}/payments${path}`);
  const payload = body === undefined ? undefined : JSON.stringify(body);
  const sent = {
    Cookie: `${HON_SESSION_COOKIE}=${issueSession({ externalSubject: actor.subject }, session)}`,
    Origin: origin, 'Sec-Fetch-Site': 'same-origin', 'Sec-Fetch-Mode': 'cors', 'Sec-Fetch-Dest': 'empty', Accept: 'application/json',
    ...(method === 'POST' ? { 'Content-Type': 'application/json', ...(command ? { 'X-Hon-Human-Command': command } : {}), ...(key ? { 'Idempotency-Key': key } : {}) } : {}),
    ...headers,
  };
  for (const [name, value] of Object.entries(sent)) if (value === undefined) delete sent[name];
  return new Promise((resolvePromise, reject) => {
    const request = http.request(target, { method, headers: sent }, (response) => {
      let text = '';
      response.setEncoding('utf8');
      response.on('data', (chunk) => { text += chunk; });
      response.on('end', () => { try { resolvePromise({ status: response.statusCode, headers: response.headers, body: JSON.parse(text), text }); } catch (error) { reject(error); } });
    });
    request.on('error', reject);
    if (payload !== undefined) request.write(payload);
    request.end();
  });
}
const readCharges = (actor, payer, options = {}) => call(actor, 'GET', `/payers/${payer}/autopay/charges`, options);
const enroll = (actor, payer, methodId, options = {}) => call(actor, 'POST', `/payers/${payer}/autopay`, { body: { methodId, consentTextVersion: 'autopay-v1' }, command: COMMAND.enroll, ...options });
const setState = (actor, plan, expectedVersion, state, options = {}) => call(actor, 'POST', `/autopay/${plan}/state`, { body: { expectedVersion, state }, command: COMMAND.state, ...options });
const prepare = (actor, plan, expectedVersion, cycleDate, options = {}) => call(actor, 'POST', `/autopay/${plan}/cycles`, { body: { expectedVersion, cycleDate }, command: COMMAND.cycle, ...options });
const charge = (actor, cycle, totalMinor, currency = 'USD', options = {}) => call(actor, 'POST', `/autopay/cycles/${cycle}/charge`, { body: { totalMinor, currency }, command: COMMAND.charge, ...options });
const reconcile = (actor, attempt, options = {}) => call(actor, 'POST', `/autopay/charges/${attempt}/reconcile`, { body: {}, command: COMMAND.reconcile, ...options });
const LEAK = /cus_sim|pm_sim|acct_sim|seti_sim|pi_sim|sqpay_sim|SQCUSTSIM|ccof:sim|MLSIM/;
async function success(run, label) {
  const { status, body, headers, text } = await run();
  assert.equal(status, 200, `${label}: expected 200, got ${status} ${JSON.stringify(body).slice(0, 400)}`);
  ok(headers['cache-control'] === 'private, no-store', `${label}: never cached`);
  ok(!LEAK.test(text), `${label}: no provider reference reaches the browser`);
  return body;
}
async function refused(run, expectedStatus, expectedCode, label) {
  const { status, body } = await run();
  assert.equal(status, expectedStatus, `${label}: expected ${expectedStatus}, got ${status} ${JSON.stringify(body).slice(0, 400)}`);
  if (expectedCode) assert.equal(body.code, expectedCode, `${label}: expected ${expectedCode}, got ${JSON.stringify(body).slice(0, 400)}`);
  ok(!('data' in body), `${label}: a refusal returns no data`);
}
/** A direct owner-connection write that must be refused; each runs in its own transaction, rolled back. */
async function rejectsSql(run, pattern, label) {
  await sql('BEGIN');
  try { await run(); } catch (error) { await sql('ROLLBACK'); ok(pattern.test(error.message), `${label}: ${error.message}`); return; }
  await sql('ROLLBACK');
  assert.fail(`${label}: expected a refusal`);
}

// Disposable-fixture cleanup only (as in the 0258 and 0321 proofs).
async function cleanup() {
  const tables = (await sql(`SELECT c.relname FROM pg_class c JOIN pg_attribute a ON a.attrelid=c.oid AND a.attname='organization_id' AND NOT a.attisdropped
    WHERE c.relnamespace='hon'::regnamespace AND c.relkind='r' ORDER BY 1`)).rows.map((row) => row.relname);
  await sql('BEGIN');
  try {
    for (let pass = 0; pass < 10; pass += 1) {
      let failed = 0;
      for (const table of tables) {
        await sql('SAVEPOINT cleanup_table');
        try {
          await sql(`ALTER TABLE hon.${table} DISABLE TRIGGER USER`);
          await sql(`DELETE FROM hon.${table} WHERE organization_id = ANY($1::uuid[])`, [[ids.organization, ids.otherOrganization]]);
          await sql(`ALTER TABLE hon.${table} ENABLE TRIGGER USER`);
          await sql('RELEASE SAVEPOINT cleanup_table');
        } catch { failed += 1; await sql('ROLLBACK TO SAVEPOINT cleanup_table'); }
      }
      if (!failed) break;
    }
    const left = (await sql('SELECT count(*)::int n FROM hon.school_pay_charge_attempts WHERE organization_id = ANY($1::uuid[])', [[ids.organization, ids.otherOrganization]])).rows[0].n;
    if (left) throw new Error('fixture cleanup left charge fixtures behind');
    await sql('DELETE FROM hon.principal_role_grants WHERE principal_id IN (SELECT p.id FROM hon.principals p JOIN hon.users u ON u.id=p.user_id WHERE u.external_subject LIKE $1)', [`retry-${ids.organization}-%`]);
    await sql('DELETE FROM hon.principals WHERE user_id IN (SELECT id FROM hon.users WHERE external_subject LIKE $1)', [`retry-${ids.organization}-%`]);
    await sql('DELETE FROM hon.users WHERE external_subject LIKE $1', [`retry-${ids.organization}-%`]);
    await sql('DELETE FROM hon.schools WHERE organization_id = ANY($1::uuid[])', [[ids.organization, ids.otherOrganization]]);
    await sql('DELETE FROM hon.organizations WHERE id = ANY($1::uuid[])', [[ids.organization, ids.otherOrganization]]);
    await sql('COMMIT');
  } catch (error) { await sql('ROLLBACK'); throw error; }
}

const allPermissions = (await sql('SELECT code FROM hon.permissions ORDER BY code')).rows.map((row) => row.code);
async function role(org, permissions, code) {
  const id = randomUUID();
  await sql('INSERT INTO hon.roles(id,organization_id,code,name,is_system_role) VALUES($1,$2,$3,$3,false)', [id, org, code ?? `STAFF_${id.slice(0, 8)}`]);
  for (const permission of permissions) await sql('INSERT INTO hon.role_permissions(role_id,organization_id,permission_code) VALUES($1,$2,$3)', [id, org, permission]);
  return id;
}
async function staff(label, roles, { org = ids.organization, school = ids.schoolA } = {}) {
  const user = randomUUID(), principal = randomUUID(), subject = `retry-${ids.organization}-${label}`;
  await sql("INSERT INTO hon.users(id,external_subject,email,display_name) VALUES($1,$2,$3,'Charge Staff')", [user, subject, `${user}@example.test`]);
  await sql("INSERT INTO hon.principals(id,principal_type,user_id,display_name) VALUES($1,'HUMAN_USER',$2,'Charge Staff')", [principal, user]);
  const grants = [];
  for (const roleId of roles) {
    const grant = randomUUID();
    await sql("INSERT INTO hon.principal_role_grants(id,organization_id,school_id,principal_id,role_id,granted_by_principal_id,effective_from) VALUES($1,$2,$3,$4,$5,$4,clock_timestamp()-interval '1 day')", [grant, org, school, principal, roleId]);
    grants.push(grant);
  }
  return { subject, principal, grants, org, school };
}
async function person(given, family, { org = ids.organization, school = ids.schoolA } = {}) {
  return (await sql('INSERT INTO hon.people(organization_id,school_id,given_name,family_name) VALUES($1,$2,$3,$4) RETURNING id', [org, school, given, family])).rows[0].id;
}
async function payer(given, family, options = {}) {
  const { org = ids.organization, school = ids.schoolA } = options;
  return (await sql("INSERT INTO hon.billing_accounts(organization_id,school_id,responsible_person_id,currency) VALUES($1,$2,$3,'USD') RETURNING id", [org, school, await person(given, family, options)])).rows[0].id;
}
/** A school-local noon instant `days` from the school's today. */
const localNoon = (days) => sql(`SELECT ((((clock_timestamp() AT TIME ZONE $1)::date+$2::int)+time '12:00') AT TIME ZONE $1) t`, [LA, days]).then((r) => r.rows[0].t);
const localDay = (days) => sql('SELECT to_char((clock_timestamp() AT TIME ZONE $1)::date+$2::int,\'YYYY-MM-DD\') d', [LA, days]).then((r) => r.rows[0].d);
/** A fixture membership in a given state (the activation gate is bypassed for the disposable fixture only) with one schedule. */
async function membership(billingAccount, participant, plan, { state = 'ACTIVE', frequency = 'MONTHLY', amount, currency = 'USD', nextDays = 0, status = 'ACTIVE', termEndsDays = null, org = ids.organization, school = ids.schoolA }) {
  await sql('BEGIN');
  await sql('ALTER TABLE hon.memberships DISABLE TRIGGER membership_state_transition_guard');
  const ends = termEndsDays === null ? null : await localNoon(termEndsDays);
  const m = (await sql(`INSERT INTO hon.memberships(organization_id,school_id,billing_account_id,participant_person_id,plan_code,state,term_started_at,term_ends_at)
    VALUES($1,$2,$3,$4,$5,$6,clock_timestamp()-interval '60 days',$7) RETURNING id`, [org, school, billingAccount, participant, plan, state, ends])).rows[0].id;
  await sql('ALTER TABLE hon.memberships ENABLE TRIGGER membership_state_transition_guard');
  await sql('COMMIT');
  const next = nextDays === null ? null : await localNoon(nextDays);
  const s = (await sql(`INSERT INTO hon.membership_payment_schedules(organization_id,school_id,membership_id,frequency,amount_minor,currency,next_charge_at,status)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`, [org, school, m, frequency, amount, currency, next, status])).rows[0].id;
  return { membershipId: m, scheduleId: s };
}


let OWN, READER, NONE, AUTOPAYER, OWN_B;
async function seed() {
  await sql("INSERT INTO hon.organizations(id,legal_name,display_name) VALUES($1,'Charge Org','Charge Org'),($2,'Charge Other Org','Charge Other Org')", [ids.organization, ids.otherOrganization]);
  await sql("INSERT INTO hon.organization_entitlements(organization_id,tier,effective_from) VALUES($1,'CORE',clock_timestamp()-interval '1 day'),($2,'CORE',clock_timestamp()-interval '1 day')", [ids.organization, ids.otherOrganization]);
  for (const [school, org, slug] of [[ids.schoolA, ids.organization, 'a'], [ids.schoolB, ids.organization, 'b'], [ids.otherSchool, ids.otherOrganization, 'o']]) {
    await sql('INSERT INTO hon.schools(id,organization_id,name,slug,timezone) VALUES($1,$2,$3,$4,$5)', [school, org, `Charge ${slug}`, `charge-${slug}-${school.slice(0, 8)}`, LA]);
  }
  OWN = await staff('owner', [await role(ids.organization, allPermissions, 'OWNER')]);
  READER = await staff('reader', [await role(ids.organization, ['school_pay.read'])]);
  NONE = await staff('none', [await role(ids.organization, ['people.read', 'school_pay.method.manage', 'school_pay.discount.manage'])]);
  AUTOPAYER = await staff('autopayer', [await role(ids.organization, ['school_pay.autopay.manage'])]);
  OWN_B = await staff('owner-b', [await role(ids.organization, ['school_pay.autopay.manage', 'school_pay.read'])], { school: ids.schoolB });
}

async function connect(actor, providerCode) {
  const started = await call(actor, 'POST', '/processors/connections', { body: { providerCode }, command: COMMAND.connStart });
  assert.equal(started.status, 200, JSON.stringify(started.body));
  const id = started.body.data.connection.connectionId;
  const linked = await call(actor, 'POST', `/processors/connections/${id}/onboarding-link`, { body: { expectedVersion: 1 }, command: COMMAND.connLink });
  const url = new URL(linked.body.data.onboardingUrl);
  const finish = { expectedVersion: 2, state: url.searchParams.get('state'), ...(url.searchParams.get('code') ? { authorizationCode: url.searchParams.get('code') } : {}) };
  const finished = await call(actor, 'POST', `/processors/connections/${id}/finish`, { body: finish, command: COMMAND.connFinish });
  assert.equal(finished.body.data.connection.state, 'CONNECTED_ACTIVE');
  return finished.body.data.connection;
}
async function saveMethod(actor, billingAccount, connectionId, kind = 'CARD', consent = kind === 'CARD' ? 'card-on-file-v1' : 'ach-mandate-v1') {
  const started = await call(actor, 'POST', `/payers/${billingAccount}/method-setups`, { body: { connectionId, methodKinds: [kind], consentTextVersion: consent }, command: COMMAND.setup });
  assert.equal(started.status, 200, JSON.stringify(started.body));
  const state = new URL(started.body.data.setupUrl).searchParams.get('state');
  const done = await call(actor, 'POST', `/payers/${billingAccount}/method-setups/${started.body.data.setup.setupId}/finish`, { body: { expectedVersion: 1, setupState: state }, command: COMMAND.finish });
  assert.equal(done.status, 200, JSON.stringify(done.body));
  return done.body.data.method;
}
/** One payer with a saved method, autopay on it, and today's cycle prepared (two students; the second gets no discount). */
async function prepared(label, connectionId, { kind = 'CARD', amounts = [12000, 8000], school = ids.schoolA, actor = OWN, consent } = {}) {
  const payerId = await payer(label, 'Family', { school });
  const method = await saveMethod(actor, payerId, connectionId, kind, consent);
  for (const [i, amount] of amounts.entries()) await membership(payerId, await person(`${label}${i}`, 'Family', { school }), `PLAN_${i}`, { amount, school });
  const plan = (await success(() => enroll(actor, payerId, method.methodId), `${label}: enroll`)).data.plan;
  const cycle = (await success(async () => prepare(actor, plan.planId, 1, await localDay(0)), `${label}: prepare`)).data.cycle;
  return { payer: payerId, method, plan, cycle };
}
const readPolicy = (actor, options = {}) => call(actor, 'GET', '/retry-policy', options);
const setPolicy = (actor, body, options = {}) => call(actor, 'POST', '/retry-policy', { body, command: COMMAND.retrySet, ...options });
const readFailed = (actor, options = {}) => call(actor, 'GET', '/autopay/failed', options);
const failedFor = async (actor, cycleId) => (await success(() => readFailed(actor), 'failed list')).data.failed.find((f) => f.cycleId === cycleId);
const nextOutcome = (outcome) => { const original = stripe.chargeOffSession.bind(stripe); stripe.chargeOffSession = async (input) => { stripe.chargeOutcomes.set(input.attemptId, outcome); stripe.chargeOffSession = original; return original(input); }; };
async function decline(cycle, failureClass = 'DECLINED') {
  nextOutcome({ outcome: 'FAILED', failureClass });
  const attempt = (await success(() => charge(OWN, cycle.cycleId, cycle.totalMinor), `decline ${failureClass}`)).data.attempt;
  assert.equal(attempt.state, 'FAILED');
  return attempt;
}

try {
  await cleanup();
  await seed();
  await startApp();
  const stripeConn = await connect(OWN, 'STRIPE_CONNECT');

  // 1. The default policy: two retries, day 3 and day 7. Readers see it; others are refused.
  const fallback = (await success(() => readPolicy(OWN), 'owner reads the retry policy')).data;
  ok(fallback.canManage === true && fallback.history.length === 0, 'no version set yet');
  ok(JSON.stringify(fallback.policy) === JSON.stringify({ version: 0, retryCount: 2, gapDays: [3, 4], isDefault: true, createdAt: null }), 'the default is two retries, 3 then 4 days apart');
  ok((await success(() => readPolicy(READER), 'reader reads the retry policy')).data.canManage === false, 'a reader cannot change it');
  ok((await success(() => readPolicy(AUTOPAYER), 'autopay manager reads the policy')).data.canManage === true, 'the autopay manager can change it');
  await refused(() => readPolicy(NONE), 403, 'SCHOOL_PAY_READ_FORBIDDEN', 'policy read refused without permission');
  await refused(() => readPolicy(OWN, { headers: { 'Idempotency-Key': 'x' } }), 409, 'IDEMPOTENCY_KEY_NOT_ACCEPTED', 'policy read with a key');
  await refused(() => call(OWN, 'GET', '/retry-policy?school=x'), 400, 'VALIDATION_FAILED', 'policy read with a query');

  // 2. Setting the policy: refusals, a new version, replay, stale versions, audit and outbox, school isolation, append-only rows.
  for (const actor of [READER, NONE]) await refused(() => setPolicy(actor, { basedOnVersion: 0, retryCount: 1, gapDays: [5] }), 403, 'SCHOOL_PAY_AUTOPAY_FORBIDDEN', `set refused for ${actor.subject.split('-').pop()}`);
  for (const body of [{ basedOnVersion: 0, retryCount: 3, gapDays: [1, 1, 1] }, { basedOnVersion: 0, retryCount: 2, gapDays: [3] }, { basedOnVersion: 0, retryCount: 1, gapDays: [15] },
    { basedOnVersion: 0, retryCount: 1, gapDays: [0] }, { basedOnVersion: 0, retryCount: 1, gapDays: [2.5] }, { basedOnVersion: -1, retryCount: 0, gapDays: [] }, { basedOnVersion: 0, retryCount: 0 }]) {
    await refused(() => setPolicy(OWN, body), 400, 'VALIDATION_FAILED', `bad policy ${JSON.stringify(body)}`);
  }
  await refused(() => setPolicy(OWN, { basedOnVersion: 0, retryCount: 0, gapDays: [], charge: true }), 400, undefined, 'unknown field');
  await refused(() => setPolicy(OWN, { basedOnVersion: 0, retryCount: 1, gapDays: [5] }, { key: '' }), 409, 'IDEMPOTENCY_KEY_REQUIRED', 'set without a key');
  await refused(() => setPolicy(OWN, { basedOnVersion: 0, retryCount: 1, gapDays: [5] }, { command: COMMAND.charge }), 403, 'HUMAN_UI_REQUIRED', 'set under another command header');
  await refused(() => setPolicy(OWN, { basedOnVersion: 1, retryCount: 1, gapDays: [5] }), 409, 'VERSION_CONFLICT', 'based on a version that does not exist');
  await refused(() => setPolicy(OWN, { basedOnVersion: 0, retryCount: 2, gapDays: [3, 4] }), 409, 'SCHOOL_PAY_RETRY_POLICY_UNCHANGED', 'the same as the default');
  const key = randomUUID();
  const v1 = (await success(() => setPolicy(AUTOPAYER, { basedOnVersion: 0, retryCount: 1, gapDays: [5] }, { key }), 'set one retry after 5 days')).data.policy;
  ok(v1.version === 1 && v1.retryCount === 1 && v1.gapDays.join() === '5' && v1.isDefault === false && v1.createdAt, 'version 1: one retry after 5 days');
  const replay = await success(() => setPolicy(AUTOPAYER, { basedOnVersion: 0, retryCount: 1, gapDays: [5] }, { key }), 'set replay');
  ok(replay.meta.replayed === true && replay.data.policy.version === 1, 'a replay returns version 1');
  await refused(() => setPolicy(AUTOPAYER, { basedOnVersion: 0, retryCount: 1, gapDays: [6] }, { key }), 409, 'IDEMPOTENCY_KEY_REUSED', 'set key reuse');
  await refused(() => setPolicy(OWN, { basedOnVersion: 0, retryCount: 1, gapDays: [6] }), 409, 'VERSION_CONFLICT', 'based on the default after version 1');
  const afterV1 = (await success(() => readPolicy(READER), 'read after version 1')).data;
  ok(afterV1.policy.version === 1 && afterV1.history.length === 1 && afterV1.history[0].createdAt === afterV1.policy.createdAt, 'the read shows version 1 and its history');
  const v1Row = (await sql('SELECT * FROM hon.school_pay_retry_policies WHERE organization_id=$1 AND school_id=$2', [ids.organization, ids.schoolA])).rows;
  ok(v1Row.length === 1 && v1Row[0].created_by_principal_id === AUTOPAYER.principal && v1Row[0].first_gap_days === 5 && v1Row[0].second_gap_days === null, 'one row, written by the autopay manager');
  ok((await sql("SELECT count(*)::int n FROM hon.audit_events WHERE entity_id=$1 AND action_code='school_pay.retry_policy.set' AND source='HUMAN_UI'", [v1Row[0].id])).rows[0].n === 1, 'one audit row');
  ok((await sql("SELECT count(*)::int n FROM hon.outbox_events WHERE aggregate_id=$1 AND event_type='school_pay.retry_policy.set'", [v1Row[0].id])).rows[0].n === 1, 'one inert outbox event');
  ok((await success(() => readPolicy(OWN_B, { school: ids.schoolB }), 'school B reads its policy')).data.policy.isDefault === true, 'school B keeps the default');
  await refused(() => readPolicy(OWN_B, { school: ids.schoolA }), 403, undefined, 'school-B manager at the school-A route');
  await rejectsSql(() => sql('UPDATE hon.school_pay_retry_policies SET retry_count=2,second_gap_days=1 WHERE id=$1', [v1Row[0].id]), /./, 'a policy version is never changed');
  await rejectsSql(() => sql('DELETE FROM hon.school_pay_retry_policies WHERE id=$1', [v1Row[0].id]), /./, 'a policy version is never deleted');
  await rejectsSql(() => sql(`INSERT INTO hon.school_pay_retry_policies(organization_id,school_id,version,retry_count,first_gap_days,created_by_principal_id) VALUES($1,$2,2,3,1,$3)`,
    [ids.organization, ids.schoolA, OWN.principal]), /check/i, 'no more than two retries');
  await rejectsSql(() => sql(`INSERT INTO hon.school_pay_retry_policies(organization_id,school_id,version,retry_count,first_gap_days,second_gap_days,created_by_principal_id) VALUES($1,$2,2,1,3,4,$3)`,
    [ids.organization, ids.schoolA, OWN.principal]), /check/i, 'gaps match the retry count');
  ok(stripe.chargeCalls === 0, 'reading and setting the policy never reached the processor');

  // 3. The failed-payments list and the derived next retry, in school-local days.
  const empty = (await success(() => readFailed(OWN), 'owner reads failed payments')).data;
  ok(empty.canManage === true && empty.platformFee === 'NONE' && empty.failed.length === 0 && empty.conflicts.length === 0 && empty.policy.version === 1, 'nothing failed yet, no fee');
  ok((await success(() => readFailed(READER), 'reader reads failed payments')).data.canManage === false, 'a reader sees the list read-only');
  await refused(() => readFailed(NONE), 403, 'SCHOOL_PAY_READ_FORBIDDEN', 'failed list refused without permission');
  await refused(() => readFailed(OWN, { headers: { 'Idempotency-Key': 'x' } }), 409, 'IDEMPOTENCY_KEY_NOT_ACCEPTED', 'failed list with a key');

  const a = await prepared('Avery', stripeConn.connectionId, { amounts: [12000] });
  const a1 = await decline(a.cycle, 'DECLINED');
  const charged = stripe.chargeCalls;
  let item = await failedFor(READER, a.cycle.cycleId);
  ok(item && item.billingAccountId === a.payer && item.planId === a.plan.planId && item.payerName === 'Avery Family' && item.totalMinor === 12000 && item.currency === 'USD'
    && item.lastAttemptId === a1.attemptId && item.failureClass === 'DECLINED' && item.failedAt === a1.finishedAt && item.cycleDate === a.cycle.cycleDate, 'the decline is listed with payer, amount and class');
  ok(item.retry.failures === 1 && item.retry.reason === 'RETRY_SCHEDULED' && item.retry.nextRetryOn === await localDay(5), 'version 1: one retry, 5 school days after the failure');

  const b = await prepared('Blair', stripeConn.connectionId, { amounts: [7000] });
  await decline(b.cycle, 'EXPIRED_CARD');
  item = await failedFor(OWN, b.cycle.cycleId);
  ok(item.failureClass === 'EXPIRED_CARD' && item.retry.reason === 'PAYER_ACTION_NEEDED' && item.retry.nextRetryOn === null, 'an expired card needs the payer, never an automatic retry');
  const c = await prepared('Casey', stripeConn.connectionId, { amounts: [6000] });
  await decline(c.cycle, 'AUTHENTICATION_REQUIRED');
  ok((await failedFor(OWN, c.cycle.cycleId)).retry.reason === 'PAYER_ACTION_NEEDED', 'authentication needs the payer');

  // A policy with no retries: every failure has used its retries.
  const v2 = (await success(() => setPolicy(OWN, { basedOnVersion: 1, retryCount: 0, gapDays: [] }), 'set no retries')).data.policy;
  ok(v2.version === 2 && v2.retryCount === 0 && v2.gapDays.length === 0, 'version 2: no retries');
  item = await failedFor(OWN, a.cycle.cycleId);
  ok(item.retry.reason === 'RETRIES_USED' && item.retry.nextRetryOn === null && item.retry.failures === 1, 'with no retries the decline is final');
  // Back to two retries (3 then 4 days): first, second and third failures.
  await success(() => setPolicy(OWN, { basedOnVersion: 2, retryCount: 2, gapDays: [3, 4] }), 'set two retries');
  ok((await failedFor(OWN, a.cycle.cycleId)).retry.nextRetryOn === await localDay(3), 'first failure: retry on day 3');
  const a2 = await decline(a.cycle, 'INSUFFICIENT_FUNDS');
  item = await failedFor(OWN, a.cycle.cycleId);
  ok(item.lastAttemptId === a2.attemptId && item.failureClass === 'INSUFFICIENT_FUNDS' && item.retry.failures === 2 && item.retry.nextRetryOn === await localDay(4), 'second failure: retry 4 days later');
  await decline(a.cycle, 'NOT_SENT');
  item = await failedFor(OWN, a.cycle.cycleId);
  ok(item.retry.failures === 3 && item.retry.reason === 'RETRIES_USED' && item.retry.nextRetryOn === null, 'third failure: retries used, stop');
  const history = (await success(() => readPolicy(OWN), 'read after version 3')).data.history;
  ok(history.map((h) => h.version).join() === '3,2,1', 'history newest first');

  // A paused plan has no next retry; a success leaves the list.
  const d = await prepared('Drew', stripeConn.connectionId, { amounts: [5000] });
  await decline(d.cycle, 'DECLINED');
  ok((await failedFor(OWN, d.cycle.cycleId)).retry.reason === 'RETRY_SCHEDULED', 'a fresh decline is scheduled');
  const paused = (await success(() => setState(OWN, d.plan.planId, 1, 'PAUSED'), 'pause the plan')).data.plan;
  ok((await failedFor(OWN, d.cycle.cycleId)).retry.reason === 'PLAN_NOT_ACTIVE', 'a paused plan is never retried');
  await success(() => setState(OWN, d.plan.planId, paused.version, 'ACTIVE'), 'resume the plan');
  ok((await failedFor(OWN, d.cycle.cycleId)).retry.reason === 'RETRY_SCHEDULED', 'resumed: scheduled again');
  const e = await prepared('Emery', stripeConn.connectionId, { amounts: [4000] });
  await decline(e.cycle, 'DECLINED');
  const paid = (await success(() => charge(OWN, e.cycle.cycleId, 4000), 'staff charge again')).data.attempt;
  ok(paid.state === 'SUCCEEDED' && !(await failedFor(OWN, e.cycle.cycleId)), 'a later success leaves the list');
  const list = (await success(() => readFailed(OWN), 'the failed list')).data.failed;
  ok(list.length === 4 && list.every((f, i) => i === 0 || f.failedAt <= list[i - 1].failedAt), 'four failed cycles, newest failure first');

  // School isolation: school B sees none of school A's failures; another payer's school never shows.
  ok((await success(() => readFailed(OWN_B, { school: ids.schoolB }), 'school B failed list')).data.failed.length === 0, 'school B has no failed payments');
  await refused(() => readFailed(OWN_B, { school: ids.schoolA }), 403, undefined, 'school-B manager at the school-A failed list');

  // 4. Provider events recorded as CONFLICT (0758) wait for a person to review; no provider reference reaches the browser.
  await sql(`INSERT INTO hon.school_pay_provider_events(provider_code,provider_event_id,event_type,account_ref,body_digest,organization_id,school_id,attempt_id,outcome,reason,attempt_state,attempt_version)
    VALUES('STRIPE_CONNECT',$1,'payment_intent.succeeded','acct_simconflict',$2,$3,$4,$5,'CONFLICT','LATE_SUCCESS','FAILED',2),
          ('STRIPE_CONNECT',$6,'payment_intent.succeeded','acct_simconflict',$2,$3,$4,$5,'NO_CHANGE','ALREADY_SETTLED','FAILED',2)`,
    [`evt_P0340${randomBytes(6).toString('hex')}`, 'a'.repeat(64), ids.organization, ids.schoolA, a1.attemptId, `evt_P0340${randomBytes(6).toString('hex')}`]);
  const conflicts = (await success(() => readFailed(READER), 'failed list with a conflict')).data.conflicts;
  ok(conflicts.length === 1 && conflicts[0].reason === 'LATE_SUCCESS' && conflicts[0].attemptId === a1.attemptId && conflicts[0].attemptState === 'FAILED'
    && conflicts[0].eventType === 'payment_intent.succeeded' && !('accountRef' in conflicts[0]) && !('eventId' in conflicts[0]), 'only the CONFLICT event is listed, with no provider reference');
  ok((await success(() => readFailed(OWN_B, { school: ids.schoolB }), 'school B conflicts')).data.conflicts.length === 0, 'school B sees no school-A conflict');
  ok((await failedFor(OWN, a.cycle.cycleId)).retry.reason === 'PROVIDER_REVIEW' && (await failedFor(OWN, a.cycle.cycleId)).retry.nextRetryOn === null,
    'a cycle with a CONFLICT event is held for review, never scheduled for another charge');
  await success(() => setPolicy(OWN, { basedOnVersion: 3, retryCount: 2, gapDays: [5, 5] }), 'more retries after the conflict');
  ok((await failedFor(OWN, a.cycle.cycleId)).retry.reason === 'PROVIDER_REVIEW', 'still held for review under a looser policy');
  ok((await failedFor(OWN, d.cycle.cycleId)).retry.nextRetryOn === await localDay(5), 'the policy change applies to failures already open');
  ok(stripe.chargeCalls === charged + 7, 'only the staff charge route reached the processor; the 0759 reads and sets never did');

  // 5. Runtime ACL, the 011 section, no HON fee.
  const t = (await sql(`SELECT c.relforcerowsecurity forced,has_table_privilege($1,c.oid,'SELECT') OR has_table_privilege($1,c.oid,'INSERT') OR has_table_privilege($1,c.oid,'UPDATE')
    OR has_table_privilege($1,c.oid,'DELETE') OR has_any_column_privilege($1,c.oid,'SELECT') runtime FROM pg_class c WHERE c.oid='hon.school_pay_retry_policies'::regclass`, [CRM_CLOSE_RUNTIME_ROLE])).rows[0];
  ok(t.forced && !t.runtime, 'school_pay_retry_policies: forced RLS, no runtime privilege');
  await assert.rejects(runtime.query('SELECT * FROM hon.school_pay_retry_policies LIMIT 1'), /permission denied/); checks += 1;
  for (const fn of ['read_school_pay_retry_policy(text)', 'set_school_pay_retry_policy(text,jsonb,text,uuid,uuid)', 'read_school_pay_failed_payments(text)']) {
    ok((await sql('SELECT has_function_privilege($1,$2,\'EXECUTE\') x', [CRM_CLOSE_RUNTIME_ROLE, `hon.${fn}`])).rows[0].x === true, `runtime executes ${fn}`);
  }
  for (const fn of ['school_pay_retry_policy_json()', 'school_pay_cycle_retry(uuid,jsonb,text)']) {
    ok((await sql('SELECT has_function_privilege($1,$2,\'EXECUTE\') x', [CRM_CLOSE_RUNTIME_ROLE, `hon.${fn}`])).rows[0].x === false, `runtime cannot execute ${fn}`);
  }
  await assert.rejects(runtime.query("SELECT hon.read_school_pay_failed_payments('x')"), /FORBIDDEN/); checks += 1;
  await assert.rejects(runtime.query("SELECT hon.set_school_pay_retry_policy('x','{}'::jsonb,'k',gen_random_uuid(),gen_random_uuid())"), /VALIDATION_FAILED|FORBIDDEN/); checks += 1;
  { const verify = await readFile(resolve(repo, 'infra/postgres/011_verify_supabase_hon_runtime.sql'), 'utf8');
    const begin = '-- School payment retry policy exact verification (B-TUI-2 0759)', end = '-- End school payment retry policy exact verification.';
    const section = verify.split(begin)[1]?.split(end)[0];
    ok(section, begin);
    await sql(section.replace(/^[^\n]*\n[^\n]*\n/, '').replaceAll('hon_runtime', CRM_CLOSE_RUNTIME_ROLE)); checks += 1; }
  ok((await sql('SELECT count(*)::int n FROM hon.payment_attempts WHERE organization_id=ANY($1::uuid[])', [[ids.organization, ids.otherOrganization]])).rows[0].n === 0, 'no SaaS payment attempt');
  ok([...stripe.charges.values()].every((x) => !('applicationFee' in x)), 'no charge carries an application fee');

  console.log(`PASS: school payment retry policy and failed payments (0759): ${checks} checks.`);
} finally {
  if (app) await app.close();
  await cleanup().catch((error) => console.error('cleanup failed', error));
  await runtime.end();
  await admin.end();
}
