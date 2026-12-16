/**
 * Invoice tax and delivery history proof (0789, on SI1 0558) over signed HTTP (HON session cookie -> HonIdentityGuard + human UI guards + global
 * ValidationPipe + HonExceptionFilter -> SimpleInvoiceController -> protected definer functions on the restricted runtime
 * role with forced RLS), on the guarded disposable CRM-close fixture only. Synthetic names and amounts only; HON moves no
 * money, sends nothing and no provider is reachable.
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
const { SimpleInvoiceController } = await load('billing/simple-invoice.controller.js');
const { SimpleInvoiceService } = await load('billing/simple-invoice.service.js');
const { TuitionPaymentController } = await load('billing/tuition-payment.controller.js');
const { TuitionPaymentService } = await load('billing/tuition-payment.service.js');

const admin = new pg.Client(targets.owner);
await admin.connect();
await verifyCrmCloseProofConnection(admin, CRM_CLOSE_OWNER_ROLE);
const runtime = new pg.Client(targets.runtime);
await runtime.connect();
await verifyCrmCloseProofConnection(runtime, CRM_CLOSE_RUNTIME_ROLE);

const session = { mode: 'OIDC', audience: 'hon-invoice-tax-deliveries', secret: randomBytes(32).toString('hex') };
process.env.HON_AUTH_MODE = session.mode; process.env.HON_SESSION_AUDIENCE = session.audience; process.env.HON_SESSION_JWT_SECRET = session.secret;

const LA = 'America/Los_Angeles';
const ids = Object.fromEntries(['organization', 'otherOrganization', 'schoolA', 'schoolB', 'otherSchool'].map((key) => [key, randomUUID()]));
const sql = (text, values = []) => admin.query(text, values);
let checks = 0;
const ok = (condition, message) => { checks += 1; assert.ok(condition, message); };
let app, origin;
const database = new RuntimeDatabaseService();
const service = new SimpleInvoiceService(database);

async function startApp() {
  const module = await Test.createTestingModule({
    controllers: [SimpleInvoiceController, TuitionPaymentController],
    providers: [HonIdentityGuard, HonIdentityService, SimpleInvoiceService, TuitionPaymentService, { provide: RuntimeDatabaseService, useValue: database }],
  }).compile();
  app = module.createNestApplication({ logger: false });
  app.setGlobalPrefix('v1');
  app.useGlobalPipes(new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true }));
  app.useGlobalFilters(new HonExceptionFilter(app.get(HttpAdapterHost).httpAdapter));
  await app.listen(0, '127.0.0.1');
  origin = `http://127.0.0.1:${app.getHttpServer().address().port}`;
  process.env.HON_PUBLIC_ORIGIN = origin;
}

const COMMAND = 'billing.invoice.simple.create';
function call(actor, method, path, { body, key = randomUUID(), command = COMMAND, headers = {}, school = actor.school, organization = actor.org } = {}) {
  const target = new URL(`${origin}/v1/organizations/${organization}/schools/${school}/billing/${path}`);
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
const create = (actor, body, options = {}) => call(actor, 'POST', 'invoices/simple', { body, ...options });
const detail = (actor, invoiceId, options = {}) => call(actor, 'GET', `invoices/${invoiceId}/detail`, options);
const list = (actor, query = '') => call(actor, 'GET', `invoices${query ? `?${query}` : ''}`);

async function expectStatus(read, expected, label) {
  const { status, body, headers } = await read();
  assert.equal(status, expected, `${label}: expected ${expected}, got ${status} ${JSON.stringify(body).slice(0, 500)}`);
  if (expected < 300) ok(headers['cache-control'] === 'private, no-store', `${label}: never cached`);
  else ok(!('data' in body), `${label}: a refusal returns no data`);
  return body;
}
async function rejectsSql(run, pattern, label) {
  await sql('SAVEPOINT expected_failure');
  try { await run(); } catch (error) { await sql('ROLLBACK TO SAVEPOINT expected_failure'); ok(pattern.test(error.message), `${label}: ${error.message}`); return; }
  await sql('ROLLBACK TO SAVEPOINT expected_failure');
  assert.fail(`${label}: expected a refusal`);
}

// Disposable-fixture cleanup only (as in the 0224 proof).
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
    const left = (await sql('SELECT count(*)::int n FROM hon.invoices WHERE organization_id = ANY($1::uuid[])', [[ids.organization, ids.otherOrganization]])).rows[0].n;
    if (left) throw new Error('fixture cleanup left invoices behind');
    await sql('DELETE FROM hon.principal_role_grants WHERE principal_id IN (SELECT p.id FROM hon.principals p JOIN hon.users u ON u.id=p.user_id WHERE u.external_subject LIKE $1)', [`itax-${ids.organization}-%`]);
    await sql('DELETE FROM hon.principals WHERE user_id IN (SELECT id FROM hon.users WHERE external_subject LIKE $1)', [`itax-${ids.organization}-%`]);
    await sql('DELETE FROM hon.users WHERE external_subject LIKE $1', [`itax-${ids.organization}-%`]);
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
  const user = randomUUID(), principal = randomUUID(), subject = `itax-${ids.organization}-${label}`;
  await sql("INSERT INTO hon.users(id,external_subject,email,display_name) VALUES($1,$2,$3,'Invoice Staff')", [user, subject, `${user}@example.test`]);
  await sql("INSERT INTO hon.principals(id,principal_type,user_id,display_name) VALUES($1,'HUMAN_USER',$2,'Invoice Staff')", [principal, user]);
  const grants = [];
  for (const roleId of roles) {
    const grant = randomUUID();
    await sql("INSERT INTO hon.principal_role_grants(id,organization_id,school_id,principal_id,role_id,granted_by_principal_id,effective_from) VALUES($1,$2,$3,$4,$5,$4,clock_timestamp()-interval '1 day')", [grant, org, school, principal, roleId]);
    grants.push(grant);
  }
  const context = (patch = {}) => { const requestId = randomUUID(); return { organizationId: org, schoolId: school, principalId: principal, principalType: 'HUMAN_USER', source: 'HUMAN_UI',
    externalSubject: subject, requestId, correlationId: requestId, idempotencyKey: randomUUID(), ...patch }; };
  return { subject, principal, grants, org, school, context, read: (patch = {}) => context({ idempotencyKey: '', ...patch }) };
}
let OWN, ISSUER, CREATOR, RECORDER, NONE, OTHER_SCHOOL, OTHER_ORG, today;
const acct = {};
const addDays = (date, days) => new Date(Date.parse(`${date}T00:00:00Z`) + days * 86400000).toISOString().slice(0, 10);
async function payer(school, givenName, { org = ids.organization, email = null, phone = null } = {}) {
  const person = randomUUID(), id = randomUUID();
  await sql("INSERT INTO hon.people(id,organization_id,school_id,given_name,family_name,email,phone_e164) VALUES($1,$2,$3,$4,'Rivera',$5,$6)", [person, org, school, givenName, email, phone]);
  await sql('INSERT INTO hon.billing_accounts(id,organization_id,school_id,responsible_person_id) VALUES($1,$2,$3,$4)', [id, org, school, person]);
  return { id, person };
}

async function seed() {
  await sql("INSERT INTO hon.organizations(id,legal_name,display_name) VALUES($1,'Invoice Org','Invoice Org'),($2,'Invoice Other Org','Invoice Other Org')", [ids.organization, ids.otherOrganization]);
  await sql("INSERT INTO hon.organization_entitlements(organization_id,tier,effective_from) VALUES($1,'CORE',clock_timestamp()-interval '1 day'),($2,'CORE',clock_timestamp()-interval '1 day')", [ids.organization, ids.otherOrganization]);
  for (const [school, org, slug, name] of [[ids.schoolA, ids.organization, 'a', 'Tiger Valley Karate'], [ids.schoolB, ids.organization, 'b', 'Second Dojo'], [ids.otherSchool, ids.otherOrganization, 'o', 'Other Dojo']]) {
    await sql('INSERT INTO hon.schools(id,organization_id,name,slug,timezone) VALUES($1,$2,$3,$4,$5)', [school, org, name, `itax-${slug}-${school.slice(0, 8)}`, LA]);
  }
  today = (await sql('SELECT (clock_timestamp() AT TIME ZONE $1)::date::text d', [LA])).rows[0].d;
  OWN = await staff('owner', [await role(ids.organization, allPermissions, 'OWNER')]);
  ISSUER = await staff('issuer', [await role(ids.organization, ['billing.invoice.issue'])]);
  CREATOR = await staff('creator', [await role(ids.organization, ['billing.invoice.create'])]);
  RECORDER = await staff('recorder', [await role(ids.organization, ['billing.invoice.payment.record'])]);
  NONE = await staff('none', [await role(ids.organization, ['people.read', 'crm.lead.read', 'reporting.view', 'billing.membership.read'])]);
  OTHER_SCHOOL = await staff('other-school', [await role(ids.organization, allPermissions)], { school: ids.schoolB });
  OTHER_ORG = await staff('other-org', [await role(ids.otherOrganization, allPermissions, 'OWNER')], { org: ids.otherOrganization, school: ids.otherSchool });
  // School A's address (0392), written by the migration owner as the location command would.
  await sql(`INSERT INTO hon.school_locations(school_id,organization_id,country_code,region_code,city,postal_code,address_line1,address_line2,created_by_principal_id,updated_by_principal_id)
    VALUES($1,$2,'US','CA','Fresno','93701','12 Main St',NULL,$3,$3)`, [ids.schoolA, ids.organization, OWN.principal]);
  acct.a = await payer(ids.schoolA, 'Jordan', { email: 'jordan@example.test', phone: '+15595550100' });
  acct.a2 = await payer(ids.schoolA, 'Sam');
  acct.b = await payer(ids.schoolB, 'Casey');
  acct.o = await payer(ids.otherSchool, 'Devon', { org: ids.otherOrganization });
}
const counts = async () => (await sql(`SELECT (SELECT count(*)::int FROM hon.invoices WHERE organization_id=$1) invoices,
  (SELECT count(*)::int FROM hon.invoice_line_items WHERE organization_id=$1) lines, (SELECT count(*)::int FROM hon.invoice_details WHERE organization_id=$1) details,
  (SELECT count(*)::int FROM hon.audit_events WHERE organization_id=$1 AND action_code LIKE 'billing.invoice.%') audits,
  (SELECT count(*)::int FROM hon.outbox_events WHERE organization_id=$1 AND event_type LIKE 'billing.invoice.%') events,
  (SELECT count(*)::int FROM hon.payment_attempts WHERE organization_id=$1) attempts,
  (SELECT count(*)::int FROM hon.communication_messages WHERE organization_id=$1) messages`, [ids.organization])).rows[0];
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);


const deliveries = (actor, invoiceId, options = {}) => call(actor, 'GET', `invoices/${invoiceId}/deliveries`, options);
const record = (actor, invoiceId, messageId, options = {}) => call(actor, 'POST', `invoices/${invoiceId}/deliveries`,
  { body: { messageId }, command: 'billing.invoice.delivery.record', ...options });
async function queued(actor, person, channel = 'EMAIL', { lifecycle = 'QUEUED', age = '0 minutes', school = actor.school, org = actor.org } = {}) {
  const id = randomUUID();
  await sql(`INSERT INTO hon.communication_messages(id,organization_id,school_id,recipient_person_id,channel,content,lifecycle,created_by_principal_id,queued_by_principal_id,created_at)
    VALUES($1,$2,$3,$4,$5,'Invoice from Tiger Valley Karate',$6,$7,$8,clock_timestamp()-$9::interval)`,
    [id, org, school, person, channel, lifecycle, actor.principal, lifecycle === 'DRAFT' ? null : actor.principal, age]);
  return id;
}

try {
  await cleanup();
  await seed();
  await startApp();
  const due = addDays(today, 14);
  const items = [{ description: 'Monthly tuition', quantity: 1, unitAmountMinor: 12900, taxable: true },
    { description: 'Uniform (gi)', quantity: 2, unitAmountMinor: 4550, taxable: true }, { description: 'Belt test fee', quantity: 1, unitAmountMinor: 2500, taxable: false }];
  const body = (patch = {}) => ({ billingAccountId: acct.a.id, dueDate: due, issue: true, items, tax: { label: 'Sales tax', rateBp: 775 }, ...patch });

  // 1. Tax: the rate on the taxable items (12900 + 9100 = 22000 x 7.75% = 1705), half up; the total includes it.
  const before = await counts();
  const created = (await expectStatus(() => create(OWN, body()), 201, 'taxed invoice created and issued')).data;
  ok(created.invoice.totalMinor === 24500 + 1705 && created.tax.amountMinor === 1705 && created.tax.taxableMinor === 22000 && created.tax.rateBp === 775
    && created.tax.label === 'Sales tax', `tax line ${JSON.stringify(created.tax)}`);
  ok(created.items.map((i) => i.taxable === true).join() === 'true,true,false', 'taxed items marked; untaxed items carry no flag');
  const inv = (await sql('SELECT * FROM hon.invoices WHERE id=$1', [created.invoice.invoiceId])).rows[0];
  ok(inv.subtotal_minor === 26205 && inv.total_minor === 26205 && inv.discount_minor === 0 && inv.status === 'ISSUED', 'stored total includes tax (subtotal = total, discount 0)');
  const taxRow = (await sql('SELECT * FROM hon.invoice_taxes WHERE invoice_id=$1', [inv.id])).rows[0];
  ok(taxRow && Number(taxRow.tax_minor) === 1705 && Number(taxRow.taxable_minor) === 22000, 'one tax row');
  ok((await sql('SELECT array_agg(taxable ORDER BY position) t FROM hon.invoice_line_items WHERE invoice_id=$1', [inv.id])).rows[0].t.join() === 'true,true,false', 'taxable column stored');
  const read = (await expectStatus(() => detail(RECORDER, inv.id), 200, 'a payment recorder reads the taxed detail')).data;
  ok(same(read.tax, created.tax), 'detail repeats the tax');
  const after = await counts();
  ok(after.invoices === before.invoices + 1 && after.attempts === before.attempts && after.messages === before.messages, 'no payment attempt and no message');
  // Half-up rounding: 1 x 0.10 at 5% = 0.5 cent -> 1 cent; 1 x 0.09 at 5% = 0.45 -> 0.
  const up = (await expectStatus(() => create(OWN, body({ items: [{ description: 'Sticker', quantity: 1, unitAmountMinor: 10, taxable: true }], tax: { label: 'Tax', rateBp: 500 } })), 201, 'half cent rounds up')).data;
  ok(up.tax.amountMinor === 1 && up.invoice.totalMinor === 11, 'half up');
  const down = (await expectStatus(() => create(OWN, body({ items: [{ description: 'Sticker', quantity: 1, unitAmountMinor: 9, taxable: true }], tax: { label: 'Tax', rateBp: 500 } })), 201, 'under half rounds down')).data;
  ok(down.tax.amountMinor === 0 && down.invoice.totalMinor === 9, 'under half rounds down');
  // Without tax: exactly the 0558 shape (no tax key, no taxable flag).
  const plain = (await expectStatus(() => create(OWN, { billingAccountId: acct.a.id, dueDate: due, issue: true, items: [{ description: 'Tuition', quantity: 1, unitAmountMinor: 12900 }] }), 201, 'untaxed invoice')).data;
  ok(!('tax' in plain) && !('taxable' in plain.items[0]) && plain.invoice.totalMinor === 12900, 'untaxed invoices read exactly as before');

  // 2. Invalid tax input is refused with nothing written.
  const quiet = await counts();
  for (const [label, patch] of [
    ['taxable flag without a tax', { tax: undefined }],
    ['tax with no taxed item', { items: items.map((i) => ({ ...i, taxable: false })) }],
    ['rate over 50%', { tax: { label: 'Sales tax', rateBp: 5001 } }],
    ['rate zero', { tax: { label: 'Sales tax', rateBp: 0 } }],
    ['fractional rate', { tax: { label: 'Sales tax', rateBp: 7.5 } }],
    ['blank label', { tax: { label: ' ', rateBp: 775 } }],
    ['long label', { tax: { label: 'x'.repeat(41), rateBp: 775 } }],
    ['extra tax key', { tax: { label: 'Sales tax', rateBp: 775, region: 'CA' } }],
    ['taxable not boolean', { items: [{ ...items[0], taxable: 'yes' }] }],
  ]) {
    const sent = body(patch); if (patch.tax === undefined && 'tax' in patch) delete sent.tax;
    await expectStatus(() => create(OWN, sent), 400, label);
  }
  // The database refuses the same shapes on its own (the API is not the only guard).
  await sql('BEGIN');
  await sql("SELECT set_config('app.hon_source','HUMAN_UI',true), set_config('app.hon_external_subject',$1,true), set_config('app.current_organization_id',$2,true), set_config('app.current_school_id',$3,true)", [OWN.subject, ids.organization, ids.schoolA]);
  for (const [label, p] of [['db: taxable without tax', { ...body(), tax: undefined }], ['db: rate 5001', body({ tax: { label: 'T', rateBp: 5001 } })], ['db: no taxed item', body({ items: items.map((i) => ({ ...i, taxable: false })) })]]) {
    const clean = JSON.parse(JSON.stringify(p));
    await rejectsSql(() => sql('SELECT hon.create_simple_invoice($1,$2::jsonb,$3,$4::uuid,$5::uuid)', [OWN.subject, JSON.stringify(clean), randomUUID(), randomUUID(), randomUUID()]), /VALIDATION_FAILED/, label);
  }
  await sql('ROLLBACK');
  ok(same(await counts(), quiet), 'refused tax input wrote nothing');

  // 3. Tax rows are append-only, only on a DRAFT of the same school, and match their rate.
  await sql('BEGIN');
  await rejectsSql(() => sql("UPDATE hon.invoice_taxes SET rate_bp=100 WHERE invoice_id=$1", [inv.id]), /INVOICE_SIMPLE_ROWS_APPEND_ONLY/, 'tax row update');
  await rejectsSql(() => sql('DELETE FROM hon.invoice_taxes WHERE invoice_id=$1', [inv.id]), /INVOICE_SIMPLE_ROWS_APPEND_ONLY/, 'tax row delete');
  await rejectsSql(() => sql("INSERT INTO hon.invoice_taxes(invoice_id,organization_id,school_id,label,rate_bp,taxable_minor,tax_minor) VALUES($1,$2,$3,'T',100,100,1)", [plain.invoice.invoiceId, ids.organization, ids.schoolA]), /INVOICE_SIMPLE_ROWS_APPEND_ONLY/, 'tax added to an issued invoice');
  await rejectsSql(() => sql("UPDATE hon.invoice_line_items SET taxable=false WHERE invoice_id=$1", [inv.id]), /INVOICE_SIMPLE_ROWS_APPEND_ONLY/, 'taxable flag changed');
  await sql('ROLLBACK');
  const draft = (await expectStatus(() => create(OWN, body({ issue: false })), 201, 'taxed draft')).data;
  await sql('BEGIN');
  await rejectsSql(() => sql("INSERT INTO hon.invoice_taxes(invoice_id,organization_id,school_id,label,rate_bp,taxable_minor,tax_minor) VALUES($1,$2,$3,'T',100,100,5)", [randomUUID(), ids.organization, ids.schoolA]), /INVOICE_SIMPLE_ROWS_APPEND_ONLY/, 'unknown invoice');
  await sql('ROLLBACK');
  ok(draft.invoice.status === 'DRAFT' && draft.tax.amountMinor === 1705, 'a draft keeps its tax');

  // 4. Delivery history: only a QUEUED email/text this staff member queued in the last day to the invoice's payer.
  const person = acct.a.person;
  ok(same((await expectStatus(() => deliveries(OWN, inv.id), 200, 'empty history')).data, { invoiceId: inv.id, deliveries: [] }), 'no deliveries yet');
  const m1 = await queued(OWN, person, 'EMAIL');
  const r1 = await expectStatus(() => record(OWN, inv.id, m1), 201, 'record the email');
  ok(r1.data.delivery.messageId === m1 && r1.data.delivery.channel === 'EMAIL' && r1.data.delivery.status === 'QUEUED' && r1.data.replayed === false, 'recorded');
  ok((await expectStatus(() => record(OWN, inv.id, m1), 200, 'same message again')).data.replayed === true, 'repeat is a replay');
  const m2 = await queued(OWN, person, 'SMS');
  await expectStatus(() => record(OWN, inv.id, m2), 201, 'record the text');
  const hist = (await expectStatus(() => deliveries(RECORDER, inv.id), 200, 'a reader sees the history')).data.deliveries;
  ok(hist.length === 2 && hist[0].messageId === m2 && hist[1].messageId === m1 && hist.every((d) => d.status === 'QUEUED' && d.failureCode === null), 'newest first, with the 0424 state');
  const auditN = (await sql("SELECT count(*)::int n FROM hon.audit_events WHERE action_code='billing.invoice.delivery.record' AND entity_id=$1", [inv.id])).rows[0].n;
  ok(auditN === 2, 'one audit row per recorded message, none for the replay');
  const refuse = async (label, messageId, actor = OWN, invoice = inv.id, status = 409) => {
    const n = (await sql('SELECT count(*)::int n FROM hon.invoice_deliveries')).rows[0].n;
    await expectStatus(() => record(actor, invoice, messageId), status, label);
    ok((await sql('SELECT count(*)::int n FROM hon.invoice_deliveries')).rows[0].n === n, `${label}: nothing recorded`);
  };
  await refuse('the same message for another invoice', m1, OWN, plain.invoice.invoiceId);
  await refuse('a draft message', await queued(OWN, person, 'EMAIL', { lifecycle: 'DRAFT' }));
  await refuse('a cancelled message', await queued(OWN, person, 'EMAIL', { lifecycle: 'CANCELLED' }));
  await refuse('a message older than a day', await queued(OWN, person, 'EMAIL', { age: '25 hours' }));
  await refuse('a message to someone else', await queued(OWN, acct.a2.person, 'EMAIL'));
  await refuse('a message another staff member queued', await queued(CREATOR, person, 'EMAIL'));
  await refuse('a push message', await queued(OWN, person, 'PUSH'));
  await refuse('an unknown message', randomUUID());
  await refuse('a reader without invoice permission', await queued(NONE, person), NONE, inv.id, 403);
  await expectStatus(() => record(OWN, inv.id, m1, { command: 'billing.invoice.simple.create' }), 403, 'wrong command marker');
  await expectStatus(() => record(OWN, inv.id, m1, { key: null }), 409, 'no idempotency key');
  await expectStatus(() => call(OWN, 'POST', `invoices/${inv.id}/deliveries`, { body: { messageId: m1, extra: 1 }, command: 'billing.invoice.delivery.record' }), 400, 'extra field');
  await expectStatus(() => deliveries(OTHER_SCHOOL, inv.id), 404, 'another school reads nothing');
  await expectStatus(() => deliveries(OTHER_ORG, inv.id, { school: ids.otherSchool, organization: ids.otherOrganization }), 404, 'another organization reads nothing');
  await expectStatus(() => deliveries(NONE, inv.id), 403, 'no invoice permission reads nothing');
  await expectStatus(() => deliveries(OWN, inv.id, { headers: { 'Idempotency-Key': randomUUID() } }), 409, 'a read takes no key');
  // A suspended organization records and reads nothing.
  await sql('UPDATE hon.organization_entitlements SET effective_until=clock_timestamp() WHERE organization_id=$1', [ids.organization]);
  ok((await deliveries(OWN, inv.id)).status >= 400, 'entitlement ended: no history');
  ok((await record(OWN, inv.id, await queued(OWN, person))).status >= 400, 'entitlement ended: nothing recorded');
  await sql('UPDATE hon.organization_entitlements SET effective_until=NULL WHERE organization_id=$1', [ids.organization]);
  await sql('BEGIN');
  await rejectsSql(() => sql('UPDATE hon.invoice_deliveries SET channel=$1 WHERE message_id=$2', ['SMS', m1]), /INVOICE_DELIVERY_APPEND_ONLY/, 'delivery update');
  await rejectsSql(() => sql('DELETE FROM hon.invoice_deliveries WHERE message_id=$1', [m1]), /INVOICE_DELIVERY_APPEND_ONLY/, 'delivery delete');
  await rejectsSql(() => sql('INSERT INTO hon.invoice_deliveries(message_id,organization_id,school_id,invoice_id,channel,recorded_by_principal_id) VALUES($1,$2,$3,$4,$5,$6)',
    [m2, ids.organization, ids.schoolA, plain.invoice.invoiceId, 'EMAIL', OWN.principal]), /INVOICE_DELIVERY_APPEND_ONLY|duplicate/, 'channel must match the message');
  await sql('ROLLBACK');

  // 5. Runtime access: two new entry points; private helpers and tables; the 011 section passes.
  for (const fn of ['record_invoice_delivery(text,jsonb,uuid,uuid)', 'read_school_invoice_deliveries(text,uuid)', 'create_simple_invoice(text,jsonb,text,uuid,uuid)', 'read_school_invoice_detail(text,uuid)']) {
    ok((await sql("SELECT has_function_privilege($1,$2,'EXECUTE') x", [CRM_CLOSE_RUNTIME_ROLE, `hon.${fn}`])).rows[0].x, `runtime may call ${fn}`);
  }
  for (const fn of ['guard_invoice_delivery()', 'invoice_delivery_json(hon.invoice_deliveries)']) {
    const row = (await sql(`SELECT has_function_privilege($1,$2,'EXECUTE') runtime, EXISTS(SELECT 1 FROM aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a WHERE a.grantee=0) public
      FROM pg_proc p WHERE p.oid=$2::regprocedure`, [CRM_CLOSE_RUNTIME_ROLE, `hon.${fn}`])).rows[0];
    ok(!row.runtime && !row.public, `helper ${fn} is private`);
  }
  for (const t of ['invoice_taxes', 'invoice_deliveries']) {
    const row = (await sql(`SELECT c.relrowsecurity AND c.relforcerowsecurity forced, has_table_privilege($1,c.oid,'SELECT') OR has_table_privilege($1,c.oid,'INSERT')
      OR has_table_privilege($1,c.oid,'UPDATE') OR has_table_privilege($1,c.oid,'DELETE') OR has_any_column_privilege($1,c.oid,'SELECT') runtime FROM pg_class c WHERE c.oid=$2::regclass`,
      [CRM_CLOSE_RUNTIME_ROLE, `hon.${t}`])).rows[0];
    ok(row.forced && !row.runtime, `${t}: forced RLS, no runtime privilege`);
    await assert.rejects(runtime.query(`SELECT * FROM hon.${t} LIMIT 1`), /permission denied/); checks += 1;
  }
  { const verify = await readFile(resolve(repo, 'infra/postgres/011_verify_supabase_hon_runtime.sql'), 'utf8');
    for (const [start, end] of [['-- Invoice tax and delivery history exact verification (0789)', '-- End invoice tax and delivery history exact verification.'],
      ['-- Simple invoices exact verification (SI1 0558)', '-- End simple invoices exact verification.']]) {
      const section = verify.split(start)[1]?.split(end)[0];
      ok(section, start);
      await sql(section.replaceAll('hon_runtime', CRM_CLOSE_RUNTIME_ROLE)); checks += 1;
    } }

  console.log(`PASS: invoice tax and delivery history (0789): ${checks} checks.`);
} finally {
  if (app) await app.close();
  await cleanup().catch((error) => console.error('cleanup failed', error));
  await runtime.end();
  await admin.end();
}
