/**
 * Family card-update link proof (0788) over signed HTTP for staff (HON session cookie -> HonIdentityGuard + human UI guards
 * -> SchoolPayCardLinkController) and over the strict public transport for the family (no cookie: the token is the only key
 * -> PublicSchoolPayCardLinkController), with the in-process Stripe Connect simulator (no network) and protected definer
 * functions on the restricted runtime role with forced RLS, on the guarded disposable CRM-close fixture only. Test mode
 * only; synthetic data; nothing charges anyone, no card number exists anywhere, and messages are only queued.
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
const { SchoolPayCardLinkController, PublicSchoolPayCardLinkController } = await load('school-payments/school-pay-card-link.controller.js');
const { SchoolPayCardLinkService } = await load('school-payments/school-pay-card-link.service.js');
const { publicCardLinkTransport } = await load('school-payments/public-card-link-transport.js');
const { SCHOOL_PAYMENT_ADAPTERS, SimulatedStripeConnectAdapter, SimulatedSquareAdapter } = await load('school-payments/school-payment-adapter.js');
// 0320: connecting the simulated Square seals its synthetic tokens in the vault, so the app needs one (a fresh key per run).
const { SCHOOL_PAYMENT_VAULT, SchoolPaymentVault } = await load('school-payments/school-payment-vault.js');

const admin = new pg.Client(targets.owner);
await admin.connect();
await verifyCrmCloseProofConnection(admin, CRM_CLOSE_OWNER_ROLE);
const runtime = new pg.Client(targets.runtime);
await runtime.connect();
await verifyCrmCloseProofConnection(runtime, CRM_CLOSE_RUNTIME_ROLE);

const session = { mode: 'OIDC', audience: 'hon-school-pay-card-links', secret: randomBytes(32).toString('hex') };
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
    controllers: [SchoolPaymentController, SchoolPayMethodController, SchoolPayCardLinkController, PublicSchoolPayCardLinkController],
    providers: [HonIdentityGuard, HonIdentityService, SchoolPaymentService, SchoolPayMethodService, SchoolPayCardLinkService, { provide: RuntimeDatabaseService, useValue: database },
      { provide: SCHOOL_PAYMENT_ADAPTERS, useValue: adapters }, { provide: SCHOOL_PAYMENT_VAULT, useValue: new SchoolPaymentVault(randomBytes(32), 'proof-0788') }],
  }).compile();
  app = module.createNestApplication({ logger: false });
  app.use(publicCardLinkTransport());
  app.setGlobalPrefix('v1');
  app.useGlobalPipes(new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true }));
  app.useGlobalFilters(new HonExceptionFilter(app.get(HttpAdapterHost).httpAdapter));
  await app.listen(0, '127.0.0.1');
  origin = `http://127.0.0.1:${app.getHttpServer().address().port}`;
  process.env.HON_PUBLIC_ORIGIN = origin;
}

const COMMAND = {
  read: 'school_pay.methods.read', expiring: 'school_pay.methods.expiring_read', setup: 'school_pay.method.setup', finish: 'school_pay.method.finish',
  default: 'school_pay.method.default', remove: 'school_pay.method.remove', linksRead: 'school_pay.card_links.read', linkSend: 'school_pay.card_link.send',
  connStart: 'school_pay.connection.start', connLink: 'school_pay.connection.onboarding_link', connFinish: 'school_pay.connection.finish',
  connDisconnect: 'school_pay.connection.disconnect',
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
const readPayer = (actor, payer, options = {}) => call(actor, 'GET', `/payers/${payer}/methods`, options);
const readExpiring = (actor, options = {}) => call(actor, 'GET', '/saved-methods/expiring', options);
const startSetup = (actor, payer, body, options = {}) => call(actor, 'POST', `/payers/${payer}/method-setups`, { body, command: COMMAND.setup, ...options });
const finishSetup = (actor, payer, setup, body, options = {}) => call(actor, 'POST', `/payers/${payer}/method-setups/${setup}/finish`, { body, command: COMMAND.finish, ...options });
const makeDefault = (actor, payer, method, expectedVersion, options = {}) => call(actor, 'POST', `/payers/${payer}/methods/${method}/default`, { body: { expectedVersion }, command: COMMAND.default, ...options });
const removeMethod = (actor, payer, method, expectedVersion, reason, options = {}) => call(actor, 'POST', `/payers/${payer}/methods/${method}/remove`, { body: { expectedVersion, reason }, command: COMMAND.remove, ...options });

async function success(run, label) {
  const { status, body, headers, text } = await run();
  assert.equal(status, 200, `${label}: expected 200, got ${status} ${JSON.stringify(body).slice(0, 400)}`);
  ok(headers['cache-control'] === 'private, no-store', `${label}: never cached`);
  ok(!/cus_sim|SQCUSTSIM|pm_sim|ccof:|acct_sim|MLSIM|seti_sim|sqsetup_sim/.test(text), `${label}: no provider account, customer, setup or method reference reaches the browser`);
  return body;
}
async function refused(run, expectedStatus, expectedCode, label) {
  const { status, body } = await run();
  assert.equal(status, expectedStatus, `${label}: expected ${expectedStatus}, got ${status} ${JSON.stringify(body).slice(0, 400)}`);
  if (expectedCode) assert.equal(body.code, expectedCode, `${label}: expected ${expectedCode}, got ${JSON.stringify(body).slice(0, 400)}`);
  ok(!('data' in body), `${label}: a refusal returns no data`);
}
async function rejectsSql(run, pattern, label) {
  await sql('SAVEPOINT expected_failure');
  try { await run(); } catch (error) { await sql('ROLLBACK TO SAVEPOINT expected_failure'); ok(pattern.test(error.message), `${label}: ${error.message}`); return; }
  await sql('ROLLBACK TO SAVEPOINT expected_failure');
  assert.fail(`${label}: expected a refusal`);
}

// Disposable-fixture cleanup only (as in the 0258 proof).
async function cleanup() {
  const tables = (await sql(`SELECT c.relname FROM pg_class c JOIN pg_attribute a ON a.attrelid=c.oid AND a.attname='organization_id' AND NOT a.attisdropped
    WHERE c.relnamespace='hon'::regnamespace AND c.relkind='r' ORDER BY 1`)).rows.map((row) => row.relname);
  await sql('BEGIN');
  try {
    for (let pass = 0; pass < 8; pass += 1) {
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
    const left = (await sql('SELECT count(*)::int n FROM hon.school_pay_methods WHERE organization_id = ANY($1::uuid[])', [[ids.organization, ids.otherOrganization]])).rows[0].n;
    if (left) throw new Error('fixture cleanup left saved methods behind');
    await sql('DELETE FROM hon.principal_role_grants WHERE principal_id IN (SELECT p.id FROM hon.principals p JOIN hon.users u ON u.id=p.user_id WHERE u.external_subject LIKE $1)', [`cardlinks-${ids.organization}-%`]);
    await sql('DELETE FROM hon.principals WHERE user_id IN (SELECT id FROM hon.users WHERE external_subject LIKE $1)', [`cardlinks-${ids.organization}-%`]);
    await sql('DELETE FROM hon.users WHERE external_subject LIKE $1', [`cardlinks-${ids.organization}-%`]);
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
  const user = randomUUID(), principal = randomUUID(), subject = `cardlinks-${ids.organization}-${label}`;
  await sql("INSERT INTO hon.users(id,external_subject,email,display_name) VALUES($1,$2,$3,'Card Links Staff')", [user, subject, `${user}@example.test`]);
  await sql("INSERT INTO hon.principals(id,principal_type,user_id,display_name) VALUES($1,'HUMAN_USER',$2,'Card Links Staff')", [principal, user]);
  const grants = [];
  for (const roleId of roles) {
    const grant = randomUUID();
    await sql("INSERT INTO hon.principal_role_grants(id,organization_id,school_id,principal_id,role_id,granted_by_principal_id,effective_from) VALUES($1,$2,$3,$4,$5,$4,clock_timestamp()-interval '1 day')", [grant, org, school, principal, roleId]);
    grants.push(grant);
  }
  return { subject, principal, grants, org, school };
}
async function payer(given, family, { org = ids.organization, school = ids.schoolA } = {}) {
  const person = (await sql('INSERT INTO hon.people(organization_id,school_id,given_name,family_name) VALUES($1,$2,$3,$4) RETURNING id', [org, school, given, family])).rows[0].id;
  return (await sql("INSERT INTO hon.billing_accounts(organization_id,school_id,responsible_person_id,currency) VALUES($1,$2,$3,'USD') RETURNING id", [org, school, person])).rows[0].id;
}

let OWN, READER, NONE, MANAGER, OWN_B, P1, P2, P_B, PERSON1;
async function seed() {
  await sql("INSERT INTO hon.organizations(id,legal_name,display_name) VALUES($1,'Card Links Org','Card Links Org'),($2,'Card Links Other Org','Card Links Other Org')", [ids.organization, ids.otherOrganization]);
  await sql("INSERT INTO hon.organization_entitlements(organization_id,tier,effective_from) VALUES($1,'CORE',clock_timestamp()-interval '1 day'),($2,'CORE',clock_timestamp()-interval '1 day')", [ids.organization, ids.otherOrganization]);
  for (const [school, org, slug] of [[ids.schoolA, ids.organization, 'a'], [ids.schoolB, ids.organization, 'b'], [ids.otherSchool, ids.otherOrganization, 'o']]) {
    await sql('INSERT INTO hon.schools(id,organization_id,name,slug,timezone) VALUES($1,$2,$3,$4,$5)', [school, org, `Card Links ${slug}`, `cardlinks-${slug}-${school.slice(0, 8)}`, LA]);
  }
  OWN = await staff('owner', [await role(ids.organization, allPermissions, 'OWNER')]);
  READER = await staff('reader', [await role(ids.organization, ['school_pay.read'])]);
  NONE = await staff('none', [await role(ids.organization, ['people.read', 'communication.message.queue'])]);
  MANAGER = await staff('manager', [await role(ids.organization, ['school_pay.method.manage'])]);
  OWN_B = await staff('owner-b', [await role(ids.organization, ['school_pay.method.manage', 'communication.message.queue'])], { school: ids.schoolB });
  P1 = await payer('Avery', 'Family');
  P2 = await payer('Blake', 'Household');
  P_B = await payer('Casey', 'School-B', { school: ids.schoolB });
  PERSON1 = (await sql('SELECT responsible_person_id id FROM hon.billing_accounts WHERE id=$1', [P1])).rows[0].id;
  await sql("UPDATE hon.people SET email='avery@example.test', phone_e164='+15555550101' WHERE id=$1", [PERSON1]);
  await sql("INSERT INTO hon.communication_consents(organization_id,school_id,person_id,channel,status,source,captured_at,updated_by_principal_id) VALUES($1,$2,$3,'SMS','OPTED_IN','STAFF',clock_timestamp(),$4)",
    [ids.organization, ids.schoolA, PERSON1, OWN.principal]);
}

/** A CONNECTED_ACTIVE connection through the 0258 routes (simulated hosted onboarding). */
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

