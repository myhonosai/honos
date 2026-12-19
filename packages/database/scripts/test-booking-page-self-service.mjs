/**
 * Booking page self-service proof (0797) over signed HTTP for staff (HON session cookie -> BookingTypeController) and the
 * strict public transport for families (PublicBookingTypeController): page sections, find my booking by code, change the
 * time, the counted-reschedule guard, live access loss and the runtime ACL, on the guarded disposable CRM-close fixture only.
 * Synthetic names and example.test contacts only; nothing is sent.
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
const { json } = apiRequire('express');
const { issueSession, HON_SESSION_COOKIE } = await import(pathToFileURL(apiRequire.resolve('@hon/auth')).href);
const load = (path) => import(pathToFileURL(resolve(repo, 'apps/api/dist', path)).href);
const { RuntimeDatabaseService } = await load('foundation/runtime-database.service.js');
const { HonIdentityGuard } = await load('foundation/hon-identity.guard.js');
const { HonIdentityService } = await load('foundation/hon-identity.service.js');
const { HonExceptionFilter } = await load('observability/http-telemetry.js');
const { BookingTypeController, PublicBookingTypeController } = await load('schedule/booking-type.controller.js');
const { BookingTypeService } = await load('schedule/booking-type.service.js');
const { publicBookingTypeTransport } = await load('schedule/public-booking-type-transport.js');

const admin = new pg.Client(targets.owner);
await admin.connect();
await verifyCrmCloseProofConnection(admin, CRM_CLOSE_OWNER_ROLE);
const runtime = new pg.Client(targets.runtime);
await runtime.connect();
await verifyCrmCloseProofConnection(runtime, CRM_CLOSE_RUNTIME_ROLE);

const session = { mode: 'OIDC', audience: 'hon-booking-page', secret: randomBytes(32).toString('hex') };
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
    controllers: [BookingTypeController, PublicBookingTypeController],
    providers: [HonIdentityGuard, HonIdentityService, BookingTypeService, { provide: RuntimeDatabaseService, useValue: database }],
  }).compile();
  app = module.createNestApplication({ logger: false, bodyParser: false });
  app.use(publicBookingTypeTransport());
  app.use(json({ limit: '2mb', strict: true }));
  app.setGlobalPrefix('v1');
  app.useGlobalPipes(new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true }));
  app.useGlobalFilters(new HonExceptionFilter(app.get(HttpAdapterHost).httpAdapter));
  await app.listen(0, '127.0.0.1');
  origin = `http://127.0.0.1:${app.getHttpServer().address().port}`;
  process.env.HON_PUBLIC_ORIGIN = origin;
}

function send(target, method, headers, payload) {
  return new Promise((resolvePromise, reject) => {
    const request = http.request(target, { method, headers }, (response) => {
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
const COMMAND = { read: 'schedule.booking_type.read', save: 'schedule.booking_type.save', status: 'schedule.booking_type.status', booking: 'schedule.booking_type.booking_status' };
function call(actor, method, path, { body, key = randomUUID(), command, headers = {}, school = actor.school, organization = actor.org } = {}) {
  const target = new URL(`${origin}/v1/organizations/${organization}/schools/${school}/settings/booking-types${path}`);
  const sent = {
    Cookie: `${HON_SESSION_COOKIE}=${issueSession({ externalSubject: actor.subject }, session)}`,
    Origin: origin, 'Sec-Fetch-Site': 'same-origin', 'Sec-Fetch-Mode': 'cors', 'Sec-Fetch-Dest': 'empty', Accept: 'application/json',
    ...(method === 'POST' ? { 'Content-Type': 'application/json', ...(command ? { 'X-Hon-Human-Command': command } : {}), ...(key ? { 'Idempotency-Key': key } : {}) } : {}),
    ...headers,
  };
  for (const [name, value] of Object.entries(sent)) if (value === undefined) delete sent[name];
  return send(target, method, sent, body === undefined ? undefined : JSON.stringify(body));
}
const list = (actor, options = {}) => call(actor, 'GET', '', options);
const detail = (actor, id, options = {}) => call(actor, 'GET', `/${id}`, options);
const create = (actor, body, options = {}) => call(actor, 'POST', '', { body, command: COMMAND.save, ...options });
const edit = (actor, id, body, options = {}) => call(actor, 'POST', `/${id}/edit`, { body, command: COMMAND.save, ...options });
const setStatus = (actor, id, body, options = {}) => call(actor, 'POST', `/${id}/status`, { body, command: COMMAND.status, ...options });
const bookingStatus = (actor, id, body, options = {}) => call(actor, 'POST', `/bookings/${id}/status`, { body, command: COMMAND.booking, ...options });

function pub(method, path, { body, raw, key = randomUUID().replaceAll('-', ''), headers = {} } = {}) {
  const sent = { Accept: 'application/json', ...(method === 'POST' ? { 'Content-Type': 'application/json', ...(key ? { 'Idempotency-Key': key } : {}) } : {}), ...headers };
  for (const [name, value] of Object.entries(sent)) if (value === undefined) delete sent[name];
  return send(new URL(`${origin}/v1/public/booking-types/${path}`), method, sent, raw ?? (body === undefined ? undefined : JSON.stringify(body)));
}
const publicRead = (publicId) => pub('GET', publicId);
const book = (publicId, body, options = {}) => pub('POST', `${publicId}/bookings`, { body, ...options });
const cancelBooking = (publicId, body, options = {}) => pub('POST', `${publicId}/cancellations`, { body, ...options });

async function success(read, label, expectedStatus = 200) {
  const { status, body, headers } = await read();
  assert.equal(status, expectedStatus, `${label}: expected ${expectedStatus}, got ${status} ${JSON.stringify(body).slice(0, 400)}`);
  ok(/no-store/.test(headers['cache-control'] ?? ''), `${label}: never cached`);
  return body;
}
async function refused(read, expectedStatus, expectedCode, label) {
  const { status, body } = await read();
  assert.equal(status, expectedStatus, `${label}: expected ${expectedStatus}, got ${status} ${JSON.stringify(body).slice(0, 400)}`);
  if (expectedCode) assert.equal(body.code ?? body.result, expectedCode, `${label}: expected ${expectedCode}, got ${JSON.stringify(body).slice(0, 400)}`);
  ok(!('data' in body) && !('code' in body && /^[A-F0-9]{12}$/.test(body.code)), `${label}: a refusal returns no data`);
}
async function rejectsSql(run, pattern, label) {
  await sql('SAVEPOINT expected_failure');
  try { await run(); } catch (error) { await sql('ROLLBACK TO SAVEPOINT expected_failure'); ok(pattern.test(error.message), `${label}: ${error.message}`); return; }
  await sql('ROLLBACK TO SAVEPOINT expected_failure');
  assert.fail(`${label}: expected a refusal`);
}

// Disposable-fixture cleanup only (as in the 0239 proof).
async function cleanup() {
  const tables = (await sql(`SELECT c.relname FROM pg_class c JOIN pg_attribute a ON a.attrelid=c.oid AND a.attname='organization_id' AND NOT a.attisdropped
    WHERE c.relnamespace='hon'::regnamespace AND c.relkind='r' ORDER BY 1`)).rows.map((row) => row.relname);
  await sql('BEGIN');
  try {
    await sql('ALTER TABLE hon.school_booking_type_rates DISABLE TRIGGER USER');
    await sql('DELETE FROM hon.school_booking_type_rates WHERE type_id IN (SELECT id FROM hon.school_booking_types WHERE organization_id = ANY($1::uuid[]))', [[ids.organization, ids.otherOrganization]]);
    await sql('ALTER TABLE hon.school_booking_type_rates ENABLE TRIGGER USER');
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
    const left = (await sql('SELECT count(*)::int n FROM hon.school_booking_types WHERE organization_id = ANY($1::uuid[])', [[ids.organization, ids.otherOrganization]])).rows[0].n;
    if (left) throw new Error('fixture cleanup left booking types behind');
    await sql('DELETE FROM hon.principal_role_grants WHERE principal_id IN (SELECT p.id FROM hon.principals p JOIN hon.users u ON u.id=p.user_id WHERE u.external_subject LIKE $1)', [`bpage-${ids.organization}-%`]);
    await sql('DELETE FROM hon.principals WHERE user_id IN (SELECT id FROM hon.users WHERE external_subject LIKE $1)', [`bpage-${ids.organization}-%`]);
    await sql('DELETE FROM hon.users WHERE external_subject LIKE $1', [`bpage-${ids.organization}-%`]);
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
  const user = randomUUID(), principal = randomUUID(), subject = `bpage-${ids.organization}-${label}`;
  await sql("INSERT INTO hon.users(id,external_subject,email,display_name) VALUES($1,$2,$3,'Booking Staff')", [user, subject, `${user}@example.test`]);
  await sql("INSERT INTO hon.principals(id,principal_type,user_id,display_name) VALUES($1,'HUMAN_USER',$2,'Booking Staff')", [principal, user]);
  for (const roleId of roles) {
    await sql("INSERT INTO hon.principal_role_grants(id,organization_id,school_id,principal_id,role_id,granted_by_principal_id,effective_from) VALUES($1,$2,$3,$4,$5,$4,clock_timestamp()-interval '1 day')", [randomUUID(), org, school, principal, roleId]);
  }
  return { subject, principal, org, school };
}
let MANAGER, READER, NONE, MIXED, OTHER_SCHOOL, today;
const addDays = (date, days) => new Date(Date.parse(`${date}T00:00:00Z`) + days * 86400000).toISOString().slice(0, 10);

async function seed() {
  await sql("INSERT INTO hon.organizations(id,legal_name,display_name) VALUES($1,'Booking Org','Booking Org'),($2,'Booking Other Org','Booking Other Org')", [ids.organization, ids.otherOrganization]);
  await sql("INSERT INTO hon.organization_entitlements(organization_id,tier,effective_from) VALUES($1,'CORE',clock_timestamp()-interval '1 day'),($2,'CORE',clock_timestamp()-interval '1 day')", [ids.organization, ids.otherOrganization]);
  for (const [school, org, slug] of [[ids.schoolA, ids.organization, 'a'], [ids.schoolB, ids.organization, 'b'], [ids.otherSchool, ids.otherOrganization, 'o']]) {
    await sql('INSERT INTO hon.schools(id,organization_id,name,slug,timezone) VALUES($1,$2,$3,$4,$5)', [school, org, `Booking Dojo ${slug}`, `bpage-${slug}-${school.slice(0, 8)}`, LA]);
  }
  today = (await sql('SELECT (clock_timestamp() AT TIME ZONE $1)::date::text d', [LA])).rows[0].d;
  MANAGER = await staff('manager', [await role(ids.organization, ['schedule.session.manage'])]);
  READER = await staff('reader', [await role(ids.organization, ['schedule.session.read'])]);
  NONE = await staff('none', [await role(ids.organization, ['people.read', 'crm.lead.read', 'attendance.record'])]);
  MIXED = await staff('mixed', [await role(ids.organization, ['schedule.session.manage']), await role(ids.organization, ['people.read'], 'PARENT_PORTAL')]);
  OTHER_SCHOOL = await staff('other-school', [await role(ids.organization, allPermissions)], { school: ids.schoolB });
}
const ALL_WEEK = [1, 2, 3, 4, 5, 6, 7].map((day) => ({ day, start: '09:00', end: '12:00' }));
const QUESTIONS = [{ label: 'Student name', kind: 'TEXT', required: true }, { label: 'First time here?', kind: 'YES_NO', required: false }];
const WAIVER = 'I agree to the dojo rules.\nA parent stays on site.';
const good = { expectedVersion: 0, name: 'Belt test reservation', description: 'Reserve a spot for the belt test.\nBring your uniform.', template: 'TEST_RESERVATION',
  durationMinutes: 30, spotsPerTime: 2, weeklyHours: ALL_WEEK, horizonDays: 7, noticeHours: 0, audience: 'OPEN', questions: QUESTIONS, waiver: WAIVER, thankYou: 'See you on the mat!' };
const family = (startsAt, patch = {}) => ({ startsAt, name: 'Test Family', email: '', mobile: '', answers: ['Sam', null], waiverAccepted: true, website: '', ...patch });
const plusMinutes = (iso, m) => new Date(Date.parse(iso) + m * 60000).toISOString();
const versionOf = async (id) => (await success(() => detail(MANAGER, id), 'detail for version')).data.bookingType.version;


const PAGE = { whatToBring: 'Water bottle\nUniform if you have one', faq: [{ question: 'Where do I park?', answer: 'Behind the school.\nStreet parking is free.' },
  { question: 'Can parents watch?', answer: 'Yes, from the lobby.' }], mapAddress: '12 Main St, Springfield' };
const EMPTY_PAGE = { whatToBring: '', faq: [], mapAddress: '' };
const find = (publicId, body, options = {}) => pub('POST', `${publicId}/lookups`, { body, ...options });
const reschedule = (publicId, body, options = {}) => pub('POST', `${publicId}/reschedules`, { body, ...options });
const row = async (code, typeId) => (await sql(`SELECT b.* FROM hon.school_booking_type_bookings b JOIN hon.school_booking_types t ON t.id=b.type_id
  WHERE b.type_id=$1 AND b.code_hash=encode(sha256(convert_to(t.hash_secret||':code-check:'||$2,'UTF8')),'hex')`, [typeId, code])).rows[0];

try {
  await cleanup();
  await seed();
  await startApp();

  // 1. Page sections: optional on create (empty), validated, kept when an edit leaves the key out, replaced when sent.
  const plain = (await success(() => create(MANAGER, good), 'create without a page')).data.bookingType;
  ok(JSON.stringify(plain.page) === JSON.stringify(EMPTY_PAGE), 'a type made without a page has empty sections');
  for (const [label, page] of [['missing key', { whatToBring: '', faq: [] }], ['extra key', { ...PAGE, video: 'x' }], ['bring too long', { ...PAGE, whatToBring: 'x'.repeat(1001) }],
    ['line break in address', { ...PAGE, mapAddress: 'a\nb' }], ['address too long', { ...PAGE, mapAddress: 'x'.repeat(201) }], ['nine questions', { ...PAGE, faq: Array(9).fill(PAGE.faq[0]) }],
    ['empty question', { ...PAGE, faq: [{ question: '', answer: 'a' }] }], ['empty answer', { ...PAGE, faq: [{ question: 'q', answer: '' }] }],
    ['extra faq key', { ...PAGE, faq: [{ question: 'q', answer: 'a', link: 'x' }] }], ['faq not a list', { ...PAGE, faq: {} }], ['page not an object', 'x']]) {
    await refused(() => create(MANAGER, { ...good, name: 'Bad page', page }), 400, undefined, `page validation: ${label}`);
  }
  const made = (await success(() => create(MANAGER, { ...good, name: 'Trial class', page: PAGE }), 'create with a page')).data.bookingType;
  ok(JSON.stringify(made.page) === JSON.stringify(PAGE), 'page stored exactly, line breaks kept');
  const kept = (await success(() => edit(MANAGER, made.typeId, { ...good, name: 'Trial class', description: 'Changed', expectedVersion: 1 }), 'edit without the page key')).data.bookingType;
  ok(kept.version === 2 && kept.description === 'Changed' && JSON.stringify(kept.page) === JSON.stringify(PAGE), 'an edit without page keeps the saved page');
  const swapped = (await success(() => edit(MANAGER, made.typeId, { ...good, name: 'Trial class', expectedVersion: 2, page: { ...PAGE, faq: [PAGE.faq[1]] } }), 'edit the page')).data.bookingType;
  ok(swapped.version === 3 && swapped.page.faq.length === 1 && swapped.page.faq[0].question === 'Can parents watch?', 'an edit with page replaces it');
  const T = (await success(() => edit(MANAGER, made.typeId, { ...good, name: 'Trial class', expectedVersion: 3, page: PAGE }), 'put the full page back')).data.bookingType;
  ok(JSON.stringify((await success(() => detail(MANAGER, T.typeId), 'staff detail')).data.bookingType.page) === JSON.stringify(PAGE), 'staff detail carries the page');
  await success(() => setStatus(MANAGER, T.typeId, { expectedVersion: 4, status: 'ACTIVE' }), 'activate');
  const seen = (await success(() => publicRead(T.publicId), 'public read')).data;
  ok(JSON.stringify(seen.page) === JSON.stringify(PAGE), 'the public page shows what to bring, the FAQ and the address');

  // 2. Find my booking: time and status only, any code spelling, unknown codes INVALID.
  const later = seen.times.filter((t) => t.localDate > today).map((t) => t.startsAt);
  const [t0, t1, t2, t3, t4, t5] = later;
  const A = await success(() => book(T.publicId, family(t0, { name: 'Kim Family', email: 'kim@example.test' })), 'family A books', 201);
  const spaced = `${A.code.slice(0, 4)}-${A.code.slice(4, 8)}-${A.code.slice(8)}`.toLowerCase();
  const foundA = await success(() => find(T.publicId, { code: spaced }), 'find by a dashed lower-case code');
  const fb = foundA.booking;
  ok(Object.keys(foundA).sort().join() === 'booking,result' && Object.keys(fb).sort().join() === 'durationMinutes,endsAt,localDate,localStart,rescheduleLeft,startsAt,status'
    && foundA.result === 'FOUND' && fb.startsAt === t0 && fb.endsAt === plusMinutes(t0, 30) && fb.durationMinutes === 30 && fb.status === 'BOOKED' && fb.rescheduleLeft === 5,
    'the booking time, length and status only: no name, contact or answers');
  await refused(() => find(T.publicId, { code: 'ABCDEF012345' }), 400, 'INVALID', 'unknown code');
  await refused(() => find(T.publicId, { code: A.code, name: 'x' }), 400, 'INVALID', 'extra key');
  await refused(() => find(T.publicId, { code: 'nope' }), 400, 'INVALID', 'malformed code');
  await refused(() => find(plain.publicId, { code: A.code }), 400, 'INVALID', 'a code from another type (draft link)');
  ok((await sql("SELECT count(*)::int n FROM hon.school_booking_type_rates WHERE type_id=$1 AND bucket='CANCEL_ATTEMPTS'", [T.typeId])).rows[0].n === 1, 'code attempts share the cancel counter');

  // 3. Change the time: offered times with a spot only, exact retry, audit and internal outbox.
  for (const [label, at] of [['off the grid', plusMinutes(t1, 10)], ['outside the hours', plusMinutes(t1, -180)], ['past the horizon', plusMinutes(t1, 14 * 1440)]]) {
    await refused(() => reschedule(T.publicId, { code: A.code, startsAt: at }), 409, 'TIME_NOT_OFFERED', `reschedule to a time not offered: ${label}`);
  }
  await refused(() => reschedule(T.publicId, { code: A.code, startsAt: t1.replace(':00.000Z', ':30.000Z') }), 400, 'INVALID', 'seconds in the time');
  await refused(() => reschedule(T.publicId, { code: 'ABCDEF012345', startsAt: t1 }), 400, 'INVALID', 'reschedule with an unknown code');
  const before = await row(A.code, T.typeId);
  const moved = await success(() => reschedule(T.publicId, { code: A.code, startsAt: t1 }), 'move A to t1');
  ok(Object.keys(moved).sort().join() === 'localDate,localStart,result,startsAt' && moved.result === 'RESCHEDULED' && moved.startsAt === t1, 'rescheduled to the new time');
  const after = await row(A.code, T.typeId);
  ok(after.starts_at.toISOString() === t1 && after.ends_at.toISOString() === plusMinutes(t1, 30) && after.reschedule_count === 1 && after.rescheduled_at !== null
    && after.version === before.version + 1 && after.family_name === before.family_name && after.email === before.email && after.code_hash === before.code_hash,
    'time, count and version change; contact and code kept');
  const again = await success(() => reschedule(T.publicId, { code: A.code, startsAt: t1 }), 'retry the same move');
  ok(again.startsAt === t1 && (await row(A.code, T.typeId)).reschedule_count === 1, 'asking for the time it already has changes nothing');
  ok((await success(() => find(T.publicId, { code: A.code }), 'find after the move')).booking.rescheduleLeft === 4, 'one change used');
  const audit = (await sql("SELECT prior_state, next_state, source FROM hon.audit_events WHERE entity_id=$1 AND action_code='schedule.booking_type.booking.reschedule'", [after.id])).rows;
  ok(audit.length === 1 && audit[0].source === 'PUBLIC_API' && audit[0].prior_state.startsAt === t0 && audit[0].next_state.startsAt === t1 && !JSON.stringify(audit).includes('kim@'), 'audited with ids and times only');
  const outbox = (await sql("SELECT payload FROM hon.outbox_events WHERE aggregate_id=$1 AND event_type='schedule.booking_type.booking_rescheduled'", [after.id])).rows;
  ok(outbox.length === 1 && Object.keys(outbox[0].payload).sort().join() === 'bookingId,internalOnly,typeId' && outbox[0].payload.internalOnly === true, 'internal-only outbox event with ids only');
  const t0Spots = (await publicRead(T.publicId)).body.data.times.find((t) => t.startsAt === t0).spotsLeft;
  ok(t0Spots === 2, 'the old time is free again');

  // 4. Full, limit, cancelled, started and closed.
  await success(() => book(T.publicId, family(t2, { email: 'b@example.test' })), 'B books t2', 201);
  await success(() => book(T.publicId, family(t2, { email: 'c@example.test' })), 'C books t2', 201);
  await refused(() => reschedule(T.publicId, { code: A.code, startsAt: t2 }), 409, 'FULL', 'a full time');
  for (const at of [t3, t4, t5, t3]) await success(() => reschedule(T.publicId, { code: A.code, startsAt: at }), `move A to ${at}`);
  ok((await row(A.code, T.typeId)).reschedule_count === 5, 'five changes used');
  await refused(() => reschedule(T.publicId, { code: A.code, startsAt: t4 }), 409, 'LIMIT', 'a sixth change');
  ok((await success(() => reschedule(T.publicId, { code: A.code, startsAt: t3 }), 'same time after the limit')).startsAt === t3, 'same-time retry still answers after the limit');
  const D = await success(() => book(T.publicId, family(t4, { email: 'd@example.test' })), 'D books', 201);
  ok((await success(() => cancelBooking(T.publicId, { code: D.code }), 'D cancels')).result === 'CANCELLED', 'D cancelled');
  ok((await success(() => find(T.publicId, { code: D.code }), 'find a cancelled booking')).booking.status === 'CANCELLED', 'a cancelled booking reads as cancelled');
  await refused(() => reschedule(T.publicId, { code: D.code, startsAt: t5 }), 400, 'INVALID', 'a cancelled booking cannot move');
  const E = await success(() => book(T.publicId, family(t5, { email: 'e@example.test' })), 'E books', 201);
  await sql('BEGIN');
  await sql('ALTER TABLE hon.school_booking_type_bookings DISABLE TRIGGER USER');
  await sql("UPDATE hon.school_booking_type_bookings SET starts_at=date_trunc('minute',clock_timestamp())-interval '1 hour',ends_at=date_trunc('minute',clock_timestamp())-interval '30 minutes' WHERE id=$1", [(await row(E.code, T.typeId)).id]);
  await sql('ALTER TABLE hon.school_booking_type_bookings ENABLE TRIGGER USER');
  await sql('COMMIT');
  await refused(() => reschedule(T.publicId, { code: E.code, startsAt: t4 }), 409, 'STARTED', 'a booking that has started');
  const F = await success(() => book(T.publicId, family(t4, { email: 'f@example.test' })), 'F books', 201);
  await success(() => setStatus(MANAGER, T.typeId, { expectedVersion: 5, status: 'PAUSED' }), 'pause');
  await refused(() => reschedule(T.publicId, { code: F.code, startsAt: t5 }), 409, 'CLOSED', 'a paused type');
  ok((await success(() => find(T.publicId, { code: F.code }), 'find while paused')).booking.status === 'BOOKED', 'a family can still find its booking while the type is paused');
  await success(() => setStatus(MANAGER, T.typeId, { expectedVersion: 6, status: 'ACTIVE' }), 'resume');

  // 5. Live access loss: find and change answer INVALID and change nothing.
  await sql('UPDATE hon.organization_entitlements SET effective_until=clock_timestamp() WHERE organization_id=$1', [ids.organization]);
  await refused(() => find(T.publicId, { code: F.code }), 400, 'INVALID', 'find after access lapses');
  await refused(() => reschedule(T.publicId, { code: F.code, startsAt: t5 }), 400, 'INVALID', 'reschedule after access lapses');
  await sql('UPDATE hon.organization_entitlements SET effective_until=NULL WHERE organization_id=$1', [ids.organization]);
  ok((await row(F.code, T.typeId)).starts_at.toISOString() === t4, 'nothing moved while access was lapsed');
  ok((await success(() => reschedule(T.publicId, { code: F.code, startsAt: t5 }), 'reschedule once access is back')).startsAt === t5, 'works again once access is back');

  // 6. Strict transport for the two new paths.
  await refused(() => pub('POST', `${T.publicId}/lookups`, { body: { code: F.code }, headers: { 'Content-Type': 'text/plain' } }), 400, 'INVALID', 'lookup with a wrong content type');
  await refused(() => pub('POST', `${T.publicId}/reschedules`, { raw: `{"code":"${F.code}","code":"${A.code}","startsAt":"${t5}"}` }), 400, 'INVALID', 'duplicate JSON key');
  await refused(() => pub('GET', `${T.publicId}/lookups`), 400, 'INVALID', 'lookup by GET');

  // 7. Guards: a time change only as a counted reschedule; new rows start at zero.
  const fid = (await row(F.code, T.typeId)).id;
  await sql('BEGIN');
  await rejectsSql(() => sql("UPDATE hon.school_booking_type_bookings SET starts_at=starts_at+interval '1 day',ends_at=ends_at+interval '1 day',version=version+1 WHERE id=$1", [fid]), /SCHOOL_BOOKING_TYPE_BOOKING_IMMUTABLE/, 'time moved without counting');
  await rejectsSql(() => sql("UPDATE hon.school_booking_type_bookings SET reschedule_count=reschedule_count+1,rescheduled_at=clock_timestamp(),version=version+1 WHERE id=$1", [fid]), /SCHOOL_BOOKING_TYPE_BOOKING_IMMUTABLE/, 'count raised without a move');
  await rejectsSql(() => sql("UPDATE hon.school_booking_type_bookings SET starts_at=starts_at+interval '1 day',ends_at=ends_at+interval '1 day',reschedule_count=reschedule_count+2,rescheduled_at=clock_timestamp(),version=version+1 WHERE id=$1", [fid]), /SCHOOL_BOOKING_TYPE_BOOKING_IMMUTABLE/, 'count skipped');
  await rejectsSql(() => sql("UPDATE hon.school_booking_type_bookings SET starts_at=starts_at+interval '1 day',ends_at=ends_at+interval '1 day',reschedule_count=reschedule_count+1,rescheduled_at=clock_timestamp(),status='ARRIVED',version=version+1 WHERE id=$1", [fid]), /SCHOOL_BOOKING_TYPE_BOOKING_IMMUTABLE/, 'move combined with a status change');
  await rejectsSql(() => sql("UPDATE hon.school_booking_type_bookings SET reschedule_count=0,rescheduled_at=NULL,version=version+1 WHERE id=$1", [fid]), /SCHOOL_BOOKING_TYPE_BOOKING_IMMUTABLE|check/, 'count reset');
  await rejectsSql(() => sql("UPDATE hon.school_booking_types SET faq='[1,2,3,4,5,6,7,8,9]'::jsonb,version=version+1 WHERE id=$1", [T.typeId]), /check|constraint/i, 'nine FAQ rows');
  await sql('ROLLBACK');

  // 8. Runtime ACL: EXECUTE on the two new public entry points only; helpers private.
  for (const fn of ['read_public_school_booking_type_booking(text,jsonb)', 'reschedule_public_school_booking_type_booking(text,jsonb)']) {
    const r = (await sql(`SELECT has_function_privilege($1,$2,'EXECUTE') runtime, p.prosecdef, EXISTS(SELECT 1 FROM aclexplode(p.proacl) a WHERE a.grantee=0) public
      FROM pg_proc p WHERE p.oid=$2::regprocedure`, [CRM_CLOSE_RUNTIME_ROLE, `hon.${fn}`])).rows[0];
    ok(r.runtime && r.prosecdef && !r.public, `runtime may execute definer ${fn}; PUBLIC may not`);
  }
  for (const fn of ['school_booking_type_page_input(jsonb)', 'school_booking_type_page_json(hon.school_booking_types)',
    'public_school_booking_type_code_booking(hon.school_booking_types,jsonb,text[])']) {
    const r = (await sql(`SELECT has_function_privilege($1,$2,'EXECUTE') runtime, EXISTS(SELECT 1 FROM aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a WHERE a.grantee=0) public
      FROM pg_proc p WHERE p.oid=$2::regprocedure`, [CRM_CLOSE_RUNTIME_ROLE, `hon.${fn}`])).rows[0];
    ok(!r.runtime && !r.public, `helper ${fn} is private`);
  }
  await assert.rejects(runtime.query('SELECT reschedule_count FROM hon.school_booking_type_bookings LIMIT 1'), /permission denied/); checks += 1;
  ok((await sql("SELECT count(*)::int n FROM hon.crm_leads WHERE organization_id=$1", [ids.organization])).rows[0].n === 0, 'no CRM lead was created');
  { const verify = await readFile(resolve(repo, 'infra/postgres/011_verify_supabase_hon_runtime.sql'), 'utf8');
    const startMark = '-- Booking page self-service exact verification (0797)', endMark = '-- End booking page self-service exact verification.';
    const section = verify.split(startMark)[1]?.split(endMark)[0];
    ok(section, startMark);
    await sql(section.replace(/^[^\n]*\n/, '').replaceAll('hon_runtime', CRM_CLOSE_RUNTIME_ROLE)); checks += 1; }

  console.log(`PASS: booking page self-service (0797): ${checks} checks.`);
} finally {
  if (app) await app.close();
  await cleanup().catch((error) => console.error('cleanup failed', error));
  await runtime.end();
  await admin.end();
}
