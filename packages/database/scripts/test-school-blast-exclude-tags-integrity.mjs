/**
 * School blast "leave out by tag" proof (0762) over signed HTTP (HON session cookie ->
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

const admin = new pg.Client(targets.owner);
await admin.connect();
await verifyCrmCloseProofConnection(admin, CRM_CLOSE_OWNER_ROLE);
const runtime = new pg.Client(targets.runtime);
await runtime.connect();
await verifyCrmCloseProofConnection(runtime, CRM_CLOSE_RUNTIME_ROLE);

const session = { mode: 'OIDC', audience: 'hon-school-blast-exclude-tags', secret: randomBytes(32).toString('hex') };
process.env.HON_AUTH_MODE = session.mode; process.env.HON_SESSION_AUDIENCE = session.audience; process.env.HON_SESSION_JWT_SECRET = session.secret;

const ids = Object.fromEntries(['organization', 'otherOrganization', 'schoolA', 'schoolB', 'otherSchool'].map((key) => [key, randomUUID()]));
const sql = (text, values = []) => admin.query(text, values);
let checks = 0;
const ok = (condition, message) => { checks += 1; assert.ok(condition, message); };

let app, origin;
const database = new RuntimeDatabaseService();
async function startApp() {
  const module = await Test.createTestingModule({
    controllers: [SchoolBlastController],
    providers: [HonIdentityGuard, HonIdentityService, SchoolBlastService, { provide: RuntimeDatabaseService, useValue: database }],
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
  const target = new URL(`${origin}/v1/organizations/${organization}/schools/${school}/marketing/blasts${path}${query}`);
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
const read = (actor, id, options = {}) => call(actor, 'GET', { path: `/${id}`, ...options });
const audience = (actor, id, options = {}) => call(actor, 'GET', { path: `/${id}/audience`, ...options });
const save = (actor, body, options = {}) => call(actor, 'POST', { command: 'marketing_blast.save', body, ...options });
const send = (actor, body, options = {}) => call(actor, 'POST', { path: '/send', command: 'marketing_blast.send', body, ...options });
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

// Disposable-fixture cleanup only (as in the 0478 proof).
async function cleanup(orgs = [ids.organization, ids.otherOrganization], subjects = `%bl7-${ids.organization}-%`) {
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
  const user = randomUUID(), principal = randomUUID(), subject = `bl7-${ids.organization}-${label}`;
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
const draft = (audienceValue, patch = {}) => ({ blastId: null, expectedVersion: 0, name: 'Belt test reminder', channel: 'EMAIL', subject: 'Hi {{first_name}}',
  body: 'Hello {{first_name}}, see you at {{school_name}}.', audience: audienceValue, ...patch });
const resolveIds = async (aud, school = ids.schoolA, org = ids.organization) =>
  (await sql('SELECT person_id::text p FROM hon.school_blast_resolve($1,$2,$3,$4::jsonb) ORDER BY 1', [org, school, 'EMAIL', JSON.stringify(aud)])).rows.map((r) => r.p);
const auditOk = async (aud) => (await sql('SELECT hon.school_blast_audience_ok($1::jsonb) ok', [JSON.stringify(aud)])).rows[0].ok;


let OWN, SENDER, READER, P = {};
const tag = (personId, value, school = ids.schoolA) => sql("INSERT INTO hon.contact_tags(organization_id,school_id,person_id,tag,tag_key,added_by_principal_id,added_source) VALUES($1,$2,$3,$4,lower($4),$5,'HUMAN_UI')",
  [ids.organization, school, personId, value, OWN.principal]);
async function seed() {
  await sql("INSERT INTO hon.organizations(id,legal_name,display_name) VALUES($1,'BL7 Org','BL7 Org'),($2,'BL7 Other Org','BL7 Other Org')", [ids.organization, ids.otherOrganization]);
  await sql("INSERT INTO hon.organization_entitlements(organization_id,tier,status,effective_from) VALUES($1,'CORE','ACTIVE',clock_timestamp()-interval '1 day'),($2,'CORE','ACTIVE',clock_timestamp()-interval '1 day')", [ids.organization, ids.otherOrganization]);
  for (const [school, org, slug, name] of [[ids.schoolA, ids.organization, 'a', 'Tiger Dojo'], [ids.schoolB, ids.organization, 'b', 'Crane Dojo'], [ids.otherSchool, ids.otherOrganization, 'o', 'Other Dojo']]) {
    await sql("INSERT INTO hon.schools(id,organization_id,name,slug,timezone) VALUES($1,$2,$3,$4,'America/Los_Angeles')", [school, org, name, `bl7-${slug}-${school.slice(0, 8)}`]);
  }
  OWN = await staff('owner', [await role(ids.organization, allPermissions, 'OWNER')]);
  SENDER = await staff('sender', [await role(ids.organization, ['marketing.blast.send', 'marketing.blast.read'])]);
  READER = await staff('reader', [await role(ids.organization, ['marketing.blast.read'])]);
  const both = (n) => ({ email: `${n}@example.test`, phone: `+1415555${String(1000 + Object.keys(P).length).slice(-4)}`, consent: ['EMAIL', 'SMS'] });
  P.avery = await person('Avery', 'Able', both('avery')); P.blake = await person('Blake', 'Brown', both('blake'));
  P.casey = await person('Casey', 'Cole', both('casey')); P.drew = await person('Drew', 'Dunn', both('drew'));
  // A child with no address of their own, reached through two guardians; one guardian is left out by tag.
  P.kid = await person('Kit', 'Park'); P.mom = await person('Mina', 'Park', both('mina')); P.dad = await person('Dae', 'Park', both('dae'));
  const family = randomUUID();
  await sql("INSERT INTO hon.families(id,organization_id,school_id,display_name) VALUES($1,$2,$3,'Park family')", [family, ids.organization, ids.schoolA]);
  for (const [pid, roleName] of [[P.kid, 'STUDENT'], [P.mom, 'GUARDIAN'], [P.dad, 'GUARDIAN']]) {
    await sql('INSERT INTO hon.family_members(organization_id,school_id,family_id,person_id,member_role) VALUES($1,$2,$3,$4,$5)', [ids.organization, ids.schoolA, family, pid, roleName]);
  }
  P.otherB = await person('Bea', 'B', { ...both('bea'), school: ids.schoolB });
  await tag(P.avery, 'VIP'); await tag(P.blake, 'VIP'); await tag(P.blake, 'Do-Not-Text'); await tag(P.casey, 'Adults');
  await tag(P.kid, 'VIP'); await tag(P.dad, 'do-not-text'); await tag(P.otherB, 'Do-Not-Text', ids.schoolB);
}

try {
  await cleanup();
  await seed();
  await startApp();
  const sorted = (...list) => [...list].sort();
  const same = async (aud, expected, label, channel = 'EMAIL') => {
    const got = (await sql('SELECT person_id::text p FROM hon.school_blast_resolve($1,$2,$3,$4::jsonb) ORDER BY 1', [ids.organization, ids.schoolA, channel, JSON.stringify(aud)])).rows.map((r) => r.p);
    ok(JSON.stringify(got) === JSON.stringify(sorted(...expected)), `${label}: ${JSON.stringify(got)}`);
  };
  const all = (more = {}) => ({ groups: ['ALL_CONTACTS'], tags: [], ...more });

  // X0: the shape. Old audiences stay valid; excludeTags is closed and bounded and never overlaps tags.
  for (const [aud, label] of [[all(), '0621 audience'], [all({ excludeTags: ['do-not-text'] }), 'one left-out tag'],
    [all({ tags: ['VIP'], excludeTags: ['Adults', 'do-not-text'] }), 'include and leave out different tags'],
    [all({ excludeTags: Array.from({ length: 10 }, (_, i) => `t${i}`) }), 'ten left-out tags'],
    [{ groups: [], tags: [], excludeTags: ['x'], people: [P.casey] }, 'people only with a left-out tag'],
    [all({ excludeTags: ['x'], filters: { ageMax: 99 } }), 'with filters']]) {
    ok(await auditOk(aud), `accepted: ${label}`);
  }
  for (const [aud, label] of [[all({ excludeTags: [] }), 'empty list'], [all({ excludeTags: 'x' }), 'not a list'], [all({ excludeTags: [1] }), 'not text'],
    [all({ excludeTags: ['bad!'] }), 'bad spelling'], [all({ excludeTags: ['a', 'A'] }), 'repeat ignoring case'],
    [all({ excludeTags: Array.from({ length: 11 }, (_, i) => `t${i}`) }), 'eleven'], [all({ tags: ['VIP'], excludeTags: ['vip'] }), 'also included'],
    [all({ excludeTag: ['x'] }), 'misspelt key']]) {
    ok(!(await auditOk(aud)), `refused: ${label}`);
  }

  // X1: left out everywhere: groups, include tags, picked people and guardians reached through a child.
  await same(all(), [P.avery, P.blake, P.casey, P.drew, P.mom, P.dad], 'everyone (the child through both guardians)');
  await same(all({ excludeTags: ['DO-NOT-TEXT'] }), [P.avery, P.casey, P.drew, P.mom], 'leave out ignores case and drops a tagged guardian');
  await same(all({ tags: ['VIP'] }), [P.avery, P.blake, P.mom, P.dad], 'include by tag as before');
  await same(all({ tags: ['VIP'], excludeTags: ['do-not-text'] }), [P.avery, P.mom], 'include and leave out together');
  await same(all({ excludeTags: ['VIP'] }), [P.casey, P.drew, P.mom, P.dad], 'a left-out child is not reached through guardians either');
  await same({ groups: [], tags: [], excludeTags: ['do-not-text'], people: [P.blake, P.casey] }, [P.casey], 'a hand-picked contact with a left-out tag is not reached');
  await same(all({ excludeTags: ['nobody-has-this'] }), [P.avery, P.blake, P.casey, P.drew, P.mom, P.dad], 'an unused tag leaves nobody out');
  await same(all({ excludeTags: ['do-not-text'] }), [P.avery, P.casey, P.drew, P.mom], 'the same on texts', 'SMS');
  // Another school's tag never matters here.
  const bOnly = (await sql('SELECT person_id::text p FROM hon.school_blast_resolve($1,$2,$3,$4::jsonb)', [ids.organization, ids.schoolB, 'EMAIL', JSON.stringify(all({ excludeTags: ['VIP'] }))])).rows.map((r) => r.p);
  ok(JSON.stringify(bOnly) === JSON.stringify([P.otherB]), `school B tags are its own ${JSON.stringify(bOnly)}`);

  // Over HTTP: save, read back, preview and send agree with the database.
  const saved = (await success(() => save(SENDER, draft(all({ tags: ['VIP'], excludeTags: ['do-not-text'] }))), 'save with left-out tags')).data;
  ok(JSON.stringify(saved.audience.excludeTags) === JSON.stringify(['do-not-text']), `saved ${JSON.stringify(saved.audience)}`);
  ok(JSON.stringify((await success(() => read(READER, saved.blastId), 'read back')).data.audience.excludeTags) === JSON.stringify(['do-not-text']), 'read back keeps the left-out tags');
  const preview = (await success(() => audience(READER, saved.blastId), 'audience preview')).data;
  ok(preview.matched === 2 && preview.outcomes.QUEUED === 2, `preview counts ${JSON.stringify(preview)}`);
  for (const [bad, label] of [[all({ excludeTags: [] }), 'empty list'], [all({ tags: ['VIP'], excludeTags: ['vip'] }), 'also included'], [all({ excludeTags: ['bad!'] }), 'bad spelling']]) {
    await refused(() => save(SENDER, draft(bad)), 400, undefined, `HTTP refused: ${label}`);
  }
  const sent = (await success(() => send(SENDER, { blastId: saved.blastId, expectedVersion: saved.version, sendAt: null }), 'send')).data;
  ok(sent.status === 'QUEUED' && sent.recipientCount === 2, `sent ${JSON.stringify(sent)}`);
  const queued = (await sql("SELECT r.person_id::text p FROM hon.school_blast_recipients r WHERE r.blast_id=$1 AND r.outcome='QUEUED' ORDER BY 1", [saved.blastId])).rows.map((r) => r.p);
  ok(JSON.stringify(queued) === JSON.stringify(sorted(P.avery, P.mom)), `queued ${JSON.stringify(queued)}`);
  const leftOutMessages = (await sql('SELECT count(*)::int n FROM hon.communication_messages WHERE organization_id=$1 AND recipient_person_id = ANY($2::uuid[])', [ids.organization, [P.blake, P.dad]])).rows[0].n;
  ok(leftOutMessages === 0, 'nobody left out got a message');

  // X3: both helpers stay private; the 0621 exact verification still passes.
  for (const f of ['hon.school_blast_audience_ok(jsonb)', 'hon.school_blast_resolve(uuid,uuid,text,jsonb)']) {
    ok(!(await sql('SELECT has_function_privilege($1,$2::regprocedure,\'EXECUTE\') x', [CRM_CLOSE_RUNTIME_ROLE, f])).rows[0].x, `${f} is not runtime-callable`);
  }
  { const verify = await readFile(resolve(repo, 'infra/postgres/011_verify_supabase_hon_runtime.sql'), 'utf8');
    const section = verify.split('-- School blasts exact verification (0621)')[1]?.split('-- End school blasts exact verification.')[0];
    ok(section, '0621 verification section');
    await sql(section.replaceAll('hon_runtime', CRM_CLOSE_RUNTIME_ROLE)); checks += 1; }

  console.log(`PASS: school blast leave out by tag (0762): ${checks} checks.`);
} finally {
  if (app) await app.close();
  await cleanup().catch((error) => console.error('cleanup failed', error));
  await runtime.end();
  await admin.end();
}
