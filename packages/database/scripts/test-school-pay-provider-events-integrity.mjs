/**
 * School payment provider event proof (B-TUI-2 piece 5b, 0758): signed Stripe Connect webhooks over raw HTTP
 * (schoolPayWebhookTransport -> SchoolPayWebhookController -> SchoolPayWebhookService -> the two fixed provider-event
 * definer functions on the restricted runtime role), next to the 0337 staff charge routes, on the guarded disposable
 * CRM-close fixture only. The processor is the in-process simulator (no network, no credentials, a synthetic signing
 * secret). Test mode only; synthetic data; no message is sent and HON takes no fee.
 */
import pg from 'pg';
import assert from 'node:assert/strict';
import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { setTuitionSwitch } from './school-pay-tuition-switch-fixture.mjs';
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
const { SchoolPayWebhookController } = await load('school-payments/school-pay-webhook.controller.js');
const { SchoolPayWebhookService, SCHOOL_PAY_WEBHOOK_CLOCK } = await load('school-payments/school-pay-webhook.service.js');
const { SCHOOL_PAY_STRIPE_WEBHOOK_SECRET, schoolPayWebhookTransport } = await load('school-payments/school-pay-webhook.js');
const { SCHOOL_PAYMENT_ADAPTERS, SimulatedStripeConnectAdapter, SimulatedSquareAdapter, UnconfiguredSchoolPaymentAdapter } = await load('school-payments/school-payment-adapter.js');
const { SCHOOL_PAYMENT_VAULT, SchoolPaymentVault } = await load('school-payments/school-payment-vault.js');

const admin = new pg.Client(targets.owner);
await admin.connect();
await verifyCrmCloseProofConnection(admin, CRM_CLOSE_OWNER_ROLE);
const runtime = new pg.Client(targets.runtime);
await runtime.connect();
await verifyCrmCloseProofConnection(runtime, CRM_CLOSE_RUNTIME_ROLE);

const session = { mode: 'OIDC', audience: 'hon-school-pay-webhooks', secret: randomBytes(32).toString('hex') };
process.env.HON_AUTH_MODE = session.mode; process.env.HON_SESSION_AUDIENCE = session.audience; process.env.HON_SESSION_JWT_SECRET = session.secret;

const LA = 'America/Los_Angeles';
const ids = Object.fromEntries(['organization', 'otherOrganization', 'schoolA', 'schoolB', 'otherSchool'].map((key) => [key, randomUUID()]));
const sql = (text, values = []) => admin.query(text, values);
let checks = 0;
const ok = (condition, message) => { checks += 1; assert.ok(condition, message); };

const WEBHOOK_SECRET = `whsec_${randomBytes(18).toString('hex')}`;
const EVENT_PREFIX = `evt_P0758${randomBytes(6).toString('hex')}`;
const stripe = new SimulatedStripeConnectAdapter();
const square = new SimulatedSquareAdapter();
const adapters = new Map([['STRIPE_CONNECT', stripe], ['SQUARE', square]]);
let app, origin;
const database = new RuntimeDatabaseService();