const token = () => randomBytes(32).toString('base64url');
const SEND = (t, channels = ['SMS', 'EMAIL']) => ({ channels, token: t, confirmation: 'I_CONFIRM_SEND_CARD_LINK' });
const readLinks = (actor, payerId, options = {}) => call(actor, 'GET', `/payers/${payerId}/card-links`, options);
const sendLink = (actor, payerId, body, options = {}) => call(actor, 'POST', `/payers/${payerId}/card-links`, { body, command: COMMAND.linkSend, ...options });
/** The family side: no cookie, no origin headers, no command header. */
function family(method, path, body) {
  const target = new URL(`${origin}/v1/public/card-links/${path}`);
  const payload = body === undefined ? undefined : JSON.stringify(body);
  const headers = { Accept: 'application/json', ...(payload !== undefined ? { 'Content-Type': 'application/json' } : {}) };
  return new Promise((resolvePromise, reject) => {
    const request = http.request(target, { method, headers }, (response) => {
      let text = ''; response.setEncoding('utf8');
      response.on('data', (chunk) => { text += chunk; });
      response.on('end', () => { try { resolvePromise({ status: response.statusCode, headers: response.headers, body: JSON.parse(text), text }); } catch (error) { reject(error); } });
    });
    request.on('error', reject);
    if (payload !== undefined) request.write(payload);
    request.end();
  });
}
const linkRow = async (t) => (await sql("SELECT * FROM hon.school_pay_card_links WHERE token_hash=encode(sha256(convert_to($1,'UTF8')),'hex')", [t])).rows[0];
const SVC = '00000000-0000-4000-8000-000000000788';

