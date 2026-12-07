/**
 * School payment charge review proof (B-TUI-2 piece 5d-2, 0761) over signed HTTP (HON session cookie -> HonIdentityGuard +
 * human UI guards + global ValidationPipe + HonExceptionFilter -> SchoolPayAutopayController -> SchoolPayAutopayService ->
 * protected definer functions on the restricted runtime role with forced RLS), next to the 0337 charge routes and the 0759
 * failed list, on the guarded disposable CRM-close fixture only. The processors are the in-process simulators (no network,
 * no credentials). Resolving a review records a decision: nothing is charged, refunded or paid. Test mode only; synthetic
 * data; no message is sent and HON takes no fee.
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

const session = { mode: 'OIDC', audience: 'hon-school-pay-review', secret: randomBytes(32).toString('hex') };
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
  charge: 'school_pay.autopay.charge', reconcile: 'school_pay.autopay.reconcile', retrySet: 'school_pay.retry_policy.set', resolve: 'school_pay.charge_review.resolve',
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
    await sql('DELETE FROM hon.principal_role_grants WHERE principal_id IN (SELECT p.id FROM hon.principals p JOIN hon.users u ON u.id=p.user_id WHERE u.external_subject LIKE $1)', [`review-${ids.organization}-%`]);
    await sql('DELETE FROM hon.principals WHERE user_id IN (SELECT id FROM hon.users WHERE external_subject LIKE $1)', [`review-${ids.organization}-%`]);
    await sql('DELETE FROM hon.users WHERE external_subject LIKE $1', [`review-${ids.organization}-%`]);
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
  const user = randomUUID(), principal = randomUUID(), subject = `review-${ids.organization}-${label}`;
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

const readReviews = (actor, options = {}) => call(actor, 'GET', '/charge-reviews', options);
const resolveReview = (actor, reviewId, body, options = {}) => call(actor, 'POST', `/charge-reviews/${reviewId}/resolve`, { body, command: COMMAND.resolve, ...options });
const reviewRows = (attemptId) => sql('SELECT * FROM hon.school_pay_charge_reviews WHERE attempt_id=$1 ORDER BY opened_at,id', [attemptId]).then((r) => r.rows);
/** A provider event row as 0758 writes it (owner connection; the 0761 trigger fires whoever writes). */
async function providerEvent(attemptId, outcome, reason, attemptState = 'FAILED') {
  await sql(`INSERT INTO hon.school_pay_provider_events(provider_code,provider_event_id,event_type,account_ref,body_digest,organization_id,school_id,attempt_id,outcome,reason,attempt_state,attempt_version)
    VALUES('STRIPE_CONNECT',$1,'payment_intent.succeeded','acct_simreview',$2,$3,$4,$5,$6,$7,$8,2)`,
    [`evt_P0346${randomBytes(6).toString('hex')}`, 'b'.repeat(64), ids.organization, ids.schoolA, attemptId, outcome, reason, attemptState]);
}

