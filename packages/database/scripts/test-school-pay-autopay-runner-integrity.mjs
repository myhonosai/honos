/**
 * School autopay runner proof (B-TUI-2 piece 5c-2, 0760): the API's SchoolPayAutopayRunner (runner context -> the fixed
 * runner definer functions on the restricted runtime role) next to the staff routes that set the fixture up over signed
 * HTTP, on the guarded disposable CRM-close fixture only. The processor is the in-process Stripe simulator (no network,
 * no credentials). Days pass by moving fixture timestamps back (owner connection, triggers off, fixture only). Test mode
 * only; synthetic data; no message is sent and HON takes no fee.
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
const { SchoolPayAutopayRunner } = await load('school-payments/school-pay-autopay-runner.js');
const { SCHOOL_PAYMENT_ADAPTERS, SimulatedStripeConnectAdapter, SimulatedSquareAdapter, UnconfiguredSchoolPaymentAdapter } = await load('school-payments/school-payment-adapter.js');
const { SCHOOL_PAYMENT_VAULT, SchoolPaymentVault } = await load('school-payments/school-payment-vault.js');

const admin = new pg.Client(targets.owner);
await admin.connect();
await verifyCrmCloseProofConnection(admin, CRM_CLOSE_OWNER_ROLE);
const runtime = new pg.Client(targets.runtime);
await runtime.connect();
await verifyCrmCloseProofConnection(runtime, CRM_CLOSE_RUNTIME_ROLE);

const session = { mode: 'OIDC', audience: 'hon-school-pay-runner', secret: randomBytes(32).toString('hex') };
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
    providers: [HonIdentityGuard, HonIdentityService, SchoolPaymentService, SchoolPayMethodService, SchoolPayAutopayService, SchoolPayChargeService, SchoolPayAutopayRunner,
      { provide: RuntimeDatabaseService, useValue: database }, { provide: SCHOOL_PAYMENT_ADAPTERS, useValue: adapters }, { provide: SCHOOL_PAYMENT_VAULT, useValue: new SchoolPaymentVault(randomBytes(32), 'proof-0760') }],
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
  charge: 'school_pay.autopay.charge', reconcile: 'school_pay.autopay.reconcile',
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
    await sql('DELETE FROM hon.principal_role_grants WHERE principal_id IN (SELECT p.id FROM hon.principals p JOIN hon.users u ON u.id=p.user_id WHERE u.external_subject LIKE $1)', [`runner-${ids.organization}-%`]);
    await sql('DELETE FROM hon.principals WHERE user_id IN (SELECT id FROM hon.users WHERE external_subject LIKE $1)', [`runner-${ids.organization}-%`]);
    await sql('DELETE FROM hon.users WHERE external_subject LIKE $1', [`runner-${ids.organization}-%`]);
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
  const user = randomUUID(), principal = randomUUID(), subject = `runner-${ids.organization}-${label}`;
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

const RUNNER = '00000000-0000-4000-8000-000000000345';
const invoicesOf = (cycleId) => sql(`SELECT i.status::text status,(SELECT count(*)::int FROM hon.invoice_payment_records r WHERE r.invoice_id=i.id) records,
  (SELECT r.actor_principal_id FROM hon.invoice_payment_records r WHERE r.invoice_id=i.id LIMIT 1) actor
  FROM hon.invoices i JOIN hon.school_pay_autopay_cycle_lines l ON l.invoice_id=i.id WHERE l.cycle_id=$1 ORDER BY i.id`, [cycleId]).then((r) => r.rows);
const attemptsOf = (cycleId) => sql('SELECT * FROM hon.school_pay_charge_attempts WHERE cycle_id=$1 ORDER BY created_at,id', [cycleId]).then((r) => r.rows);
const cyclesOf = (payerId) => sql('SELECT * FROM hon.school_pay_autopay_cycles WHERE billing_account_id=$1 ORDER BY cycle_date,created_at', [payerId]).then((r) => r.rows);
const nextOutcome = (outcome) => { const original = stripe.chargeOffSession.bind(stripe); stripe.chargeOffSession = async (input) => { stripe.chargeOutcomes.set(input.attemptId, outcome); stripe.chargeOffSession = original; return original(input); }; };
/** Fixture-only time travel: the attempt's last change happened earlier (its creation order is kept). */
async function backdate(attemptId, { days = 0, minutes = 0 }) {
  await sql('BEGIN');
  await sql('ALTER TABLE hon.school_pay_charge_attempts DISABLE TRIGGER school_pay_charge_attempt_guard');
  await sql(`UPDATE hon.school_pay_charge_attempts SET updated_at=updated_at-make_interval(days=>$2,mins=>$3),
    finished_at=finished_at-make_interval(days=>$2,mins=>$3) WHERE id=$1`, [attemptId, days, minutes]);
  await sql('ALTER TABLE hon.school_pay_charge_attempts ENABLE TRIGGER school_pay_charge_attempt_guard');
  await sql('COMMIT');
}
/** A payer with a saved card, autopay on it and memberships due on the given school day; nothing prepared. */
async function enrolled(label, { amounts = [10000], nextDays = 0, school = ids.schoolA, actor = OWN } = {}) {
  const payerId = await payer(label, 'Family', { school });
  const method = await saveMethod(actor, payerId, stripeConn.connectionId);
  for (const [i, amount] of amounts.entries()) await membership(payerId, await person(`${label}${i}`, 'Family', { school }), `PLAN_${i}`, { amount, school, nextDays });
  const plan = (await success(() => enroll(actor, payerId, method.methodId), `${label}: enroll`)).data.plan;
  return { payer: payerId, method, plan };
}
let runner, stripeConn;
const run = async (label) => { const summary = await runner.runOnce(); assert.ok(summary.failed === 0, `${label}: ${JSON.stringify(summary)}`); return summary; };
/** One statement on the runtime role in a tenant context with the given settings (for refusals). */
async function asRuntime(statement, values, { principal = RUNNER, type = 'INTEGRATION', source = 'AUTOPAY_RUNNER', subject = '', org = ids.organization, school = ids.schoolA } = {}) {
  await runtime.query('BEGIN');
  try {
    await runtime.query(`SELECT set_config('app.hon_organization_id',$1,true),set_config('app.hon_school_id',$2,true),set_config('app.hon_principal_id',$3,true),
      set_config('app.hon_principal_type',$4,true),set_config('app.hon_source',$5,true),set_config('app.hon_external_subject',$6,true)`, [org, school, principal, type, source, subject]);
    return (await runtime.query(statement, values)).rows[0];
  } finally { await runtime.query('ROLLBACK'); }
}

