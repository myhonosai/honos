/**
 * Notes and follow-up tasks on any contact (0730) over signed HTTP (HON session cookie -> HonIdentityGuard + the
 * school-person-record human guard + HonExceptionFilter -> controller -> protected definer functions on the restricted runtime role
 * with forced RLS), on the guarded disposable CRM-close fixture only. Synthetic names and example.test addresses only; nothing is sent.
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
const { HttpAdapterHost } = apiRequire('@nestjs/core');
const { issueSession, HON_SESSION_COOKIE } = await import(pathToFileURL(apiRequire.resolve('@hon/auth')).href);
const { PERSON_RECORD_HUMAN_COMMAND } = await import(pathToFileURL(apiRequire.resolve('@hon/contracts')).href);
const load = (path) => import(pathToFileURL(resolve(repo, 'apps/api/dist', path)).href);
const { RuntimeDatabaseService } = await load('foundation/runtime-database.service.js');
const { HonIdentityGuard } = await load('foundation/hon-identity.guard.js');
const { HonIdentityService } = await load('foundation/hon-identity.service.js');
const { HonExceptionFilter } = await load('observability/http-telemetry.js');
const { SchoolPersonRecordController, SchoolPersonRecordHumanGuard } = await load('people/school-person-record.controller.js');
const { SchoolPersonRecordService } = await load('people/school-person-record.service.js');

const admin = new pg.Client(targets.owner); await admin.connect(); await verifyCrmCloseProofConnection(admin, CRM_CLOSE_OWNER_ROLE);
const runtime = new pg.Client(targets.runtime); await runtime.connect(); await verifyCrmCloseProofConnection(runtime, CRM_CLOSE_RUNTIME_ROLE);
const session = { mode: 'OIDC', audience: 'hon-contact-work', secret: randomBytes(32).toString('hex') };
process.env.HON_AUTH_MODE = session.mode; process.env.HON_SESSION_AUDIENCE = session.audience; process.env.HON_SESSION_JWT_SECRET = session.secret;

const ids = Object.fromEntries(['organization', 'otherOrganization', 'schoolA', 'schoolB', 'otherSchool'].map((key) => [key, randomUUID()]));
const sql = (text, values = []) => admin.query(text, values);
let checks = 0, app, origin;
const ok = (condition, message) => { checks += 1; assert.ok(condition, message); };
const database = new RuntimeDatabaseService();

async function startApp() {
  const module = await Test.createTestingModule({ controllers: [SchoolPersonRecordController],
    providers: [SchoolPersonRecordHumanGuard, HonIdentityGuard, HonIdentityService, SchoolPersonRecordService, { provide: RuntimeDatabaseService, useValue: database }] }).compile();
  app = module.createNestApplication({ logger: false }); app.setGlobalPrefix('v1');
  app.useGlobalFilters(new HonExceptionFilter(app.get(HttpAdapterHost).httpAdapter));
  await app.listen(0, '127.0.0.1'); origin = `http://127.0.0.1:${app.getHttpServer().address().port}`; process.env.HON_PUBLIC_ORIGIN = origin;
}
function call(actor, method, path, { body, key = randomUUID(), headers = {} } = {}) {
  const payload = body === undefined ? undefined : JSON.stringify(body);
  const sent = { Cookie: `${HON_SESSION_COOKIE}=${issueSession({ externalSubject: actor.subject }, session)}`, Origin: origin, 'Sec-Fetch-Site': 'same-origin',
    'Sec-Fetch-Mode': 'same-origin', 'Sec-Fetch-Dest': 'empty', Accept: 'application/json',
    ...(method === 'POST' ? { 'Content-Type': 'application/json', 'X-Hon-Human-Command': PERSON_RECORD_HUMAN_COMMAND, ...(key ? { 'Idempotency-Key': key } : {}) } : {}), ...headers };
  return new Promise((done, fail) => {
    const request = http.request(new URL(`${origin}/v1/${path}`), { method, headers: sent }, (response) => {
      let text = ''; response.setEncoding('utf8'); response.on('data', (c) => { text += c; });
      response.on('end', () => { try { done({ status: response.statusCode, headers: response.headers, body: JSON.parse(text || '{}') }); } catch (e) { fail(e); } });
    });
    request.on('error', fail); if (payload !== undefined) request.write(payload); request.end();
  });
}
const read = (actor, personId, school = actor.school) => call(actor, 'GET', `school/schools/${school}/people/${personId}/work`);
const noteCmd = (actor, b, key) => call(actor, 'POST', 'school/people/notes', { body: b, key });
const taskCmd = (actor, b, key) => call(actor, 'POST', 'school/people/tasks', { body: b, key });
const note = (personId, action, patch = {}) => ({ schoolId: ids.schoolA, personId, action, noteId: null, expectedVersion: null, body: null, ...patch });
const task = (personId, action, patch = {}) => ({ schoolId: ids.schoolA, personId, action, taskId: null, expectedVersion: null, title: null, dueAt: null, priority: null, ...patch });
async function success(run, label) {
  const { status, body, headers } = await run();
  assert.equal(status, 200, `${label}: ${status} ${JSON.stringify(body).slice(0, 400)}`);
  ok(headers['cache-control'] === 'private, no-store', `${label}: never cached`);
  return body.data;
}
const tables = ['contact_notes', 'contact_tasks', 'audit_events', 'outbox_events', 'idempotency_records', 'people'];
const counts = async () => Object.fromEntries(await Promise.all(tables.map(async (t) => [t, (await sql(`SELECT count(*)::int n, coalesce(sum(${['contact_notes', 'contact_tasks', 'people'].includes(t) ? 'version' : '0'}),0)::int v FROM hon.${t} WHERE organization_id = ANY($1::uuid[])`, [[ids.organization, ids.otherOrganization]])).rows[0]])));
async function refused(run, status, code, label) {
  const before = await counts();
  const r = await run();
  assert.equal(r.status, status, `${label}: ${r.status} ${JSON.stringify(r.body).slice(0, 400)}`);
  if (code) assert.equal(r.body.code, code, `${label}: ${JSON.stringify(r.body)}`);
  ok(!('data' in r.body) && !/SQLSTATE|SELECT |hon\.|external_subject/.test(JSON.stringify(r.body)), `${label}: plain refusal, no data`);
  assert.deepEqual(await counts(), before, `${label}: nothing written`); checks += 1;
  return r;
}

async function cleanup() {
  const tablesWithOrg = (await sql(`SELECT c.relname FROM pg_class c JOIN pg_attribute a ON a.attrelid=c.oid AND a.attname='organization_id' AND NOT a.attisdropped
    WHERE c.relnamespace='hon'::regnamespace AND c.relkind='r' ORDER BY 1`)).rows.map((row) => row.relname);
  await sql('BEGIN');
  try {
    for (let pass = 0; pass < 10; pass += 1) {
      let failed = 0;
      for (const table of tablesWithOrg) {
        await sql('SAVEPOINT c');
        try { await sql(`ALTER TABLE hon.${table} DISABLE TRIGGER USER`); await sql(`DELETE FROM hon.${table} WHERE organization_id = ANY($1::uuid[])`, [[ids.organization, ids.otherOrganization]]);
          await sql(`ALTER TABLE hon.${table} ENABLE TRIGGER USER`); await sql('RELEASE SAVEPOINT c'); }
        catch { failed += 1; await sql('ROLLBACK TO SAVEPOINT c'); }
      }
      if (!failed) break;
    }
    const like = `contact-work-${ids.organization}-%`;
    await sql('DELETE FROM hon.principal_role_grants WHERE principal_id IN (SELECT p.id FROM hon.principals p JOIN hon.users u ON u.id=p.user_id WHERE u.external_subject LIKE $1)', [like]);
    await sql('DELETE FROM hon.principals WHERE user_id IN (SELECT id FROM hon.users WHERE external_subject LIKE $1)', [like]);
    await sql('DELETE FROM hon.users WHERE external_subject LIKE $1', [like]);
    await sql('DELETE FROM hon.schools WHERE organization_id = ANY($1::uuid[])', [[ids.organization, ids.otherOrganization]]);
    await sql('DELETE FROM hon.organizations WHERE id = ANY($1::uuid[])', [[ids.organization, ids.otherOrganization]]);
    await sql('COMMIT');
  } catch (error) { await sql('ROLLBACK'); throw error; }
}
async function role(org, permissions) {
  const id = randomUUID();
  await sql('INSERT INTO hon.roles(id,organization_id,code,name,is_system_role) VALUES($1,$2,$3,$3,false)', [id, org, `STAFF_${id.slice(0, 8)}`]);
  for (const p of permissions) await sql('INSERT INTO hon.role_permissions(role_id,organization_id,permission_code) VALUES($1,$2,$3)', [id, org, p]);
  return id;
}
async function staff(label, permissions, { org = ids.organization, school = ids.schoolA } = {}) {
  const user = randomUUID(), principal = randomUUID(), subject = `contact-work-${ids.organization}-${label}`;
  await sql("INSERT INTO hon.users(id,external_subject,email,display_name) VALUES($1,$2,$3,'Work Staff')", [user, subject, `${user}@example.test`]);
  await sql("INSERT INTO hon.principals(id,principal_type,user_id,display_name) VALUES($1,'HUMAN_USER',$2,'Work Staff')", [principal, user]);
  const grant = randomUUID();
  await sql("INSERT INTO hon.principal_role_grants(id,organization_id,school_id,principal_id,role_id,granted_by_principal_id,effective_from) VALUES($1,$2,$3,$4,$5,$4,clock_timestamp()-interval '1 day')",
    [grant, org, school, principal, await role(org, permissions)]);
  return { subject, principal, grant, org, school };
}
async function person(given, { school = ids.schoolA, org = ids.organization, email = null, phone = null } = {}) {
  const id = randomUUID();
  await sql('INSERT INTO hon.people(id,organization_id,school_id,given_name,family_name,email,phone_e164) VALUES($1,$2,$3,$4,$5,$6,$7)', [id, org, school, given, 'Work', email, phone]);
  return id;
}
let EDITOR, EDITOR2, READER, NONE, OTHER_SCHOOL, OTHER_ORG;
const people = {};
try {
  await cleanup();
  await sql("INSERT INTO hon.organizations(id,legal_name,display_name) VALUES($1,'Work Org','Work Org'),($2,'Work Other Org','Work Other Org')", [ids.organization, ids.otherOrganization]);
  await sql("INSERT INTO hon.organization_entitlements(organization_id,tier,effective_from) VALUES($1,'CORE',clock_timestamp()-interval '1 day'),($2,'CORE',clock_timestamp()-interval '1 day')", [ids.organization, ids.otherOrganization]);
  for (const [school, org, slug] of [[ids.schoolA, ids.organization, 'a'], [ids.schoolB, ids.organization, 'b'], [ids.otherSchool, ids.otherOrganization, 'o']])
    await sql("INSERT INTO hon.schools(id,organization_id,name,slug,timezone) VALUES($1,$2,$3,$4,'UTC')", [school, org, `Work ${slug}`, `work-${slug}-${school.slice(0, 8)}`]);
  EDITOR = await staff('editor', ['people.read', 'people.update']);
  EDITOR2 = await staff('editor2', ['people.read', 'people.update']);
  READER = await staff('reader', ['people.read']);
  NONE = await staff('none', ['people.update', 'billing.membership.read']);
  OTHER_SCHOOL = await staff('other-school', ['people.read', 'people.update'], { school: ids.schoolB });
  OTHER_ORG = await staff('other-org', ['people.read', 'people.update'], { org: ids.otherOrganization, school: ids.otherSchool });
  people.ana = await person('Ana');
  people.ben = await person('Ben');
  people.schoolB = await person('Bea', { school: ids.schoolB });
  people.otherOrg = await person('Oda', { school: ids.otherSchool, org: ids.otherOrganization });
  await startApp();

  // 1. Runtime ACL: three entry points only; no table privilege; private helpers refused; the 011 section passes.
  const acl = (await sql(`SELECT p.oid::regprocedure::text sig, has_function_privilege($1,p.oid,'EXECUTE') can FROM pg_proc p WHERE p.pronamespace='hon'::regnamespace
    AND p.proname IN ('guard_contact_work_rows','contact_work_json','contact_work_begin','read_school_contact_work','change_school_contact_note','change_school_contact_task') ORDER BY 1`, [CRM_CLOSE_RUNTIME_ROLE])).rows;
  ok(acl.length === 6 && acl.filter((x) => x.can).map((x) => x.sig).join() === 'hon.change_school_contact_note(text,jsonb,uuid),hon.change_school_contact_task(text,jsonb,uuid),hon.read_school_contact_work(text,uuid,uuid)', `runtime runs only the three entry points: ${JSON.stringify(acl)}`);
  for (const t of ['contact_notes', 'contact_tasks']) {
    ok(!(await sql(`SELECT has_table_privilege($1,'hon.${t}','SELECT,INSERT,UPDATE,DELETE,TRUNCATE') p`, [CRM_CLOSE_RUNTIME_ROLE])).rows[0].p, `the runtime has no privilege on ${t}`);
    await runtime.query('BEGIN'); await assert.rejects(runtime.query(`SELECT count(*) FROM hon.${t}`), /permission denied/); await runtime.query('ROLLBACK'); checks += 1;
  }
  await runtime.query('BEGIN'); await assert.rejects(runtime.query(`SELECT hon.contact_work_json($1,$2,$3,$4,true)`, [ids.organization, ids.schoolA, people.ana, EDITOR.principal]), /permission denied/); await runtime.query('ROLLBACK'); checks += 1;
  { const verify = await readFile(resolve(repo, 'infra/postgres/011_verify_supabase_hon_runtime.sql'), 'utf8');
    const section = verify.split('-- Contact notes and tasks exact verification (0730)')[1]?.split('-- End contact notes and tasks exact verification.')[0];
    ok(section, '011 section present');
    await sql(section.replace(/^[^\n]*\n/, '').replaceAll('hon_runtime', CRM_CLOSE_RUNTIME_ROLE)); checks += 1; }

  // 2. Empty read; canEdit follows live authority.
  const fresh = await success(() => read(EDITOR, people.ana), 'first read');
  // 0769: an editor also gets the staff who can take a task (name and id only); a reader gets none.
  ok(JSON.stringify({ ...fresh, assignees: undefined }) === JSON.stringify({ personId: people.ana, canEdit: true, notes: [], tasks: [] })
    && Array.isArray(fresh.assignees) && fresh.assignees.length >= 1 && fresh.assignees.every((a) => JSON.stringify(Object.keys(a)) === '["assigneeId","name"]'), `fresh ${JSON.stringify(fresh)}`);
  const readerFresh = await success(() => read(READER, people.ana), 'reader read');
  ok(readerFresh.canEdit === false && JSON.stringify(readerFresh.assignees) === '[]', 'a reader cannot edit and is not shown the staff list');

  // 3. Refusals: permission, school, organization; nothing is written.
  await refused(() => read(NONE, people.ana), 403, 'PERSON_FORBIDDEN', 'no people.read');
  await refused(() => read(OTHER_SCHOOL, people.ana), 404, 'PERSON_UNAVAILABLE', 'another school of the org');
  await refused(() => read(EDITOR, people.schoolB), 404, 'PERSON_UNAVAILABLE', 'a person of another school');
  await refused(() => read(EDITOR, people.otherOrg), 404, 'PERSON_UNAVAILABLE', 'a person of another organization');
  await refused(() => read(OTHER_ORG, people.ana, ids.schoolA), 403, 'PERSON_FORBIDDEN', 'another organization');
  await refused(() => noteCmd(READER, note(people.ana, 'ADD', { body: 'Hi' })), 403, 'PERSON_FORBIDDEN', 'a reader adding a note');
  await refused(() => taskCmd(READER, task(people.ana, 'ADD', { title: 'Call', priority: 'NORMAL' })), 403, 'PERSON_FORBIDDEN', 'a reader adding a task');
  await refused(() => noteCmd(NONE, note(people.ana, 'ADD', { body: 'Hi' })), 403, 'PERSON_FORBIDDEN', 'update without read');
  await refused(() => noteCmd(EDITOR, note(people.schoolB, 'ADD', { body: 'Hi' })), 404, 'PERSON_UNAVAILABLE', 'note on a person of another school');
  await refused(() => taskCmd(OTHER_SCHOOL, { ...task(people.ana, 'ADD', { title: 'Call', priority: 'NORMAL' }), schoolId: ids.schoolB }), 404, 'PERSON_UNAVAILABLE', 'task on a person of another school');

  // 4. Closed input, both at the API and in the database itself.
  for (const patch of [{ body: '' }, { body: '   ' }, { body: 'x'.repeat(2001) }, { body: 'bell\u0007' }, { noteId: randomUUID() }, { expectedVersion: 1 }, { action: 'EDIT' }, { extra: 1 }])
    await refused(() => noteCmd(EDITOR, note(people.ana, 'ADD', { body: 'ok', ...patch })), 400, 'PERSON_INPUT_INVALID', `bad note ${JSON.stringify(patch).slice(0, 60)}`);
  for (const patch of [{ title: '' }, { title: 'x'.repeat(121) }, { title: 'a\nb' }, { priority: 'URGENT' }, { priority: null }, { dueAt: '2026-12-03' }, { dueAt: '2026-12-03T10:00:00Z' },
    { dueAt: '2101-01-01T00:00:00.000Z' }, { taskId: randomUUID() }, { assignee: 'me' }])
    await refused(() => taskCmd(EDITOR, task(people.ana, 'ADD', { title: 'ok', priority: 'NORMAL', ...patch })), 400, 'PERSON_INPUT_INVALID', `bad task ${JSON.stringify(patch).slice(0, 60)}`);
  for (const [fn, input] of [['change_school_contact_note', { ...note(people.ana, 'ADD', { body: 'ok' }), organizationId: ids.organization }],
    ['change_school_contact_note', note(people.ana, 'ADD', { body: 'x'.repeat(2001) })], ['change_school_contact_note', note(people.ana, 'PIN', { noteId: randomUUID(), expectedVersion: 1.5 })],
    ['change_school_contact_task', task(people.ana, 'ADD', { title: 'ok', priority: 'NORMAL', dueAt: '2026-12-03T10:00:00+00:00' })],
    ['change_school_contact_task', task(people.ana, 'DONE', { taskId: randomUUID(), expectedVersion: 1, title: 'x' })]]) {
    await runtime.query('BEGIN');
    await assert.rejects(runtime.query(`SELECT hon.${fn}($1,$2::jsonb,$3::uuid)`, [EDITOR.subject, JSON.stringify(input), randomUUID()]), /PERSON_INPUT_INVALID/);
    await runtime.query('ROLLBACK'); checks += 1;
  }

  // 5. Notes: add two, pin one (pinned first, then newest first); audit keeps the body, the outbox carries ids only.
  const k1 = randomUUID(), add1 = note(people.ana, 'ADD', { body: '  Prefers evening calls.\nAsk about sparring.  ' });
  const n1 = await success(() => noteCmd(EDITOR, add1, k1), 'add note 1');
  ok(n1.work.notes.length === 1 && n1.work.notes[0].body === 'Prefers evening calls.\nAsk about sparring.' && n1.work.notes[0].mine && n1.work.notes[0].authorName === 'Work Staff' && n1.work.notes[0].version === 1, `note 1 ${JSON.stringify(n1)}`);
  const n2 = await success(() => noteCmd(EDITOR2, note(people.ana, 'ADD', { body: 'Mom asked about the summer camp.' })), 'add note 2');
  ok(n2.work.notes.map((n) => n.noteId).join() === [n2.noteId, n1.noteId].join() && n2.work.notes[1].mine === false, 'newest first, mine is per actor');
  const replay = await (async () => { const before = await counts(); const r = await success(() => noteCmd(EDITOR, add1, k1), 'replay'); assert.deepEqual(await counts(), before); checks += 1; return r; })();
  ok(JSON.stringify(replay) === JSON.stringify(n1), 'exact replay returns the first answer, writes nothing');
  await refused(() => noteCmd(EDITOR, { ...add1, body: 'Different' }, k1), 409, 'PERSON_IDEMPOTENCY_CONFLICT', 'same key, other body');
  const pinned = await success(() => noteCmd(EDITOR2, note(people.ana, 'PIN', { noteId: n1.noteId, expectedVersion: 1 })), 'pin');
  ok(pinned.work.notes[0].noteId === n1.noteId && pinned.work.notes[0].pinned && pinned.work.notes[0].version === 2, 'pinned note first');
  await refused(() => noteCmd(EDITOR, note(people.ana, 'PIN', { noteId: n1.noteId, expectedVersion: 2 })), 400, 'PERSON_UNCHANGED', 'pin twice');
  await refused(() => noteCmd(EDITOR, note(people.ana, 'UNPIN', { noteId: n1.noteId, expectedVersion: 1 })), 409, 'PERSON_VERSION_CONFLICT', 'stale version');
  await refused(() => noteCmd(EDITOR, note(people.ben, 'UNPIN', { noteId: n1.noteId, expectedVersion: 2 })), 404, 'CONTACT_NOTE_UNAVAILABLE', 'note id under another person');
  const audit = (await sql("SELECT action_code,source,actor_principal_id,next_state FROM hon.audit_events WHERE organization_id=$1 AND entity_type='CONTACT_NOTE' ORDER BY occurred_at", [ids.organization])).rows;
  ok(audit.map((a) => a.action_code).join() === 'people.note.add,people.note.add,people.note.pin' && audit.every((a) => a.source === 'HUMAN_UI') && audit[0].next_state.body === 'Prefers evening calls.\nAsk about sparring.' && audit[2].actor_principal_id === EDITOR2.principal, `audit ${JSON.stringify(audit)}`);
  const outbox = (await sql("SELECT payload FROM hon.outbox_events WHERE organization_id=$1 AND event_type='people.contact_note.changed'", [ids.organization])).rows;
  ok(outbox.length === 3 && outbox.every((o) => JSON.stringify(Object.keys(o.payload).sort()) === '["action","noteId","personId","version"]') && !/evening|camp/.test(JSON.stringify(outbox)), 'outbox carries no note text');

  // 6. Remove keeps the row (who and when), hides it, and it can no longer change; rows can never be deleted, even by the owner.
  const removed = await success(() => noteCmd(EDITOR, note(people.ana, 'REMOVE', { noteId: n1.noteId, expectedVersion: 2 })), 'remove a pinned note');
  ok(removed.work.notes.map((n) => n.noteId).join() === n2.noteId, 'removed note no longer shown');
  const kept = (await sql('SELECT body,pinned,removed_at IS NOT NULL removed,removed_by_principal_id FROM hon.contact_notes WHERE id=$1', [n1.noteId])).rows[0];
  ok(kept.removed && !kept.pinned && kept.removed_by_principal_id === EDITOR.principal && kept.body.startsWith('Prefers'), 'removed note kept with who removed it');
  await refused(() => noteCmd(EDITOR, note(people.ana, 'PIN', { noteId: n1.noteId, expectedVersion: 3 })), 404, 'CONTACT_NOTE_UNAVAILABLE', 'a removed note cannot change');
  await sql('BEGIN'); await assert.rejects(sql('UPDATE hon.contact_notes SET pinned=true WHERE id=$1', [n1.noteId])); await sql('ROLLBACK'); checks += 1;

  // 7. Tasks: add (due, priority), edit, done, reopen, cancel; open first by due time; version and state rules.
  const due = '2026-12-10T17:30:00.000Z';
  const t1 = await success(() => taskCmd(EDITOR, task(people.ana, 'ADD', { title: '  Call about the trial class ', dueAt: due, priority: 'HIGH' })), 'add task');
  ok(t1.work.tasks[0].title === 'Call about the trial class' && t1.work.tasks[0].dueAt === due && t1.work.tasks[0].status === 'OPEN' && t1.work.tasks[0].closedAt === null
    && t1.work.tasks[0].assigneeId === null && t1.work.tasks[0].assigneeName === null, `task ${JSON.stringify(t1)}`);
  const t2 = await success(() => taskCmd(EDITOR, task(people.ana, 'ADD', { title: 'Send the uniform size chart', priority: 'LOW' })), 'add task without due');
  ok(t2.work.tasks.map((t) => t.taskId).join() === [t1.taskId, t2.taskId].join(), 'dated task first, undated last');
  await refused(() => taskCmd(EDITOR, task(people.ana, 'EDIT', { taskId: t1.taskId, expectedVersion: 1, title: 'Call about the trial class', dueAt: due, priority: 'HIGH' })), 400, 'PERSON_UNCHANGED', 'edit unchanged');
  const edited = await success(() => taskCmd(EDITOR2, task(people.ana, 'EDIT', { taskId: t1.taskId, expectedVersion: 1, title: 'Call about the trial class', dueAt: null, priority: 'NORMAL' })), 'edit');
  ok(edited.work.tasks.find((t) => t.taskId === t1.taskId).version === 2 && edited.work.tasks.find((t) => t.taskId === t1.taskId).dueAt === null, 'edited');
  const done = await success(() => taskCmd(EDITOR2, task(people.ana, 'DONE', { taskId: t1.taskId, expectedVersion: 2 })), 'done');
  const d = done.work.tasks.find((t) => t.taskId === t1.taskId);
  ok(d.status === 'DONE' && d.closedAt && done.work.tasks[0].taskId === t2.taskId, 'done task after the open one');
  await refused(() => taskCmd(EDITOR, task(people.ana, 'DONE', { taskId: t1.taskId, expectedVersion: 3 })), 400, 'PERSON_UNCHANGED', 'done twice');
  await refused(() => taskCmd(EDITOR, task(people.ana, 'EDIT', { taskId: t1.taskId, expectedVersion: 3, title: 'x', priority: 'LOW' })), 400, 'PERSON_UNCHANGED', 'a closed task is not edited');
  await refused(() => taskCmd(EDITOR, task(people.ana, 'REOPEN', { taskId: t1.taskId, expectedVersion: 2 })), 409, 'PERSON_VERSION_CONFLICT', 'stale reopen');
  await refused(() => taskCmd(EDITOR, task(people.ben, 'REOPEN', { taskId: t1.taskId, expectedVersion: 3 })), 404, 'CONTACT_TASK_UNAVAILABLE', 'task id under another person');
  const reopened = await success(() => taskCmd(EDITOR, task(people.ana, 'REOPEN', { taskId: t1.taskId, expectedVersion: 3 })), 'reopen');
  ok(reopened.work.tasks.find((t) => t.taskId === t1.taskId).status === 'OPEN' && reopened.work.tasks.find((t) => t.taskId === t1.taskId).closedAt === null, 'reopened');
  const cancelled = await success(() => taskCmd(EDITOR, task(people.ana, 'CANCEL', { taskId: t2.taskId, expectedVersion: 1 })), 'cancel');
  ok(cancelled.work.tasks.find((t) => t.taskId === t2.taskId).status === 'CANCELLED', 'cancelled');
  const taskAudit = (await sql("SELECT action_code FROM hon.audit_events WHERE organization_id=$1 AND entity_type='CONTACT_TASK' ORDER BY occurred_at", [ids.organization])).rows.map((a) => a.action_code);
  ok(taskAudit.join() === 'people.task.add,people.task.add,people.task.edit,people.task.done,people.task.reopen,people.task.cancel', `task audit ${taskAudit}`);
  const taskOutbox = (await sql("SELECT payload FROM hon.outbox_events WHERE organization_id=$1 AND event_type='people.contact_task.changed'", [ids.organization])).rows;
  ok(taskOutbox.length === 6 && !/trial|uniform/.test(JSON.stringify(taskOutbox)), 'task outbox carries no title');
  await sql('BEGIN'); await assert.rejects(sql("UPDATE hon.contact_tasks SET status='DONE' WHERE id=$1", [t1.taskId])); await sql('ROLLBACK'); checks += 1;
  for (const t of ['contact_notes', 'contact_tasks']) {
    await sql('BEGIN'); await assert.rejects(sql(`DELETE FROM hon.${t} WHERE organization_id=$1`, [ids.organization]), /CONTACT_WORK_ROWS_ARE_KEPT/); await sql('ROLLBACK'); checks += 1;
    // 0769: contact_task_emails references contact_tasks, so Postgres refuses a plain TRUNCATE of tasks before the trigger runs.
    await sql('BEGIN'); await assert.rejects(sql(`TRUNCATE hon.${t}`), t === 'contact_tasks' ? /CONTACT_WORK_ROWS_ARE_KEPT|referenced in a foreign key/ : /CONTACT_WORK_ROWS_ARE_KEPT/); await sql('ROLLBACK'); checks += 1;
    if (t === 'contact_tasks') { await sql('BEGIN'); await assert.rejects(sql(`TRUNCATE hon.${t} CASCADE`), /CONTACT_WORK_ROWS_ARE_KEPT|CONTACT_TASK_EMAIL_IMMUTABLE/); await sql('ROLLBACK'); checks += 1; }
  }

  // 8. Another person and another school see none of it; the reader sees all of it read-only.
  ok((await success(() => read(EDITOR, people.ben), 'ben')).notes.length === 0, 'another person has no notes');
  const asReader = await success(() => read(READER, people.ana), 'reader');
  ok(asReader.notes.length === 1 && asReader.tasks.length === 2 && asReader.canEdit === false, 'reader sees notes and tasks');
  ok((await sql('SELECT count(*)::int n FROM hon.contact_notes WHERE organization_id=$1', [ids.otherOrganization])).rows[0].n === 0, 'nothing in the other organization');

  // 9. Authority lost: an expired grant, or paid access ending, refuses reads, writes and replays.
  const k9 = randomUUID(), add9 = note(people.ana, 'ADD', { body: 'Before the grant ended.' });
  await success(() => noteCmd(EDITOR, add9, k9), 'note before expiry');
  await sql('UPDATE hon.principal_role_grants SET effective_until=clock_timestamp() WHERE id=$1', [EDITOR.grant]);
  await refused(() => noteCmd(EDITOR, add9, k9), 403, 'PERSON_FORBIDDEN', 'replay after the grant ended');
  await refused(() => taskCmd(EDITOR, task(people.ana, 'ADD', { title: 'x', priority: 'LOW' })), 403, 'PERSON_FORBIDDEN', 'expired grant');
  await sql('UPDATE hon.principal_role_grants SET effective_until=NULL WHERE id=$1', [EDITOR.grant]);
  await sql('UPDATE hon.organization_entitlements SET effective_until=clock_timestamp() WHERE organization_id=$1', [ids.organization]);
  await refused(() => read(EDITOR, people.ana), 403, 'PERSON_FORBIDDEN', 'paid access ended');
  // 10. Sample data removal (0459 D4): notes and tasks on a sample contact go with it inside the removal transaction (the same
  // collect and delete steps remove_school_demo_data runs); a real contact's rows still refuse DELETE, and TRUNCATE stays refused.
  await sql('UPDATE hon.organization_entitlements SET effective_until=NULL WHERE organization_id=$1', [ids.organization]);
  people.sample = await person('Sample');
  const sampleNote = (await success(() => noteCmd(EDITOR, note(people.sample, 'ADD', { body: 'Test note on a sample student.' })), 'note on a sample contact')).noteId;
  const sampleTask = (await success(() => taskCmd(EDITOR, task(people.sample, 'ADD', { title: 'Test task on a sample student', priority: 'LOW' })), 'task on a sample contact')).taskId;
  const set = randomUUID();
  await sql("INSERT INTO hon.school_demo_data_sets(id,organization_id,school_id,status,counts,loaded_by_principal_id) VALUES($1,$2,$3,'LOADED','{}'::jsonb,$4)", [set, ids.organization, ids.schoolA, EDITOR.principal]);
  await sql("INSERT INTO hon.school_demo_data_rows(table_name,row_id,set_id,organization_id,school_id,origin) VALUES('people',$1,$2,$3,$4,'LOADED')", [people.sample, set, ids.organization, ids.schoolA]);
  await sql('BEGIN');
  try {
    await sql("UPDATE hon.school_demo_data_sets SET status='REMOVING',version=version+1,removing_xact=pg_current_xact_id()::text WHERE id=$1", [set]);
    const dependents = (await sql('SELECT hon.school_demo_data_collect($1,$2,$3) n', [set, ids.organization, ids.schoolA])).rows[0].n;
    const deleted = (await sql('SELECT hon.school_demo_data_delete($1) d', [set])).rows[0].d;
    ok(dependents >= 2 && deleted.contact_notes === 1 && deleted.contact_tasks === 1 && deleted.people === 1, `sample removal took the note and task: ${dependents} ${JSON.stringify(deleted)}`);
    await sql('DELETE FROM hon.school_demo_data_rows WHERE set_id=$1', [set]);
    await sql("UPDATE hon.school_demo_data_sets SET status='REMOVED',version=version+1,removing_xact=NULL,removed_at=clock_timestamp(),removed_by_principal_id=$2,removed_counts='{}'::jsonb WHERE id=$1", [set, EDITOR.principal]);
    await sql('COMMIT');
  } catch (error) { await sql('ROLLBACK'); throw error; }
  ok((await sql('SELECT (SELECT count(*) FROM hon.contact_notes WHERE id=$1)+(SELECT count(*) FROM hon.contact_tasks WHERE id=$2) n', [sampleNote, sampleTask])).rows[0].n === '0', 'sample note and task are gone');
  ok((await sql('SELECT count(*)::int n FROM hon.contact_notes WHERE id=$1', [n2.noteId])).rows[0].n === 1, 'real notes untouched');
  await sql('BEGIN'); await assert.rejects(sql('DELETE FROM hon.contact_notes WHERE id=$1', [n2.noteId]), /CONTACT_WORK_ROWS_ARE_KEPT/); await sql('ROLLBACK'); checks += 1;
  await sql('BEGIN'); await assert.rejects(sql('TRUNCATE hon.contact_tasks'), /CONTACT_WORK_ROWS_ARE_KEPT|referenced in a foreign key/); await sql('ROLLBACK'); checks += 1;
  console.log(`PASS: contact notes and tasks (0730), ${checks} checks.`);
} finally {
  await app?.close();
  await cleanup().catch((error) => console.error('cleanup failed', error.message));
  await runtime.end(); await admin.end();
}
