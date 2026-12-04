/**
 * Personal checkout links proof (MT3, 0738): signed HTTP for staff (HON session cookie -> HonIdentityGuard + human UI guards ->
 * SchoolMergeValuesController / SchoolBlastController -> protected definers on the restricted runtime role, forced RLS) and
 * PublicSchoolCheckoutService for the public page and orders (0627, TEST mode, in-process processor simulator), on the guarded
 * disposable CRM-close fixture only. Synthetic contacts only; messages are only QUEUED; no provider is called, nothing is paid.
 */
import pg from 'pg';
import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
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
const { SchoolBlastController } = await load('school-blasts/school-blast.controller.js');
const { SchoolBlastService } = await load('school-blasts/school-blast.service.js');
const { SchoolMergeValuesController, SchoolMergeValuesService, SchoolCheckoutContactLinkGuard } = await load('people/school-merge-values.controller.js');
const { SchoolPayOnceService } = await load('school-payments/school-pay-once.service.js');
const { SimulatedStripeConnectAdapter, SimulatedSquareAdapter } = await load('school-payments/school-payment-adapter.js');
const { PublicSchoolCheckoutService } = await load('school-checkout/public-school-checkout.js');
const { SchoolCheckoutService } = await load('school-checkout/school-checkout.service.js');

const admin = new pg.Client(targets.owner);
await admin.connect();
await verifyCrmCloseProofConnection(admin, CRM_CLOSE_OWNER_ROLE);
const runtime = new pg.Client(targets.runtime);
await runtime.connect();
await verifyCrmCloseProofConnection(runtime, CRM_CLOSE_RUNTIME_ROLE);

const session = { mode: 'OIDC', audience: 'hon-school-checkout-contact', secret: randomBytes(32).toString('hex') };
process.env.HON_AUTH_MODE = session.mode; process.env.HON_SESSION_AUDIENCE = session.audience; process.env.HON_SESSION_JWT_SECRET = session.secret;

const ids = Object.fromEntries(['organization', 'otherOrganization', 'schoolA', 'schoolB', 'otherSchool'].map((key) => [key, randomUUID()]));
const sql = (text, values = []) => admin.query(text, values);
let checks = 0;
const ok = (condition, message) => { checks += 1; assert.ok(condition, message); };

let app, origin;
const database = new RuntimeDatabaseService();
async function startApp() {
  const module = await Test.createTestingModule({
    controllers: [SchoolBlastController, SchoolMergeValuesController],
    providers: [HonIdentityGuard, HonIdentityService, SchoolBlastService, SchoolMergeValuesService, SchoolCheckoutContactLinkGuard, { provide: RuntimeDatabaseService, useValue: database }],
  }).compile();
  app = module.createNestApplication({ logger: false });
  app.setGlobalPrefix('v1');
  app.useGlobalPipes(new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true }));
  app.useGlobalFilters(new HonExceptionFilter(app.get(HttpAdapterHost).httpAdapter));
  await app.listen(0, '127.0.0.1');
  origin = `http://127.0.0.1:${app.getHttpServer().address().port}`;
  process.env.HON_PUBLIC_ORIGIN = origin;
}
function call(actor, method, { body, key = randomUUID(), command, headers = {}, school = actor.school, organization = actor.org, query = '', path = '' } = {}) {
  const target = new URL(`${origin}/v1/organizations/${organization}/schools/${school}${path.startsWith('/contacts/') ? path : `/marketing/blasts${path}`}${query}`);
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
      response.on('end', () => { try { resolvePromise({ status: response.statusCode, headers: response.headers, body: JSON.parse(text) }); } catch (error) { reject(error); } });
    });
    request.on('error', reject);
    if (payload !== undefined) request.write(payload);
    request.end();
  });
}
const list = (actor, options = {}) => call(actor, 'GET', options);
const read = (actor, id, options = {}) => call(actor, 'GET', { path: `/${id}`, ...options });
const audience = (actor, id, options = {}) => call(actor, 'GET', { path: `/${id}/audience`, ...options });
const save = (actor, body, options = {}) => call(actor, 'POST', { command: 'marketing_blast.save', body, ...options });
const send = (actor, body, options = {}) => call(actor, 'POST', { path: '/send', command: 'marketing_blast.send', body, ...options });
const cancel = (actor, body, options = {}) => call(actor, 'POST', { path: '/cancel', command: 'marketing_blast.cancel', body, ...options });
async function success(run, label) {
  const { status, body, headers } = await run();
  assert.equal(status, 200, `${label}: expected 200, got ${status} ${JSON.stringify(body).slice(0, 400)}`);
  ok(headers['cache-control'] === 'private, no-store', `${label}: never cached`);
  return body;
}
async function refused(run, expectedStatus, expectedCode, label) {
  const { status, body } = await run();
  assert.equal(status, expectedStatus, `${label}: expected ${expectedStatus}, got ${status} ${JSON.stringify(body).slice(0, 400)}`);
  if (expectedCode) assert.equal(body.code, expectedCode, `${label}: expected ${expectedCode}, got ${JSON.stringify(body).slice(0, 400)}`);
  ok(!('data' in body), `${label}: a refusal returns no data`);
}
async function rejectsSql(run, pattern, label) {
  await sql('BEGIN');
  try { await run(); } catch (error) { await sql('ROLLBACK'); ok(pattern.test(error.message), `${label}: ${error.message}`); return; }
  await sql('ROLLBACK');
  assert.fail(`${label}: expected a refusal`);
}

