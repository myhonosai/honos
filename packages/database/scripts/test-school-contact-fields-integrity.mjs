/**
 * Contact custom fields proof (0793) over signed HTTP (HON session cookie -> HonIdentityGuard + per-command human UI guard +
 * global ValidationPipe + HonExceptionFilter -> SchoolContactFieldsController -> protected definer functions on the restricted
 * runtime role with forced RLS), on the guarded disposable CRM-close fixture only. Synthetic names only; nothing is sent.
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
const { SchoolContactFieldsController } = await load('people/school-contact-fields.controller.js');
const { SchoolContactFieldsService } = await load('people/school-contact-fields.service.js');
const { SchoolContactsController } = await load('people/school-contacts.controller.js');
const { SchoolContactsService } = await load('people/school-contacts.service.js');

const admin = new pg.Client(targets.owner);
await admin.connect();
await verifyCrmCloseProofConnection(admin, CRM_CLOSE_OWNER_ROLE);
const runtime = new pg.Client(targets.runtime);
await runtime.connect();
await verifyCrmCloseProofConnection(runtime, CRM_CLOSE_RUNTIME_ROLE);

const session = { mode: 'OIDC', audience: 'hon-school-contact-fields', secret: randomBytes(32).toString('hex') };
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
    controllers: [SchoolContactFieldsController, SchoolContactsController],
    providers: [HonIdentityGuard, HonIdentityService, SchoolContactFieldsService, SchoolContactsService, { provide: RuntimeDatabaseService, useValue: database }],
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
    await sql('DELETE FROM hon.hq_operator_grants WHERE principal_id IN (SELECT p.id FROM hon.principals p JOIN hon.users u ON u.id=p.user_id WHERE u.external_subject LIKE $1)', [`fields-${ids.organization}-%`]);
    await sql('DELETE FROM hon.principal_role_grants WHERE principal_id IN (SELECT p.id FROM hon.principals p JOIN hon.users u ON u.id=p.user_id WHERE u.external_subject LIKE $1)', [`fields-${ids.organization}-%`]);
    await sql('DELETE FROM hon.principals WHERE user_id IN (SELECT id FROM hon.users WHERE external_subject LIKE $1)', [`fields-${ids.organization}-%`]);
    await sql('DELETE FROM hon.users WHERE external_subject LIKE $1', [`fields-${ids.organization}-%`]);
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
  const user = randomUUID(), principal = randomUUID(), subject = `fields-${ids.organization}-${label}`;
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

let OWN, EDITOR, READER, MIXED, OTHER_SCHOOL, OUTSIDER;

async function seed() {
  await sql("INSERT INTO hon.organizations(id,legal_name,display_name) VALUES($1,'Fields Org','Fields Org'),($2,'Fields Other Org','Fields Other Org')", orgs());
  await sql("INSERT INTO hon.organization_entitlements(organization_id,tier,effective_from) VALUES($1,'CORE',clock_timestamp()-interval '1 day'),($2,'CORE',clock_timestamp()-interval '1 day')", orgs());
  for (const [school, org, slug] of [[ids.schoolA, ids.organization, 'a'], [ids.schoolB, ids.organization, 'b'], [ids.otherSchool, ids.otherOrganization, 'o']]) {
    await sql('INSERT INTO hon.schools(id,organization_id,name,slug,timezone) VALUES($1,$2,$3,$4,$5)', [school, org, `Fields ${slug}`, `fields-${slug}-${school.slice(0, 8)}`, LA]);
  }
  OWN = await staff('owner', [await role(ids.organization, allPermissions, 'OWNER')]);
  EDITOR = await staff('editor', [await role(ids.organization, ['people.read', 'people.update'])]);
  READER = await staff('reader', [await role(ids.organization, ['people.read'])]);
  MIXED = await staff('mixed', [await role(ids.organization, ['people.read']), await role(ids.organization, ['people.read', 'people.update'], 'PARENT_PORTAL')]);
  OTHER_SCHOOL = await staff('other-school', [await role(ids.organization, allPermissions)], { school: ids.schoolB });
  OUTSIDER = await staff('outsider', [await role(ids.otherOrganization, allPermissions)], { org: ids.otherOrganization, school: ids.otherSchool });
}
const person = async (org, school, given, family) => { const id = randomUUID(); await sql('INSERT INTO hon.people(id,organization_id,school_id,given_name,family_name) VALUES($1,$2,$3,$4,$5)', [id, org, school, given, family]); return id; };
const version = async (id) => (await sql('SELECT version FROM hon.people WHERE id=$1', [id])).rows[0].version;
const one = async (text, values) => (await sql(text, values)).rows[0];
const key = () => `k-${randomUUID()}`;
const fields = (actor, extra = {}) => call(actor, '/contact-fields', { command: 'people.contact_field.read', ...extra });
const save = (actor, body, k = key(), extra = {}) => call(actor, '/contact-fields', { method: 'POST', command: 'people.contact_field.save', key: k, body, ...extra });
const values = (actor, p, extra = {}) => call(actor, `/contacts/${p}/field-values`, { command: 'people.contact_field.read', ...extra });
const setValues = (actor, p, body, k = key(), extra = {}) => call(actor, `/contacts/${p}/field-values`, { method: 'POST', command: 'people.contact_field.values', key: k, body, ...extra });
const newField = (over = {}) => ({ fieldId: null, expectedVersion: 0, key: 'shirt_size', label: 'Shirt size', kind: 'CHOICE', choices: ['S', 'M', 'L'], position: 1, archived: false, ...over });

try {
  await cleanup();
  await seed();
  await startApp();
  const kim = await person(ids.organization, ids.schoolA, 'Kim', 'Fields');
  const bo = await person(ids.organization, ids.schoolB, 'Bo', 'Other');
  const otherOrgPerson = await person(ids.otherOrganization, ids.otherSchool, 'Oz', 'Outside');

  // F3: an empty school reads an empty list; canEdit follows people.update.
  let list = (await success(() => fields(OWN), 'owner reads fields')).data;
  ok(list.fields.length === 0 && list.canEdit === true, 'no fields yet; the owner may edit');
  ok((await success(() => fields(READER), 'reader reads fields')).data.canEdit === false, 'people.read alone may not edit');

  // F1 + F4: create fields of every kind.
  const k1 = key();
  const shirt = (await success(() => save(OWN, newField(), k1), 'create a choice field')).data;
  ok(shirt.key === 'shirt_size' && shirt.version === 1 && shirt.choices.join() === 'S,M,L' && !shirt.archived, 'the choice field is created at version 1');
  const replay = await success(() => save(OWN, newField(), k1), 'replay the create');
  ok(replay.meta.replayed === true && replay.data.fieldId === shirt.fieldId, 'the same key replays the same field');
  await refused(() => save(OWN, newField({ label: 'Other' }), k1), 409, 'IDEMPOTENCY_KEY_REUSED', 'a reused key with another body');
  const belt = (await success(() => save(EDITOR, newField({ key: 'start_date', label: 'Start date', kind: 'DATE', choices: [], position: 2 })), 'editor creates a date field')).data;
  const age = (await success(() => save(OWN, newField({ key: 'age', label: 'Age', kind: 'NUMBER', choices: [], position: 3 })), 'number field')).data;
  const photo = (await success(() => save(OWN, newField({ key: 'photo_ok', label: 'Photo OK', kind: 'YES_NO', choices: [], position: 4 })), 'yes/no field')).data;
  const note = (await success(() => save(OWN, newField({ key: 'note', label: 'Note', kind: 'TEXT', choices: [], position: 5 })), 'text field')).data;
  await refused(() => save(OWN, newField({ label: 'Another' })), 409, 'CONTACT_FIELD_KEY_TAKEN', 'a key is used once per school');
  await refused(() => save(OWN, newField({ key: 'shirt2', label: 'SHIRT SIZE' })), 409, 'CONTACT_FIELD_LABEL_TAKEN', 'a label is used once per school, case ignored');
  await refused(() => save(READER, newField({ key: 'x1', label: 'X1' })), 403, null, 'people.read alone cannot create');
  await refused(() => save(MIXED, newField({ key: 'x2', label: 'X2' })), 403, null, 'people.update from a family role does not count');
  for (const bad of [newField({ key: 'Bad' }), newField({ key: 'x3', label: 'X3', kind: 'TEXT' }), newField({ key: 'x4', label: '{{x}}' }), newField({ key: 'x5', label: 'X5', archived: true }),
    newField({ key: 'x6', label: 'X6', choices: ['a', 'A'] }), { ...newField({ key: 'x7', label: 'X7' }), extra: 1 }]) {
    await refused(() => save(OWN, bad), 400, 'VALIDATION_FAILED', `refused field ${JSON.stringify(bad).slice(0, 80)}`);
  }
  ok((await one('SELECT count(*)::int n FROM hon.school_contact_fields WHERE school_id=$1', [ids.schoolA])).n === 5, 'only the five valid fields exist');

  // Other schools see nothing of school A.
  ok((await success(() => fields(OTHER_SCHOOL), 'school B reads')).data.fields.length === 0, 'school B sees none of school A fields');
  ok((await success(() => fields(OUTSIDER), 'other org reads')).data.fields.length === 0, 'another organization sees none');
  await refused(() => fields(OWN, { school: ids.schoolB }), 403, null, 'a route school the session has no grant for');
  await refused(() => fields(OWN, { organization: ids.otherOrganization }), 403, null, 'a route organization that is not the session');

  // F2: values of one contact, checked against the kind, at the shown version.
  let v = (await success(() => values(OWN, kim), 'read empty values')).data;
  ok(v.personId === kim && v.values.length === 0 && v.version === await version(kim), 'no values yet, with the contact version');
  const k2 = key();
  const set1 = await success(() => setValues(EDITOR, kim, { version: v.version, values: { shirt_size: 'M', start_date: '2026-09-01', age: '9', photo_ok: 'YES', note: 'Likes kicks' } }, k2), 'set five values');
  ok(set1.data.version === v.version + 1 && set1.data.changed.length === 5, 'the contact version goes up by one and all five changed');
  ok((await success(() => setValues(EDITOR, kim, { version: v.version, values: { shirt_size: 'M', start_date: '2026-09-01', age: '9', photo_ok: 'YES', note: 'Likes kicks' } }, k2), 'replay values')).meta.replayed, 'the same key replays');
  v = (await success(() => values(READER, kim), 'reader reads values')).data;
  ok(v.values.map((x) => `${x.key}=${x.value}`).join() === 'shirt_size=M,start_date=2026-09-01,age=9,photo_ok=YES,note=Likes kicks', 'values read back in field order');
  await refused(() => setValues(EDITOR, kim, { version: v.version - 1, values: { note: 'Old' } }), 409, 'SCHOOL_CONTACT_VERSION_CONFLICT', 'a stale contact version');
  for (const [k, bad] of [['shirt_size', 'XL'], ['start_date', '2026-02-30'], ['age', 'nine'], ['photo_ok', 'yes']]) {
    const r = await call(EDITOR, `/contacts/${kim}/field-values`, { method: 'POST', command: 'people.contact_field.values', key: key(), body: { version: v.version, values: { [k]: bad } } });
    ok(r.status === 400 && r.body.code === 'CONTACT_FIELD_VALUE_INVALID' && r.body.key === k, `${k}=${bad} does not fit the field`);
  }
  await refused(() => setValues(EDITOR, kim, { version: v.version, values: { nope: 'x' } }), 404, 'CONTACT_FIELD_NOT_FOUND', 'an unknown field key');
  await refused(() => setValues(READER, kim, { version: v.version, values: { note: 'x' } }), 403, null, 'people.read alone cannot set values');
  await refused(() => setValues(OTHER_SCHOOL, kim, { version: v.version, values: { note: 'x' } }), 404, 'SCHOOL_CONTACT_NOT_FOUND', 'school B cannot write a school A contact');
  await refused(() => values(OTHER_SCHOOL, kim), 404, 'SCHOOL_CONTACT_NOT_FOUND', 'school B cannot read a school A contact');
  await refused(() => values(OWN, otherOrgPerson), 404, 'SCHOOL_CONTACT_NOT_FOUND', 'another organization contact is not found');
  { const boVersion = await version(bo);
  await refused(() => setValues(OTHER_SCHOOL, bo, { version: boVersion, values: { note: 'x' } }), 404, 'CONTACT_FIELD_NOT_FOUND', 'school A fields are not school B fields'); }
  const cleared = await success(() => setValues(EDITOR, kim, { version: v.version, values: { note: null } }), 'clear a value');
  ok(cleared.data.changed.join() === 'note', 'only the cleared key changed');
  v = (await success(() => values(OWN, kim), 'read after clear')).data;
  ok(!v.values.some((x) => x.key === 'note') && v.values.length === 4, 'the cleared value is gone');

  // Changing a field: label and choices at the shown version; key and kind never change; a used choice stays.
  await refused(() => save(OWN, { ...newField({ choices: ['S', 'L'] }), fieldId: shirt.fieldId, expectedVersion: 1 }), 409, 'CONTACT_FIELD_CHOICE_IN_USE', 'a choice still used cannot be removed');
  await refused(() => save(OWN, { ...newField({ kind: 'TEXT', choices: [] }), fieldId: shirt.fieldId, expectedVersion: 1 }), 400, 'VALIDATION_FAILED', 'the kind never changes');
  await refused(() => save(OWN, { ...newField({ key: 'shirt' }), fieldId: shirt.fieldId, expectedVersion: 1 }), 400, 'VALIDATION_FAILED', 'the key never changes');
  const renamed = (await success(() => save(OWN, { ...newField({ label: 'Uniform size', choices: ['S', 'M', 'L', 'XL'] }), fieldId: shirt.fieldId, expectedVersion: 1 }), 'rename and add a choice')).data;
  ok(renamed.version === 2 && renamed.label === 'Uniform size' && renamed.choices.length === 4, 'the field changed at version 2');
  await refused(() => save(OWN, { ...newField({ label: 'Stale' }), fieldId: shirt.fieldId, expectedVersion: 1 }), 409, 'CONTACT_FIELD_VERSION_CONFLICT', 'a stale field version');
  await refused(() => save(OTHER_SCHOOL, { ...newField({ label: 'Hijack' }), fieldId: shirt.fieldId, expectedVersion: 2 }), 404, 'CONTACT_FIELD_NOT_FOUND', 'school B cannot change a school A field');

  // Retiring a field keeps its values but hides them; restoring shows them again.
  const retired = (await success(() => save(OWN, { ...newField({ key: 'age', label: 'Age', kind: 'NUMBER', choices: [], position: 3, archived: true }), fieldId: age.fieldId, expectedVersion: 1 }), 'retire a field')).data;
  ok(retired.archived, 'the field is retired');
  v = (await success(() => values(OWN, kim), 'read after retire')).data;
  ok(!v.values.some((x) => x.key === 'age'), 'a retired field value is not shown');
  ok((await one('SELECT count(*)::int n FROM hon.school_contact_field_values WHERE field_id=$1', [age.fieldId])).n === 1, 'the retired field value is kept');
  await refused(() => setValues(OWN, kim, { version: v.version, values: { age: '10' } }), 404, 'CONTACT_FIELD_NOT_FOUND', 'a retired field takes no values');
  list = (await success(() => fields(OWN), 'list after retire')).data;
  ok(list.fields.at(-1).key === 'age' && list.fields.at(-1).archived, 'retired fields are listed last');
  await success(() => save(OWN, { ...newField({ key: 'age', label: 'Age', kind: 'NUMBER', choices: [], position: 3 }), fieldId: age.fieldId, expectedVersion: 2 }), 'restore a field');
  ok((await success(() => values(OWN, kim), 'read after restore')).data.values.some((x) => x.key === 'age' && x.value === '9'), 'restoring shows the kept value');

  // 0804 P1: {{field.<key>}} merge tags fill per contact (Yes/No, dates in words); unknown, retired or empty fill as nothing.
  const lee = await person(ids.organization, ids.schoolA, 'Lee', 'Fields');
  { const leeVersion = await version(lee);
  await success(() => setValues(EDITOR, lee, { version: leeVersion, values: { shirt_size: 'L', photo_ok: 'NO', age: '12.0' } }), 'set Lee values'); }
  const fill = async (text, who, school = ids.schoolA) => (await one('SELECT hon.school_merge_fill($1,$2,$3,$4) t', [text, ids.organization, school, who])).t;
  ok(await fill('Size {{field.shirt_size}}, starts {{ field.start_date }}, photos {{field.photo_ok}}, age {{field.age}}|{{field.note}}|{{field.nope}}', kim)
    === 'Size M, starts Sep 1, 2026, photos Yes, age 9||', 'field tags fill from the contact values');
  ok(await fill('{{field.photo_ok}} {{field.shirt_size}} {{field.shirt_size}}', lee) === 'No L L', 'each tag fills, a repeated tag too');
  ok(await fill('Plain text', kim) === 'Plain text' && await fill('{{first_name}} {{field.Bad}}', kim) === '{{first_name}} {{field.Bad}}', 'other text is left as written');
  ok(await fill('[{{field.shirt_size}}]', bo, ids.schoolB) === '[]', 'school B has no such field: nothing');
  await sql('UPDATE hon.school_contact_fields SET archived_at=now() WHERE id=$1', [photo.fieldId]);
  ok(await fill('[{{field.photo_ok}}]', kim) === '[]', 'a retired field fills as nothing');
  await sql('UPDATE hon.school_contact_fields SET archived_at=NULL WHERE id=$1', [photo.fieldId]);
  ok((await one('SELECT hon.school_blast_text_ok(to_jsonb($1::text),1,200) x', ['Size {{field.shirt_size}}'])).x, 'a blast accepts a field tag');
  ok(!(await one('SELECT hon.school_blast_text_ok(to_jsonb($1::text),1,200) x', ['Size {{field.Shirt}}'])).x, 'a blast refuses a tag that is not a field key');
  ok((await one('SELECT hon.school_template_tags_ok($1) x', ['Size {{ field.shirt_size }}'])).x && !(await one('SELECT hon.school_template_tags_ok($1) x', ['{{field.}}'])).x, 'templates accept field tags only of the key shape');
  ok((await one('SELECT hon.automation_text(to_jsonb($1::text),1,200,true) x', ['Size {{field.shirt_size}}'])).x
    && !(await one('SELECT hon.automation_text(to_jsonb($1::text),1,200,false) x', ['Size {{field.shirt_size}}'])).x, 'automation text takes field tags only where merge tags are allowed');
  // The 0732/0738 trigger fills them per recipient in a blast message row.
  const msg = (await one(`INSERT INTO hon.communication_messages(organization_id,school_id,recipient_person_id,channel,content,origin_kind,origin_id,created_by_principal_id)
    VALUES($1,$2,$3,'SMS',$4,'CAMPAIGN',gen_random_uuid(),$5) RETURNING content`, [ids.organization, ids.schoolA, lee, 'Hi! Uniform {{field.shirt_size}}, photos {{field.photo_ok}}', OWN.principal])).content;
  ok(msg === 'Hi! Uniform L, photos No', `a blast row is filled per recipient: ${msg}`);
  ok((await one(`INSERT INTO hon.communication_messages(organization_id,school_id,recipient_person_id,channel,content,origin_kind,created_by_principal_id)
    VALUES($1,$2,$3,'SMS',$4,'STAFF',$5) RETURNING content`, [ids.organization, ids.schoolA, lee, 'Typed {{field.shirt_size}}', OWN.principal])).content === 'Typed {{field.shirt_size}}', 'a staff row is never rewritten');

  // 0804 P2: the contacts list filters by a custom field (any value, or one value); the cursor is signed to it.
  const listed = async (query, actor = READER) => {
    const qs = new URLSearchParams(query).toString();
    const body = await success(() => call(actor, `/contacts?${qs}`, { command: 'people.school-contacts' }), `list ${qs}`);
    return body.data.rows.map((row) => row.personId).sort().join();
  };
  const both = [kim, lee].sort().join();
  ok(await listed({ fieldId: shirt.fieldId }) === both, 'any value: both contacts with a shirt size');
  ok(await listed({ fieldId: shirt.fieldId, fieldValue: 'm' }) === kim, 'a choice, case ignored');
  ok(await listed({ fieldId: photo.fieldId, fieldValue: 'no' }) === lee, 'yes/no, case ignored');
  ok(await listed({ fieldId: age.fieldId, fieldValue: '12' }) === lee, 'a number compares as a number (12 = 12.0)');
  ok(await listed({ fieldId: belt.fieldId, fieldValue: '2026-09-01' }) === kim, 'a date');
  ok(await listed({ fieldId: note.fieldId }) === '', 'a field nobody filled: nobody');
  for (const [query, label] of [[{ fieldId: shirt.fieldId, fieldValue: 'XXL' }, 'a choice that is not one'], [{ fieldId: belt.fieldId, fieldValue: '2026-02-30' }, 'a day that does not exist'],
    [{ fieldId: age.fieldId, fieldValue: 'nine' }, 'a number that is not one'], [{ fieldValue: 'M' }, 'a value without a field'], [{ fieldId: randomUUID() }, 'an unknown field']]) {
    await refused(() => call(READER, `/contacts?${new URLSearchParams(query)}`, { command: 'people.school-contacts' }), 400, 'VALIDATION_FAILED', label);
  }
  await refused(() => call(OTHER_SCHOOL, `/contacts?fieldId=${shirt.fieldId}`, { command: 'people.school-contacts' }), 400, 'VALIDATION_FAILED', 'school B cannot filter by a school A field');
  await sql('UPDATE hon.school_contact_fields SET archived_at=now() WHERE id=$1', [photo.fieldId]);
  await refused(() => call(READER, `/contacts?fieldId=${photo.fieldId}`, { command: 'people.school-contacts' }), 400, 'VALIDATION_FAILED', 'a retired field is not a filter');
  await sql('UPDATE hon.school_contact_fields SET archived_at=NULL WHERE id=$1', [photo.fieldId]);

  // 30 active fields at most.
  for (let i = 6; i <= 30; i += 1) await success(() => save(OWN, newField({ key: `f${i}`, label: `Field ${i}`, kind: 'TEXT', choices: [], position: i })), `field ${i}`);
  await refused(() => save(OWN, newField({ key: 'f31', label: 'Field 31', kind: 'TEXT', choices: [], position: 30 })), 409, 'CONTACT_FIELDS_FULL', 'the 31st active field');

  // Closed requests and the browser-command guard.
  await refused(() => save(OWN, newField({ key: 'g1', label: 'G1' }), ''), 409, 'IDEMPOTENCY_KEY_REQUIRED', 'a write needs a key');
  await refused(() => fields(OWN, { key: 'k' }), 409, 'IDEMPOTENCY_KEY_NOT_ACCEPTED', 'a read takes no key');
  await refused(() => save(OWN, newField({ key: 'g2', label: 'G2' }), key(), { command: 'people.contact_field.values' }), 403, null, 'the wrong browser command');
  await refused(() => save(OWN, newField({ key: 'g3', label: 'G3' }), key(), { headers: { 'Sec-Fetch-Site': 'cross-site' } }), 403, null, 'a cross-site call');
  await refused(() => setValues(OWN, kim, { version: 1, values: { note: 'x' } }, key(), { headers: { 'X-HON-Source': 'AI_AGENT' } }), 403, null, 'a delegated source header');

  // Audit and outbox for each write.
  ok((await one("SELECT count(*)::int n FROM hon.audit_events WHERE organization_id=$1 AND action_code='people.contact_field.save'", [ids.organization])).n >= 32, 'every field save is audited');
  ok((await one("SELECT count(*)::int n FROM hon.outbox_events WHERE organization_id=$1 AND event_type='people.contact_field.values_changed' AND aggregate_id=$2", [ids.organization, kim])).n === 2, 'each value change has one outbox event');

  // Database surface: private tables, four runtime entry points, the 011 verification block.
  const R = CRM_CLOSE_RUNTIME_ROLE;
  for (const t of ['hon.school_contact_fields', 'hon.school_contact_field_values']) {
    ok(!(await one('SELECT has_table_privilege($1,$2,\'SELECT,INSERT,UPDATE,DELETE\') x', [R, t])).x, `the runtime cannot touch ${t}`);
    ok((await one('SELECT relforcerowsecurity x FROM pg_class WHERE oid=$1::regclass', [t])).x, `${t} forces row security`);
  }
  const names = ['read_school_contact_fields', 'read_school_contact_field_values', 'save_school_contact_field', 'set_school_contact_field_values', 'school_contact_field_line_ok',
    'school_contact_field_value_ok', 'require_school_contact_fields_writer', 'school_contact_field_json', 'school_contact_fields_can_write'];
  const fns = (await sql(`SELECT p.proname, has_function_privilege($1,p.oid,'EXECUTE') runtime, has_function_privilege('public',p.oid,'EXECUTE') public
    FROM pg_proc p WHERE p.pronamespace='hon'::regnamespace AND p.proname = ANY($2)`, [R, names])).rows;
  ok(fns.length === 9 && fns.every((f) => !f.public), 'nine functions, none public');
  ok(fns.filter((f) => f.runtime).map((f) => f.proname).sort().join() === names.slice(0, 4).sort().join(), 'the runtime may run only the four entry points');
  await assert.rejects(runtime.query('SELECT hon.require_school_contact_fields_writer($1)', [OWN.subject]), /permission denied/); checks += 1;
  { const verify = await readFile(resolve(repo, 'infra/postgres/011_verify_supabase_hon_runtime.sql'), 'utf8');
    const startMark = '-- Contact custom fields exact verification (0793)', endMark = '-- End contact custom fields exact verification.';
    const section = verify.split(startMark)[1]?.split(endMark)[0];
    ok(section, startMark);
    await sql(section.replace(/^[^\n]*\n/, '').replaceAll('hon_runtime', R)); checks += 1; }

  console.log(`PASS: contact custom fields (0793) and their merge tags and list filter (0804): ${checks} checks.`);
} finally {
  if (app) await app.close();
  await cleanup().catch((error) => console.error('cleanup failed', error));
  await runtime.end();
  await admin.end();
}
