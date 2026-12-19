/**
 * Student-into-student merge proof (0805) over signed HTTP (HON session cookie -> HonIdentityGuard + per-command human UI
 * guard + global ValidationPipe + HonExceptionFilter -> SchoolContactAdminController -> the 0523/0794 merge definers, now
 * moving the merged student's record, on the restricted runtime role with forced RLS), on the guarded disposable CRM-close
 * fixture only. Synthetic names only; nothing is sent or charged.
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
const { SchoolContactsController } = await load('people/school-contacts.controller.js');
const { SchoolContactsService } = await load('people/school-contacts.service.js');
const { SchoolContactAdminController } = await load('people/school-contact-admin.controller.js');
const { SchoolContactAdminService } = await load('people/school-contact-admin.service.js');

const admin = new pg.Client(targets.owner);
await admin.connect();
await verifyCrmCloseProofConnection(admin, CRM_CLOSE_OWNER_ROLE);
const runtime = new pg.Client(targets.runtime);
await runtime.connect();
await verifyCrmCloseProofConnection(runtime, CRM_CLOSE_RUNTIME_ROLE);

const session = { mode: 'OIDC', audience: 'hon-school-student-merge', secret: randomBytes(32).toString('hex') };
process.env.HON_AUTH_MODE = session.mode; process.env.HON_SESSION_AUDIENCE = session.audience; process.env.HON_SESSION_JWT_SECRET = session.secret;

const LA = 'America/Los_Angeles';
const ids = Object.fromEntries(['organization', 'otherOrganization', 'schoolA', 'schoolB', 'otherSchool'].map((key) => [key, randomUUID()]));
const sql = (text, values = []) => admin.query(text, values);
let checks = 0;
const ok = (condition, message) => { checks += 1; assert.ok(condition, message); };
let app, origin;
const database = new RuntimeDatabaseService();

async function startApp() {
  const module = await Test.createTestingModule({
    controllers: [SchoolContactsController, SchoolContactAdminController],
    providers: [HonIdentityGuard, HonIdentityService, SchoolContactsService, SchoolContactAdminService, { provide: RuntimeDatabaseService, useValue: database }],
  }).compile();
  app = module.createNestApplication({ logger: false });
  app.setGlobalPrefix('v1');
  app.useGlobalPipes(new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true }));
  app.useGlobalFilters(new HonExceptionFilter(app.get(HttpAdapterHost).httpAdapter));
  await app.listen(0, '127.0.0.1');
  origin = `http://127.0.0.1:${app.getHttpServer().address().port}`;
  process.env.HON_PUBLIC_ORIGIN = origin;
}

function call(actor, path, { headers = {}, school = actor.school, organization = actor.org, method = 'GET', body, command, key } = {}) {
  const target = new URL(`${origin}/v1/organizations/${organization}/schools/${school}/contacts${path}`);
  const payload = body === undefined ? undefined : JSON.stringify(body);
  const sent = {
    Cookie: `${HON_SESSION_COOKIE}=${issueSession({ externalSubject: actor.subject }, session)}`,
    Origin: origin, 'Sec-Fetch-Site': 'same-origin', 'Sec-Fetch-Mode': 'cors', 'Sec-Fetch-Dest': 'empty', Accept: 'application/json',
    ...(payload !== undefined ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } : {}),
    ...(command ? { 'X-HON-Human-Command': command } : {}), ...(key ? { 'Idempotency-Key': key } : {}), ...headers,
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
async function success(read, label) {
  const { status, body, headers } = await read();
  assert.ok([200, 201].includes(status), `${label}: expected 200/201, got ${status} ${JSON.stringify(body).slice(0, 400)}`);
  ok(headers['cache-control'] === 'private, no-store', `${label}: never cached`);
  return body;
}
async function refused(read, expectedStatus, expectedCode, label) {
  const { status, body } = await read();
  assert.equal(status, expectedStatus, `${label}: expected ${expectedStatus}, got ${status} ${JSON.stringify(body).slice(0, 400)}`);
  if (expectedCode) assert.equal(body.code, expectedCode, `${label}: expected ${expectedCode}, got ${JSON.stringify(body).slice(0, 400)}`);
  ok(!('data' in body), `${label}: a refusal returns no data`);
}

const orgs = () => [ids.organization, ids.otherOrganization];
// Disposable-fixture cleanup only (as in the 0239 proof).
async function cleanup() {
  const tables = (await sql(`SELECT c.relname FROM pg_class c JOIN pg_attribute a ON a.attrelid=c.oid AND a.attname='organization_id' AND NOT a.attisdropped
    WHERE c.relnamespace='hon'::regnamespace AND c.relkind='r' ORDER BY 1`)).rows.map((row) => row.relname);
  await sql('BEGIN');
  try {
    // Deferred lead triggers would otherwise leave pending events that block re-enabling the guards.
    await sql('SET CONSTRAINTS ALL IMMEDIATE');
    for (let pass = 0; pass < 8; pass += 1) {
      let failed = 0;
      for (const table of tables) {
        await sql('SAVEPOINT cleanup_table');
        try {
          await sql(`ALTER TABLE hon.${table} DISABLE TRIGGER USER`);
          await sql(`DELETE FROM hon.${table} WHERE organization_id = ANY($1::uuid[])`, [orgs()]);
          await sql(`ALTER TABLE hon.${table} ENABLE TRIGGER USER`);
          await sql('RELEASE SAVEPOINT cleanup_table');
        } catch { failed += 1; await sql('ROLLBACK TO SAVEPOINT cleanup_table'); }
      }
      if (!failed) break;
    }
    await sql('DELETE FROM hon.hq_operator_grants WHERE principal_id IN (SELECT p.id FROM hon.principals p JOIN hon.users u ON u.id=p.user_id WHERE u.external_subject LIKE $1)', [`smerge-${ids.organization}-%`]);
    await sql('DELETE FROM hon.principal_role_grants WHERE principal_id IN (SELECT p.id FROM hon.principals p JOIN hon.users u ON u.id=p.user_id WHERE u.external_subject LIKE $1)', [`smerge-${ids.organization}-%`]);
    await sql('DELETE FROM hon.principals WHERE user_id IN (SELECT id FROM hon.users WHERE external_subject LIKE $1)', [`smerge-${ids.organization}-%`]);
    await sql('DELETE FROM hon.users WHERE external_subject LIKE $1', [`smerge-${ids.organization}-%`]);
    await sql('DELETE FROM hon.schools WHERE organization_id = ANY($1::uuid[])', [orgs()]);
    await sql('DELETE FROM hon.organizations WHERE id = ANY($1::uuid[])', [orgs()]);
    await sql('COMMIT');
  } catch (error) { await sql('ROLLBACK'); throw error; }
}
// Seed rows directly as the fixture owner; record guards are switched off only around each synthetic insert.
async function raw(table, text, values) {
  await sql(`ALTER TABLE hon.${table} DISABLE TRIGGER USER`);
  try { return await sql(text, values); } finally { await sql(`ALTER TABLE hon.${table} ENABLE TRIGGER USER`); }
}

const allPermissions = (await sql('SELECT code FROM hon.permissions ORDER BY code')).rows.map((row) => row.code);
async function role(org, permissions, code) {
  const id = randomUUID();
  await sql('INSERT INTO hon.roles(id,organization_id,code,name,is_system_role) VALUES($1,$2,$3,$3,false)', [id, org, code ?? `STAFF_${id.slice(0, 8)}`]);
  for (const permission of permissions) await sql('INSERT INTO hon.role_permissions(role_id,organization_id,permission_code) VALUES($1,$2,$3)', [id, org, permission]);
  return id;
}
async function staff(label, roles, { org = ids.organization, school = ids.schoolA } = {}) {
  const user = randomUUID(), principal = randomUUID(), subject = `smerge-${ids.organization}-${label}`;
  await sql("INSERT INTO hon.users(id,external_subject,email,display_name) VALUES($1,$2,$3,'Contacts Staff')", [user, subject, `${user}@example.test`]);
  await sql("INSERT INTO hon.principals(id,principal_type,user_id,display_name) VALUES($1,'HUMAN_USER',$2,'Contacts Staff')", [principal, user]);
  const grants = [];
  for (const roleId of roles) {
    const grant = randomUUID();
    await sql("INSERT INTO hon.principal_role_grants(id,organization_id,school_id,principal_id,role_id,granted_by_principal_id,effective_from) VALUES($1,$2,$3,$4,$5,$4,clock_timestamp()-interval '1 day')", [grant, org, school, principal, roleId]);
    grants.push(grant);
  }
  return { subject, principal, grants, org, school };
}

let OWN, ARCHIVER, READER, MIXED, HQ, OTHER_SCHOOL;

async function seed() {
  await sql("INSERT INTO hon.organizations(id,legal_name,display_name) VALUES($1,'Student Merge Org','Student Merge Org'),($2,'Student Merge Other','Student Merge Other')", orgs());
  await sql("INSERT INTO hon.organization_entitlements(organization_id,tier,effective_from) VALUES($1,'CORE',clock_timestamp()-interval '1 day'),($2,'CORE',clock_timestamp()-interval '1 day')", orgs());
  for (const [school, org, slug] of [[ids.schoolA, ids.organization, 'a'], [ids.schoolB, ids.organization, 'b'], [ids.otherSchool, ids.otherOrganization, 'o']]) {
    await sql('INSERT INTO hon.schools(id,organization_id,name,slug,timezone) VALUES($1,$2,$3,$4,$5)', [school, org, `Merge ${slug}`, `smerge-${slug}-${school.slice(0, 8)}`, LA]);
  }
  OWN = await staff('owner', [await role(ids.organization, allPermissions, 'OWNER')]);
  ARCHIVER = await staff('archiver', [await role(ids.organization, ['people.read', 'people.archive'])]);
  READER = await staff('reader', [await role(ids.organization, ['people.read'])]);
  MIXED = await staff('mixed', [await role(ids.organization, allPermissions), await role(ids.organization, ['people.read'], 'PARENT_PORTAL')]);
  OTHER_SCHOOL = await staff('other-school', [await role(ids.organization, allPermissions)], { school: ids.schoolB });
  HQ = await staff('hq', [await role(ids.organization, allPermissions)]);
  await sql("INSERT INTO hon.hq_operator_grants(principal_id,hq_role) VALUES($1,'HON_HQ_OWNER')", [HQ.principal]);
}

const person = async (org, school, given, family, email = null) => { const id = randomUUID(); await sql('INSERT INTO hon.people(id,organization_id,school_id,given_name,family_name,email) VALUES($1,$2,$3,$4,$5,$6)', [id, org, school, given, family, email]); return id; };
const one = async (text, values) => (await sql(text, values)).rows[0];
const sorted = (v) => Array.isArray(v) ? v.map(sorted) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sorted(v[k])])) : v;
const json = (v) => JSON.stringify(sorted(v));
const key = () => `k-${randomUUID()}`;
const preview = (actor, keep, mrg) => call(actor, `/${keep}/merge?mergePersonId=${mrg}`, { command: 'people.contact.merge.preview' });
const merge = (actor, keep, body, k = key()) => call(actor, `/${keep}/merge`, { method: 'POST', command: 'people.contact.merge', key: k, body });
const bodyOf = (p, mrg) => ({ keepVersion: p.keep.version, mergePersonId: mrg, mergeVersion: p.merge.version, planHash: p.planHash });

// Kim (kept) and Kimmy (the same child registered twice): both students, each with a family, a main billing account, a
// current membership with an invoice, attendance, bookings, belt enrolments, an award, an assessment and attendance cards.
// Kimmy also sits in Kim's family. Class session S1 and curriculum C1 clash; S2 and C2 are Kimmy's alone.
async function students(org, school) {
  const kim = await person(org, school, 'Kim', 'Lee', 'kim@example.test'), kimmy = await person(org, school, 'Kimmy', 'Lee', 'kimmy@example.test');
  const fam = async (name, members) => { const f = randomUUID(); await sql('INSERT INTO hon.families(id,organization_id,school_id,display_name) VALUES($1,$2,$3,$4)', [f, org, school, name]);
    for (const [p, r] of members) await raw('family_members', 'INSERT INTO hon.family_members(organization_id,school_id,family_id,person_id,member_role,is_billing_contact) VALUES($1,$2,$3,$4,$5,false)', [org, school, f, p, r]); return f; };
  const f1 = await fam('Lee family', [[kim, 'STUDENT'], [kimmy, 'STUDENT']]), f2 = await fam('Lee household', [[kimmy, 'STUDENT']]);
  const kp = randomUUID(), mp = randomUUID();
  await sql('INSERT INTO hon.student_profiles(id,organization_id,school_id,person_id,primary_family_id) VALUES($1,$2,$3,$4,$5),($6,$2,$3,$7,$8)', [kp, org, school, kim, f1, mp, kimmy, f2]);
  const ka = randomUUID(), ma = randomUUID();
  await sql("INSERT INTO hon.billing_accounts(id,organization_id,school_id,responsible_person_id,account_classification) VALUES($1,$2,$3,$4,'CANONICAL'),($5,$2,$3,$6,'CANONICAL')", [ka, org, school, kim, ma, kimmy]);
  const km = randomUUID(), mm = randomUUID(), mOld = randomUUID();
  for (const [id, acct, who, state, from, to] of [[km, ka, kim, 'ACTIVE', '2026-09-01', '2027-09-01'], [mm, ma, kimmy, 'ACTIVE', '2026-10-01', '2027-10-01'],
    [mOld, ma, kimmy, 'EXPIRED', '2025-01-01', '2025-12-31']]) {
    await raw('memberships', `INSERT INTO hon.memberships(id,organization_id,school_id,billing_account_id,participant_person_id,plan_code,state,term_started_at,term_ends_at)
      VALUES($1,$2,$3,$4,$5,'KIDS-MONTHLY',$6,$7::date,$8::date)`, [id, org, school, acct, who, state, from, to]);
  }
  const invoice = randomUUID();
  await raw('invoices', `INSERT INTO hon.invoices(id,organization_id,school_id,billing_account_id,membership_id,status,currency,subtotal_minor,total_minor,due_at)
    VALUES($1,$2,$3,$4,$5,'ISSUED','USD',9900,9900,clock_timestamp()+interval '7 days')`, [invoice, org, school, ma, mm]);
  // A tuition payment Kimmy made at the register (0803 receipt, never changed outside a merge).
  const payment = randomUUID(), receipt = randomUUID();
  await raw('invoice_payment_records', `INSERT INTO hon.invoice_payment_records(id,organization_id,school_id,invoice_id,amount_minor,currency,received_on,method,actor_principal_id)
    VALUES($1,$2,$3,$4,4000,'USD',current_date,'CASH',$5)`, [payment, org, school, invoice, OWN.principal]);
  await raw('pos_tuition_payments', `INSERT INTO hon.pos_tuition_payments(id,organization_id,school_id,receipt_number,local_date,invoice_id,payment_record_id,person_id,currency,amount_minor,method,taken_by_principal_id)
    VALUES($1,$2,$3,'POS-20261219-0001',current_date,$4,$5,$6,'USD',4000,'CASH',$7)`, [receipt, org, school, invoice, payment, kimmy, OWN.principal]);
  const program = randomUUID();
  await sql("INSERT INTO hon.programs(id,organization_id,school_id,name) VALUES($1,$2,$3,'Kids')", [program, org, school]);
  const s1 = randomUUID(), s2 = randomUUID();
  for (const [s, day] of [[s1, 1], [s2, 2]]) {
    await raw('class_sessions', `INSERT INTO hon.class_sessions(id,organization_id,school_id,program_id,name,starts_at,ends_at,capacity,booking_policy)
      VALUES($1,$2,$3,$4,'Kids class',clock_timestamp()-make_interval(days=>$5),clock_timestamp()-make_interval(days=>$5)+interval '1 hour',20,'OPTIONAL_BOOKING')`, [s, org, school, program, day]);
  }
  const booking = async (s, p) => { const id = randomUUID(); await raw('class_bookings', "INSERT INTO hon.class_bookings(id,organization_id,school_id,class_session_id,student_profile_id,booking_kind,source) VALUES($1,$2,$3,$4,$5,'REGULAR','STAFF')", [id, org, school, s, p]); return id; };
  const attend = async (s, p, b) => { const id = randomUUID(); await raw('attendance_records', "INSERT INTO hon.attendance_records(id,organization_id,school_id,class_session_id,student_profile_id,class_booking_id,status,progression_enabled,progression_weight_milli,progression_credit_milli) VALUES($1,$2,$3,$4,$5,$6,'PRESENT',true,1000,1000)", [id, org, school, s, p, b]); return id; };
  const kb1 = await booking(s1, kp), mb1 = await booking(s1, mp), mb2 = await booking(s2, mp);
  const ka1 = await attend(s1, kp, kb1), ma1 = await attend(s1, mp, mb1), ma2 = await attend(s2, mp, mb2);
  const curriculum = async (name) => { const id = randomUUID(); await sql("INSERT INTO hon.curricula(id,organization_id,school_id,name,model_code) VALUES($1,$2,$3,$4,'LINEAR')", [id, org, school, name]); return id; };
  const c1 = await curriculum('Kids belts'), c2 = await curriculum('Weapons');
  const enrol = async (c, p) => { const id = randomUUID(); await raw('student_curriculum_enrollments', 'INSERT INTO hon.student_curriculum_enrollments(id,organization_id,school_id,student_profile_id,curriculum_id) VALUES($1,$2,$3,$4,$5)', [id, org, school, p, c]); return id; };
  const ke1 = await enrol(c1, kp), me1 = await enrol(c1, mp), me2 = await enrol(c2, mp);
  const definition = randomUUID();
  await raw('achievement_definitions', 'INSERT INTO hon.achievement_definitions(id,organization_id,school_id) VALUES($1,$2,$3)', [definition, org, school]);
  await raw('achievement_definition_versions', `INSERT INTO hon.achievement_definition_versions(definition_id,organization_id,school_id,version,name,description,category,age_band,status)
    VALUES($1,$2,$3,1,'Kind helper','Helped a classmate','CHARACTER','CHILD','ACTIVE')`, [definition, org, school]);
  const award = randomUUID();
  await raw('achievement_awards', 'INSERT INTO hon.achievement_awards(id,organization_id,school_id,student_profile_id,definition_id,definition_version,awarded_by_principal_id) VALUES($1,$2,$3,$4,$5,1,$6)', [award, org, school, mp, definition, OWN.principal]);
  const assessment = randomUUID();
  await raw('instructor_assessments', 'INSERT INTO hon.instructor_assessments(id,organization_id,school_id,student_profile_id,created_by_principal_id) VALUES($1,$2,$3,$4,$5)', [assessment, org, school, mp, OWN.principal]);
  const card = async (p, status, last4) => { const id = randomUUID(); await raw('attendance_cards', `INSERT INTO hon.attendance_cards(id,organization_id,school_id,student_profile_id,code_digest,code_last4,status,issued_by_principal_id,ended_by_principal_id,ended_at)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,CASE WHEN $7='ACTIVE' THEN NULL ELSE $8::uuid END,CASE WHEN $7='ACTIVE' THEN NULL ELSE clock_timestamp() END)`, [id, org, school, p, randomBytes(32), last4, status, OWN.principal]); return id; };
  const kc = await card(kp, 'ACTIVE', '1111'), mc = await card(mp, 'ACTIVE', '2222'), mcOld = await card(mp, 'REVOKED', '3333');
  return { kim, kimmy, kp, mp, f1, f2, ka, ma, km, mm, mOld, invoice, receipt, s1, s2, kb1, mb1, mb2, ka1, ma1, ma2, ke1, me1, me2, award, assessment, kc, mc, mcOld };
}

const snapshot = async (org) => json((await sql(`SELECT
  (SELECT json_agg(participant_person_id ORDER BY id) FROM hon.memberships WHERE organization_id=$1) m,
  (SELECT json_agg(student_profile_id ORDER BY id) FROM hon.attendance_records WHERE organization_id=$1) a,
  (SELECT json_agg(student_profile_id ORDER BY id) FROM hon.student_curriculum_enrollments WHERE organization_id=$1) e,
  (SELECT json_agg(json_build_array(student_profile_id,status) ORDER BY id) FROM hon.attendance_cards WHERE organization_id=$1) c,
  (SELECT json_agg(json_build_array(responsible_person_id,account_classification) ORDER BY id) FROM hon.billing_accounts WHERE organization_id=$1) b,
  (SELECT json_agg(status ORDER BY id) FROM hon.student_profiles WHERE organization_id=$1) p`, [org])).rows[0]);

try {
  await cleanup();
  await seed();
  const A = await students(ids.organization, ids.schoolA);
  const B = await students(ids.organization, ids.schoolB);
  await students(ids.otherOrganization, ids.otherSchool);
  const otherBefore = await snapshot(ids.otherOrganization);
  await startApp();

  // 1. The preview: both are students, so the merged student's record is counted, and what clashes stays.
  const p = (await success(() => preview(OWN, A.kim, A.kimmy), 'student preview')).data;
  ok(json(p.blockers) === '[]', `no blockers ${JSON.stringify(p.blockers)}`);
  ok(json(p.moves) === json({ leads: 0, familyLinks: 1, billingAccounts: 1, consents: 0, conversations: 0, messages: 0, notes: 0, tasks: 0, tags: 0, fieldValues: 0,
    memberships: 2, attendance: 1, classes: 1, belts: 3, agreements: 0, activity: 3 }), `moves ${JSON.stringify(p.moves)}`);
  ok(json(p.stays) === json({ consents: 0, studentHistory: 3 }), `stays ${JSON.stringify(p.stays)} (S1 attendance and booking, C1 enrolment)`);
  for (const [actor, label] of [[READER, 'people.read only'], [ARCHIVER, 'people.archive only'], [OTHER_SCHOOL, 'another school']]) {
    await refused(() => merge(actor, A.kim, bodyOf(p, A.kimmy)), actor === OTHER_SCHOOL ? 404 : 403, undefined, `merge refused for ${label}`);
  }
  ok((await one('SELECT participant_person_id p FROM hon.memberships WHERE id=$1', [A.mm])).p === A.kimmy, 'nothing moved after the refusals');

  // 2. Guards still refuse the same change outside a merge, and inside a merge transaction anything but the id change.
  await assert.rejects(sql('UPDATE hon.memberships SET participant_person_id=$1, version=version+1 WHERE id=$2', [A.kim, A.mm]), /MEMBERSHIP_STATE_TRANSITION_DENIED/); checks += 1;
  await assert.rejects(sql('UPDATE hon.achievement_awards SET student_profile_id=$1 WHERE id=$2', [A.kp, A.award]), /./); checks += 1;
  await assert.rejects(sql('UPDATE hon.attendance_cards SET student_profile_id=$1, version=version+1 WHERE id=$2', [A.kp, A.mcOld]), /ATTENDANCE_CARD_IMMUTABLE/); checks += 1;
  await sql('BEGIN');
  try {
    await sql(`INSERT INTO hon.school_student_merges(organization_id,school_id,keep_person_id,merged_person_id,keep_profile_id,merged_profile_id,merged_by_principal_id,xact,moved)
      VALUES($1,$2,$3,$4,$5,$6,$7,pg_current_xact_id()::text,'{}')`, [ids.organization, ids.schoolA, A.kim, A.kimmy, A.kp, A.mp, OWN.principal]);
    await sql('SAVEPOINT s');
    await assert.rejects(sql("UPDATE hon.attendance_cards SET student_profile_id=$1, code_last4='9999', version=version+1 WHERE id=$2", [A.kp, A.mcOld]), /ATTENDANCE_CARD_IMMUTABLE/); checks += 1;
    await sql('ROLLBACK TO SAVEPOINT s');
    await assert.rejects(sql('UPDATE hon.attendance_cards SET student_profile_id=$1, version=version+2 WHERE id=$2', [A.kp, A.mcOld]), /ATTENDANCE_CARD_IMMUTABLE/); checks += 1;
    await sql('ROLLBACK TO SAVEPOINT s');
    await assert.rejects(sql('UPDATE hon.attendance_cards SET student_profile_id=$1, version=version+1 WHERE id=$2', [B.kp, A.mcOld]), /./); checks += 1;
    await sql('ROLLBACK TO SAVEPOINT s');
    await assert.rejects(sql('UPDATE hon.memberships SET participant_person_id=$1, version=version+1 WHERE id=$2', [B.kim, B.mm]), /MEMBERSHIP_STATE_TRANSITION_DENIED/); checks += 1;
  } finally { await sql('ROLLBACK'); }
  await assert.rejects(runtime.query('SELECT 1 FROM hon.school_student_merges'), /permission denied/); checks += 1;
  ok((await runtime.query("SELECT hon.student_merge_allows('memberships',$1::jsonb,$2::jsonb) a", [JSON.stringify({ organization_id: ids.organization, school_id: ids.schoolA, participant_person_id: A.kimmy }),
    JSON.stringify({ organization_id: ids.organization, school_id: ids.schoolA, participant_person_id: A.kim })])).rows[0].a === false, 'the runtime gets false outside a merge');

  // 3. A stale plan is refused; then the merge moves everything listed, in one transaction.
  await refused(() => merge(OWN, A.kim, { ...bodyOf(p, A.kimmy), planHash: 'f'.repeat(64) }), 409, 'SCHOOL_CONTACT_PREVIEW_STALE', 'a stale plan hash');
  const k1 = key();
  const done = await merge(OWN, A.kim, bodyOf(p, A.kimmy), k1);
  ok(done.status === 201 && done.body.meta.replayed === false && json(done.body.data.moved) === json(p.moves), `merged ${JSON.stringify(done.body).slice(0, 400)}`);
  const again = await merge(OWN, A.kim, bodyOf(p, A.kimmy), k1);
  ok(again.status === 200 && again.body.meta.replayed === true && json(again.body.data) === json(done.body.data), 'the same request replays');

  const memberships = (await sql('SELECT id, participant_person_id p, billing_account_id b, state FROM hon.memberships WHERE id = ANY($1::uuid[]) ORDER BY id', [[A.km, A.mm, A.mOld]])).rows;
  ok(memberships.every((m) => m.p === A.kim), 'both of Kimmy\'s memberships (current and expired) are Kim\'s now');
  ok(memberships.find((m) => m.id === A.mm).b === A.ma && memberships.find((m) => m.id === A.mm).state === 'ACTIVE', 'the membership keeps its billing account and state');
  ok((await one('SELECT billing_account_id b FROM hon.invoices WHERE id=$1', [A.invoice])).b === A.ma, 'the invoice still hangs off the same account');
  ok((await one('SELECT person_id p FROM hon.pos_tuition_payments WHERE id=$1', [A.receipt])).p === A.kim, 'the register tuition receipt is Kim\'s now');
  await assert.rejects(sql('UPDATE hon.pos_tuition_payments SET person_id=$1 WHERE id=$2', [A.kimmy, A.receipt]), /POS_EVIDENCE_IMMUTABLE/); checks += 1;
  const accounts = (await sql('SELECT id, responsible_person_id r, account_classification c FROM hon.billing_accounts WHERE id = ANY($1::uuid[])', [[A.ka, A.ma]])).rows;
  ok(accounts.every((a) => a.r === A.kim) && accounts.find((a) => a.id === A.ka).c === 'CANONICAL' && accounts.find((a) => a.id === A.ma).c === 'ADDITIONAL',
    `Kimmy's account is Kim's additional account ${JSON.stringify(accounts)}`);
  const profileOf = async (table, id) => (await one(`SELECT student_profile_id s FROM hon.${table} WHERE id=$1`, [id])).s;
  ok(await profileOf('attendance_records', A.ma2) === A.kp && await profileOf('class_bookings', A.mb2) === A.kp, 'S2 attendance and booking moved');
  ok(await profileOf('attendance_records', A.ma1) === A.mp && await profileOf('class_bookings', A.mb1) === A.mp && await profileOf('attendance_records', A.ka1) === A.kp,
    'the clashing S1 attendance and booking stayed');
  ok(await profileOf('student_curriculum_enrollments', A.me2) === A.kp && await profileOf('student_curriculum_enrollments', A.me1) === A.mp, 'C2 moved, the clashing C1 stayed');
  ok(await profileOf('achievement_awards', A.award) === A.kp && await profileOf('instructor_assessments', A.assessment) === A.kp, 'the award and assessment moved');
  const cards = (await sql('SELECT id, student_profile_id s, status, version FROM hon.attendance_cards WHERE id = ANY($1::uuid[])', [[A.kc, A.mc, A.mcOld]])).rows;
  ok(cards.every((c) => c.s === A.kp), 'every card is Kim\'s');
  ok(cards.find((c) => c.id === A.kc).status === 'ACTIVE' && cards.find((c) => c.id === A.mc).status === 'REPLACED' && cards.find((c) => c.id === A.mcOld).status === 'REVOKED',
    `Kim keeps one active card ${JSON.stringify(cards)}`);
  ok((await one('SELECT status FROM hon.student_profiles WHERE id=$1', [A.mp])).status === 'ARCHIVED', 'Kimmy\'s student record is archived');
  const links = (await sql('SELECT family_id f, person_id p FROM hon.family_members WHERE person_id IN ($1,$2) ORDER BY family_id', [A.kim, A.kimmy])).rows;
  ok(links.length === 2 && links.every((l) => l.p === A.kim) && json(links.map((l) => l.f).sort()) === json([A.f1, A.f2].sort()), `Kim is in both families once ${JSON.stringify(links)}`);
  const record = await one('SELECT * FROM hon.school_student_merges WHERE merged_person_id=$1', [A.kimmy]);
  ok(record && record.keep_profile_id === A.kp && record.merged_profile_id === A.mp && record.merged_by_principal_id === OWN.principal && record.moved.studentHistoryStays === 3, 'one merge record');
  await assert.rejects(sql('UPDATE hon.school_student_merges SET moved=$1 WHERE id=$2', ['{}', record.id]), /never changed/); checks += 1;
  const audit = await one("SELECT next_state FROM hon.audit_events WHERE entity_id=$1 AND action_code='people.merge'", [A.kimmy]);
  ok(audit.next_state.studentMergeId === record.id && audit.next_state.keepStudentId === A.kp && audit.next_state.mergedStudentId === A.mp, 'the audit names the student records');
  const event = await one("SELECT payload FROM hon.outbox_events WHERE aggregate_id=$1 AND event_type='people.merged'", [A.kimmy]);
  ok(event.payload.studentMergeId === record.id && !JSON.stringify(event.payload).includes('Kimmy'), 'the outbox carries ids and counts only');
  // Guards are closed again once the merge committed.
  await assert.rejects(sql('UPDATE hon.attendance_records SET student_profile_id=$1, version=version+1 WHERE id=$2', [A.mp, A.ma2]), /./); checks += 1;
  ok((await one('SELECT student_profile_id s FROM hon.attendance_records WHERE id=$1', [A.ma2])).s === A.kp, 'the moved attendance cannot be moved back');

  // 4. One membership per program: two current memberships started from a plan in one program at overlapping times are refused.
  await raw('person_membership_starts', `INSERT INTO hon.person_membership_starts(membership_id,organization_id,school_id,person_id,kind,payer_person_id,billing_account_id,actor_principal_id,idempotency_key,request_fingerprint,receipt)
    VALUES($1,$2,$3,$4,'NEW',$4,$5,$6,$7,$8,'{}')`, [B.mm, ids.organization, ids.schoolB, B.kimmy, B.ma, OWN.principal, key(), 'a'.repeat(64)]);
  const pb = (await success(() => preview(OTHER_SCHOOL, B.kim, B.kimmy), 'same-program preview')).data;
  ok(json(pb.blockers) === '["SAME_PROGRAM_MEMBERSHIPS"]', `same program refused ${JSON.stringify(pb.blockers)}`);
  const sb = await merge(OTHER_SCHOOL, B.kim, bodyOf(pb, B.kimmy));
  ok(sb.status === 409 && json(sb.body.blockers) === '["SAME_PROGRAM_MEMBERSHIPS"]', 'the command is refused too');
  ok((await one('SELECT participant_person_id p FROM hon.memberships WHERE id=$1', [B.mm])).p === B.kimmy, 'nothing of school B moved');

  // 5. A student is still never merged into a non-student; another organization is untouched.
  const plain = await person(ids.organization, ids.schoolB, 'Kim', 'Plain');
  const pp = (await success(() => preview(OTHER_SCHOOL, plain, B.kim), 'non-student keeps a student')).data;
  ok(pp.blockers.includes('MERGED_HAS_STUDENT_RECORD') && pp.blockers.includes('MERGED_HAS_MEMBERSHIPS') && pp.moves.memberships === 0 && pp.stays.studentHistory === 0, 'keep the student instead');
  ok(await snapshot(ids.otherOrganization) === otherBefore, 'the other organization is unchanged');

  // 6. 011's exact verification of 0805 passes on this fixture.
  { const verify = await readFile(resolve(repo, 'infra/postgres/011_verify_supabase_hon_runtime.sql'), 'utf8');
    const startMark = '-- Student merge exact verification (0805)', endMark = '-- End student merge exact verification.';
    const section = verify.split(startMark)[1]?.split(endMark)[0];
    ok(section, startMark);
    await sql(section.replace(/^[^\n]*\n/, '').replaceAll('hon_runtime', CRM_CLOSE_RUNTIME_ROLE)); checks += 1; }

  console.log(`PASS: student-into-student merge (0805): ${checks} checks.`);
} finally {
  if (app) await app.close();
  await cleanup().catch((error) => console.error('cleanup failed', error));
  await runtime.end();
  await admin.end();
}