try {
  await cleanup();
  await seed();
  await startApp();
  runner = app.get(SchoolPayAutopayRunner);
  stripeConn = await connect(OWN, 'STRIPE_CONNECT');

  // 1. Hands-off: a payer due today is prepared and charged by the runner; a second run does nothing.
  const a = await enrolled('Avery', { amounts: [12000, 8000] });
  let calls = stripe.chargeCalls;
  let s = await run('first run');
  const aCycles = await cyclesOf(a.payer);
  ok(aCycles.length === 1 && aCycles[0].created_by_principal_id === RUNNER && aCycles[0].cycle_date.toISOString?.() !== undefined, 'the runner prepared one cycle');
  ok(s.prepared >= 1 && s.charged >= 1, `prepared and charged: ${JSON.stringify(s)}`);
  const aAttempts = await attemptsOf(aCycles[0].id);
  ok(aAttempts.length === 1 && aAttempts[0].state === 'SUCCEEDED' && aAttempts[0].created_by_principal_id === RUNNER && Number(aAttempts[0].amount_minor) === 20000, 'one SUCCEEDED attempt for 200.00 by the runner');
  ok((await invoicesOf(aCycles[0].id)).every((i) => i.status === 'PAID' && i.records === 1 && i.actor === RUNNER), 'both invoices PAID by the runner');
  ok(stripe.chargeCalls === calls + 1, 'the processor was called once');
  ok((await sql("SELECT count(*)::int n FROM hon.audit_events WHERE entity_id=$1 AND source='AUTOPAY_RUNNER' AND actor_principal_id=$2", [aAttempts[0].id, RUNNER])).rows[0].n === 2, 'attempt audit rows name the runner');
  ok((await sql("SELECT count(*)::int n FROM hon.audit_events WHERE entity_id=$1 AND source='AUTOPAY_RUNNER' AND action_code='school_pay.autopay.cycle'", [aCycles[0].id])).rows[0].n === 1, 'cycle audit row names the runner');
  ok((await sql("SELECT count(*)::int n FROM hon.school_pay_autopay_events WHERE entity_id=$1 AND kind='CYCLE_PREPARED' AND actor_principal_id=$2", [aCycles[0].id, RUNNER])).rows[0].n === 1, 'cycle history row');
  calls = stripe.chargeCalls;
  s = await run('second run');
  ok((await cyclesOf(a.payer)).length === 1 && stripe.chargeCalls === calls && s.prepared === 0 && s.charged === 0, 'a second run the same day does nothing');
  ok((await success(() => readCharges(READER, a.payer), 'staff see the runner charge')).data.attempts[0].state === 'SUCCEEDED', 'staff read shows the runner attempt');

  // 2. A cycle staff prepared for today is charged by the runner; one prepared for a later day waits.
  const b = await enrolled('Blake', { amounts: [9000] });
  const bCycle = (await success(async () => prepare(OWN, b.plan.planId, 1, await localDay(0)), 'staff prepare today')).data.cycle;
  const c = await enrolled('Casey', { amounts: [7000], nextDays: 3 });
  const cCycle = (await success(async () => prepare(OWN, c.plan.planId, 1, await localDay(3)), 'staff prepare day 3')).data.cycle;
  await run('third run');
  ok((await attemptsOf(bCycle.cycleId)).map((x) => x.state).join() === 'SUCCEEDED', 'the staff-prepared cycle for today was charged');
  ok((await attemptsOf(cCycle.cycleId)).length === 0, 'a cycle for a later day is not charged yet');
  ok((await cyclesOf(c.payer)).length === 1, 'and not prepared twice');

  // 3. A decline is retried on the policy's day (default day 3 and day 7), never before; then stops.
  const d = await enrolled('Drew', { amounts: [5000] });
  nextOutcome({ outcome: 'FAILED', failureClass: 'DECLINED' });
  await run('decline run');
  const dCycle = (await cyclesOf(d.payer))[0];
  let dAttempts = await attemptsOf(dCycle.id);
  ok(dAttempts.length === 1 && dAttempts[0].state === 'FAILED' && dAttempts[0].failure_class === 'DECLINED', 'the first charge was declined');
  calls = stripe.chargeCalls;
  await run('same-day run');
  ok((await attemptsOf(dCycle.id)).length === 1 && stripe.chargeCalls === calls, 'no retry on the same day');
  await backdate(dAttempts[0].id, { days: 2 });
  await run('day-2 run');
  ok((await attemptsOf(dCycle.id)).length === 1, 'no retry on day 2');
  await backdate(dAttempts[0].id, { days: 1 });
  nextOutcome({ outcome: 'FAILED', failureClass: 'INSUFFICIENT_FUNDS' });
  s = await run('day-3 run');
  dAttempts = await attemptsOf(dCycle.id);
  ok(dAttempts.length === 2 && dAttempts[1].state === 'FAILED' && s.retried >= 1, 'retried on day 3 (declined again)');
  await backdate(dAttempts[1].id, { days: 3 });
  await run('3 days after the 2nd failure');
  ok((await attemptsOf(dCycle.id)).length === 2, 'the second retry waits 4 days');
  await backdate(dAttempts[1].id, { days: 1 });
  nextOutcome({ outcome: 'FAILED', failureClass: 'DECLINED' });
  await run('4 days after the 2nd failure');
  dAttempts = await attemptsOf(dCycle.id);
  ok(dAttempts.length === 3 && dAttempts[2].state === 'FAILED', 'retried on day 7');
  await backdate(dAttempts[2].id, { days: 30 });
  await run('after the last retry');
  ok((await attemptsOf(dCycle.id)).length === 3, 'retries used: the runner stops');
  ok((await sql('SELECT count(*)::int n FROM hon.invoice_payment_records r JOIN hon.school_pay_autopay_cycle_lines l ON l.invoice_id=r.invoice_id WHERE l.cycle_id=$1', [dCycle.id])).rows[0].n === 0, 'no payment recorded for failures');

  // A retry that succeeds pays the cycle.
  const e = await enrolled('Emery', { amounts: [6000] });
  nextOutcome({ outcome: 'FAILED', failureClass: 'DECLINED' });
  await run('Emery decline');
  const eCycle = (await cyclesOf(e.payer))[0];
  await backdate((await attemptsOf(eCycle.id))[0].id, { days: 3 });
  await run('Emery retry');
  ok((await attemptsOf(eCycle.id)).map((x) => x.state).join() === 'FAILED,SUCCEEDED' && (await invoicesOf(eCycle.id)).every((i) => i.status === 'PAID'), 'a retry that succeeds pays the cycle');

  // 4. Never retried: a payer-action failure, a paused plan, a cycle held for review.
  const f = await enrolled('Finley', { amounts: [4000] });
  nextOutcome({ outcome: 'FAILED', failureClass: 'EXPIRED_CARD' });
  await run('Finley expired card');
  const fCycle = (await cyclesOf(f.payer))[0];
  await backdate((await attemptsOf(fCycle.id))[0].id, { days: 10 });
  await run('Finley later');
  ok((await attemptsOf(fCycle.id)).length === 1, 'an expired card is never retried by the runner');
  const g = await enrolled('Gray', { amounts: [4500] });
  nextOutcome({ outcome: 'FAILED', failureClass: 'DECLINED' });
  await run('Gray decline');
  const gCycle = (await cyclesOf(g.payer))[0];
  await backdate((await attemptsOf(gCycle.id))[0].id, { days: 3 });
  await success(() => setState(OWN, g.plan.planId, 1, 'PAUSED'), 'pause Gray');
  await run('Gray paused');
  ok((await attemptsOf(gCycle.id)).length === 1, 'a paused plan is never retried');
  const h = await enrolled('Harper', { amounts: [4200] });
  nextOutcome({ outcome: 'FAILED', failureClass: 'DECLINED' });
  await run('Harper decline');
  const hCycle = (await cyclesOf(h.payer))[0];
  const hAttempt = (await attemptsOf(hCycle.id))[0];
  await sql(`INSERT INTO hon.school_pay_provider_events(provider_code,provider_event_id,event_type,account_ref,body_digest,organization_id,school_id,attempt_id,outcome,reason,attempt_state,attempt_version)
    VALUES('STRIPE_CONNECT',$1,'payment_intent.succeeded','acct_simrunner',$2,$3,$4,$5,'CONFLICT','LATE_SUCCESS','FAILED',$6)`,
    [`evt_P0345${randomBytes(6).toString('hex')}`, 'b'.repeat(64), ids.organization, ids.schoolA, hAttempt.id, hAttempt.version]);
  await backdate(hAttempt.id, { days: 3 });
  await run('Harper held');
  ok((await attemptsOf(hCycle.id)).length === 1, 'a cycle with a CONFLICT event is never charged again by the runner');

  // 5. Reconcile: a lost answer stays UNKNOWN, then the processor's own record settles it after 15 minutes.
  const k = await enrolled('Kai', { amounts: [3300] });
  nextOutcome({ lostAnswer: true });
  await run('Kai lost answer');
  const kCycle = (await cyclesOf(k.payer))[0];
  let kAttempt = (await attemptsOf(kCycle.id))[0];
  ok(kAttempt.state === 'UNKNOWN', 'a lost answer is UNKNOWN');
  await run('Kai too soon');
  ok((await attemptsOf(kCycle.id))[0].state === 'UNKNOWN', 'not reconciled within 15 minutes');
  await backdate(kAttempt.id, { minutes: 20 });
  s = await run('Kai reconcile');
  kAttempt = (await attemptsOf(kCycle.id))[0];
  ok(kAttempt.state === 'SUCCEEDED' && s.reconciled >= 1 && (await attemptsOf(kCycle.id)).length === 1, 'reconciled from the processor record: SUCCEEDED, no second attempt');
  ok((await invoicesOf(kCycle.id)).every((i) => i.status === 'PAID'), 'reconciled cycle is PAID');

  // 6. A provider that is not set up here: nothing is written, nothing is used up.
  const m = await enrolled('Morgan', { amounts: [2500] });
  adapters.set('STRIPE_CONNECT', new UnconfiguredSchoolPaymentAdapter('STRIPE_CONNECT'));
  try { s = await run('not configured'); } finally { adapters.set('STRIPE_CONNECT', stripe); }
  ok((await cyclesOf(m.payer)).length === 0 && s.skipped >= 1, 'skipped: no cycle prepared and no attempt written');
  await run('configured again');
  ok((await cyclesOf(m.payer)).length === 1, 'prepared and charged once the provider is set up');

  // 7. Schools: a school without an active entitlement or not ACTIVE has no runner work.
  const other = await staff('other-owner', [await role(ids.otherOrganization, allPermissions, 'OWNER')], { org: ids.otherOrganization, school: ids.otherSchool });
  const oConn = await connect(other, 'STRIPE_CONNECT');
  const oPayer = await payer('Olive', 'Family', { org: ids.otherOrganization, school: ids.otherSchool });
  const oMethod = await saveMethod(other, oPayer, oConn.connectionId);
  await membership(oPayer, await person('Olive0', 'Family', { org: ids.otherOrganization, school: ids.otherSchool }), 'PLAN_0', { amount: 1500, org: ids.otherOrganization, school: ids.otherSchool });
  await success(() => enroll(other, oPayer, oMethod.methodId), 'other org enroll');
  await sql("UPDATE hon.organization_entitlements SET effective_until=clock_timestamp() WHERE organization_id=$1", [ids.otherOrganization]);
  const listed = (await database.callSchoolPayRunnerSchools(JSON.stringify({ limit: 100 }))).schools.map((x) => x.schoolId);
  ok(listed.includes(ids.schoolA) && !listed.includes(ids.otherSchool), 'an unentitled school is not listed');
  await run('unentitled');
  ok((await cyclesOf(oPayer)).length === 0, 'nothing prepared for the unentitled school');
  await assert.rejects(asRuntime('SELECT hon.read_school_pay_runner_work() AS data', [], { org: ids.otherOrganization, school: ids.otherSchool }), /SCHOOL_PAY_RUNNER_FORBIDDEN/); checks += 1;

  // 8. Only the runner context can call the runner functions; payloads are closed.
  for (const [label, options] of [['a human principal', { principal: OWN.principal, type: 'HUMAN_USER' }], ['another source', { source: 'HUMAN_UI' }],
    ['a subject', { subject: OWN.subject }], ['another integration', { principal: '00000000-0000-4000-8000-000000000339' }]]) {
    await assert.rejects(asRuntime('SELECT hon.read_school_pay_runner_work() AS data', [], options), /SCHOOL_PAY_RUNNER_FORBIDDEN/, label); checks += 1;
    await assert.rejects(asRuntime('SELECT hon.begin_school_pay_runner_charge($1::uuid,$2,gen_random_uuid()) AS data', [cCycle.cycleId, 'CHARGE'], options), /SCHOOL_PAY_RUNNER_FORBIDDEN/, label); checks += 1;
  }
  await assert.rejects(asRuntime('SELECT hon.read_school_pay_runner_schools($1::jsonb) AS data', [JSON.stringify({ limit: 10 })]), /VALIDATION_FAILED/); checks += 1;
  // The context-free school list is the runner's alone: no tenant, and only the runner principal and source.
  const noTenant = { org: '', school: '' };
  ok((await asRuntime('SELECT hon.read_school_pay_runner_schools($1::jsonb) AS data', [JSON.stringify({ limit: 10 })], noTenant)).data.schools.length > 0, 'the runner lists schools with no tenant');
  for (const [label, options] of [['no principal', { principal: '', type: '', source: '' }], ['a human principal', { principal: OWN.principal, type: 'HUMAN_USER' }], ['another source', { source: 'HUMAN_UI' }],
    ['a subject', { subject: OWN.subject }], ['another integration', { principal: '00000000-0000-4000-8000-000000000339' }]]) {
    await assert.rejects(asRuntime('SELECT hon.read_school_pay_runner_schools($1::jsonb) AS data', [JSON.stringify({ limit: 10 })], { ...noTenant, ...options }), /SCHOOL_PAY_RUNNER_FORBIDDEN/, `school list: ${label}`); checks += 1;
  }
  for (const bad of [{}, { limit: 0 }, { limit: 101 }, { limit: 5, after: 'x' }, { limit: 5, extra: 1 }]) {
    await assert.rejects(database.callSchoolPayRunnerSchools(JSON.stringify(bad)), /VALIDATION_FAILED/, JSON.stringify(bad)); checks += 1;
  }
  await assert.rejects(asRuntime('SELECT hon.begin_school_pay_runner_charge($1::uuid,$2,gen_random_uuid()) AS data', [cCycle.cycleId, 'STAFF']), /VALIDATION_FAILED/); checks += 1;
  // Not due: a cycle for a later day, and a cycle already charged.
  await assert.rejects(asRuntime('SELECT hon.begin_school_pay_runner_charge($1::uuid,$2,gen_random_uuid()) AS data', [cCycle.cycleId, 'CHARGE']), /SCHOOL_PAY_RUNNER_NOT_DUE/); checks += 1;
  await assert.rejects(asRuntime('SELECT hon.begin_school_pay_runner_charge($1::uuid,$2,gen_random_uuid()) AS data', [aCycles[0].id, 'CHARGE']), /SCHOOL_PAY_RUNNER_NOT_DUE/); checks += 1;
  await assert.rejects(asRuntime('SELECT hon.begin_school_pay_runner_charge($1::uuid,$2,gen_random_uuid()) AS data', [dCycle.id, 'RETRY']), /SCHOOL_PAY_RUNNER_NOT_DUE/); checks += 1;
  await assert.rejects(asRuntime('SELECT hon.prepare_school_pay_runner_cycle($1::uuid,gen_random_uuid()) AS data', [a.plan.planId]), /SCHOOL_PAY_RUNNER_NOT_DUE/); checks += 1;
  await assert.rejects(asRuntime('SELECT hon.finish_school_pay_runner_charge($1::uuid,$2::jsonb,gen_random_uuid()) AS data',
    [aAttempts[0].id, JSON.stringify({ expectedVersion: 2, outcome: 'FAILED', failureClass: 'DECLINED', amountMinor: 20000, currency: 'USD' })]), /VERSION_CONFLICT|SCHOOL_PAY_CHARGE_STATE/); checks += 1;
  await assert.rejects(asRuntime('SELECT hon.read_school_pay_runner_attempt($1::uuid) AS data', [aAttempts[0].id], { school: ids.schoolB }), /SCHOOL_PAY_CHARGE_NOT_FOUND/); checks += 1;
  // Two runners: the second begin for the same cycle is refused under the payer lock.
  const n2 = await enrolled('Noor', { amounts: [2000] });
  const nCycle = (await success(async () => prepare(OWN, n2.plan.planId, 1, await localDay(0)), 'staff prepare Noor')).data.cycle;
  await runtime.query('BEGIN');
  await runtime.query(`SELECT set_config('app.hon_organization_id',$1,true),set_config('app.hon_school_id',$2,true),set_config('app.hon_principal_id',$3,true),
    set_config('app.hon_principal_type','INTEGRATION',true),set_config('app.hon_source','AUTOPAY_RUNNER',true),set_config('app.hon_external_subject','',true)`, [ids.organization, ids.schoolA, RUNNER]);
  const first = (await runtime.query('SELECT hon.begin_school_pay_runner_charge($1::uuid,$2,gen_random_uuid()) AS data', [nCycle.cycleId, 'CHARGE'])).rows[0].data;
  ok(first.attempt.state === 'PENDING' && first.provider.accountRef, 'the first runner begins an attempt (provider references stay API side)');
  // A second runtime connection (the proof's runtime client is busy holding the first transaction).
  const runtime2 = new pg.Client(targets.runtime); await runtime2.connect();
  const second = (async () => {
    await runtime2.query('BEGIN');
    try {
      await runtime2.query(`SELECT set_config('app.hon_organization_id',$1,true),set_config('app.hon_school_id',$2,true),set_config('app.hon_principal_id',$3,true),
        set_config('app.hon_principal_type','INTEGRATION',true),set_config('app.hon_source','AUTOPAY_RUNNER',true),set_config('app.hon_external_subject','',true)`, [ids.organization, ids.schoolA, RUNNER]);
      await runtime2.query('SELECT hon.begin_school_pay_runner_charge($1::uuid,$2,gen_random_uuid()) AS data', [nCycle.cycleId, 'CHARGE']);
      return null;
    } catch (error) { return error; } finally { await runtime2.query('ROLLBACK'); await runtime2.end(); }
  })();
  await new Promise((r) => setTimeout(r, 300));
  await runtime.query('COMMIT');
  const refusal = await second;
  ok(refusal && /SCHOOL_PAY_RUNNER_NOT_DUE/.test(refusal.message), `the second runner waits for the payer lock, then is refused: ${refusal?.message}`);
  ok((await attemptsOf(nCycle.cycleId)).length === 1, 'one attempt for the cycle');

  // 9. Runtime ACL, the 011 section, no HON fee.
  for (const fn of ['read_school_pay_runner_schools(jsonb)', 'read_school_pay_runner_work()', 'prepare_school_pay_runner_cycle(uuid,uuid)', 'begin_school_pay_runner_charge(uuid,text,uuid)',
    'read_school_pay_runner_attempt(uuid)', 'finish_school_pay_runner_charge(uuid,jsonb,uuid)']) {
    ok((await sql('SELECT has_function_privilege($1,$2,\'EXECUTE\') x', [CRM_CLOSE_RUNTIME_ROLE, `hon.${fn}`])).rows[0].x === true, `runtime executes ${fn}`);
  }
  for (const fn of ['require_school_pay_runner()', 'school_pay_runner_school_ok(uuid,uuid)', 'school_pay_runner_cycle_due(uuid,text,jsonb)', 'school_pay_runner_context(hon.school_pay_charge_attempts)']) {
    ok((await sql('SELECT has_function_privilege($1,$2,\'EXECUTE\') x', [CRM_CLOSE_RUNTIME_ROLE, `hon.${fn}`])).rows[0].x === false, `runtime cannot execute ${fn}`);
  }
  ok((await sql("SELECT count(*)::int n FROM hon.principal_role_grants WHERE principal_id=$1", [RUNNER])).rows[0].n === 0
    && (await sql("SELECT principal_type,user_id FROM hon.principals WHERE id=$1", [RUNNER])).rows[0].principal_type === 'INTEGRATION', 'the runner is a code-owned integration principal with no role');
  { const verify = await readFile(resolve(repo, 'infra/postgres/011_verify_supabase_hon_runtime.sql'), 'utf8');
    const begin = '-- School autopay runner exact verification (B-TUI-2 0760)', end = '-- End school autopay runner exact verification.';
    const section = verify.split(begin)[1]?.split(end)[0];
    ok(section, begin);
    await sql(section.replace(/^[^\n]*\n[^\n]*\n/, '').replaceAll('hon_runtime', CRM_CLOSE_RUNTIME_ROLE)); checks += 1; }
  ok((await sql('SELECT count(*)::int n FROM hon.payment_attempts WHERE organization_id=ANY($1::uuid[])', [[ids.organization, ids.otherOrganization]])).rows[0].n === 0, 'no SaaS payment attempt');
  ok([...stripe.charges.values()].every((x) => !('applicationFee' in x)), 'no charge carries an application fee');

  console.log(`PASS: school autopay runner (0760): ${checks} checks.`);
} finally {
  if (app) await app.close();
  await cleanup().catch((error) => console.error('cleanup failed', error));
  await runtime.end();
  await admin.end();
}