try {
  await cleanup();
  await seed();
  await startApp();

  // 0. Before a card-capable connection exists, links are not available and cannot be made.
  const none = await success(() => readLinks(OWN, P1), 'owner reads links before a processor');
  ok(none.data.available === false && none.data.links.length === 0, 'no processor: not available, no links');
  await refused(() => sendLink(OWN, P1, SEND(token())), 422, 'SCHOOL_PAY_METHODS_UNAVAILABLE', 'no processor: no link');
  const stripeConn = await connect(OWN, 'STRIPE_CONNECT');
  ok((await success(() => readLinks(OWN, P1), 'links with a connection that is not the default')).data.available === false, 'only the default connection takes link cards');
  const madeDefault = await call(OWN, 'POST', `/processors/connections/${stripeConn.connectionId}/default`, { body: { expectedVersion: stripeConn.version }, command: 'school_pay.connection.default' });
  ok(madeDefault.status === 200 && madeDefault.body.data.connection.isDefault === true, `connection made the default ${madeDefault.text.slice(0, 200)}`);

  // 1. Staff read: managers and readers; other schools refused; no key accepted.
  ok((await success(() => readLinks(READER, P1), 'reader reads links')).data.available === true, 'a reader sees links are available');
  await refused(() => readLinks(NONE, P1), 403, undefined, 'read refused without a payment permission');
  await refused(() => readLinks(OWN, P_B), 404, 'SCHOOL_PAY_PAYER_NOT_FOUND', 'school-B payer at the school-A route');
  await refused(() => readLinks(OWN_B, P1, { school: ids.schoolA }), 403, undefined, 'school-B manager at the school-A route');
  await refused(() => readLinks(OWN, P1, { headers: { 'Idempotency-Key': 'x' } }), 409, 'IDEMPOTENCY_KEY_NOT_ACCEPTED', 'read with a key');

  // 2. Send: closed input, permissions, consent per channel, the token only in the queued text, exact replay and key reuse.
  const t1 = token();
  for (const bad of [{ ...SEND(t1), confirmation: 'yes' }, { ...SEND(t1), channels: ['PUSH'] }, { ...SEND(t1), channels: ['SMS', 'SMS'] }, { ...SEND('short') },
    { ...SEND(t1), cardNumber: '4242424242424242' }]) await refused(() => sendLink(OWN, P1, bad), 400, undefined, `bad send ${JSON.stringify(bad).slice(0, 60)}`);
  for (const actor of [READER, NONE]) await refused(() => sendLink(actor, P1, SEND(t1)), 403, undefined, `send refused for ${actor.subject.split('-').pop()}`);
  await refused(() => sendLink(MANAGER, P1, SEND(t1, ['SMS'])), 403, 'SCHOOL_PAY_METHOD_FORBIDDEN', 'texting needs communication.message.queue');
  await refused(() => sendLink(OWN, P_B, SEND(t1)), 404, 'SCHOOL_PAY_PAYER_NOT_FOUND', 'school-B payer');
  const key1 = randomUUID();
  const sent1 = await success(() => sendLink(OWN, P1, SEND(t1), { key: key1 }), 'owner sends a link by text and email');
  const d = Object.fromEntries(sent1.data.deliveries.map((x) => [x.channel, x]));
  ok(sent1.meta.replayed === false && sent1.data.link.state === 'OPEN' && sent1.data.replacedLinkId === null && sent1.data.link.recipientPersonId === PERSON1,
    'link made for the payer\'s responsible person');
  ok(d.SMS.outcome === 'QUEUED' && d.EMAIL.outcome === 'NO_CONSENT' && d.EMAIL.messageId === null, 'text queued (opted in); email not sent (no consent)');
  ok(!JSON.stringify(sent1).includes(t1), 'the token never comes back from the server');
  const message = (await sql('SELECT * FROM hon.communication_messages WHERE id=$1', [d.SMS.messageId])).rows[0];
  ok(message.origin_kind === 'PAY_CARD_LINK' && message.lifecycle === 'QUEUED' && message.recipient_person_id === PERSON1 && message.content.includes(`${origin}/card/${t1}`)
    && /nothing is charged/i.test(message.content), 'queued text carries the link, says nothing is charged, origin PAY_CARD_LINK');
  const row1 = await linkRow(t1);
  ok(row1 && !JSON.stringify(row1).includes(t1) && Math.abs(Date.parse(row1.expires_at) - Date.parse(row1.created_at) - 14 * 86400000) <= 3600000, 'only the SHA-256 is stored; 14 days');
  const replay = await success(() => sendLink(OWN, P1, SEND(t1), { key: key1 }), 'exact replay');
  ok(replay.meta.replayed === true && replay.data.link.linkId === sent1.data.link.linkId, 'replay answers the first receipt');
  ok((await sql('SELECT count(*)::int n FROM hon.communication_messages WHERE origin_kind=$1 AND origin_id=$2', ['PAY_CARD_LINK', sent1.data.link.linkId])).rows[0].n === 1, 'replay queues nothing more');
  await refused(() => sendLink(OWN, P1, SEND(token()), { key: key1 }), 409, 'IDEMPOTENCY_KEY_REUSED', 'key reused for a different link');

  // 3. A manager without messaging can make a copy-only link; it replaces the open one.
  const t2 = token();
  const sent2 = await success(() => sendLink(MANAGER, P1, SEND(t2, [])), 'manager makes a copy-only link');
  ok(sent2.data.deliveries.length === 0 && sent2.data.replacedLinkId === sent1.data.link.linkId, 'copy-only link replaces the open one');
  const list = await success(() => readLinks(OWN, P1), 'links after replace');
  ok(list.data.links.length === 2 && list.data.links[0].state === 'OPEN' && list.data.links[1].state === 'REPLACED' && list.data.links[1].closedAt, 'newest first; replaced link closed');

  // 4. The family: a replaced link shows only its state; the open one shows no ids, and reading it (a mail scanner or a
  // link preview can) does not mark it opened.
  const old = await family('GET', t1);
  ok(old.status === 200 && JSON.stringify(old.body.data) === JSON.stringify({ state: 'REPLACED', schoolName: 'Card Links a' }), 'replaced link shows state and school only');
  ok(old.headers['cache-control'] === 'no-store' && old.headers['x-robots-tag'] === 'noindex', 'public answers are never cached or indexed');
  const view = await family('GET', t2);
  ok(view.status === 200 && view.body.data.state === 'OPEN' && view.body.data.payerGivenName === 'Avery' && view.body.data.available === true && view.body.data.currentMethod === null,
    'open link: name, availability, no card yet');
  ok(!/[0-9a-f]{8}-[0-9a-f]{4}-/.test(view.text) && !/acct_sim|cus_sim/.test(view.text), 'no ids or processor references reach the family');
  ok((await linkRow(t2)).first_opened_at === null, 'reading the page does not mark the link opened');
  ok((await success(() => readLinks(OWN, P1), 'links after read')).data.links[0].opened === false, 'staff do not see a preview as opened');
  ok((await family('GET', token())).status === 404, 'unknown token: not found');
  ok((await family('GET', 'short')).status === 400, 'malformed token refused by the transport');
  ok((await family('GET', `${t2}?x=1`)).status === 400, 'no query strings');

  // 5. The family opens the processor's card page; the return carries a one-time state kept only as SHA-256.
  ok((await family('POST', `${t2}/setup`, { consentTextVersion: 'other' })).body.result === 'INVALID', 'consent version must be the page\'s');
  const started = await family('POST', `${t2}/setup`, { consentTextVersion: 'card-link-v1' });
  ok(started.status === 200 && started.body.result === 'STARTED', `setup started ${started.text}`);
  const back = new URL(started.body.setupUrl);
  ok(back.origin === origin && back.pathname === `/card/${t2}`, 'the processor returns the family to /card/<token>');
  const setupId = back.searchParams.get('setup'), state = back.searchParams.get('state');
  const setupRow = (await sql('SELECT * FROM hon.school_pay_method_setups WHERE id=$1', [setupId])).rows[0];
  ok(setupRow.created_by_principal_id === SVC && setupRow.method_kinds.join() === 'CARD' && setupRow.consent_text_version === 'card-link-v1'
    && setupRow.setup_state_hash !== state && setupRow.state === 'PENDING', 'setup by the link principal, cards only, state hashed');
  ok((await linkRow(t2)).setup_starts === 1 && (await linkRow(t2)).first_opened_at !== null, 'setup start counted and marks the link opened');
  ok((await success(() => readLinks(OWN, P1), 'links after start')).data.links[0].opened === true, 'staff see the family started adding a card');
  // A wrong state saves nothing; the right one saves the card as the payer's default.
  ok((await family('POST', `${t2}/finish`, { setupId, setupState: 'x'.repeat(43) })).body.result === 'INVALID', 'wrong state refused');
  ok((await family('POST', `${t2}/finish`, { setupId: randomUUID(), setupState: state })).body.result === 'GONE', 'another setup refused');
  const saved = await family('POST', `${t2}/finish`, { setupId, setupState: state });
  ok(saved.status === 201 && saved.body.result === 'SAVED', `card saved ${saved.text}`);
  const methods = (await sql("SELECT * FROM hon.school_pay_methods WHERE billing_account_id=$1 AND status='ACTIVE'", [P1])).rows;
  ok(methods.length === 1 && methods[0].is_default && methods[0].kind === 'CARD' && methods[0].last4 === '4242' && methods[0].created_by_principal_id === SVC, 'one default card saved by the link');
  const used = await linkRow(t2);
  ok(used.state === 'USED' && used.method_id === methods[0].id && used.closed_at, 'link used once');
  ok((await family('POST', `${t2}/finish`, { setupId, setupState: state })).body.result === 'ALREADY_SAVED', 'a retried finish answers already saved');
  ok((await family('POST', `${t2}/setup`, { consentTextVersion: 'card-link-v1' })).status === 410, 'a used link opens nothing');
  ok((await family('GET', t2)).body.data.state === 'USED', 'a used link shows USED');
  ok((await success(() => readLinks(OWN, P1), 'links after use')).data.links[0].state === 'USED', 'staff see it was used');

  // 6. A second link replaces the card on file: the old default is cleared, the new card is the default.
  const t3 = token();
  await success(() => sendLink(OWN, P1, SEND(t3, [])), 'second link');
  ok((await family('GET', t3)).body.data.currentMethod?.last4 === '4242', 'the family sees the card on file now');
  const s3 = new URL((await family('POST', `${t3}/setup`, { consentTextVersion: 'card-link-v1' })).body.setupUrl);
  ok((await family('POST', `${t3}/finish`, { setupId: s3.searchParams.get('setup'), setupState: s3.searchParams.get('state') })).body.result === 'SAVED', 'second card saved');
  const after = (await sql("SELECT id,is_default FROM hon.school_pay_methods WHERE billing_account_id=$1 AND status='ACTIVE' ORDER BY created_at", [P1])).rows;
  ok(after.length === 2 && !after[0].is_default && after[1].is_default, 'the newest card is the only default');
  const kinds = (await sql("SELECT kind FROM hon.school_pay_method_events WHERE billing_account_id=$1 ORDER BY recorded_at, kind", [P1])).rows.map((r) => r.kind);
  ok(kinds.includes('CARD_LINK_SENT') && kinds.includes('DEFAULT_CLEARED') && kinds.filter((k) => k === 'METHOD_SAVED').length === 2, `history ${kinds.join()}`);

  // 7. Five setup starts at most per link; the school or entitlement stopping closes the public side.
  const t4 = token();
  await success(() => sendLink(OWN, P2, SEND(t4, [])), 'link for payer 2');
  for (let i = 0; i < 5; i += 1) ok((await family('POST', `${t4}/setup`, { consentTextVersion: 'card-link-v1' })).body.result === 'STARTED', `start ${i + 1}`);
  const before = (await sql('SELECT count(*)::int n FROM hon.school_pay_method_setups WHERE billing_account_id=$1', [P2])).rows[0].n;
  const spy = { customer: stripe.ensureCustomer, begin: stripe.beginMethodSetup, calls: 0 };
  stripe.ensureCustomer = async (...a) => { spy.calls += 1; return spy.customer.apply(stripe, a); };
  stripe.beginMethodSetup = async (...a) => { spy.calls += 1; return spy.begin.apply(stripe, a); };
  const sixth = await family('POST', `${t4}/setup`, { consentTextVersion: 'card-link-v1' });
  stripe.ensureCustomer = spy.customer; stripe.beginMethodSetup = spy.begin;
  ok(sixth.status === 429 && sixth.body.result === 'LIMIT', `sixth start refused ${sixth.text}`);
  ok(spy.calls === 0, 'the sixth start never reaches the processor (no orphan sessions)');
  ok((await sql('SELECT count(*)::int n FROM hon.school_pay_method_setups WHERE billing_account_id=$1', [P2])).rows[0].n === before, 'the sixth start records nothing');
  ok((await sql("SELECT count(*)::int n FROM hon.school_pay_method_setups WHERE billing_account_id=$1 AND state='PENDING'", [P2])).rows[0].n === 1, 'only the newest setup stays pending');
  await sql("UPDATE hon.organization_entitlements SET effective_until=clock_timestamp() WHERE organization_id=$1", [ids.organization]);
  ok((await family('GET', t4)).status === 404, 'entitlement ended: the link shows nothing');
  await sql("UPDATE hon.organization_entitlements SET effective_until=NULL WHERE organization_id=$1", [ids.organization]);
  ok((await family('GET', t4)).status === 200, 'entitlement restored: the link works again');
  // Expired links are closed on every public path.
  await sql('BEGIN');
  await sql('ALTER TABLE hon.school_pay_card_links DISABLE TRIGGER school_pay_card_link_guard');
  await sql("UPDATE hon.school_pay_card_links SET created_at=created_at-interval '15 days', expires_at=expires_at-interval '15 days' WHERE billing_account_id=$1 AND state='OPEN'", [P2]);
  await sql('ALTER TABLE hon.school_pay_card_links ENABLE TRIGGER school_pay_card_link_guard');
  await sql('COMMIT');
  ok((await family('GET', t4)).body.data.state === 'EXPIRED', 'an expired link shows EXPIRED');
  ok((await family('POST', `${t4}/setup`, { consentTextVersion: 'card-link-v1' })).status === 410, 'an expired link opens nothing');
  ok((await success(() => readLinks(OWN, P2), 'links after expiry')).data.links[0].state === 'EXPIRED', 'staff see it expired');

  // 8. Rate limit: at most twenty links per payer per day (payer 2's only link was moved back past a day above).
  for (let i = 0; i < 20; i += 1) await success(() => sendLink(OWN, P2, SEND(token(), [])), `link ${i + 1} today for payer 2`);
  await refused(() => sendLink(OWN, P2, SEND(token(), [])), 429, 'SCHOOL_PAY_CARD_LINK_RATE_LIMITED', 'the twenty-first link in a day');
  ok((await success(() => readLinks(OWN, P2), 'links at the limit')).data.links.length === 5, 'staff see the latest five');

  // 9. Settings-free guards (one rolled-back transaction).
  await sql('BEGIN');
  await rejectsSql(() => sql("UPDATE hon.school_pay_card_links SET token_hash=repeat('a',64), version=version+1 WHERE billing_account_id=$1", [P1]), /SCHOOL_PAY_CARD_LINK_IMMUTABLE/, 'token swapped');
  await rejectsSql(() => sql("UPDATE hon.school_pay_card_links SET state='OPEN', closed_at=NULL, version=version+1 WHERE billing_account_id=$1 AND state='USED'", [P1]), /SCHOOL_PAY_CARD_LINK_IMMUTABLE/, 'used link reopened');
  await rejectsSql(() => sql('DELETE FROM hon.school_pay_card_links WHERE billing_account_id=$1', [P1]), /SCHOOL_PAY_CARD_LINK_IMMUTABLE/, 'link deleted');
  await rejectsSql(() => sql('TRUNCATE hon.school_pay_card_links'), /./, 'links truncated');
  await sql('ROLLBACK');

  // 10. Runtime ACL: EXECUTE on the seven entry points only; no table privilege, no helper, nothing for PUBLIC.
  const entry = ['read_school_pay_card_links(text,uuid)', 'send_school_pay_card_link(text,uuid,jsonb,text,text,uuid,uuid)', 'read_school_pay_card_link(text)',
    'read_school_pay_card_link_target(text)', 'start_school_pay_card_link_setup(text,jsonb,uuid)', 'read_school_pay_card_link_setup(text,uuid)',
    'finish_school_pay_card_link_setup(text,uuid,jsonb,uuid)'];
  const helpers = ['guard_school_pay_card_link()', 'school_pay_card_link_json(hon.school_pay_card_links)', 'school_pay_card_link_connection(uuid,uuid)',
    'school_pay_card_link_open(text,boolean)', 'school_pay_card_link_record(hon.school_pay_card_links,text,uuid,integer,text,text,jsonb,jsonb,uuid)'];
  for (const fn of entry) {
    const r = (await sql(`SELECT has_function_privilege($1,$2,'EXECUTE') runtime, p.prosecdef, EXISTS(SELECT 1 FROM aclexplode(p.proacl) a WHERE a.grantee=0) public
      FROM pg_proc p WHERE p.oid=$2::regprocedure`, [CRM_CLOSE_RUNTIME_ROLE, `hon.${fn}`])).rows[0];
    ok(r.runtime && r.prosecdef && !r.public, `runtime may execute definer ${fn}; PUBLIC may not`);
  }
  for (const fn of helpers) {
    const r = (await sql(`SELECT has_function_privilege($1,$2,'EXECUTE') runtime, EXISTS(SELECT 1 FROM aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a WHERE a.grantee=0) public
      FROM pg_proc p WHERE p.oid=$2::regprocedure`, [CRM_CLOSE_RUNTIME_ROLE, `hon.${fn}`])).rows[0];
    ok(!r.runtime && !r.public, `helper ${fn} is private`);
  }
  const t = (await sql(`SELECT c.relrowsecurity AND c.relforcerowsecurity forced, has_table_privilege($1,c.oid,'SELECT') OR has_table_privilege($1,c.oid,'INSERT')
    OR has_table_privilege($1,c.oid,'UPDATE') OR has_table_privilege($1,c.oid,'DELETE') runtime FROM pg_class c WHERE c.oid='hon.school_pay_card_links'::regclass`, [CRM_CLOSE_RUNTIME_ROLE])).rows[0];
  ok(t.forced && !t.runtime, 'school_pay_card_links: forced RLS, no runtime privilege');
  await assert.rejects(runtime.query('SELECT * FROM hon.school_pay_card_links LIMIT 1'), /permission denied/); checks += 1;
  await assert.rejects(runtime.query("SELECT hon.read_school_pay_card_links('x', gen_random_uuid())"), /SCHOOL_PAY_READ_FORBIDDEN|FORBIDDEN/); checks += 1;
  { const verify = await readFile(resolve(repo, 'infra/postgres/011_verify_supabase_hon_runtime.sql'), 'utf8');
    const begin = '-- Family card-update link exact verification (0788)', end = '-- End family card-update link exact verification.';
    const section = verify.split(begin)[1]?.split(end)[0];
    ok(section, begin);
    await sql(section.replaceAll('hon_runtime', CRM_CLOSE_RUNTIME_ROLE)); checks += 1; }

  // 11. No money: no payment attempt or invoice.
  ok((await sql('SELECT (SELECT count(*) FROM hon.payment_attempts WHERE organization_id=ANY($1::uuid[])) + (SELECT count(*) FROM hon.invoices WHERE organization_id=ANY($1::uuid[])) n',
    [[ids.organization, ids.otherOrganization]])).rows[0].n === '0', 'no payment attempt or invoice was created');

  console.log(`PASS: family card-update links (0788): ${checks} checks.`);
} finally {
  if (app) await app.close();
  await cleanup().catch((error) => console.error('cleanup failed', error));
  await runtime.end();
  await admin.end();
}
