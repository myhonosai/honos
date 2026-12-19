/**
 * School email opens proof (0792) over signed HTTP (HON session cookie ->
 * HonIdentityGuard + human UI guards + global ValidationPipe + HonExceptionFilter -> SchoolBlastController -> protected
 * definer functions on the restricted runtime role with forced RLS), on the guarded disposable CRM-close fixture only.
 * Synthetic contacts only. Messages are only QUEUED for the 0243 worker; no provider is called and nothing is paid.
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
import { membershipFixtureStatement } from './membership-activation-test-support.mjs';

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
const { CommunicationMessageController } = await load('communication/communication-message.controller.js');
const { CommunicationMessageService } = await load('communication/communication-message.service.js');
const { SendGridEmailProvider } = await load('communication/delivery/sendgrid-email-provider.js');

const admin = new pg.Client(targets.owner);
await admin.connect();
await verifyCrmCloseProofConnection(admin, CRM_CLOSE_OWNER_ROLE);
const runtime = new pg.Client(targets.runtime);
await runtime.connect();
await verifyCrmCloseProofConnection(runtime, CRM_CLOSE_RUNTIME_ROLE);

const session = { mode: 'OIDC', audience: 'hon-school-email-opens', secret: randomBytes(32).toString('hex') };
process.env.HON_AUTH_MODE = session.mode; process.env.HON_SESSION_AUDIENCE = session.audience; process.env.HON_SESSION_JWT_SECRET = session.secret;

const ids = Object.fromEntries(['organization', 'otherOrganization', 'schoolA', 'schoolB', 'otherSchool'].map((key) => [key, randomUUID()]));
const sql = (text, values = []) => admin.query(text, values);
let checks = 0;
const ok = (condition, message) => { checks += 1; assert.ok(condition, message); };

let app, origin;
const database = new RuntimeDatabaseService();
async function startApp() {
  const module = await Test.createTestingModule({
    controllers: [SchoolBlastController, CommunicationMessageController],
    providers: [HonIdentityGuard, HonIdentityService, SchoolBlastService, CommunicationMessageService, { provide: RuntimeDatabaseService, useValue: database }],
  }).compile();
  app = module.createNestApplication({ logger: false });
  app.setGlobalPrefix('v1');
  app.useGlobalPipes(new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true }));
  app.useGlobalFilters(new HonExceptionFilter(app.get(HttpAdapterHost).httpAdapter));
  await app.listen(0, '127.0.0.1');
  origin = `http://127.0.0.1:${app.getHttpServer().address().port}`;
  process.env.HON_PUBLIC_ORIGIN = origin;
}
function call(actor, method, { body, key = randomUUID(), command, headers = {}, school = actor.school, organization = actor.org, query = '', path = '', area = 'marketing/blasts' } = {}) {
  const target = new URL(`${origin}/v1/organizations/${organization}/schools/${school}/${area}${path}${query}`);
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

// Disposable-fixture cleanup only (as in the 0478 proof).
async function cleanup(orgs = [ids.organization, ids.otherOrganization], subjects = `%bl92-${ids.organization}-%`) {
  const tables = (await sql(`SELECT c.relname FROM pg_class c JOIN pg_attribute a ON a.attrelid=c.oid AND a.attname='organization_id' AND NOT a.attisdropped
    WHERE c.relnamespace='hon'::regnamespace AND c.relkind='r' ORDER BY 1`)).rows.map((row) => row.relname);
  await sql('BEGIN');
  await sql('SET CONSTRAINTS ALL IMMEDIATE'); // crm_leads carries deferred checks; fire them now so its triggers can be switched off
  try {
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
  const user = randomUUID(), principal = randomUUID(), subject = `bl92-${ids.organization}-${label}`;
  await sql("INSERT INTO hon.users(id,external_subject,email,display_name) VALUES($1,$2,$3,'Blast Staff')", [user, subject, `${user}@example.test`]);
  await sql("INSERT INTO hon.principals(id,principal_type,user_id,display_name) VALUES($1,'HUMAN_USER',$2,$3)", [principal, user, `Coach ${label}`]);
  const grants = [];
  for (const roleId of roles) {
    const grant = randomUUID();
    await sql("INSERT INTO hon.principal_role_grants(id,organization_id,school_id,principal_id,role_id,granted_by_principal_id,effective_from) VALUES($1,$2,$3,$4,$5,$4,clock_timestamp()-interval '1 day')", [grant, org, school, principal, roleId]);
    grants.push(grant);
  }
  return { subject, principal, grants, org, school, label };
}
async function person(given, family, { email = null, phone = null, consent = [], school = ids.schoolA, org = ids.organization, first = null } = {}) {
  const id = first ? first + randomUUID().slice(1) : randomUUID();
  await sql('INSERT INTO hon.people(id,organization_id,school_id,given_name,family_name,email,phone_e164) VALUES($1,$2,$3,$4,$5,$6,$7)', [id, org, school, given, family, email, phone]);
  for (const channel of consent) {
    await sql("INSERT INTO hon.communication_consents(organization_id,school_id,person_id,channel,status,source,captured_at,updated_by_principal_id) VALUES($1,$2,$3,$4,'OPTED_IN','STAFF',clock_timestamp(),$5)", [org, school, id, channel, OWN.principal]);
  }
  return id;
}
async function raw(table, text, values) {
  await sql(`ALTER TABLE hon.${table} DISABLE TRIGGER USER`);
  try { return await sql(text, values); } finally { await sql(`ALTER TABLE hon.${table} ENABLE TRIGGER USER`); }
}
const draft = (audienceValue, patch = {}) => ({ blastId: null, expectedVersion: 0, name: 'Open house', channel: 'EMAIL', subject: 'Hi {{first_name}}',
  body: 'Hello {{first_name}}, see you at {{school_name}}.', audience: audienceValue, ...patch });
const recipients = (actor, id, options = {}) => call(actor, 'GET', { path: `/${id}/recipients`, ...options });
const opens = (actor, id, options = {}) => call(actor, 'GET', { path: `/${id}/opens`, ...options });
const messageOpens = (actor, idsList, options = {}) => call(actor, 'GET', { area: 'communications/messages', path: '/opens', query: `?messageIds=${idsList.join(',')}`, ...options });
const record = async (delivery, event, providerMessage, at = new Date()) =>
  (await sql('SELECT outcome FROM hon.record_school_email_open($1,$2,$3,$4,$5)', ['SENDGRID', event, providerMessage, delivery, at.toISOString()])).rows[0].outcome;

let OWN, SENDER, READER, NOBODY, OWN_B, MREAD, NOREAD, P = {};
async function seed() {
  await sql("INSERT INTO hon.organizations(id,legal_name,display_name) VALUES($1,'BL92 Org','BL92 Org'),($2,'BL92 Other Org','BL92 Other Org')", [ids.organization, ids.otherOrganization]);
  await sql("INSERT INTO hon.organization_entitlements(organization_id,tier,status,effective_from) VALUES($1,'CORE','ACTIVE',clock_timestamp()-interval '1 day'),($2,'CORE','ACTIVE',clock_timestamp()-interval '1 day')", [ids.organization, ids.otherOrganization]);
  for (const [school, org, slug, name] of [[ids.schoolA, ids.organization, 'a', 'Tiger Dojo'], [ids.schoolB, ids.organization, 'b', 'Crane Dojo'], [ids.otherSchool, ids.otherOrganization, 'o', 'Other Dojo']]) {
    await sql("INSERT INTO hon.schools(id,organization_id,name,slug,timezone) VALUES($1,$2,$3,$4,'America/Los_Angeles')", [school, org, name, `bl92-${slug}-${school.slice(0, 8)}`]);
  }
  OWN = await staff('owner', [await role(ids.organization, allPermissions, 'OWNER')]);
  SENDER = await staff('sender', [await role(ids.organization, ['marketing.blast.send', 'marketing.blast.read'])]);
  READER = await staff('reader', [await role(ids.organization, ['marketing.blast.read'])]);
  NOBODY = await staff('nobody', [await role(ids.organization, ['communication.message.read'])]);
  MREAD = NOBODY;
  NOREAD = await staff('noread', [await role(ids.organization, ['marketing.blast.read'])]);
  OWN_B = await staff('owner-b', [await role(ids.organization, ['marketing.blast.send', 'marketing.blast.read'])], { school: ids.schoolB });
  P.avery = await person('Avery', 'Able', { email: 'avery@example.test', consent: ['EMAIL'] });
  P.blake = await person('Blake', 'Brown', { email: 'blake@example.test', consent: ['EMAIL'] });
  P.casey = await person('Casey', 'Cole', { email: 'casey@example.test' });
  P.drew = await person('Drew', 'Dunn', { consent: ['EMAIL'] });
}

try {
  await cleanup();
  await seed();
  await startApp();
  const everyone = { groups: [], tags: [], people: [P.avery, P.blake, P.casey, P.drew] };
  const saved = (await success(() => save(SENDER, draft(everyone)), 'save draft')).data;
  const none = (await success(() => opens(READER, saved.blastId), 'draft opens')).data;
  ok(none.opened === 0 && none.items.length === 0 && none.channel === 'EMAIL' && none.blastId === saved.blastId, `draft ${JSON.stringify(none)}`);
  await success(() => send(SENDER, { blastId: saved.blastId, expectedVersion: saved.version, sendAt: null }), 'send');
  const queued = (await sql("SELECT r.person_id::text p, r.message_id::text m FROM hon.school_blast_recipients r WHERE r.blast_id=$1 AND r.outcome='QUEUED' ORDER BY 1", [saved.blastId])).rows;
  ok(queued.length === 2, 'two queued emails');
  // Deliveries as the 0243 worker would leave them: Avery ACCEPTED by SendGrid, Blake still PENDING.
  const D = {};
  for (const row of queued) {
    const accepted = row.p === P.avery;
    D[row.p] = (await raw('communication_deliveries', `INSERT INTO hon.communication_deliveries(id,organization_id,school_id,message_id,channel,status,attempt_count,provider,provider_message_id,accepted_at)
      SELECT gen_random_uuid(),m.organization_id,m.school_id,m.id,'EMAIL',$2::hon.communication_delivery_status,$3,$4,$5,$6 FROM hon.communication_messages m WHERE m.id=$1 RETURNING id::text`,
      [row.m, accepted ? 'ACCEPTED' : 'PENDING', accepted ? 1 : 0, accepted ? 'SENDGRID' : null, accepted ? `sg-${row.p.slice(0, 8)}` : null, accepted ? new Date() : null])).rows[0].id;
  }

  // O2: only a matching accepted email delivery records; the first open wins; replays and bad values.
  const firstAt = new Date(Date.now() - 60_000);
  ok(await record(D[P.avery], 'ev-1', `sg-${P.avery.slice(0, 8)}`, firstAt) === 'RECORDED', 'first open recorded');
  ok(await record(D[P.avery], 'ev-2', `sg-${P.avery.slice(0, 8)}`) === 'REPLAYED', 'a second open replays (first open kept)');
  ok(await record(D[P.avery], 'ev-3', 'sg-other') === 'IGNORED', 'another provider message id is ignored');
  ok(await record(D[P.blake], 'ev-4', 'sg-x') === 'IGNORED', 'a delivery not accepted yet is ignored');
  ok(await record(randomUUID(), 'ev-5', 'sg-x') === 'IGNORED', 'an unknown delivery is ignored');
  await rejectsSql(() => record(D[P.avery], 'bad id!', 'sg-x'), /invalid/, 'a bad event id');
  await rejectsSql(() => record(D[P.avery], 'ev-6', `sg-${P.avery.slice(0, 8)}`, new Date(Date.now() + 3_600_000)), /invalid/, 'a time in the future');
  const stored = (await sql('SELECT count(*)::int n, min(first_at) at FROM hon.communication_email_opens WHERE organization_id=$1', [ids.organization])).rows[0];
  ok(stored.n === 1 && Math.abs(new Date(stored.at).getTime() - firstAt.getTime()) < 1000, `one open at the first time ${JSON.stringify(stored)}`);
  await rejectsSql(() => sql('UPDATE hon.communication_email_opens SET first_at=now() WHERE organization_id=$1', [ids.organization]), /insert-only/, 'opens cannot change');
  await rejectsSql(() => sql('DELETE FROM hon.communication_email_opens WHERE organization_id=$1', [ids.organization]), /insert-only/, 'opens cannot be deleted');

  // O4: the blast read, with authority and school checks.
  const read1 = (await success(() => opens(READER, saved.blastId), 'blast opens')).data;
  ok(read1.opened === 1 && read1.items.length === 1 && read1.items[0].personId === P.avery && Math.abs(Date.parse(read1.items[0].openedAt) - firstAt.getTime()) < 1000,
    `Avery opened ${JSON.stringify(read1)}`);
  ok(!JSON.stringify(read1).includes('@example.test') && !JSON.stringify(read1).includes('sg-'), 'no address or provider id');
  await refused(() => opens(NOBODY, saved.blastId), 403, undefined, 'no marketing.blast.read');
  await refused(() => opens(OWN_B, saved.blastId, { school: ids.schoolB }), 404, 'BLAST_NOT_FOUND', 'another school cannot read it');
  await refused(() => opens(READER, randomUUID()), 404, 'BLAST_NOT_FOUND', 'unknown blast');
  await refused(() => opens(READER, saved.blastId, { headers: { 'Idempotency-Key': randomUUID() } }), 409, 'IDEMPOTENCY_KEY_NOT_ACCEPTED', 'a read carries no key');

  // O3: one-person reads through the messages API (communication.message.read, tenant RLS).
  const mo = await messageOpens(MREAD, [queued.find((r) => r.p === P.avery).m, queued.find((r) => r.p === P.blake).m]);
  ok(mo.status === 200 && mo.body.data.length === 1 && mo.body.data[0].messageId === queued.find((r) => r.p === P.avery).m, `message opens ${JSON.stringify(mo.body)}`);
  const cross = await messageOpens({ ...MREAD, school: ids.schoolB }, [queued.find((r) => r.p === P.avery).m]);
  ok(cross.status === 403, `another route school refused ${cross.status}`);
  const noRead = await messageOpens(NOREAD, [queued.find((r) => r.p === P.avery).m]);
  ok(noRead.status === 403, `no communication.message.read refused ${noRead.status}`);
  const tooMany = await messageOpens(MREAD, Array.from({ length: 51 }, () => randomUUID()));
  ok(tooMany.status === 400, `more than 50 ids refused ${tooMany.status}`);
  ok((await messageOpens(MREAD, ['nope'])).status === 400, 'a bad id is refused');
  await runtime.query('BEGIN');
  try {
    await runtime.query(`SELECT set_config('app.hon_organization_id',$1,true), set_config('app.hon_school_id',$2,true)`, [ids.organization, ids.schoolB]);
    ok((await runtime.query('SELECT count(*)::int n FROM hon.communication_email_opens')).rows[0].n === 0, 'RLS hides another school\'s opens');
    await runtime.query(`SELECT set_config('app.hon_school_id',$1,true)`, [ids.schoolA]);
    ok((await runtime.query('SELECT count(*)::int n FROM hon.communication_email_opens')).rows[0].n === 1, 'the school sees its own opens');
    await assert.rejects(runtime.query('INSERT INTO hon.communication_email_opens(delivery_id,organization_id,school_id,message_id,provider_event_id,first_at) VALUES($1,$2,$3,$4,$5,now())',
      [D[P.blake], ids.organization, ids.schoolA, queued[0].m, 'ev-9']), /permission denied/); checks += 1;
  } finally { await runtime.query('ROLLBACK'); }
  await assert.rejects(runtime.query('SELECT * FROM hon.record_school_email_open($1,$2,$3,$4,now())', ['SENDGRID', 'ev-7', 'sg-x', D[P.blake]]), /permission denied/); checks += 1;
  await assert.rejects(runtime.query(`SELECT hon.read_school_blast_opens('x','${saved.blastId}')`), /SCHOOL_BLAST_FORBIDDEN|permission denied|42501/); checks += 1;

  // The SendGrid request: a school's own email asks for opens (never clicks) and carries an HTML part; account and HQ
  // one-off email stay untracked. The signed webhook's school opens come back with scope SCHOOL; school clicks are dropped.
  const provider = new SendGridEmailProvider(() => ({ HON_EMAIL_FROM: 'school@example.test' }));
  const base = { deliveryId: randomUUID(), recipientAddress: 'a@example.test', content: 'Hi <there>\nhttps://example.test/x', schoolName: 'Tiger Dojo', subject: null };
  const school = provider.requestBody(base);
  ok(school.tracking_settings.open_tracking.enable === true && school.tracking_settings.click_tracking.enable === false, 'school email: opens on, clicks off');
  ok(school.content.length === 2 && school.content[1].type === 'text/html' && school.content[1].value.includes('Hi &lt;there&gt;'), 'school email gets an escaped HTML part');
  const account = provider.requestBody({ ...base, purpose: 'ACCOUNT', html: '<p>x</p>' });
  ok(account.tracking_settings.open_tracking.enable === false, 'account email: untracked');

  // 011: the 0792 exact verification passes on this database.
  { const verify = await readFile(resolve(repo, 'infra/postgres/011_verify_supabase_hon_runtime.sql'), 'utf8');
    const section = verify.split('-- School email opens exact verification (0792)')[1]?.split('-- End school email opens exact verification.')[0];
    ok(section, '0792 section');
    await sql(section.replaceAll('hon_runtime', CRM_CLOSE_RUNTIME_ROLE)); checks += 1; }

  console.log(`PASS: school email opens (0792): ${checks} checks.`);
} finally {
  if (app) await app.close();
  await cleanup().catch((error) => console.error('cleanup failed', error));
  await runtime.end();
  await admin.end();
}