// Disposable-fixture cleanup only (as in the 0732 proof); 0627 rate rows have no organization column.
async function cleanup(orgs = [ids.organization, ids.otherOrganization], subjects = `%mt3-${ids.organization}-%`) {
  const tables = (await sql(`SELECT c.relname FROM pg_class c JOIN pg_attribute a ON a.attrelid=c.oid AND a.attname='organization_id' AND NOT a.attisdropped
    WHERE c.relnamespace='hon'::regnamespace AND c.relkind='r' ORDER BY 1`)).rows.map((row) => row.relname);
  await sql('BEGIN');
  await sql('SET CONSTRAINTS ALL IMMEDIATE'); // crm_leads carries deferred checks; fire them now so its triggers can be switched off
  try {
    await sql('ALTER TABLE hon.public_checkout_order_contacts DISABLE TRIGGER USER');
    await sql('DELETE FROM hon.public_checkout_order_contacts WHERE order_id IN (SELECT id FROM hon.public_checkout_orders WHERE organization_id = ANY($1::uuid[]))', [orgs]);
    await sql('ALTER TABLE hon.public_checkout_order_contacts ENABLE TRIGGER USER');
    await sql('DELETE FROM hon.public_checkout_rates WHERE checkout_id IN (SELECT id FROM hon.school_checkouts WHERE organization_id = ANY($1::uuid[]))', [orgs]);
    for (let pass = 0; pass < 10; pass += 1) {
      let failed = 0;
      for (const table of tables) {
        await sql('SAVEPOINT cleanup_table');
        try {
          await sql(`ALTER TABLE hon.${table} DISABLE TRIGGER USER`);
          await sql(`DELETE FROM hon.${table} WHERE organization_id = ANY($1::uuid[])`, [orgs]);
          await sql(`ALTER TABLE hon.${table} ENABLE TRIGGER USER`);
          await sql('RELEASE SAVEPOINT cleanup_table');
        } catch { failed += 1; await sql('ROLLBACK TO SAVEPOINT cleanup_table'); }
      }
      if (!failed) break;
    }
    const left = (await sql('SELECT count(*)::int n FROM hon.school_blasts WHERE organization_id = ANY($1::uuid[])', [orgs])).rows[0].n;
    if (left) throw new Error('fixture cleanup left a blast behind');
    await sql('DELETE FROM hon.principal_role_grants WHERE principal_id IN (SELECT p.id FROM hon.principals p JOIN hon.users u ON u.id=p.user_id WHERE u.external_subject LIKE $1)', [subjects]);
    await sql('DELETE FROM hon.principals WHERE user_id IN (SELECT id FROM hon.users WHERE external_subject LIKE $1)', [subjects]);
    await sql('DELETE FROM hon.users WHERE external_subject LIKE $1', [subjects]);
    await sql('DELETE FROM hon.schools WHERE organization_id = ANY($1::uuid[])', [orgs]);
    await sql('DELETE FROM hon.organizations WHERE id = ANY($1::uuid[])', [orgs]);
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
  const user = randomUUID(), principal = randomUUID(), subject = `mt3-${ids.organization}-${label}`;
  await sql("INSERT INTO hon.users(id,external_subject,email,display_name) VALUES($1,$2,$3,'Desk Staff')", [user, subject, `${user}@example.test`]);
  await sql("INSERT INTO hon.principals(id,principal_type,user_id,display_name) VALUES($1,'HUMAN_USER',$2,$3)", [principal, user, `Coach ${label}`]);
  for (const roleId of roles) {
    await sql("INSERT INTO hon.principal_role_grants(organization_id,school_id,principal_id,role_id,granted_by_principal_id,effective_from) VALUES($1,$2,$3,$4,$3,clock_timestamp()-interval '1 day')", [org, school, principal, roleId]);
  }
  return { subject, principal, org, school, label };
}
async function person(given, family, { email = null, school = ids.schoolA, org = ids.organization, consent = true } = {}) {
  const id = randomUUID();
  await sql('INSERT INTO hon.people(id,organization_id,school_id,given_name,family_name,email) VALUES($1,$2,$3,$4,$5,$6)', [id, org, school, given, family, email]);
  if (email && consent) {
    await sql("INSERT INTO hon.communication_consents(organization_id,school_id,person_id,channel,status,source,captured_at,updated_by_principal_id) VALUES($1,$2,$3,'EMAIL','OPTED_IN','STAFF',clock_timestamp(),$4)", [org, school, id, OWN.principal]);
  }
  return id;
}

const en = (text) => ({ en: text });
const option = (k, priceMinor) => ({ key: k, label: en(`Option ${k}`), description: null, planId: null, billing: 'ONE_TIME', priceMinor,
  recurringMinor: null, installments: null, downPayment: null, collectionMethod: null, additionalParticipantMinor: null, capacity: 0,
  availableThrough: null, mostPopular: false, createsMembership: false });
const PAGE = { currency: 'USD', title: en('Summer camp'), description: en('A week of training.'), blocks: [], multiParticipant: { enabled: false, maxPerOrder: 1 },
  customFields: [], addOns: [], options: [option('week', 5000), option('free', 0)], waiver: null, receiptNote: null, thankYou: null };
const link = {};
async function checkoutPage(slug, { school = ids.schoolA, org = ids.organization, status = 'PUBLISHED' } = {}) {
  const id = (await sql(`INSERT INTO hon.school_checkouts(organization_id,school_id,slug,group_key,status,content,created_by_principal_id,updated_by_principal_id)
    VALUES($1,$2,$3,'events',$4,$5,$6,$6) RETURNING id`, [org, school, slug, status, JSON.stringify(PAGE), OWN.principal])).rows[0].id;
  link[id] = (await sql('INSERT INTO hon.school_checkout_links(checkout_id,organization_id,school_id,issued_by_principal_id) VALUES($1,$2,$3,$4) RETURNING public_id',
    [id, org, school, OWN.principal])).rows[0].public_id;
  return id;
}

let OWN, DESK, READER, SENDER, OWN_B, P = {}, CAMP, CAMP_B, FOREIGN;
async function seed() {
  await sql("INSERT INTO hon.organizations(id,legal_name,display_name) VALUES($1,'MT3 Org','MT3 Org'),($2,'MT3 Other Org','MT3 Other Org')", [ids.organization, ids.otherOrganization]);
  await sql("INSERT INTO hon.organization_entitlements(organization_id,tier,status,effective_from) VALUES($1,'CORE','ACTIVE',clock_timestamp()-interval '1 day'),($2,'CORE','ACTIVE',clock_timestamp()-interval '1 day')", [ids.organization, ids.otherOrganization]);
  for (const [school, org, slug, name] of [[ids.schoolA, ids.organization, 'a', 'Tiger Dojo'], [ids.schoolB, ids.organization, 'b', 'Crane Dojo'], [ids.otherSchool, ids.otherOrganization, 'o', 'Other Dojo']]) {
    await sql("INSERT INTO hon.schools(id,organization_id,name,slug,timezone) VALUES($1,$2,$3,$4,'America/Los_Angeles')", [school, org, name, `mt3-${slug}-${school.slice(0, 8)}`]);
  }
  OWN = await staff('owner', [await role(ids.organization, allPermissions, 'OWNER')]);
  DESK = await staff('desk', [await role(ids.organization, ['people.read', 'communication.message.create'])]);
  READER = await staff('reader', [await role(ids.organization, ['people.read'])]);
  SENDER = await staff('sender', [await role(ids.organization, ['marketing.blast.send', 'marketing.blast.read'])]);
  OWN_B = await staff('owner-b', [await role(ids.organization, ['people.read', 'communication.message.create'])], { school: ids.schoolB });
  P.ana = await person('Ana', 'Rivera', { email: 'Ana.Rivera@Example.test' });
  P.solo = await person('Solo', '', { email: 'solo@example.test' });
  P.nomail = await person('Nomi', 'Mail');
  P.badmail = await person('Bad', 'Mail', { email: 'bad mail@example', consent: false });
  P.gone = await person('Arlo', 'Gone', { email: 'arlo@example.test' });
  P.otherB = await person('Bea', 'B', { email: 'bea@example.test', school: ids.schoolB });
  await sql("INSERT INTO hon.school_contact_archives(organization_id,school_id,person_id,kind,archived_by_principal_id) VALUES($1,$2,$3,'ARCHIVED',$4)", [ids.organization, ids.schoolA, P.gone, OWN.principal]);
  await sql('BEGIN');
  await sql('ALTER TABLE hon.school_pay_connections DISABLE TRIGGER USER');
  await sql(`INSERT INTO hon.school_pay_connections(organization_id,school_id,provider_code,state,provider_account_ref,charges_enabled,payouts_enabled,capabilities,is_default,started_by_principal_id)
    VALUES($1,$2,'STRIPE_CONNECT','CONNECTED_ACTIVE','acct_simMT3',true,true,'{"oneTimeCard":true,"storedCard":true,"bankDebit":false,"offSessionRecurring":true,"refunds":true}'::jsonb,true,$3)`,
    [ids.organization, ids.schoolA, OWN.principal]);
  await sql('ALTER TABLE hon.school_pay_connections ENABLE TRIGGER USER');
  await sql('COMMIT');
  CAMP = await checkoutPage('summer-camp');
  CAMP_B = await checkoutPage('crane-camp', { school: ids.schoolB });
  FOREIGN = await checkoutPage('other-camp', { school: ids.otherSchool, org: ids.otherOrganization });
}

const mint = (actor, personId, publicId, options = {}) => call(actor, 'POST', { path: `/contacts/${personId}/checkout-link`, command: 'people.contact.checkout_link', key: null, body: { publicId }, ...options });
async function created(run, label) {
  const { status, body, headers } = await run();
  assert.equal(status, 201, `${label}: expected 201, got ${status} ${JSON.stringify(body).slice(0, 400)}`);
  ok(headers['cache-control'] === 'private, no-store', `${label}: never cached`);
  return body.data;
}
const linkRows = () => sql('SELECT * FROM hon.school_checkout_contact_links WHERE organization_id=ANY($1::uuid[]) ORDER BY created_at', [[ids.organization, ids.otherOrganization]]).then((r) => r.rows);
const hash = (token) => createHash('sha256').update(`hon-checkout-contact:${token}`).digest('hex');
const orderKey = () => randomBytes(24).toString('base64url');
const contactOrder = (optionKey = 'week') => ({ expectedVersion: 1, optionKey, waiverAccepted: false, addOns: [], website: '', participants: [{ name: 'Mina Rivera', answers: {} }] });
const plainOrder = (optionKey = 'week') => ({ ...contactOrder(optionKey), buyer: { name: 'Dana Typed', email: 'dana@example.test', mobile: '' } });

try {
  await cleanup();
  await seed();
  await startApp();
  const db2 = database;
  const once = new SchoolPayOnceService(db2, new Map([['STRIPE_CONNECT', new SimulatedStripeConnectAdapter()], ['SQUARE', new SimulatedSquareAdapter()]]));
  const site = new PublicSchoolCheckoutService(db2, once);

  // K4: one-person sends mint a token through the staff command; it is shown once and stored only as its hash.
  const first = await created(() => mint(DESK, P.ana, link[CAMP]), 'mint for Ana');
  ok(/^[A-Za-z0-9_-]{32}$/.test(first.token) && Date.parse(first.expiresAt) - Date.now() > 59 * 86400000, 'a 32-character token valid 60 days');
  let rows = await linkRows();
  ok(rows.length === 1 && rows[0].token_hash === hash(first.token) && !JSON.stringify(rows).includes(first.token) && rows[0].source === 'MESSAGE'
    && rows[0].person_id === P.ana && rows[0].checkout_id === CAMP && rows[0].created_by_principal_id === DESK.principal, 'stored as SHA-256 only, bound to page and contact');
  const second = await created(() => mint(DESK, P.ana, link[CAMP]), 'mint again');
  ok(second.token !== first.token && (await linkRows()).length === 2, 'never the same token twice');
  ok((await sql("SELECT count(*)::int n FROM hon.audit_events WHERE action_code='school_checkout.contact_link_create' AND organization_id=$1", [ids.organization])).rows[0].n === 2
    && !(await sql("SELECT next_state::text s FROM hon.audit_events WHERE action_code='school_checkout.contact_link_create' AND organization_id=$1", [ids.organization])).rows.some((r) => r.s.includes(first.token)), 'audited without the token');
  await refused(() => mint(READER, P.ana, link[CAMP]), 403, null, 'people.read alone cannot make a link');
  await refused(() => mint(SENDER, P.ana, link[CAMP]), 403, null, 'no people.read');
  await refused(() => mint(DESK, P.nomail, link[CAMP]), 400, 'CONTACT_NO_EMAIL', 'a contact without an email');
  await refused(() => mint(DESK, P.badmail, link[CAMP]), 400, 'CONTACT_NO_EMAIL', 'an email an order would refuse');
  await refused(() => mint(DESK, P.gone, link[CAMP]), 404, 'SCHOOL_CONTACT_NOT_FOUND', 'an archived contact');
  await refused(() => mint(DESK, P.otherB, link[CAMP]), 404, 'SCHOOL_CONTACT_NOT_FOUND', 'a contact of another school');
  await refused(() => mint(DESK, P.ana, link[CAMP_B]), 404, 'CHECKOUT_NOT_LIVE', 'a page of another school');
  await refused(() => mint(DESK, P.ana, link[FOREIGN]), 404, 'CHECKOUT_NOT_LIVE', 'a page of another organization');
  await refused(() => mint(DESK, P.ana, 'f'.repeat(48)), 404, 'CHECKOUT_NOT_LIVE', 'an unknown page');
  await refused(() => mint(DESK, P.ana, 'nope'), 400, 'VALIDATION_FAILED', 'a malformed page id');
  await refused(() => mint(DESK, P.ana, link[CAMP], { body: { publicId: link[CAMP], personId: P.ana } }), 400, 'VALIDATION_FAILED', 'an extra field');
  await refused(() => mint(DESK, P.ana, link[CAMP], { key: randomUUID() }), 409, 'IDEMPOTENCY_KEY_NOT_ACCEPTED', 'no idempotency key: each call is a new token');
  await refused(() => mint(DESK, P.ana, link[CAMP], { command: 'people.contact.archive' }), 403, null, 'its own browser command');
  await refused(() => mint(DESK, P.ana, link[CAMP], { headers: { 'Sec-Fetch-Site': 'cross-site' } }), 403, null, 'cross-site');
  await refused(() => mint(OWN_B, P.ana, link[CAMP], { school: ids.schoolA }), 403, null, 'school B staff at school A');
  ok((await linkRows()).length === 2, 'no refusal made a token');

  // K5: the public page greets the contact partly hidden, and only for a live token of that page.
  const greet = await site.contact(link[CAMP], { token: first.token });
  ok(JSON.stringify(greet) === JSON.stringify({ greeting: 'Ana R.', emailHint: 'a***@example.test' }), `greeting ${JSON.stringify(greet)}`);
  ok(!JSON.stringify(greet).includes('Rivera') && !JSON.stringify(greet).includes('ana.rivera'), 'the full name and email never reach the browser');
  for (const [pid, value, label] of [[link[CAMP], { token: 'x'.repeat(32) }, 'unknown token'], [link[CAMP_B], { token: first.token }, "another page's token"],
    [link[CAMP], { token: first.token, extra: 1 }, 'an extra field'], [link[CAMP], { token: 'short' }, 'a malformed token'], ['nope', { token: first.token }, 'a malformed page']]) {
    ok(await site.contact(pid, value) === null, `${label} reads as the plain page`);
  }
  const soloToken = (await created(() => mint(DESK, P.solo, link[CAMP]), 'mint for Solo')).token;
  ok(JSON.stringify(await site.contact(link[CAMP], { token: soloToken })) === JSON.stringify({ greeting: 'Solo', emailHint: 's***@example.test' }), 'no family name: first name only');

  // K6: an order through a personal link takes the contact's name and email and lands on the contact.
  const k1 = orderKey();
  const o1 = await site.order(link[CAMP], { key: k1, order: contactOrder(), contact: first.token });
  ok(o1.result === 'ORDER' && o1.order.status === 'OPEN' && o1.payState === 'OPEN' && o1.url?.startsWith('https://'), `contact order opened ${JSON.stringify(o1).slice(0, 300)}`);
  const row1 = (await sql('SELECT * FROM hon.public_checkout_orders WHERE id=$1', [o1.order.orderId])).rows[0];
  ok(row1.buyer_name === 'Ana Rivera' && row1.email === 'ana.rivera@example.test' && row1.mobile === null, 'buyer from the contact');
  const tie = (await sql('SELECT * FROM hon.public_checkout_order_contacts WHERE order_id=$1', [o1.order.orderId])).rows[0];
  ok(tie?.person_id === P.ana && tie.link_id === rows[0].id, 'the order is tied to the contact and the link');
  const again = await site.order(link[CAMP], { key: k1, order: contactOrder(), contact: first.token });
  ok(again.result === 'ORDER' && again.order.orderId === o1.order.orderId, 'an exact repeat returns the same order');
  ok((await site.order(link[CAMP], { key: k1, order: plainOrder() })).result === 'INVALID', 'the same key with a typed buyer is another request');
  ok((await site.order(link[CAMP], { key: orderKey(), order: plainOrder(), contact: first.token })).result === 'INVALID', 'a personal link order carries no buyer');
  ok((await site.order(link[CAMP], { key: orderKey(), order: contactOrder(), contact: 'y'.repeat(32) })).result === 'CONTACT_LINK', 'a token no longer good: CONTACT_LINK');
  ok((await site.order(link[CAMP_B], { key: orderKey(), order: contactOrder(), contact: first.token })).result === 'CONTACT_LINK', "another page's token: CONTACT_LINK");
  const free = await site.order(link[CAMP], { key: orderKey(), order: contactOrder('free'), contact: second.token });
  ok(free.result === 'ORDER' && free.order.status === 'PAID', 'a free option is PAID at once');
  const plain = await site.order(link[CAMP], { key: orderKey(), order: plainOrder('free') });
  ok(plain.result === 'ORDER', 'the plain link still works for everyone');

  // K7: staff see which contact an order came from.
  const scope = await database.resolveAuthorizedScope(OWN.subject, ids.schoolA, 'school_checkout.manage');
  const staffList = await new SchoolCheckoutService(database).publicOrders({ ...scope, principalType: 'HUMAN_USER', requestId: randomUUID(), correlationId: randomUUID(), idempotencyKey: '', source: 'HUMAN_UI', externalSubject: OWN.subject });
  const byId = Object.fromEntries(staffList.orders.map((o) => [o.orderId, o]));
  ok(byId[o1.order.orderId].personId === P.ana && byId[free.order.orderId].personId === P.ana && byId[plain.order.orderId].personId === null, 'personId on contact orders only');

  // Stale tokens: expired, archived contact, page taken down.
  await sql('BEGIN');
  await sql('ALTER TABLE hon.school_checkout_contact_links DISABLE TRIGGER school_checkout_contact_links_guard');
  await sql("UPDATE hon.school_checkout_contact_links SET created_at=created_at-interval '61 days',expires_at=expires_at-interval '61 days' WHERE token_hash=$1", [hash(soloToken)]);
  await sql('ALTER TABLE hon.school_checkout_contact_links ENABLE TRIGGER school_checkout_contact_links_guard');
  await sql('COMMIT');
  ok(await site.contact(link[CAMP], { token: soloToken }) === null, 'an expired token reads as the plain page');
  const anaToken = (await created(() => mint(DESK, P.ana, link[CAMP]), 'mint before archive')).token;
  await sql("INSERT INTO hon.school_contact_archives(organization_id,school_id,person_id,kind,archived_by_principal_id) VALUES($1,$2,$3,'ARCHIVED',$4)", [ids.organization, ids.schoolA, P.ana, OWN.principal]);
  ok(await site.contact(link[CAMP], { token: anaToken }) === null, 'an archived contact reads as the plain page');
  ok((await site.order(link[CAMP], { key: orderKey(), order: contactOrder(), contact: anaToken })).result === 'CONTACT_LINK', 'and cannot order through it');
  await sql("UPDATE hon.school_contact_archives SET restored_at=clock_timestamp(),restored_by_principal_id=$2 WHERE person_id=$1", [P.ana, OWN.principal]).catch(async () => {
    await raw('school_contact_archives', 'DELETE FROM hon.school_contact_archives WHERE person_id=$1', [P.ana]);
  });

  // K1 + K3: blasts carry the marker; each recipient gets a token, or the plain link.
  const origin0 = 'https://app.example.test';
  const marker = (pid) => `${origin0}/checkout/${pid}?c={{contact}}`;
  P.ben = await person('Ben', 'Okafor', { email: 'ben@example.test' });
  const before = (await linkRows()).length;
  const blastBody = `Hi {{first_name}}, pay here: ${marker(link[CAMP])} or the other camp ${marker(link[CAMP_B])}`;
  const saved = (await call(SENDER, 'POST', { command: 'marketing_blast.save', body: { blastId: null, expectedVersion: 0, name: 'Camp link', channel: 'EMAIL', subject: 'Camp',
    body: blastBody, audience: { groups: [], tags: [], people: [P.ana, P.ben, P.nomail] } } })).body;
  assert.ok(saved.data, `blast saved ${JSON.stringify(saved).slice(0, 300)}`); checks += 1;
  const sent = (await call(SENDER, 'POST', { path: '/send', command: 'marketing_blast.send', body: { blastId: saved.data.blastId, expectedVersion: saved.data.version, sendAt: null } })).body;
  assert.ok(sent.data, `blast sent ${JSON.stringify(sent).slice(0, 300)}`); checks += 1;
  const msgs = Object.fromEntries((await sql("SELECT m.recipient_person_id::text p,m.content FROM hon.communication_messages m JOIN hon.school_blast_recipients r ON r.message_id=m.id WHERE r.blast_id=$1", [saved.data.blastId])).rows.map((r) => [r.p, r.content]));
  const tokenIn = (text, pid) => text.match(new RegExp(`/checkout/${pid}\\?c=([A-Za-z0-9_-]{32})`))?.[1];
  const anaMsgToken = tokenIn(msgs[P.ana], link[CAMP]), benMsgToken = tokenIn(msgs[P.ben], link[CAMP]);
  ok(anaMsgToken && benMsgToken && anaMsgToken !== benMsgToken, `each recipient has their own token ${JSON.stringify(msgs).slice(0, 400)}`);
  ok(msgs[P.ana].includes(`${origin0}/checkout/${link[CAMP_B]} `) === false && msgs[P.ana].endsWith(`${origin0}/checkout/${link[CAMP_B]}`), 'a page of another school becomes the plain link');
  ok(JSON.stringify(await site.contact(link[CAMP], { token: benMsgToken })) === JSON.stringify({ greeting: 'Ben O.', emailHint: 'b***@example.test' }), "Ben's token greets Ben");
  ok(Object.values(msgs).every((m) => !m.includes('{{')), 'no marker is left in any message');
  const blastRows = (await linkRows()).slice(before);
  ok(blastRows.length === 2 && blastRows.every((r) => r.source === 'CAMPAIGN'), `one CAMPAIGN token per recipient with an email ${blastRows.length}`);

  // The fill directly: AUTOMATION rows, no email, staff rows, more than three, the subject.
  async function filled(origin, content, personId, subject = null) {
    await sql('BEGIN');
    try {
      return (await sql(`INSERT INTO hon.communication_messages(organization_id,school_id,recipient_person_id,channel,content,email_subject,created_by_principal_id,origin_kind,origin_id)
        VALUES($1,$2,$3,'EMAIL',$4,$5,$6,$7,CASE WHEN $7='STAFF' THEN NULL ELSE gen_random_uuid() END) RETURNING content,email_subject`, [ids.organization, ids.schoolA, personId, content, subject, OWN.principal, origin])).rows[0];
    } finally { await sql('ROLLBACK'); }
  }
  ok(/\/checkout\/[a-f0-9]{48}\?c=[A-Za-z0-9_-]{32}$/.test((await filled('AUTOMATION', `Pay: ${marker(link[CAMP])}`, P.ben)).content), 'automation messages get a token');
  ok((await filled('AUTOMATION', `Pay: ${marker(link[CAMP])}`, P.nomail)).content === `Pay: ${origin0}/checkout/${link[CAMP]}`, 'no email: the plain link');
  ok((await filled('STAFF', `Pay: ${marker(link[CAMP])}`, P.ben)).content.endsWith('?c={{contact}}'), 'a staff message is never rewritten');
  ok((await filled('CAMPAIGN', 'x', P.ben, `Camp ${marker(link[CAMP])}`)).email_subject === `Camp ${origin0}/checkout/${link[CAMP]}`, 'a subject gets no token');
  const near = (m) => `${'x'.repeat(4000 - m.length)}${m}`;
  ok((await filled('CAMPAIGN', near(marker(link[CAMP])), P.ben).then(() => false, (e) => e.code === '22023' && /BLAST_TEXT_TOO_LONG/.test(e.message))),
    'a link that makes the message longer than 4,000 characters refuses the send, never cuts the link (#738 review P3)');
  ok((await filled('CAMPAIGN', near(marker(link[CAMP])), P.nomail)).content.endsWith(`/checkout/${link[CAMP]}`), 'the plain link only gets shorter');

  // K1: the tag checks take the marker only in a checkout link, at most three times.
  const four = [1, 2, 3, 4].map(() => marker(link[CAMP])).join(' ');
  for (const [fn, wrap] of [['school_blast_text_ok(to_jsonb($1::text),1,3500)', (t) => t], ['school_template_tags_ok($1)', (t) => t], ['automation_text(to_jsonb($1::text),1,1000,true)', (t) => t]]) {
    const x = async (t) => (await sql(`SELECT hon.${fn} x`, [wrap(t)])).rows[0].x;
    ok(await x(`Pay ${marker(link[CAMP])}`) === true, `${fn} accepts a personal checkout link`);
    ok(await x(`Pay ${[1, 2, 3].map(() => marker(link[CAMP])).join(' ')}`) === true, `${fn} accepts three`);
    ok(await x(`Pay ${four}`) === false, `${fn} refuses four`);
    ok(await x('Hi {{contact}}') === false, `${fn} refuses {{contact}} outside a checkout link`);
    ok(await x(`${origin0}/v/abc?c={{contact}}`) === false, `${fn} refuses it on another link`);
  }

  // Guards, privacy and posture.
  await rejectsSql(() => sql('UPDATE hon.school_checkout_contact_links SET person_id=person_id WHERE token_hash=$1', [hash(first.token)]), /never changed/, 'a link row never changes');
  await rejectsSql(() => sql('DELETE FROM hon.public_checkout_order_contacts WHERE order_id=$1', [o1.order.orderId]), /never changed/, 'an order tie is never removed');
  for (const t of ['hon.school_checkout_contact_links', 'hon.public_checkout_order_contacts']) {
    await assert.rejects(runtime.query(`SELECT * FROM ${t}`), /permission denied/); checks += 1;
  }
  for (const f of ['hon.school_checkout_contact_mint(uuid,uuid,uuid,uuid,text,uuid)', 'hon.school_checkout_contact_fill(text,uuid,uuid,uuid,text,uuid)',
    'hon.school_checkout_contact_live(text,text)', 'hon.school_checkout_contact_ok(uuid,uuid,uuid)', 'hon.school_checkout_contact_strip(text)']) {
    ok(!(await sql("SELECT has_function_privilege($1,$2::regprocedure,'EXECUTE') x", [CRM_CLOSE_RUNTIME_ROLE, f])).rows[0].x, `${f} is not runtime-callable`);
  }
  { const verify = await readFile(resolve(repo, 'infra/postgres/011_verify_supabase_hon_runtime.sql'), 'utf8');
    for (const [start, end] of [['-- Personal checkout links exact verification (0738)', '-- End personal checkout links exact verification.'],
      ['-- Contact merge tags exact verification (0732)', '-- End contact merge tags exact verification.']]) {
      const section = verify.split(start)[1]?.split(end)[0];
      ok(section, `${start} section`);
      await sql(section.replace(/^[^\n]*\n/, '').replaceAll('hon_runtime', CRM_CLOSE_RUNTIME_ROLE)); checks += 1;
    } }
  ok((await sql("SELECT (SELECT count(*) FROM hon.payment_attempts WHERE organization_id=ANY($1::uuid[])) + (SELECT count(*) FROM hon.invoices WHERE organization_id=ANY($1::uuid[])) n",
    [[ids.organization, ids.otherOrganization]])).rows[0].n === '0', 'no payment attempt or invoice');

  console.log(`PASS: personal checkout links (0738): ${checks} checks.`);
} finally {
  if (app) await app.close();
  await cleanup().catch((error) => console.error('cleanup failed', error));
  await runtime.end();
  await admin.end();
}