async function startApp() {
  const module = await Test.createTestingModule({
    controllers: [SchoolPaymentController, SchoolPayMethodController, SchoolPayAutopayController, SchoolPayChargeController, SchoolPayWebhookController],
    providers: [HonIdentityGuard, HonIdentityService, SchoolPaymentService, SchoolPayMethodService, SchoolPayAutopayService, SchoolPayChargeService, SchoolPayWebhookService,
      { provide: SCHOOL_PAY_STRIPE_WEBHOOK_SECRET, useValue: WEBHOOK_SECRET }, { provide: SCHOOL_PAY_WEBHOOK_CLOCK, useValue: () => Date.now() },
      { provide: RuntimeDatabaseService, useValue: database }, { provide: SCHOOL_PAYMENT_ADAPTERS, useValue: adapters }, { provide: SCHOOL_PAYMENT_VAULT, useValue: new SchoolPaymentVault(randomBytes(32), 'proof-0758') }],
  }).compile();
  app = module.createNestApplication({ logger: false, bodyParser: false });
  app.use(schoolPayWebhookTransport());
  app.use(apiRequire('express').json({ limit: '2mb', strict: true }));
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
    await sql('ALTER TABLE hon.school_pay_provider_events DISABLE TRIGGER USER');
    await sql('DELETE FROM hon.school_pay_provider_events WHERE provider_event_id LIKE $1', [`${EVENT_PREFIX}%`]);
    await sql('ALTER TABLE hon.school_pay_provider_events ENABLE TRIGGER USER');
    const left = (await sql('SELECT count(*)::int n FROM hon.school_pay_charge_attempts WHERE organization_id = ANY($1::uuid[])', [[ids.organization, ids.otherOrganization]])).rows[0].n;
    if (left) throw new Error('fixture cleanup left charge fixtures behind');
    await sql('DELETE FROM hon.principal_role_grants WHERE principal_id IN (SELECT p.id FROM hon.principals p JOIN hon.users u ON u.id=p.user_id WHERE u.external_subject LIKE $1)', [`hook-${ids.organization}-%`]);
    await sql('DELETE FROM hon.principals WHERE user_id IN (SELECT id FROM hon.users WHERE external_subject LIKE $1)', [`hook-${ids.organization}-%`]);
    await sql('DELETE FROM hon.users WHERE external_subject LIKE $1', [`hook-${ids.organization}-%`]);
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
  const user = randomUUID(), principal = randomUUID(), subject = `hook-${ids.organization}-${label}`;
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
async function saveMethod(actor, billingAccount, connectionId, kind = 'CARD') {
  const started = await call(actor, 'POST', `/payers/${billingAccount}/method-setups`, { body: { connectionId, methodKinds: [kind], consentTextVersion: kind === 'CARD' ? 'card-on-file-v1' : 'ach-mandate-v1' }, command: COMMAND.setup });
  assert.equal(started.status, 200, JSON.stringify(started.body));
  const state = new URL(started.body.data.setupUrl).searchParams.get('state');
  const done = await call(actor, 'POST', `/payers/${billingAccount}/method-setups/${started.body.data.setup.setupId}/finish`, { body: { expectedVersion: 1, setupState: state }, command: COMMAND.finish });
  assert.equal(done.status, 200, JSON.stringify(done.body));
  return done.body.data.method;
}
/** One payer with a saved method, autopay on it, and today's cycle prepared (two students; the second gets no discount). */
async function prepared(label, connectionId, { kind = 'CARD', amounts = [12000, 8000], school = ids.schoolA, actor = OWN } = {}) {
  const payerId = await payer(label, 'Family', { school });
  const method = await saveMethod(actor, payerId, connectionId, kind);
  for (const [i, amount] of amounts.entries()) await membership(payerId, await person(`${label}${i}`, 'Family', { school }), `PLAN_${i}`, { amount, school });
  const plan = (await success(() => enroll(actor, payerId, method.methodId), `${label}: enroll`)).data.plan;
  const cycle = (await success(async () => prepare(actor, plan.planId, 1, await localDay(0)), `${label}: prepare`)).data.cycle;
  return { payer: payerId, method, plan, cycle };
}
const invoicesOf = (cycleId) => sql(`SELECT i.id,i.status::text status,i.total_minor,(SELECT count(*)::int FROM hon.invoice_payment_records r WHERE r.invoice_id=i.id) records
  FROM hon.invoices i JOIN hon.school_pay_autopay_cycle_lines l ON l.invoice_id=i.id WHERE l.cycle_id=$1 ORDER BY i.id`, [cycleId]).then((r) => r.rows);
const attemptRow = (id) => sql('SELECT * FROM hon.school_pay_charge_attempts WHERE id=$1', [id]).then((r) => r.rows[0]);
const manualPayment = (invoiceId) => sql(`INSERT INTO hon.invoice_payment_records(organization_id,school_id,invoice_id,amount_minor,currency,received_on,method,actor_principal_id)
  SELECT organization_id,school_id,id,total_minor,currency,current_date,'CASH',$2 FROM hon.invoices WHERE id=$1`, [invoiceId, OWN.principal]);
const ACTOR = '00000000-0000-4000-8000-000000000339';
let eventCount = 0;
const eventId = () => `${EVENT_PREFIX}${String(eventCount += 1).padStart(4, '0')}`;
function stripeEvent({ id = eventId(), type = 'payment_intent.succeeded', account, attemptId, livemode = false, object } = {}) {
  return { id, object: 'event', api_version: '2025-01-01', created: Math.floor(Date.now() / 1000), type, livemode, account,
    data: { object: object ?? { id: 'pi_hint', object: 'payment_intent', status: 'succeeded', metadata: attemptId === undefined ? {} : { hon_attempt_id: attemptId } } } };
}
const sign = (text, { secret = WEBHOOK_SECRET, at = Math.floor(Date.now() / 1000) } = {}) =>
  `t=${at},v1=${createHmac('sha256', secret).update(`${at}.${text}`).digest('hex')}`;
function deliver(event, { text = JSON.stringify(event), signature = sign(text), method = 'POST', path = '/v1/school-pay-webhooks/stripe', headers = {} } = {}) {
  const sent = { 'Content-Type': 'application/json', ...(signature === null ? {} : { 'Stripe-Signature': signature }), ...headers };
  for (const [name, value] of Object.entries(sent)) if (value === undefined) delete sent[name];
  return new Promise((resolvePromise, reject) => {
    const request = http.request(new URL(`${origin}${path}`), { method, headers: sent }, (response) => {
      let body = '';
      response.setEncoding('utf8');
      response.on('data', (chunk) => { body += chunk; });
      response.on('end', () => { try { resolvePromise({ status: response.statusCode, body: body ? JSON.parse(body) : null, text: body }); } catch (error) { reject(error); } });
    });
    request.on('error', reject);
    if (method === 'POST') request.write(text);
    request.end();
  });
}
async function hook(event, outcome, label, options) {
  const { status, body, text } = await deliver(event, options);
  assert.equal(status, 200, `${label}: expected 200, got ${status} ${text.slice(0, 400)}`);
  ok(body.received === true && body.outcome === outcome, `${label}: ${outcome} (got ${body.outcome})`);
  ok(!LEAK.test(text), `${label}: no provider reference in the answer`);
  return body;
}
async function hookRefused(event, expectedStatus, label, options) {
  const before = await eventRows();
  const { status, text } = await deliver(event, options);
  assert.equal(status, expectedStatus, `${label}: expected ${expectedStatus}, got ${status} ${text.slice(0, 300)}`);
  ok((await eventRows()) === before, `${label}: nothing recorded`);
}
const eventRows = () => sql('SELECT count(*)::int n FROM hon.school_pay_provider_events WHERE provider_event_id LIKE $1', [`${EVENT_PREFIX}%`]).then((r) => r.rows[0].n);
const eventRow = (id) => sql('SELECT * FROM hon.school_pay_provider_events WHERE provider_event_id=$1', [id]).then((r) => r.rows[0]);
const accountOf = (connectionId) => sql('SELECT provider_account_ref FROM hon.school_pay_connections WHERE id=$1', [connectionId]).then((r) => r.rows[0].provider_account_ref);
const nextOutcome = (outcome) => { const original = stripe.chargeOffSession.bind(stripe); stripe.chargeOffSession = async (input) => { stripe.chargeOutcomes.set(input.attemptId, outcome); stripe.chargeOffSession = original; return original(input); }; };

try {
  await cleanup();
  await seed();
  await startApp();
  const stripeConn = await connect(OWN, 'STRIPE_CONNECT');
  const account = await accountOf(stripeConn.connectionId);
  ok(/^[A-Za-z0-9_-]{3,100}$/.test(account), 'the Stripe connection has a connected account');

  // 1. Transport and signature: every refusal records nothing.
  const probe = stripeEvent({ account });
  await hookRefused(probe, 400, 'no signature', { signature: null });
  await hookRefused(probe, 400, 'signed with another secret', { signature: sign(JSON.stringify(probe), { secret: `whsec_${randomBytes(18).toString('hex')}` }) });
  await hookRefused(probe, 400, 'a stale signature', { signature: sign(JSON.stringify(probe), { at: Math.floor(Date.now() / 1000) - 301 }) });
  await hookRefused(probe, 400, 'a body changed after signing', { text: JSON.stringify({ ...probe, type: 'payment_intent.canceled' }), signature: sign(JSON.stringify(probe)) });
  await hookRefused(probe, 400, 'a query string', { path: '/v1/school-pay-webhooks/stripe?x=1' });
  await hookRefused(probe, 400, 'another path under the prefix', { path: '/v1/school-pay-webhooks/square' });
  await hookRefused(probe, 400, 'form encoded', { headers: { 'Content-Type': 'application/x-www-form-urlencoded' } });
  await hookRefused(probe, 400, 'with a cookie', { headers: { Cookie: `${HON_SESSION_COOKIE}=x` } });
  await hookRefused(probe, 400, 'with credentials', { headers: { Authorization: 'Bearer x' } });
  await hookRefused(probe, 400, 'compressed', { headers: { 'Content-Encoding': 'gzip' } });
  await hookRefused(probe, 400, 'a GET', { method: 'GET' });
  await hookRefused(stripeEvent({ account, livemode: true }), 400, 'a live-mode event');
  await hookRefused({ ...stripeEvent({ account }), account: undefined }, 400, 'a platform event without a connected account');
  await hookRefused({ ...stripeEvent({ account }), id: 'evt_bad-id' }, 400, 'a malformed event id');
  await hookRefused(null, 400, 'not JSON', { text: 'not json', signature: sign('not json') });

  // 2. A bank debit clears: the event is a hint, the processor's answer settles it, with the integration actor.
  const b = await prepared('Blair', stripeConn.connectionId, { kind: 'US_BANK_ACCOUNT', amounts: [9000] });
  const proc = (await success(() => charge(OWN, b.cycle.cycleId, 9000), 'bank debit charge')).data.attempt;
  ok(proc.state === 'PROCESSING' && proc.version === 2, 'the bank debit is PROCESSING');
  const early = stripeEvent({ account, attemptId: proc.attemptId });
  await hook(early, 'NO_CHANGE', 'a succeeded event before the processor says so');
  ok((await eventRow(early.id)).reason === 'NOT_FINAL', 'recorded NOT_FINAL: the event body is never trusted');
  ok((await attemptRow(proc.attemptId)).state === 'PROCESSING' && (await invoicesOf(b.cycle.cycleId)).every((i) => i.status === 'ISSUED' && i.records === 0), 'still PROCESSING, nothing paid');
  stripe.settleCharge(proc.attemptId, 'SUCCEEDED');
  const cleared = stripeEvent({ account, attemptId: proc.attemptId });
  const callsBefore = stripe.chargeCalls;
  await hook(cleared, 'APPLIED', 'the succeeded event after it cleared');
  ok(stripe.chargeCalls === callsBefore, 'the webhook only looked the charge up; it never charged');
  const settledRow = await attemptRow(proc.attemptId);
  ok(settledRow.state === 'SUCCEEDED' && settledRow.version === 3 && settledRow.finished_at, 'attempt SUCCEEDED');
  ok((await invoicesOf(b.cycle.cycleId)).every((i) => i.status === 'PAID' && i.records === 1), 'invoice PAID once');
  const bRecs = (await sql('SELECT r.* FROM hon.invoice_payment_records r JOIN hon.school_pay_autopay_cycle_lines l ON l.invoice_id=r.invoice_id WHERE l.cycle_id=$1', [b.cycle.cycleId])).rows;
  ok(bRecs.length === 1 && bRecs[0].method === 'PROVIDER' && bRecs[0].reference === settledRow.provider_charge_ref && bRecs[0].actor_principal_id === ACTOR, 'PROVIDER record by the integration actor');
  const hist = (await sql('SELECT kind,actor_principal_id FROM hon.school_pay_charge_events WHERE attempt_id=$1 ORDER BY attempt_version', [proc.attemptId])).rows;
  ok(hist.map((h) => h.kind).join() === 'CHARGE_STARTED,CHARGE_PROCESSING,CHARGE_SUCCEEDED' && hist[2].actor_principal_id === ACTOR, 'history: the success is the integration actor\'s');
  const audits = (await sql("SELECT action_code,actor_principal_id FROM hon.audit_events WHERE source='PROVIDER_WEBHOOK' AND entity_id=ANY($1::uuid[]) ORDER BY occurred_at,action_code",
    [[proc.attemptId, ...bRecs.map((r) => r.invoice_id)]])).rows;
  ok(audits.length === 4 && audits.every((x) => x.actor_principal_id === ACTOR)
    && ['school_pay.charge.succeeded', 'school_pay.charge.invoice_paid', 'school_pay.provider_event.applied', 'school_pay.provider_event.no_change'].every((c) => audits.some((x) => x.action_code === c)),
    'audit rows with source PROVIDER_WEBHOOK for the event, the charge and the invoice');
  const actor = (await sql('SELECT principal_type::text t,user_id,is_active FROM hon.principals WHERE id=$1', [ACTOR])).rows[0];
  ok(actor.t === 'INTEGRATION' && actor.user_id === null && actor.is_active, 'the actor is a code-owned integration principal');
  ok((await sql('SELECT count(*)::int n FROM hon.principal_role_grants WHERE principal_id=$1', [ACTOR])).rows[0].n === 0, 'and holds no role');
  const er = await eventRow(cleared.id);
  ok(er.outcome === 'APPLIED' && er.reason === null && er.attempt_id === proc.attemptId && er.attempt_state === 'SUCCEEDED' && er.account_ref === account
    && er.organization_id === ids.organization && er.school_id === ids.schoolA && /^[0-9a-f]{64}$/.test(er.body_digest), 'event row: APPLIED, linked, digest kept');
  // A redelivery (same body, new signature) replays; a different body under the same id is refused.
  const again = await hook(cleared, 'APPLIED', 'redelivery of the same event');
  ok(again.replayed === true, 'redelivery replays');
  ok((await sql('SELECT count(*)::int n FROM hon.invoice_payment_records r JOIN hon.school_pay_autopay_cycle_lines l ON l.invoice_id=r.invoice_id WHERE l.cycle_id=$1', [b.cycle.cycleId])).rows[0].n === 1, 'no second payment record');
  await hookRefused({ ...cleared, created: cleared.created + 1 }, 409, 'a different body under a recorded event id');
  await hook(stripeEvent({ account, attemptId: proc.attemptId }), 'NO_CHANGE', 'a later event for a settled attempt');
  ok((await sql('SELECT reason FROM hon.school_pay_provider_events WHERE attempt_id=$1 ORDER BY received_at DESC LIMIT 1', [proc.attemptId])).rows[0].reason === 'ALREADY_SETTLED', 'ALREADY_SETTLED');
  await refused(() => reconcile(OWN, proc.attemptId), 409, 'SCHOOL_PAY_CHARGE_STATE', 'staff reconcile after the webhook settled it');

  // 3. A bank debit bounces: FAILED with its class, nothing paid, the cycle can be charged again.
  const f = await prepared('Finley', stripeConn.connectionId, { kind: 'US_BANK_ACCOUNT', amounts: [4000] });
  const fAttempt = (await success(() => charge(OWN, f.cycle.cycleId, 4000), 'second bank debit')).data.attempt;
  stripe.settleCharge(fAttempt.attemptId, 'FAILED', 'INSUFFICIENT_FUNDS');
  await hook(stripeEvent({ type: 'payment_intent.payment_failed', account, attemptId: fAttempt.attemptId }), 'APPLIED', 'payment_failed after a bounce');
  const fRow = await attemptRow(fAttempt.attemptId);
  ok(fRow.state === 'FAILED' && fRow.failure_class === 'INSUFFICIENT_FUNDS' && fRow.finished_at, 'FAILED INSUFFICIENT_FUNDS');
  ok((await invoicesOf(f.cycle.cycleId)).every((i) => i.status === 'ISSUED' && i.records === 0), 'a bounce records no payment');
  // Review P3: the processor later reports that FAILED charge as paid: recorded for review, the attempt never changes.
  stripe.settleCharge(fAttempt.attemptId, 'SUCCEEDED');
  const late = stripeEvent({ account, attemptId: fAttempt.attemptId });
  await hook(late, 'CONFLICT', 'a late success on a FAILED attempt');
  const lateRow = await eventRow(late.id);
  ok(lateRow.reason === 'LATE_SUCCESS' && lateRow.attempt_state === 'FAILED' && lateRow.attempt_version === fRow.version, 'LATE_SUCCESS recorded against the FAILED attempt');
  ok((await attemptRow(fAttempt.attemptId)).state === 'FAILED' && (await invoicesOf(f.cycle.cycleId)).every((i) => i.status === 'ISSUED' && i.records === 0), 'nothing is settled or paid by it');
  stripe.settleCharge(fAttempt.attemptId, 'FAILED', 'INSUFFICIENT_FUNDS');
  await hook(stripeEvent({ type: 'payment_intent.payment_failed', account, attemptId: fAttempt.attemptId }), 'NO_CHANGE', 'a repeated failure on a FAILED attempt');
  // 0761: the late success opened a review; no new charge for the cycle until a person resolves it.
  const lateReview = (await sql('SELECT id,reason,resolution FROM hon.school_pay_charge_reviews WHERE attempt_id=$1', [fAttempt.attemptId])).rows;
  ok(lateReview.length === 1 && lateReview[0].reason === 'LATE_SUCCESS' && lateReview[0].resolution === null, '0761: the late success opened one review');
  await refused(() => charge(OWN, f.cycle.cycleId, 4000), 409, 'SCHOOL_PAY_CHARGE_REVIEW_OPEN', 'no second charge while the review is open');
  await success(() => call(OWN, 'POST', `/charge-reviews/${lateReview[0].id}/resolve`, { body: { expectedVersion: 1, resolution: 'PAYMENT_RETURNED', note: 'Refunded in the test dashboard.' },
    command: 'school_pay.charge_review.resolve' }), 'resolve the review: the money went back');
  ok((await success(() => charge(OWN, f.cycle.cycleId, 4000), 'charge again after the bounce')).data.attempt.state === 'PROCESSING', 'a new attempt is accepted');

  // 4. Events that settle nothing are still recorded, once, as IGNORED.
  const ignored = [
    [stripeEvent({ type: 'customer.created', account, object: { id: 'cus_x', object: 'customer' } }), 'UNSUPPORTED_TYPE', 'an unsupported type'],
    [stripeEvent({ type: 'payment_intent.succeeded', account, object: { id: 'pi_x', object: 'payment_intent', metadata: {} } }), 'NO_ATTEMPT', 'a payment not started by HON'],
    [stripeEvent({ account, attemptId: randomUUID() }), 'UNMATCHED_ATTEMPT', 'an unknown attempt id'],
    [stripeEvent({ account: 'acct_someoneelse', attemptId: fAttempt.attemptId }), 'UNMATCHED_ATTEMPT', 'a real attempt id from another connected account'],
    [stripeEvent({ account, attemptId: 'not-a-uuid' }), 'NO_ATTEMPT', 'a malformed attempt id'],
  ];
  for (const [event, reason, label] of ignored) {
    await hook(event, 'IGNORED', label);
    const row = await eventRow(event.id);
    ok(row.reason === reason && row.attempt_id === null && row.organization_id === null && row.attempt_state === null, `${label}: ${reason}, linked to nothing`);
  }

  // 5. A lost answer (UNKNOWN) is settled by the event, after the processor confirms; staff reconcile then has nothing to do.
  const d = await prepared('Drew', stripeConn.connectionId, { amounts: [7000] });
  nextOutcome({ lostAnswer: true });
  const lost = (await success(() => charge(OWN, d.cycle.cycleId, 7000), 'charge with a lost answer')).data.attempt;
  ok(lost.state === 'UNKNOWN', 'UNKNOWN');
  await hook(stripeEvent({ account, attemptId: lost.attemptId }), 'APPLIED', 'succeeded event for the unknown charge');
  ok((await attemptRow(lost.attemptId)).state === 'SUCCEEDED' && (await invoicesOf(d.cycle.cycleId)).every((i) => i.status === 'PAID' && i.records === 1), 'settled and paid');

  // 5c. 0783 (review P2): a charge already in flight keeps settling in its own mode whatever the HQ tuition setting says now.
  { const x = await prepared('Ellis', stripeConn.connectionId, { amounts: [6000] });
    nextOutcome({ lostAnswer: true });
    const open = (await success(() => charge(OWN, x.cycle.cycleId, 6000), 'charge before the setting changes')).data.attempt;
    await setTuitionSwitch(sql, 'LIVE', OWN.principal);
    try { await hook(stripeEvent({ account, attemptId: open.attemptId }), 'APPLIED', 'a test event settles its test charge while tuition is live'); }
    finally { await setTuitionSwitch(sql, 'OFF'); }
    ok((await attemptRow(open.attemptId)).state === 'SUCCEEDED', 'the in-flight charge settled'); }

  // 5d. An event for an open attempt whose intent the processor's list does not show yet answers 503, so Stripe delivers
  //     it again; nothing is recorded and the attempt waits. The next delivery, once the processor has it, settles it.
  const nf = await prepared('Noor', stripeConn.connectionId, { amounts: [6500] });
  nextOutcome({ neverArrived: true });
  const unseen = (await success(() => charge(OWN, nf.cycle.cycleId, 6500), 'charge that never arrived')).data.attempt;
  ok(unseen.state === 'UNKNOWN', 'UNKNOWN');
  const early503 = stripeEvent({ account, attemptId: unseen.attemptId });
  await hookRefused(early503, 503, 'an event whose intent the processor does not show yet');
  ok((await attemptRow(unseen.attemptId)).state === 'UNKNOWN', 'the attempt still waits');
  const nfCustomer = (await sql('SELECT c.provider_customer_ref r FROM hon.school_pay_customers c JOIN hon.school_pay_charge_attempts a ON a.billing_account_id=c.billing_account_id WHERE a.id=$1 AND c.connection_id=$2',
    [unseen.attemptId, stripeConn.connectionId])).rows[0].r;
  await stripe.chargeOffSession({ accountRef: account, customerRef: nfCustomer, methodRef: 'pm_simx', methodKind: 'CARD', attemptId: unseen.attemptId, amountMinor: 6500, currency: 'USD' });
  await hook(early503, 'APPLIED', 'the same event delivered again once the processor has the charge');
  ok((await attemptRow(unseen.attemptId)).state === 'SUCCEEDED', 'settled by the redelivery');

  // 6. The event settles the attempt while the staff request is between its processor call and its record.
  const r = await prepared('Rowan', stripeConn.connectionId, { amounts: [6000] });
  { const original = stripe.chargeOffSession.bind(stripe);
    stripe.chargeOffSession = async (input) => {
      stripe.chargeOffSession = original;
      const answer = await original(input);
      await hook(stripeEvent({ account, attemptId: input.attemptId }), 'APPLIED', 'the event arrives before the staff record');
      return answer;
    }; }
  const raced = (await success(() => charge(OWN, r.cycle.cycleId, 6000), 'staff charge that raced the event')).data.attempt;
  ok(raced.state === 'SUCCEEDED' && raced.version === 2, 'the staff request returns the attempt the event settled');
  ok((await invoicesOf(r.cycle.cycleId)).every((i) => i.status === 'PAID' && i.records === 1), 'paid exactly once');
  ok((await sql('SELECT count(*)::int n FROM hon.school_pay_charge_events WHERE attempt_id=$1', [raced.attemptId])).rows[0].n === 2, 'two history rows: started, succeeded');

  // 7. The invoices changed behind an open charge: CONFLICT for a person, nothing of the settle kept.
  const c = await prepared('Casey', stripeConn.connectionId, { kind: 'US_BANK_ACCOUNT', amounts: [5000] });
  const cAttempt = (await success(() => charge(OWN, c.cycle.cycleId, 5000), 'third bank debit')).data.attempt;
  const [cInv] = await invoicesOf(c.cycle.cycleId);
  await sql('BEGIN'); await sql('ALTER TABLE hon.invoices DISABLE TRIGGER school_pay_charge_invoice_guard');
  await sql("UPDATE hon.invoices SET status='VOID',version=version+1 WHERE id=$1", [cInv.id]);
  await sql('ALTER TABLE hon.invoices ENABLE TRIGGER school_pay_charge_invoice_guard'); await sql('COMMIT');
  stripe.settleCharge(cAttempt.attemptId, 'SUCCEEDED');
  const conflict = stripeEvent({ account, attemptId: cAttempt.attemptId });
  await hook(conflict, 'CONFLICT', 'succeeded while an invoice was voided');
  ok((await eventRow(conflict.id)).reason === 'INVOICES_CHANGED' && (await eventRow(conflict.id)).attempt_state === 'PROCESSING', 'INVOICES_CHANGED, attempt still PROCESSING');
  ok((await attemptRow(cAttempt.attemptId)).version === 2 && (await invoicesOf(c.cycle.cycleId))[0].records === 0, 'no payment record and no attempt change');

  // 8. The processor cannot be asked: Stripe is told to deliver again, and nothing is recorded.
  const fOpen = (await sql("SELECT id FROM hon.school_pay_charge_attempts WHERE cycle_id=$1 AND state='PROCESSING'", [f.cycle.cycleId])).rows[0].id;
  stripe.settleCharge(fOpen, 'SUCCEEDED');
  adapters.set('STRIPE_CONNECT', new UnconfiguredSchoolPaymentAdapter('STRIPE_CONNECT'));
  const retry = stripeEvent({ account, attemptId: fOpen });
  await hookRefused(retry, 503, 'processor not configured here');
  adapters.set('STRIPE_CONNECT', stripe);
  const realFind = stripe.findCharge.bind(stripe);
  stripe.findCharge = async () => { throw new Error('network down'); };
  await hookRefused(retry, 503, 'processor lookup failed');
  stripe.findCharge = realFind;
  await hook(retry, 'APPLIED', 'the redelivery after the processor answers');
  ok((await attemptRow(fOpen)).state === 'SUCCEEDED', 'settled on redelivery');

  // 9. Runtime boundary: no table privilege; two entry points; private helpers refused; direct bad calls refused; 011.
  const t = (await sql(`SELECT c.relforcerowsecurity forced, has_table_privilege($1,c.oid,'SELECT') OR has_table_privilege($1,c.oid,'INSERT')
    OR has_table_privilege($1,c.oid,'UPDATE') OR has_table_privilege($1,c.oid,'DELETE') OR has_any_column_privilege($1,c.oid,'SELECT') runtime FROM pg_class c WHERE c.oid='hon.school_pay_provider_events'::regclass`,
    [CRM_CLOSE_RUNTIME_ROLE])).rows[0];
  ok(t.forced && !t.runtime, 'provider events: forced RLS, no runtime privilege');
  await assert.rejects(runtime.query('SELECT * FROM hon.school_pay_provider_events LIMIT 1'), /permission denied/); checks += 1;
  for (const fn of ['read_school_pay_provider_charge(jsonb)', 'record_school_pay_provider_event(jsonb)']) ok((await sql('SELECT has_function_privilege($1,$2,\'EXECUTE\') x', [CRM_CLOSE_RUNTIME_ROLE, `hon.${fn}`])).rows[0].x === true, `runtime executes ${fn}`);
  for (const fn of ['school_pay_provider_event_json(hon.school_pay_provider_events)', 'school_pay_provider_attempt(text,text,uuid)']) ok((await sql('SELECT has_function_privilege($1,$2,\'EXECUTE\') x', [CRM_CLOSE_RUNTIME_ROLE, `hon.${fn}`])).rows[0].x === false, `runtime cannot execute ${fn}`);
  const base = { providerCode: 'STRIPE_CONNECT', eventId: eventId(), eventType: 'payment_intent.succeeded', accountRef: account, livemode: false, digest: 'a'.repeat(64), supported: true };
  for (const [bad, label] of [[{ ...base, livemode: 'true' }, 'a live mode that is not a boolean'], [{ ...base, providerCode: 'SQUARE' }, 'another provider'], [{ ...base, extra: 1 }, 'an unknown key'],
    [{ ...base, observation: { outcome: 'SUCCEEDED', amountMinor: 1, currency: 'USD', chargeRef: 'pi_x' } }, 'an observation without an attempt'],
    [{ ...base, supported: false, attemptId: randomUUID() }, 'an unsupported event naming an attempt'],
    [{ ...base, attemptId: randomUUID(), observation: { outcome: 'SUCCEEDED', amountMinor: 1, currency: 'USD' } }, 'a success without a charge id']]) {
    await assert.rejects(runtime.query('SELECT hon.record_school_pay_provider_event($1::jsonb)', [JSON.stringify(bad)]), /VALIDATION_FAILED/, label); checks += 1;
  }
  await assert.rejects(runtime.query('SELECT hon.read_school_pay_provider_charge($1::jsonb)', [JSON.stringify({ providerCode: 'STRIPE_CONNECT', accountRef: account })]), /VALIDATION_FAILED/); checks += 1;
  ok((await runtime.query('SELECT hon.read_school_pay_provider_charge($1::jsonb) d', [JSON.stringify({ providerCode: 'STRIPE_CONNECT', accountRef: 'acct_someoneelse', attemptId: fOpen })])).rows[0].d === null,
    'the provider read finds nothing in another account');
  await rejectsSql(() => sql("UPDATE hon.school_pay_provider_events SET outcome='IGNORED' WHERE provider_event_id=$1", [cleared.id]), /IMMUTABLE|immutable|append/i, 'provider events are append-only');
  await rejectsSql(() => sql('DELETE FROM hon.school_pay_provider_events WHERE provider_event_id=$1', [cleared.id]), /IMMUTABLE|immutable|append/i, 'provider events are never deleted');
  { const verify = await readFile(resolve(repo, 'infra/postgres/011_verify_supabase_hon_runtime.sql'), 'utf8');
    const begin = '-- School payment provider events exact verification (B-TUI-2 0758)', end = '-- End school payment provider events exact verification.';
    const section = verify.split(begin)[1]?.split(end)[0];
    ok(section, begin);
    await sql(section.replace(/^[^\n]*\n[^\n]*\n/, '').replaceAll('hon_runtime', CRM_CLOSE_RUNTIME_ROLE)); checks += 1; }

  // 10. No HON fee anywhere, and no SaaS payment attempt or SaaS provider event.
  ok((await sql('SELECT count(*)::int n FROM hon.payment_attempts WHERE organization_id=ANY($1::uuid[])', [[ids.organization, ids.otherOrganization]])).rows[0].n === 0, 'no SaaS payment attempt');
  ok([...stripe.charges.values()].every((x) => !('applicationFee' in x)), 'no charge carries an application fee');

  console.log(`PASS: school payment provider events (0758): ${checks} checks.`);
} finally {
  await setTuitionSwitch(sql, 'OFF').catch(() => {});
  if (app) await app.close();
  await cleanup().catch((error) => console.error('cleanup failed', error));
  await runtime.end();
  await admin.end();
}