try {
  await cleanup();
  await seed();
  await startApp();
  const stripeConn = await connect(OWN, 'STRIPE_CONNECT');

  // 1. The review list: readers see it read-only; others are refused; nothing is open yet; no fee.
  const empty = (await success(() => readReviews(OWN), 'owner reads charge reviews')).data;
  ok(empty.canManage === true && empty.platformFee === 'NONE' && empty.open.length === 0 && empty.resolved.length === 0, 'nothing to review yet, no fee');
  ok((await success(() => readReviews(READER), 'reader reads charge reviews')).data.canManage === false, 'a reader cannot resolve');
  ok((await success(() => readReviews(AUTOPAYER), 'autopay manager reads charge reviews')).data.canManage === true, 'the autopay manager can resolve');
  await refused(() => readReviews(NONE), 403, 'SCHOOL_PAY_READ_FORBIDDEN', 'review list refused without permission');
  await refused(() => readReviews(OWN, { headers: { 'Idempotency-Key': 'x' } }), 409, 'IDEMPOTENCY_KEY_NOT_ACCEPTED', 'review list with a key');
  await refused(() => call(OWN, 'GET', '/charge-reviews?all=1'), 400, 'VALIDATION_FAILED', 'review list with a query');

  // 2. A late success on a FAILED charge opens one review; the cycle is held and cannot be charged again.
  const a = await prepared('Avery', stripeConn.connectionId, { amounts: [12000] });
  const a1 = await decline(a.cycle, 'EXPIRED_CARD');
  await providerEvent(a1.attemptId, 'NO_CHANGE', 'ALREADY_SETTLED');
  ok((await reviewRows(a1.attemptId)).length === 0, 'a NO_CHANGE event opens no review');
  ok((await failedFor(OWN, a.cycle.cycleId)).retry.reason === 'PAYER_ACTION_NEEDED', 'before the review: the expired card needs the payer');
  await providerEvent(a1.attemptId, 'CONFLICT', 'LATE_SUCCESS');
  await providerEvent(a1.attemptId, 'CONFLICT', 'LATE_SUCCESS');
  const aRows = await reviewRows(a1.attemptId);
  ok(aRows.length === 1 && aRows[0].reason === 'LATE_SUCCESS' && aRows[0].version === 1 && aRows[0].resolution === null && aRows[0].cycle_id === a.cycle.cycleId, 'two CONFLICT events, one open review');
  let list = (await success(() => readReviews(READER), 'reader sees the open review')).data;
  const open = list.open[0];
  ok(list.open.length === 1 && open.reviewId === aRows[0].id && open.attemptId === a1.attemptId && open.cycleId === a.cycle.cycleId && open.billingAccountId === a.payer
    && open.payerName === 'Avery Family' && open.amountMinor === 12000 && open.currency === 'USD' && open.attemptState === 'FAILED' && open.reason === 'LATE_SUCCESS'
    && open.version === 1 && open.resolution === null && open.note === null && open.resolvedAt === null && open.cycleDate === a.cycle.cycleDate, 'the open review shows payer, cycle, amount and attempt state');
  ok(!('accountRef' in open) && !('providerChargeRef' in open), 'no provider reference in the review');
  let item = await failedFor(OWN, a.cycle.cycleId);
  ok(item.retry.reason === 'PROVIDER_REVIEW' && item.retry.nextRetryOn === null, 'the open review holds the cycle');
  const calls = stripe.chargeCalls;
  await refused(() => charge(OWN, a.cycle.cycleId, 12000), 409, 'SCHOOL_PAY_CHARGE_REVIEW_OPEN', 'no second charge while a review is open');
  ok(stripe.chargeCalls === calls, 'the refused charge never reached the processor');

  // 3. Resolving: refusals, then PAYMENT_KEPT with replay; the cycle is never charged again.
  const kept = { expectedVersion: 1, resolution: 'PAYMENT_KEPT', note: 'Stripe kept the late payment.' };
  for (const actor of [READER, NONE]) await refused(() => resolveReview(actor, open.reviewId, kept), 403, 'SCHOOL_PAY_AUTOPAY_FORBIDDEN', `resolve refused for ${actor.subject.split('-').pop()}`);
  for (const body of [{ expectedVersion: 1, resolution: 'REFUND' }, { expectedVersion: 2, resolution: 'PAYMENT_KEPT' }, { expectedVersion: 1, resolution: 'PAYMENT_KEPT', note: '' },
    { expectedVersion: 1, resolution: 'PAYMENT_KEPT', note: 'x'.repeat(501) }, { expectedVersion: 1, resolution: 'PAYMENT_KEPT', note: ' padded ' }, { resolution: 'PAYMENT_KEPT' }]) {
    await refused(() => resolveReview(OWN, open.reviewId, body), 400, 'VALIDATION_FAILED', `bad resolve ${JSON.stringify(body).slice(0, 80)}`);
  }
  await refused(() => resolveReview(OWN, open.reviewId, { ...kept, amountMinor: 1 }), 400, undefined, 'unknown field');
  await refused(() => resolveReview(OWN, open.reviewId, kept, { key: '' }), 409, 'IDEMPOTENCY_KEY_REQUIRED', 'resolve without a key');
  await refused(() => resolveReview(OWN, open.reviewId, kept, { command: COMMAND.charge }), 403, 'HUMAN_UI_REQUIRED', 'resolve under another command header');
  await refused(() => resolveReview(OWN, randomUUID(), kept), 404, 'SCHOOL_PAY_CHARGE_REVIEW_NOT_FOUND', 'an unknown review');
  await refused(() => resolveReview(OWN_B, open.reviewId, kept, { school: ids.schoolB }), 404, 'SCHOOL_PAY_CHARGE_REVIEW_NOT_FOUND', 'school B cannot resolve a school-A review');
  await refused(() => resolveReview(OWN_B, open.reviewId, kept, { school: ids.schoolA }), 403, undefined, 'school-B manager at the school-A route');
  const key = randomUUID();
  const done = (await success(() => resolveReview(AUTOPAYER, open.reviewId, kept, { key }), 'resolve: the processor kept the money')).data.review;
  ok(done.reviewId === open.reviewId && done.version === 2 && done.resolution === 'PAYMENT_KEPT' && done.note === kept.note && done.resolvedAt >= done.openedAt, 'resolved once, with the note');
  const replay = await success(() => resolveReview(AUTOPAYER, open.reviewId, kept, { key }), 'resolve replay');
  ok(replay.meta.replayed === true && replay.data.review.resolvedAt === done.resolvedAt, 'a replay returns the same decision');
  await refused(() => resolveReview(AUTOPAYER, open.reviewId, { ...kept, resolution: 'PAYMENT_RETURNED' }, { key }), 409, 'IDEMPOTENCY_KEY_REUSED', 'resolve key reuse');
  await refused(() => resolveReview(OWN, open.reviewId, { expectedVersion: 1, resolution: 'PAYMENT_RETURNED' }), 409, 'VERSION_CONFLICT', 'a resolved review cannot be resolved again');
  // Review P2: the kept money is recorded once, so HON never shows it owed again.
  const aInvoices = (await sql(`SELECT i.id,i.status,(SELECT count(*)::int FROM hon.invoice_payment_records r WHERE r.invoice_id=i.id AND r.voided_at IS NULL) records,
      (SELECT count(*)::int FROM hon.invoice_payment_records r WHERE r.invoice_id=i.id AND r.method='PROVIDER' AND r.reference=a.provider_charge_ref) provider
    FROM hon.invoices i JOIN hon.school_pay_autopay_cycle_lines l ON l.invoice_id=i.id JOIN hon.school_pay_charge_attempts a ON a.id=$2 WHERE l.cycle_id=$1`, [a.cycle.cycleId, a1.attemptId])).rows;
  ok(aInvoices.length === 1 && aInvoices.every((i) => i.status === 'PAID' && i.records === 1 && i.provider === 1), 'PAYMENT_KEPT: each cycle invoice PAID with exactly one PROVIDER record, after a replay too');
  ok((await sql("SELECT count(*)::int n FROM hon.audit_events WHERE entity_id=$1 AND action_code='school_pay.charge_review.invoice_paid'", [aInvoices[0].id])).rows[0].n === 1, 'one invoice-paid audit row');
  ok((await sql("SELECT count(*)::int n FROM hon.outbox_events WHERE aggregate_id=$1 AND event_type='billing.invoice.payment_recorded'", [aInvoices[0].id])).rows[0].n === 1, 'one payment-recorded outbox event');
  ok((await sql('SELECT state FROM hon.school_pay_charge_attempts WHERE id=$1', [a1.attemptId])).rows[0].state === 'FAILED', 'the attempt itself is not rewritten');
  const row = (await reviewRows(a1.attemptId))[0];
  ok(row.version === 2 && row.resolved_by_principal_id === AUTOPAYER.principal && row.resolution === 'PAYMENT_KEPT', 'the row records who resolved it');
  ok((await sql("SELECT count(*)::int n FROM hon.audit_events WHERE entity_id=$1 AND action_code='school_pay.charge_review.resolve' AND source='HUMAN_UI' AND actor_principal_id=$2", [row.id, AUTOPAYER.principal])).rows[0].n === 1, 'one audit row');
  ok((await sql("SELECT count(*)::int n FROM hon.outbox_events WHERE aggregate_id=$1 AND event_type='school_pay.charge_review.resolved'", [row.id])).rows[0].n === 1, 'one inert outbox event');
  list = (await success(() => readReviews(OWN), 'list after resolving')).data;
  ok(list.open.length === 0 && list.resolved.length === 1 && list.resolved[0].reviewId === open.reviewId, 'the review moved to resolved');
  item = await failedFor(OWN, a.cycle.cycleId);
  ok(item.retry.reason === 'PAID_AT_PROVIDER' && item.retry.nextRetryOn === null, 'a kept payment stops retries for good, before payer action');
  await refused(() => charge(OWN, a.cycle.cycleId, 12000), 409, 'SCHOOL_PAY_CHARGE_INVOICES_CHANGED', 'no charge for a cycle the processor already holds money for (its invoices are paid)');
  await rejectsSql(() => sql("INSERT INTO hon.school_pay_charge_attempts(organization_id,school_id,billing_account_id,cycle_id,plan_id,method_id,connection_id,provider_code,amount_minor,currency,created_by_principal_id) SELECT organization_id,school_id,billing_account_id,cycle_id,plan_id,method_id,connection_id,provider_code,amount_minor,currency,created_by_principal_id FROM hon.school_pay_charge_attempts WHERE id=$1", [a1.attemptId]), /SCHOOL_PAY_CHARGE_REVIEW_OPEN/, 'and no attempt row for a kept cycle, whoever writes');
  await providerEvent(a1.attemptId, 'CONFLICT', 'LATE_SUCCESS');
  ok((await reviewRows(a1.attemptId)).length === 2 && (await failedFor(OWN, a.cycle.cycleId)).retry.reason === 'PROVIDER_REVIEW', 'a new CONFLICT after resolving opens a new review');
  const aSecond = (await reviewRows(a1.attemptId)).find((r) => r.resolution === null);
  await refused(() => resolveReview(OWN, aSecond.id, { expectedVersion: 1, resolution: 'PAYMENT_KEPT' }), 409, 'SCHOOL_PAY_CHARGE_REVIEW_INVOICES_CHANGED', 'kept again: the invoices are already paid, nothing recorded twice');
  ok((await sql('SELECT count(*)::int n FROM hon.invoice_payment_records WHERE invoice_id=$1', [aInvoices[0].id])).rows[0].n === 1, 'still one record');

  // Review P2: PAYMENT_KEPT on a charge that is still open is refused (reconcile settles it); RETURNED is accepted.
  const o = await prepared('Oakley', stripeConn.connectionId, { amounts: [3000] });
  nextOutcome({ outcome: 'PROCESSING' });
  const o1 = (await success(() => charge(OWN, o.cycle.cycleId, 3000), 'a charge left processing')).data.attempt;
  ok(o1.state === 'PROCESSING', 'still processing');
  await providerEvent(o1.attemptId, 'CONFLICT', 'REF_MISMATCH', 'PROCESSING');
  const oReview = (await reviewRows(o1.attemptId))[0];
  await refused(() => resolveReview(OWN, oReview.id, { expectedVersion: 1, resolution: 'PAYMENT_KEPT' }), 409, 'SCHOOL_PAY_CHARGE_REVIEW_INVOICES_CHANGED', 'kept refused while the charge is open');
  ok((await sql('SELECT count(*)::int n FROM hon.invoice_payment_records r JOIN hon.school_pay_autopay_cycle_lines l ON l.invoice_id=r.invoice_id WHERE l.cycle_id=$1', [o.cycle.cycleId])).rows[0].n === 0, 'nothing recorded for the open charge');
  ok((await success(() => resolveReview(OWN, oReview.id, { expectedVersion: 1, resolution: 'PAYMENT_RETURNED' }), 'returned on the open charge')).data.review.resolution === 'PAYMENT_RETURNED', 'returned is accepted');

  // 4. PAYMENT_RETURNED lets the retry policy carry on, and staff may charge again.
  const b = await prepared('Blair', stripeConn.connectionId, { amounts: [7000] });
  const b1 = await decline(b.cycle, 'DECLINED');
  await providerEvent(b1.attemptId, 'CONFLICT', 'AMOUNT_MISMATCH');
  const bReview = (await reviewRows(b1.attemptId))[0];
  ok(bReview.reason === 'AMOUNT_MISMATCH' && (await failedFor(OWN, b.cycle.cycleId)).retry.reason === 'PROVIDER_REVIEW', 'an amount mismatch is held too');
  await success(() => resolveReview(OWN, bReview.id, { expectedVersion: 1, resolution: 'PAYMENT_RETURNED' }), 'resolve: refunded at the processor');
  item = await failedFor(OWN, b.cycle.cycleId);
  ok(item.retry.reason === 'RETRY_SCHEDULED' && item.retry.nextRetryOn === await localDay(3), 'returned: the default retry on day 3 again');
  ok((await success(() => charge(OWN, b.cycle.cycleId, 7000), 'staff charge after a return')).data.attempt.state === 'SUCCEEDED', 'a new charge is accepted');

  // 5. A paid invoice changed afterwards: the guards refuse it today; if a later path changes it, a review opens.
  const c = await prepared('Casey', stripeConn.connectionId, { amounts: [6000] });
  const c1 = (await success(() => charge(OWN, c.cycle.cycleId, 6000), 'a successful charge')).data.attempt;
  ok(c1.state === 'SUCCEEDED', 'charged');
  const [cInv] = (await sql('SELECT i.id,i.status FROM hon.invoices i JOIN hon.school_pay_autopay_cycle_lines l ON l.invoice_id=i.id WHERE l.cycle_id=$1', [c.cycle.cycleId])).rows;
  ok(cInv.status === 'PAID', 'the invoice is PAID by the charge');
  await rejectsSql(() => sql("UPDATE hon.invoices SET status='VOID',version=version+1 WHERE id=$1", [cInv.id]), /INVOICE_PAYMENT_STATUS_GUARD/, 'a PAID invoice cannot be voided');
  await rejectsSql(() => sql('UPDATE hon.invoices SET total_minor=total_minor-1,subtotal_minor=subtotal_minor-1,version=version+1 WHERE id=$1', [cInv.id]), /INVOICE_PAYMENT_STATUS_GUARD/, 'a paid total cannot change');
  ok((await reviewRows(c1.attemptId)).length === 0, 'a refused change opens no review');
  await sql('BEGIN'); await sql('ALTER TABLE hon.invoices DISABLE TRIGGER invoice_payment_status_guard');
  await sql("UPDATE hon.invoices SET status='VOID',version=version+1 WHERE id=$1", [cInv.id]);
  await sql("UPDATE hon.invoices SET status='PAID',version=version+1 WHERE id=$1", [cInv.id]);
  await sql('ALTER TABLE hon.invoices ENABLE TRIGGER invoice_payment_status_guard'); await sql('COMMIT');
  const cRows = await reviewRows(c1.attemptId);
  ok(cRows.length === 1 && cRows[0].reason === 'INVOICE_CHANGED_AFTER_PAYMENT', 'a paid invoice changed after the charge opens one review');
  const cOpen = (await success(() => readReviews(OWN), 'list with the changed invoice')).data.open.find((r) => r.attemptId === c1.attemptId);
  ok(cOpen && cOpen.attemptState === 'SUCCEEDED' && cOpen.amountMinor === 6000, 'reviewed on the successful charge');
  ok(!(await failedFor(OWN, c.cycle.cycleId)), 'a successful cycle is not in the failed list');

  // 6. The table is written open, resolved once, never deleted.
  await rejectsSql(() => sql("UPDATE hon.school_pay_charge_reviews SET resolution='PAYMENT_RETURNED' WHERE id=$1", [row.id]), /IMMUTABLE/, 'a resolved review never changes');
  await rejectsSql(() => sql("UPDATE hon.school_pay_charge_reviews SET reason='REF_MISMATCH' WHERE id=$1", [cRows[0].id]), /IMMUTABLE/, 'an open review keeps its reason');
  await rejectsSql(() => sql('DELETE FROM hon.school_pay_charge_reviews WHERE id=$1', [cRows[0].id]), /IMMUTABLE/, 'a review is never deleted');
  await rejectsSql(() => sql('TRUNCATE hon.school_pay_charge_reviews'), /./, 'no truncate');
  await rejectsSql(() => sql(`INSERT INTO hon.school_pay_charge_reviews(organization_id,school_id,attempt_id,cycle_id,reason) VALUES($1,$2,$3,$4,'LATE_SUCCESS')`,
    [ids.organization, ids.schoolA, c1.attemptId, a.cycle.cycleId]), /IMMUTABLE/, 'a review carries its attempt cycle');
  await rejectsSql(() => sql(`INSERT INTO hon.school_pay_charge_reviews(organization_id,school_id,attempt_id,cycle_id,reason) VALUES($1,$2,$3,$4,'LATE_SUCCESS')`,
    [ids.organization, ids.schoolA, c1.attemptId, c.cycle.cycleId]), /duplicate key|one_open/, 'one open review per attempt');
  await rejectsSql(() => sql(`INSERT INTO hon.school_pay_charge_reviews(organization_id,school_id,attempt_id,cycle_id,reason) VALUES($1,$2,$3,$4,'REFUNDED')`,
    [ids.organization, ids.schoolA, b1.attemptId, b.cycle.cycleId]), /check/i, 'known reasons only');

  // 7. School isolation.
  ok((await success(() => readReviews(OWN_B, { school: ids.schoolB }), 'school B reviews')).data.open.length === 0, 'school B sees no school-A review');
  await refused(() => readReviews(OWN_B, { school: ids.schoolA }), 403, undefined, 'school-B manager at the school-A review list');

  // 8. Runtime ACL, the 011 section, no HON fee.
  const t = (await sql(`SELECT c.relforcerowsecurity forced,has_table_privilege($1,c.oid,'SELECT') OR has_table_privilege($1,c.oid,'INSERT') OR has_table_privilege($1,c.oid,'UPDATE')
    OR has_table_privilege($1,c.oid,'DELETE') OR has_any_column_privilege($1,c.oid,'SELECT') runtime FROM pg_class c WHERE c.oid='hon.school_pay_charge_reviews'::regclass`, [CRM_CLOSE_RUNTIME_ROLE])).rows[0];
  ok(t.forced && !t.runtime, 'school_pay_charge_reviews: forced RLS, no runtime privilege');
  await assert.rejects(runtime.query('SELECT * FROM hon.school_pay_charge_reviews LIMIT 1'), /permission denied/); checks += 1;
  for (const fn of ['read_school_pay_charge_reviews(text)', 'resolve_school_pay_charge_review(text,uuid,jsonb,text,uuid,uuid)']) {
    ok((await sql('SELECT has_function_privilege($1,$2,\'EXECUTE\') x', [CRM_CLOSE_RUNTIME_ROLE, `hon.${fn}`])).rows[0].x === true, `runtime executes ${fn}`);
  }
  for (const fn of ['guard_school_pay_charge_review()', 'school_pay_open_charge_review(uuid,text)', 'school_pay_review_conflict_event()', 'school_pay_review_paid_invoice()',
    'guard_school_pay_reviewed_cycle_charge()', 'school_pay_charge_review_json(hon.school_pay_charge_reviews)', 'school_pay_cycle_retry(uuid,jsonb,text)']) {
    ok((await sql('SELECT has_function_privilege($1,$2,\'EXECUTE\') x', [CRM_CLOSE_RUNTIME_ROLE, `hon.${fn}`])).rows[0].x === false, `runtime cannot execute ${fn}`);
  }
  await assert.rejects(runtime.query("SELECT hon.read_school_pay_charge_reviews('x')"), /FORBIDDEN/); checks += 1;
  await assert.rejects(runtime.query("SELECT hon.resolve_school_pay_charge_review('x',gen_random_uuid(),'{\"expectedVersion\":1,\"resolution\":\"PAYMENT_KEPT\"}'::jsonb,'k',gen_random_uuid(),gen_random_uuid())"), /VALIDATION_FAILED|FORBIDDEN/); checks += 1;
  { const verify = await readFile(resolve(repo, 'infra/postgres/011_verify_supabase_hon_runtime.sql'), 'utf8');
    const begin = '-- School payment charge review exact verification (B-TUI-2 0761)', end = '-- End school payment charge review exact verification.';
    const section = verify.split(begin)[1]?.split(end)[0];
    ok(section, begin);
    await sql(section.replace(/^[^\n]*\n[^\n]*\n/, '').replaceAll('hon_runtime', CRM_CLOSE_RUNTIME_ROLE)); checks += 1; }
  ok((await sql('SELECT count(*)::int n FROM hon.payment_attempts WHERE organization_id=ANY($1::uuid[])', [[ids.organization, ids.otherOrganization]])).rows[0].n === 0, 'no SaaS payment attempt');
  ok([...stripe.charges.values()].every((x) => !('applicationFee' in x)), 'no charge carries an application fee');

  console.log(`PASS: school payment charge reviews (0761): ${checks} checks.`);
} finally {
  if (app) await app.close();
  await cleanup().catch((error) => console.error('cleanup failed', error));
  await runtime.end();
  await admin.end();
}
