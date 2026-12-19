/**
 * Contact duplicates proof (0794) over signed HTTP (HON session cookie -> HonIdentityGuard + per-command human UI guard +
 * global ValidationPipe + HonExceptionFilter -> SchoolContactDuplicatesController / SchoolContactAdminController -> protected
 * definer functions on the restricted runtime role with forced RLS), on the guarded disposable CRM-close fixture only.
 * Synthetic names only; nothing is sent or charged.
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
const { SchoolContactDuplicatesController } = await load('people/school-contact-duplicates.controller.js');
const { SchoolContactAdminController } = await load('people/school-contact-admin.controller.js');
const { SchoolContactAdminService } = await load('people/school-contact-admin.service.js');

const admin = new pg.Client(targets.owner);
await admin.connect();
await verifyCrmCloseProofConnection(admin, CRM_CLOSE_OWNER_ROLE);
const runtime = new pg.Client(targets.runtime);
await runtime.connect();
await verifyCrmCloseProofConnection(runtime, CRM_CLOSE_RUNTIME_ROLE);

const session = { mode: 'OIDC', audience: 'hon-school-contact-duplicates', secret: randomBytes(32).toString('hex') };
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
    controllers: [SchoolContactDuplicatesController, SchoolContactAdminController],
    providers: [HonIdentityGuard, HonIdentityService, SchoolContactAdminService, { provide: RuntimeDatabaseService, useValue: database }],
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
  const target = new URL(`${origin}/v1/organizations/${organization}/schools/${school}${path}`);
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
    await sql('DELETE FROM hon.hq_operator_grants WHERE principal_id IN (SELECT p.id FROM hon.principals p JOIN hon.users u ON u.id=p.user_id WHERE u.external_subject LIKE $1)', [`dups-${ids.organization}-%`]);
    await sql('DELETE FROM hon.principal_role_grants WHERE principal_id IN (SELECT p.id FROM hon.principals p JOIN hon.users u ON u.id=p.user_id WHERE u.external_subject LIKE $1)', [`dups-${ids.organization}-%`]);
    await sql('DELETE FROM hon.principals WHERE user_id IN (SELECT id FROM hon.users WHERE external_subject LIKE $1)', [`dups-${ids.organization}-%`]);
    await sql('DELETE FROM hon.users WHERE external_subject LIKE $1', [`dups-${ids.organization}-%`]);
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
  const user = randomUUID(), principal = randomUUID(), subject = `dups-${ids.organization}-${label}`;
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

let OWN, MERGER, READER, OTHER_SCHOOL;

async function seed() {
  await sql("INSERT INTO hon.organizations(id,legal_name,display_name) VALUES($1,'Dups Org','Dups Org'),($2,'Dups Other Org','Dups Other Org')", orgs());
  await sql("INSERT INTO hon.organization_entitlements(organization_id,tier,effective_from) VALUES($1,'CORE',clock_timestamp()-interval '1 day'),($2,'CORE',clock_timestamp()-interval '1 day')", orgs());
  for (const [school, org, slug] of [[ids.schoolA, ids.organization, 'a'], [ids.schoolB, ids.organization, 'b'], [ids.otherSchool, ids.otherOrganization, 'o']]) {
    await sql('INSERT INTO hon.schools(id,organization_id,name,slug,timezone) VALUES($1,$2,$3,$4,$5)', [school, org, `Dups ${slug}`, `dups-${slug}-${school.slice(0, 8)}`, LA]);
  }
  OWN = await staff('owner', [await role(ids.organization, allPermissions, 'OWNER')]);
  MERGER = await staff('merger', [await role(ids.organization, ['people.read', 'people.merge'])]);
  READER = await staff('reader', [await role(ids.organization, ['people.read', 'people.update'])]);
  OTHER_SCHOOL = await staff('other-school', [await role(ids.organization, allPermissions)], { school: ids.schoolB });
}
const person = async (school, given, family, email = null, phone = null, org = ids.organization, ago = 10) => { const id = randomUUID();
  await sql("INSERT INTO hon.people(id,organization_id,school_id,given_name,family_name,email,phone_e164,created_at) VALUES($1,$2,$3,$4,$5,$6,$7,clock_timestamp()-make_interval(days=>$8))",
    [id, org, school, given, family, email, phone, ago]); return id; };
const one = async (text, values) => (await sql(text, values)).rows[0];
const key = () => `k-${randomUUID()}`;
const dups = (actor, extra = {}) => call(actor, '/contact-duplicates', { command: 'people.contact.duplicates.read', ...extra });
const dismiss = (actor, body, k = key(), extra = {}) => call(actor, '/contact-duplicates/dismiss', { method: 'POST', command: 'people.contact.duplicates.dismiss', key: k, body, ...extra });
const preview = (actor, keep, mrg) => call(actor, `/contacts/${keep}/merge?mergePersonId=${mrg}`, { command: 'people.contact.merge.preview' });
const merge = (actor, keep, body) => call(actor, `/contacts/${keep}/merge`, { method: 'POST', command: 'people.contact.merge', key: key(), body });
const sorted = (v) => Array.isArray(v) ? v.map(sorted) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sorted(v[k])])) : v;
const json = (v) => JSON.stringify(sorted(v));
const groupOf = (read, personId) => read.groups.filter((g) => g.people.some((p) => p.personId === personId));

try {
  await cleanup();
  await seed();
  await startApp();
  const S = ids.schoolA;
  // Kim the student (older) and Kim the new inquiry with the same email in another case; Pat twice by mobile; Sam twice by name.
  const kim = await person(S, 'Kim', 'Lee', 'kim@example.test', null, ids.organization, 400);
  const kimNew = await person(S, 'Kim', 'Lee', 'KIM@example.test', '+15555550101', ids.organization, 2);
  const fam = randomUUID();
  await sql("INSERT INTO hon.families(id,organization_id,school_id,display_name) VALUES($1,$2,$3,'Lee family')", [fam, ids.organization, S]);
  await raw('family_members', "INSERT INTO hon.family_members(organization_id,school_id,family_id,person_id,member_role,is_billing_contact) VALUES($1,$2,$3,$4,'STUDENT',false)", [ids.organization, S, fam, kim]);
  await sql('INSERT INTO hon.student_profiles(organization_id,school_id,person_id,primary_family_id) VALUES($1,$2,$3,$4)', [ids.organization, S, kim, fam]);
  const pat1 = await person(S, 'Pat', 'One', null, '+15555550202', ids.organization, 30), pat2 = await person(S, 'Patricia', 'Two', null, '+15555550202', ids.organization, 20);
  const sam1 = await person(S, 'Sam', '  Park ', null, null, ids.organization, 50), sam2 = await person(S, 'sam', 'park', null, null, ids.organization, 40);
  const gone = await person(S, 'Sam', 'Park', null, null, ids.organization, 5);
  await raw('school_contact_archives', "INSERT INTO hon.school_contact_archives(organization_id,school_id,person_id,kind,archived_by_principal_id) VALUES($1,$2,$3,'ARCHIVED',$4)", [ids.organization, S, gone, OWN.principal]);
  const lone = await person(S, 'Lou', 'Alone', 'lou@example.test');
  // A sample-data twin of Lou (same name and email): sample people are never offered and never merged.
  const demoLou = await person(S, 'Lou', 'Alone', 'lou@example.test', null, ids.organization, 60), demoSet = randomUUID();
  await sql("INSERT INTO hon.school_demo_data_sets(id,organization_id,school_id,status,counts,loaded_by_principal_id) VALUES($1,$2,$3,'LOADED','{}'::jsonb,$4)", [demoSet, ids.organization, S, OWN.principal]);
  await sql("INSERT INTO hon.school_demo_data_rows(table_name,row_id,set_id,organization_id,school_id,origin) VALUES('people',$1,$2,$3,$4,'LOADED')", [demoLou, demoSet, ids.organization, S]);
  const bKim = await person(ids.schoolB, 'Kim', 'Lee', 'kim@example.test');
  await person(ids.otherSchool, 'Kim', 'Lee', 'kim@example.test', null, ids.otherOrganization);

  // D1: groups, reasons, suggested keep, facts.
  let read = (await success(() => dups(OWN), 'owner reads duplicates')).data;
  ok(read.groups.length === 3, `three groups ${JSON.stringify(read.groups.map((g) => g.reason))}`);
  const kimGroups = groupOf(read, kim);
  ok(kimGroups.length === 1 && kimGroups[0].reason === 'EMAIL', 'Kim pair shows once, by email (the same-name group is left out), case ignored');
  ok(kimGroups[0].suggestedKeepPersonId === kim, 'keep the person with the student record');
  const kimFacts = kimGroups[0].people.find((p) => p.personId === kim);
  ok(kimFacts.student === true && kimFacts.memberships === 0 && kimGroups[0].people.find((p) => p.personId === kimNew).student === false, 'student facts per person');
  ok(kimGroups[0].people[0].personId === kim, 'oldest first');
  const patGroup = groupOf(read, pat1)[0];
  ok(patGroup.reason === 'PHONE' && patGroup.people.length === 2 && patGroup.suggestedKeepPersonId === pat1, 'Pat pair by mobile, keep the oldest');
  const samGroup = groupOf(read, sam1)[0];
  ok(samGroup.reason === 'NAME' && samGroup.people.map((p) => p.personId).sort().join() === [sam1, sam2].sort().join(), 'Sam pair by name (spaces and case ignored); the archived Sam is left out');
  ok(!groupOf(read, lone).length && !groupOf(read, bKim).length, 'a single person and another school are never grouped');
  ok(!groupOf(read, demoLou).length && !groupOf(read, lone).length, 'a sample-data person is never offered as a duplicate of a real contact');
  ok((await success(() => dups(MERGER), 'people.merge reads')).data.groups.length === 3, 'people.merge alone may use the finder');
  await refused(() => dups(READER), 403, null, 'people.read and people.update without people.merge');
  ok((await success(() => dups(OTHER_SCHOOL), 'school B reads')).data.groups.length === 0, 'school B sees none of school A');
  await refused(() => dups(OWN, { school: ids.schoolB }), 403, null, 'a route school the session has no grant for');
  await refused(() => dups(OWN, { key: 'k' }), 409, 'IDEMPOTENCY_KEY_NOT_ACCEPTED', 'a read takes no key');
  await refused(() => dups(OWN, { headers: { 'Sec-Fetch-Site': 'cross-site' } }), 403, null, 'a cross-site read');

  // D2: not a duplicate.
  const k1 = key();
  const d1 = await success(() => dismiss(MERGER, { personIds: [pat2, pat1] }, k1), 'dismiss Pat');
  ok(d1.data.dismissed && d1.data.personIds.join() === [pat1, pat2].sort().join(), 'the pair is stored low-high');
  ok((await success(() => dismiss(MERGER, { personIds: [pat2, pat1] }, k1), 'replay')).meta.replayed, 'the same key replays');
  await refused(() => dismiss(MERGER, { personIds: [pat1, sam1] }, k1), 409, 'IDEMPOTENCY_KEY_REUSED', 'a key reused for another pair');
  ok((await success(() => dismiss(OWN, { personIds: [pat1, pat2] }), 'dismiss again')).data.dismissed, 'dismissing twice is harmless');
  ok(!groupOf((await success(() => dups(OWN), 'after dismiss')).data, pat1).length, 'a dismissed pair leaves the finder');
  await refused(() => dismiss(READER, { personIds: [sam1, sam2] }), 403, null, 'people.merge is needed to dismiss');
  await refused(() => dismiss(OWN, { personIds: [sam1, bKim] }), 404, 'SCHOOL_CONTACT_NOT_FOUND', 'a person of another school');
  for (const bad of [{}, { personIds: [sam1] }, { personIds: [sam1, sam1] }, { personIds: [sam1, 'x'] }, { personIds: [sam1, sam2], why: 'x' }]) {
    await refused(() => dismiss(OWN, bad), 400, 'VALIDATION_FAILED', `refused ${JSON.stringify(bad)}`);
  }
  await refused(() => dismiss(OWN, { personIds: [sam1, sam2] }, ''), 409, 'IDEMPOTENCY_KEY_REQUIRED', 'a write needs a key');
  await assert.rejects(sql('DELETE FROM hon.school_contact_duplicate_dismissals WHERE person_low=$1', [[pat1, pat2].sort()[0]]), /never changed or removed/); checks += 1;
  await assert.rejects(sql('UPDATE hon.school_contact_duplicate_dismissals SET dismissed_at=now() WHERE person_low=$1', [[pat1, pat2].sort()[0]]), /never changed or removed/); checks += 1;

  // D3: the merge carries messages, notes and tasks, copies tags and field values the kept person lacks.
  for (const [who, body] of [[kimNew, 'Asked about adult classes'], [kimNew, 'Prefers texts']]) {
    await sql('INSERT INTO hon.contact_notes(organization_id,school_id,person_id,body,author_principal_id,version) VALUES($1,$2,$3,$4,$5,1)', [ids.organization, S, who, body, OWN.principal]);
  }
  await sql("INSERT INTO hon.contact_tasks(organization_id,school_id,person_id,title,priority,status,created_by_principal_id,version) VALUES($1,$2,$3,'Call back','NORMAL','OPEN',$4,1)", [ids.organization, S, kimNew, OWN.principal]);
  await raw('communication_messages', "INSERT INTO hon.communication_messages(organization_id,school_id,recipient_person_id,channel,content,created_by_principal_id) VALUES($1,$2,$3,'EMAIL','Welcome text',$4)", [ids.organization, S, kimNew, OWN.principal]);
  const tag = (who, t) => sql("INSERT INTO hon.contact_tags(organization_id,school_id,person_id,tag,tag_key,added_by_principal_id,added_source) VALUES($1,$2,$3,$4,lower($4),$5,'HUMAN_UI')", [ids.organization, S, who, t, OWN.principal]);
  await tag(kim, 'Karate'); for (let i = 1; i <= 18; i += 1) await tag(kim, `T${String(i).padStart(2, '0')}`);
  await tag(kimNew, 'karate-x'); await tag(kimNew, 'Adult'); await tag(kimNew, 'Karate');
  const field = async (k, kind) => { const id = randomUUID(); await sql('INSERT INTO hon.school_contact_fields(id,organization_id,school_id,field_key,label,kind,position,created_by_principal_id) VALUES($1,$2,$3,$4,$4,$5,1,$6)', [id, ids.organization, S, k, kind, OWN.principal]); return id; };
  const shirtF = await field('shirt', 'TEXT'), startF = await field('start', 'DATE');
  const val = (who, f, v) => sql('INSERT INTO hon.school_contact_field_values(organization_id,school_id,person_id,field_id,value,updated_by_principal_id) VALUES($1,$2,$3,$4,$5,$6)', [ids.organization, S, who, f, v, OWN.principal]);
  await val(kim, startF, '2025-01-10'); await val(kimNew, startF, '2026-12-01'); await val(kimNew, shirtF, 'M');

  for (const [keep, mrg, label] of [[demoLou, lone, 'keep the sample person'], [lone, demoLou, 'merge the sample person away']]) {
    const d = (await success(() => preview(OWN, keep, mrg), `preview ${label}`)).data;
    ok(d.blockers.includes('DEMO_CONTACT'), `${label}: blocked as sample data ${JSON.stringify(d.blockers)}`);
  }
  const wrong = (await success(() => preview(OWN, kimNew, kim), 'preview keep the inquiry')).data;
  ok(wrong.blockers.includes('MERGED_HAS_STUDENT_RECORD'), 'keeping the inquiry is blocked: the student record would have to move');
  const p = (await success(() => preview(OWN, kim, kimNew), 'preview keep the student')).data;
  ok(json(p.moves) === json({ leads: 0, familyLinks: 0, billingAccounts: 0, consents: 0, conversations: 0, messages: 1, notes: 2, tasks: 1, tags: 1, fieldValues: 1, memberships: 0, attendance: 0, classes: 0, belts: 0, agreements: 0, activity: 0 })
    && json(p.stays) === json({ consents: 0, studentHistory: 0 }) && json(p.blockers) === '[]', `the plan ${JSON.stringify(p.moves)} ${JSON.stringify(p.stays)}`);
  const merged = await success(() => merge(OWN, kim, { keepVersion: p.keep.version, mergePersonId: kimNew, mergeVersion: p.merge.version, planHash: p.planHash }), 'merge');
  ok(json(merged.data.moved) === json(p.moves), 'the receipt repeats the moves');
  ok((await one('SELECT count(*)::int n FROM hon.contact_notes WHERE person_id=$1', [kim])).n === 2 && (await one('SELECT count(*)::int n FROM hon.contact_notes WHERE person_id=$1', [kimNew])).n === 0, 'notes moved');
  ok((await one('SELECT count(*)::int n FROM hon.contact_tasks WHERE person_id=$1', [kim])).n === 1, 'the task moved');
  ok((await one('SELECT count(*)::int n FROM hon.communication_messages WHERE recipient_person_id=$1', [kim])).n === 1, 'the message moved');
  const kimTags = (await sql('SELECT tag_key FROM hon.contact_tags WHERE person_id=$1 ORDER BY tag_key', [kim])).rows.map((r) => r.tag_key);
  ok(kimTags.length === 20 && kimTags.includes('adult') && !kimTags.includes('karate-x'), `one tag copied in tag order up to 20 ${kimTags.join()}`);
  ok((await one("SELECT count(*)::int n FROM hon.contact_tag_events WHERE person_id=$1 AND kind='ADDED' AND tag_key='adult'", [kim])).n === 1, 'the copied tag has an ADDED event');
  ok((await one('SELECT count(*)::int n FROM hon.contact_tags WHERE person_id=$1', [kimNew])).n === 3, 'the merged person keeps its own tags as history');
  const vals = (await sql('SELECT field_id, value FROM hon.school_contact_field_values WHERE person_id=$1 ORDER BY value', [kim])).rows;
  ok(vals.length === 2 && vals.some((v) => v.field_id === shirtF && v.value === 'M') && vals.some((v) => v.field_id === startF && v.value === '2025-01-10'), 'the missing value copied, the kept value won');
  ok(!groupOf((await success(() => dups(OWN), 'after merge')).data, kim).length, 'merged people leave the finder');
  ok((await one('SELECT count(*)::int n FROM hon.student_profiles WHERE person_id=$1', [kim])).n === 1, 'the student record never moved');
  const ev = (await sql("SELECT payload FROM hon.outbox_events WHERE organization_id=$1 AND event_type='people.duplicate_dismissed'", [ids.organization])).rows;
  ok(ev.length === 1 && !/Pat|example/.test(JSON.stringify(ev[0].payload)), 'one dismissal outbox event, ids only');

  // Database surface and the 011 section.
  const R = CRM_CLOSE_RUNTIME_ROLE;
  ok(!(await one("SELECT has_table_privilege($1,'hon.school_contact_duplicate_dismissals','SELECT,INSERT,UPDATE,DELETE') x", [R])).x, 'the runtime cannot touch the dismissals');
  const names = ['read_school_contact_duplicates', 'dismiss_school_contact_duplicate', 'school_contact_duplicate_person', 'guard_school_contact_duplicate_dismissal'];
  const fns = (await sql(`SELECT p.proname, has_function_privilege($1,p.oid,'EXECUTE') runtime, has_function_privilege('public',p.oid,'EXECUTE') public
    FROM pg_proc p WHERE p.pronamespace='hon'::regnamespace AND p.proname = ANY($2)`, [R, names])).rows;
  ok(fns.length === 4 && fns.every((f) => !f.public) && fns.filter((f) => f.runtime).map((f) => f.proname).sort().join() === names.slice(0, 2).sort().join(), 'only the two entry points are the runtime\'s');
  await assert.rejects(runtime.query('SELECT hon.school_contact_duplicate_person($1,$2,$3)', [ids.organization, S, kim]), /permission denied/); checks += 1;
  { const verify = await readFile(resolve(repo, 'infra/postgres/011_verify_supabase_hon_runtime.sql'), 'utf8');
    for (const [startMark, endMark] of [['-- Contact duplicates exact verification (0794)', '-- End contact duplicates exact verification.'],
      ['-- School contact merge and archive exact verification (C3 0523)', '-- End school contact merge and archive exact verification.']]) {
      const section = verify.split(startMark)[1]?.split(endMark)[0];
      ok(section, startMark);
      await sql(section.replace(/^[^\n]*\n/, '').replaceAll('hon_runtime', R)); checks += 1;
    } }

  console.log(`PASS: contact duplicates and the fuller merge (0794): ${checks} checks.`);
} finally {
  if (app) await app.close();
  await cleanup().catch((error) => console.error('cleanup failed', error));
  await runtime.end();
  await admin.end();
}
