/**
 * Contact merge tags proof (MT2, 0732) over signed HTTP (HON session cookie -> HonIdentityGuard + human UI guards ->
 * SchoolBlastController / SchoolMergeValuesController -> protected definer functions on the restricted runtime role with forced
 * RLS), on the guarded disposable CRM-close fixture only. Synthetic contacts only. Messages are only QUEUED for the 0243
 * worker; no provider is called and nothing is paid.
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
import { evaluationFollowUp } from './automation-definition-corpus.mjs';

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
const { SchoolMergeValuesController, SchoolMergeValuesService } = await load('people/school-merge-values.controller.js');

const admin = new pg.Client(targets.owner);
await admin.connect();
await verifyCrmCloseProofConnection(admin, CRM_CLOSE_OWNER_ROLE);
const runtime = new pg.Client(targets.runtime);
await runtime.connect();
await verifyCrmCloseProofConnection(runtime, CRM_CLOSE_RUNTIME_ROLE);

const session = { mode: 'OIDC', audience: 'hon-school-merge-tags', secret: randomBytes(32).toString('hex') };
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
    providers: [HonIdentityGuard, HonIdentityService, SchoolBlastService, SchoolMergeValuesService, { provide: RuntimeDatabaseService, useValue: database }],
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

// Disposable-fixture cleanup only (as in the 0478 proof).
async function cleanup(orgs = [ids.organization, ids.otherOrganization], subjects = `%mt2-${ids.organization}-%`) {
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
  const user = randomUUID(), principal = randomUUID(), subject = `mt2-${ids.organization}-${label}`;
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

const mergeValues = (actor, personId, options = {}) => call(actor, 'GET', { path: `/contacts/${personId}/merge-values`, ...options });

let OWN, SENDER, READER, NOBODY, OWN_B, P = {}, F = {};
async function seed() {
  await sql("INSERT INTO hon.organizations(id,legal_name,display_name) VALUES($1,'MT2 Org','MT2 Org'),($2,'MT2 Other Org','MT2 Other Org')", [ids.organization, ids.otherOrganization]);
  await sql("INSERT INTO hon.organization_entitlements(organization_id,tier,status,effective_from) VALUES($1,'CORE','ACTIVE',clock_timestamp()-interval '1 day'),($2,'CORE','ACTIVE',clock_timestamp()-interval '1 day')", [ids.organization, ids.otherOrganization]);
  for (const [school, org, slug, name] of [[ids.schoolA, ids.organization, 'a', 'Tiger Dojo'], [ids.schoolB, ids.organization, 'b', 'Crane Dojo'], [ids.otherSchool, ids.otherOrganization, 'o', 'Other Dojo']]) {
    await sql("INSERT INTO hon.schools(id,organization_id,name,slug,timezone) VALUES($1,$2,$3,$4,'America/Los_Angeles')", [school, org, name, `mt2-${slug}-${school.slice(0, 8)}`]);
  }
  OWN = await staff('owner', [await role(ids.organization, allPermissions, 'OWNER')]);
  SENDER = await staff('sender', [await role(ids.organization, ['marketing.blast.send', 'marketing.blast.read'])]);
  READER = await staff('reader', [await role(ids.organization, ['people.read'])]);
  NOBODY = await staff('nobody', [await role(ids.organization, ['marketing.blast.read'])]);
  OWN_B = await staff('owner-b', [await role(ids.organization, ['people.read'])], { school: ids.schoolB });
  const org = ids.organization, school = ids.schoolA;
  const mail = (n) => ({ email: `${n}@example.test`, consent: ['EMAIL'] });
  P.gina = await person('Gina', 'Park', mail('gina'));
  P.mia = await person('Mia', 'Park');
  P.leo = await person('Leo', 'Park');
  P.sam = await person('Sam', 'Park');
  P.avery = await person('Avery', 'Able', mail('avery'));
  P.ned = await person('Ned', 'None', mail('ned'));
  P.archived = await person('Arlo', 'Gone', mail('arlo'));
  P.otherB = await person('Bea', 'B', { ...mail('bea'), school: ids.schoolB });
  P.otherOrg = await person('Zed', 'Q', { ...mail('zed'), school: ids.otherSchool, org: ids.otherOrganization });

  // Gina's family: Mia, then Leo, then Sam (archived later, so never named).
  const family = randomUUID();
  await sql("INSERT INTO hon.families(id,organization_id,school_id,display_name) VALUES($1,$2,$3,'Park family')", [family, org, school]);
  let order = 0;
  for (const [pid, roleName] of [[P.gina, 'GUARDIAN'], [P.mia, 'STUDENT'], [P.leo, 'DEPENDENT'], [P.sam, 'STUDENT']]) {
    await sql("INSERT INTO hon.family_members(organization_id,school_id,family_id,person_id,member_role,created_at) VALUES($1,$2,$3,$4,$5,clock_timestamp()-make_interval(mins=>$6::int))", [org, school, family, pid, roleName, 100 - order++]);
  }
  await sql("INSERT INTO hon.school_contact_archives(organization_id,school_id,person_id,kind,archived_by_principal_id) VALUES($1,$2,$3,'ARCHIVED',$4),($1,$2,$5,'ARCHIVED',$4)", [org, school, P.sam, OWN.principal, P.archived]);

  // Mia: Kids monthly plan in Little Tigers, Yellow belt, booked in a class tomorrow. Avery: White belt, no plan.
  const account = randomUUID();
  await sql('INSERT INTO hon.billing_accounts(id,organization_id,school_id,responsible_person_id) VALUES($1,$2,$3,$4)', [account, org, school, P.gina]);
  const membership = randomUUID();
  await raw('memberships', `INSERT INTO hon.memberships(id,organization_id,school_id,billing_account_id,participant_person_id,plan_code,state,term_started_at,term_ends_at)
    VALUES($1,$2,$3,$4,$5,'KIDS-MONTHLY','ACTIVE',clock_timestamp()-interval '60 days',NULL)`, [membership, org, school, account, P.mia]);
  F.program = randomUUID(); F.plan = randomUUID();
  await sql("INSERT INTO hon.programs(id,organization_id,school_id,name) VALUES($1,$2,$3,'Little Tigers')", [F.program, org, school]);
  await raw('membership_plans', "INSERT INTO hon.membership_plans(id,organization_id,school_id,plan_code,current_version,created_by_principal_id) VALUES($1,$2,$3,'KIDS-MONTHLY',1,$4)", [F.plan, org, school, OWN.principal]);
  await raw('membership_plan_versions', `INSERT INTO hon.membership_plan_versions(plan_id,version,organization_id,school_id,display_name,program_id,availability,currency,price_minor,billing_frequency,term_kind,actor_principal_id)
    VALUES($1,1,$2,$3,'Kids monthly',$4,'AVAILABLE','USD',12900,'MONTHLY','OPEN_ENDED',$5)`, [F.plan, org, school, F.program, OWN.principal]);
  await raw('membership_plan_selections', 'INSERT INTO hon.membership_plan_selections(membership_id,organization_id,school_id,plan_id,plan_version,actor_principal_id) VALUES($1,$2,$3,$4,1,$5)',
    [membership, org, school, F.plan, OWN.principal]);
  const curriculum = randomUUID();
  await sql("INSERT INTO hon.curricula(id,organization_id,school_id,name,model_code) VALUES($1,$2,$3,'Karate','LINEAR')", [curriculum, org, school]);
  const rank = async (name, n) => { const id = randomUUID(); await raw('curriculum_ranks', 'INSERT INTO hon.curriculum_ranks(id,organization_id,school_id,curriculum_id,name,display_color,progression_order) VALUES($1,$2,$3,$4,$5,$6,$7)', [id, org, school, curriculum, name, '#ffffff', n]); return id; };
  F.white = await rank('White', 1); F.yellow = await rank('Yellow', 2);
  const profile = async (pid) => { const id = randomUUID(); await sql('INSERT INTO hon.student_profiles(id,organization_id,school_id,person_id) VALUES($1,$2,$3,$4)', [id, org, school, pid]); return id; };
  const enroll = (profileId, rankId) => raw('student_curriculum_enrollments',
    "INSERT INTO hon.student_curriculum_enrollments(organization_id,school_id,student_profile_id,curriculum_id,current_rank_id,status) VALUES($1,$2,$3,$4,$5,'ACTIVE')", [org, school, profileId, curriculum, rankId]);
  F.miaProfile = await profile(P.mia); await enroll(F.miaProfile, F.yellow);
  await enroll(await profile(P.avery), F.white);
  // A class later today (not booked: the program fallback would pick it) and the booked one tomorrow; a started class is never named.
  const session = async (name, startsIn) => { const id = randomUUID(); await raw('class_sessions', `INSERT INTO hon.class_sessions(id,organization_id,school_id,program_id,name,starts_at,ends_at,capacity,booking_policy)
    VALUES($1,$2,$3,$4,$5,date_trunc('minute',clock_timestamp())+$6::interval,date_trunc('minute',clock_timestamp())+$6::interval+interval '1 hour',20,'OPTIONAL_BOOKING')`, [id, org, school, F.program, name, startsIn]); return id; };
  await session('Already started', '-10 minutes');
  F.later = await session('Little Tigers open mat', '3 hours');
  F.booked = await session('Little Tigers', '27 hours');
  await raw('class_bookings', "INSERT INTO hon.class_bookings(organization_id,school_id,class_session_id,student_profile_id,booking_kind,status,source) VALUES($1,$2,$3,$4,'REGULAR','BOOKED','STAFF')", [org, school, F.booked, F.miaProfile]);
}
const when = async (sessionId) => (await sql(`SELECT left(btrim(name),40)||', '||to_char(starts_at AT TIME ZONE 'America/Los_Angeles','Dy Mon FMDD "at" FMHH12:MI AM') w FROM hon.class_sessions WHERE id=$1`, [sessionId])).rows[0].w;

try {
  await cleanup();
  await seed();
  await startApp();

  // M5: the one-person read.
  const gina = (await success(() => mergeValues(READER, P.gina), 'Gina values')).data;
  ok(gina.personId === P.gina, 'answers for the asked contact');
  ok(JSON.stringify(gina.values) === JSON.stringify({ child_name: 'Mia and Leo', belt: 'Yellow', next_class: await when(F.booked), plan_name: 'Kids monthly' }),
    `guardian: children (archived child left out), first child's belt and plan, the booked class ${JSON.stringify(gina.values)}`);
  const mia = (await success(() => mergeValues(OWN, P.mia), 'Mia values')).data;
  ok(mia.values.child_name === 'Mia' && mia.values.belt === 'Yellow' && mia.values.plan_name === 'Kids monthly' && mia.values.next_class === await when(F.booked), `the student herself ${JSON.stringify(mia.values)}`);
  const avery = (await success(() => mergeValues(READER, P.avery), 'Avery values')).data;
  ok(JSON.stringify(avery.values) === JSON.stringify({ child_name: 'Avery', belt: 'White', next_class: '', plan_name: '' }), `adult with a belt only ${JSON.stringify(avery.values)}`);
  const ned = (await success(() => mergeValues(READER, P.ned), 'Ned values')).data;
  ok(JSON.stringify(ned.values) === JSON.stringify({ child_name: 'Ned', belt: '', next_class: '', plan_name: '' }), 'nothing on file reads empty');
  // Without a booking, the next class of the plan's program.
  await raw('class_bookings', "UPDATE hon.class_bookings SET status='CANCELLED',cancelled_at=clock_timestamp() WHERE class_session_id=$1", [F.booked]);
  ok((await success(() => mergeValues(READER, P.gina), 'Gina after cancel')).data.values.next_class === await when(F.later), 'falls back to the next class of the current plan program');
  await raw('class_bookings', "UPDATE hon.class_bookings SET status='BOOKED',cancelled_at=NULL WHERE class_session_id=$1", [F.booked]);

  await refused(() => mergeValues(READER, P.archived), 404, 'SCHOOL_CONTACT_NOT_FOUND', 'archived contact');
  await refused(() => mergeValues(READER, P.otherB), 404, 'SCHOOL_CONTACT_NOT_FOUND', 'another school of the organization');
  await refused(() => mergeValues(READER, P.otherOrg), 404, 'SCHOOL_CONTACT_NOT_FOUND', 'another organization');
  await refused(() => mergeValues(READER, randomUUID()), 404, 'SCHOOL_CONTACT_NOT_FOUND', 'unknown id');
  await refused(() => mergeValues(NOBODY, P.gina), 403, null, 'no people.read');
  await refused(() => mergeValues(OWN_B, P.gina), 404, 'SCHOOL_CONTACT_NOT_FOUND', 'school B staff cannot read a school A contact');
  await refused(() => mergeValues(OWN_B, P.gina, { school: ids.schoolA }), 403, null, 'school B staff at school A');
  await refused(() => mergeValues(READER, P.gina, { query: '?x=1' }), 400, 'VALIDATION_FAILED', 'no query');
  await refused(() => mergeValues(READER, P.gina, { headers: { 'Idempotency-Key': randomUUID() } }), 409, 'IDEMPOTENCY_KEY_NOT_ACCEPTED', 'a read takes no key');
  await refused(() => mergeValues(READER, P.gina, { headers: { 'Sec-Fetch-Site': 'cross-site' } }), 403, null, 'cross-site read');
  for (const g of READER.grants) await sql('UPDATE hon.principal_role_grants SET revoked_at=clock_timestamp(), revoked_by_principal_id=principal_id WHERE id=$1', [g]);
  await refused(() => mergeValues(READER, P.gina), 403, null, 'revoked grant');

  // M3 + M4: a blast with the new tags saves, and each recipient gets their own values.
  const body = 'Hi {{first_name}}, {{ child_name }} is {{belt}} on {{plan_name}}. Next: {{next_class}}.';
  ok(!(await sql('SELECT hon.school_blast_text_ok(to_jsonb($1::text),1,3500) x', [body])).rows[0].x, 'blasts stay case- and space-exact: {{ child_name }} is refused');
  const exactBody = body.replace('{{ child_name }}', '{{child_name}}');
  const saved = (await success(() => save(SENDER, draft({ groups: [], tags: [], people: [P.gina, P.avery, P.ned] }, { subject: 'News for {{child_name}}', body: exactBody })), 'save with contact tags')).data;
  const sent = (await success(() => send(SENDER, { blastId: saved.blastId, expectedVersion: saved.version, sendAt: null }), 'send')).data;
  ok(sent.recipientCount === 3, `three recipients ${JSON.stringify(sent)}`);
  const rows = Object.fromEntries((await sql("SELECT m.recipient_person_id::text p,m.content,m.email_subject FROM hon.communication_messages m JOIN hon.school_blast_recipients r ON r.message_id=m.id WHERE r.blast_id=$1", [saved.blastId])).rows.map((r) => [r.p, r]));
  ok(rows[P.gina].content === `Hi Gina, Mia and Leo is Yellow on Kids monthly. Next: ${await when(F.booked)}.` && rows[P.gina].email_subject === 'News for Mia and Leo', `Gina's message ${JSON.stringify(rows[P.gina])}`);
  ok(rows[P.avery].content === 'Hi Avery, Avery is White on . Next: .' && rows[P.avery].email_subject === 'News for Avery', `Avery's message ${JSON.stringify(rows[P.avery])}`);
  ok(rows[P.ned].content === 'Hi Ned, Ned is  on . Next: .', `Ned's message ${JSON.stringify(rows[P.ned])}`);
  ok(Object.values(rows).every((r) => !/\{\{|\}\}/.test(r.content + r.email_subject)), 'no tag is left in any message');
  await refused(() => save(SENDER, draft({ groups: ['ALL_CONTACTS'], tags: [] }, { body: 'Hi {{nickname}}' })), 400, null, 'unknown tags are still refused');

  // M3: only CAMPAIGN and AUTOMATION rows are filled; a staff draft keeps what staff wrote; a message of only empty tags keeps their words.
  // A plain insert (user triggers on) inside a rolled-back transaction.
  async function filled(origin, content, personId = P.ned) {
    await sql('BEGIN');
    try {
      return (await sql(`INSERT INTO hon.communication_messages(organization_id,school_id,recipient_person_id,channel,content,created_by_principal_id,origin_kind,origin_id)
        VALUES($1,$2,$3,'EMAIL',$4,$5,$6,CASE WHEN $6='STAFF' THEN NULL ELSE gen_random_uuid() END) RETURNING content`, [ids.organization, ids.schoolA, personId, content, OWN.principal, origin])).rows[0].content;
    } finally { await sql('ROLLBACK'); }
  }
  ok(await filled('STAFF', 'Hi {{belt}}') === 'Hi {{belt}}', 'a staff message is never rewritten');
  ok(await filled('AUTOMATION', 'Your belt: {{ belt }}', P.gina) === 'Your belt: Yellow', 'automation messages are filled (space inside the braces allowed)');
  ok(await filled('AUTOMATION', '{{belt}}') === 'belt', 'a message of only empty tags keeps their words, never blank');
  ok(await filled('CAMPAIGN', `${'x'.repeat(3989)}{{child_name}}`, P.gina) === `${'x'.repeat(3989)}Mia and Leo`, 'a filled message of exactly 4,000 characters goes as written');
  ok(await filled('CAMPAIGN', `${'x'.repeat(3990)}{{child_name}}`, P.gina).then(() => false, (e) => e.code === '22023' && /BLAST_TEXT_TOO_LONG/.test(e.message)),
    'a filled message over 4,000 characters is refused, never cut (#738 review P3)');
  ok(await filled('AUTOMATION', 'a\\1 {{belt}} b', P.gina) === 'a\\1 Yellow b', 'backslashes in the text stay as written');

  // M3b: an automation task (0423 CREATE_TASK, written by the engine principal for a run) is filled for the run's contact;
  // any other work item keeps what it says.
  async function task(createdBy, title, description, personId = P.gina) {
    await sql('BEGIN');
    try {
      const run = randomUUID(), workflow = randomUUID();
      await raw('automation_workflows', "INSERT INTO hon.automation_workflows(id,organization_id,school_id,name,trigger_kind,latest_version,created_by_principal_id) VALUES($1,$2,$3,'MT2 proof','LEAD_CREATED',1,$4)",
        [workflow, ids.organization, ids.schoolA, OWN.principal]);
      await raw('automation_workflow_versions', "INSERT INTO hon.automation_workflow_versions(workflow_id,organization_id,school_id,version,name,definition,source,author_principal_id,request_id) VALUES($1,$2,$3,1,'MT2 proof',$4::jsonb,'HUMAN_UI',$5,gen_random_uuid())",
        [workflow, ids.organization, ids.schoolA, JSON.stringify(evaluationFollowUp), OWN.principal]);
      await raw('automation_runs', "INSERT INTO hon.automation_runs(id,organization_id,school_id,workflow_id,workflow_version,person_id,trigger_key) VALUES($1,$2,$3,$4,1,$5,$6)",
        [run, ids.organization, ids.schoolA, workflow, personId, `lead:${randomUUID()}`]);
      return (await sql(`INSERT INTO hon.work_items(organization_id,school_id,work_origin,work_type,status,title,description,priority,created_by_principal_id,correlation_id)
        VALUES($1,$2,'HUMAN_UI','HUMAN_TASK','READY',$3,$4,'NORMAL',$5,$6) RETURNING title,description`, [ids.organization, ids.schoolA, title, description, createdBy, run])).rows[0];
    } finally { await sql('ROLLBACK'); }
  }
  const engine = '00000000-0000-4000-8000-000000000368';
  const filledTask = await task(engine, 'Call about {{belt}} test', 'Plan: {{plan_name}}, next {{next_class}}');
  ok(filledTask.title === 'Call about Yellow test' && filledTask.description === `Plan: Kids monthly, next ${await when(F.booked)}`, `automation task filled ${JSON.stringify(filledTask)}`);
  const staffTask = await task(OWN.principal, 'Call about {{belt}} test', 'x');
  ok(staffTask.title === 'Call about {{belt}} test', 'a staff work item is never rewritten');

  // M4: templates and automations take the four tags; anything else is still refused.
  for (const [fn, good, bad] of [['school_template_tags_ok($1)', 'Hi {{ next_class }}', 'Hi {{ nickname }}'],
    ['automation_text(to_jsonb($1::text),1,1000,true)', 'See you {{next_class}} on {{plan_name}}', 'See you {{nickname}}']]) {
    ok((await sql(`SELECT hon.${fn} x`, [good])).rows[0].x === true, `${fn} accepts the new tags`);
    ok((await sql(`SELECT hon.${fn} x`, [bad])).rows[0].x === false, `${fn} still refuses unknown tags`);
  }

  // M6: private helpers; the 0732 and 0621 exact verification sections pass.
  for (const f of ['hon.school_merge_values(uuid,uuid,uuid,timestamptz)', 'hon.school_merge_fill(text,uuid,uuid,uuid)', 'hon.school_merge_clean(text)', 'hon.communication_messages_fill_contact_tags()', 'hon.work_items_fill_contact_tags()']) {
    ok(!(await sql("SELECT has_function_privilege($1,$2::regprocedure,'EXECUTE') x", [CRM_CLOSE_RUNTIME_ROLE, f])).rows[0].x, `${f} is not runtime-callable`);
  }
  await assert.rejects(runtime.query(`SELECT * FROM hon.school_merge_values('${ids.organization}','${ids.schoolA}','${P.gina}',now())`), /permission denied/); checks += 1;
  { const verify = await readFile(resolve(repo, 'infra/postgres/011_verify_supabase_hon_runtime.sql'), 'utf8');
    for (const [start, end] of [['-- Contact merge tags exact verification (0732)', '-- End contact merge tags exact verification.'], ['-- School blasts exact verification (0621)', '-- End school blasts exact verification.']]) {
      const section = verify.split(start)[1]?.split(end)[0];
      ok(section, `${start} section`);
      await sql(section.replace(/^[^\n]*\n/, '').replaceAll('hon_runtime', CRM_CLOSE_RUNTIME_ROLE)); checks += 1;
    } }
  ok((await sql("SELECT (SELECT count(*) FROM hon.payment_attempts WHERE organization_id=ANY($1::uuid[])) + (SELECT count(*) FROM hon.invoices WHERE organization_id=ANY($1::uuid[])) n",
    [[ids.organization, ids.otherOrganization]])).rows[0].n === '0', 'no payment attempt or invoice');

  console.log(`PASS: contact merge tags (0732): ${checks} checks.`);
} finally {
  if (app) await app.close();
  await cleanup().catch((error) => console.error('cleanup failed', error));
  await runtime.end();
  await admin.end();
}
