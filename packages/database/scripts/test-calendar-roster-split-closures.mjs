/**
 * Calendar roster split and closures proof (0796) over signed HTTP (HON session cookie -> HonIdentityGuard + human UI guards +
 * global ValidationPipe + HonExceptionFilter -> CalendarCardsController / ClassSeriesController / CalendarSettingsController /
 * PublicShareCalendarController -> protected definer functions on the restricted runtime role with forced RLS), on the guarded
 * disposable CRM-close fixture only. Synthetic names only; nothing contacts anyone.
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
const { ClassSeriesController } = await load('schedule/class-series.controller.js');
const { ClassSeriesService } = await load('schedule/class-series.service.js');
const { CalendarCardsController } = await load('schedule/calendar-cards.controller.js');
const { CalendarCardsService } = await load('schedule/calendar-cards.service.js');
const { CalendarSettingsController, PublicShareCalendarController } = await load('schedule/calendar-settings.controller.js');
const { CalendarSettingsService } = await load('schedule/calendar-settings.service.js');

const admin = new pg.Client(targets.owner);
await admin.connect();
await verifyCrmCloseProofConnection(admin, CRM_CLOSE_OWNER_ROLE);
const runtime = new pg.Client(targets.runtime);
await runtime.connect();
await verifyCrmCloseProofConnection(runtime, CRM_CLOSE_RUNTIME_ROLE);

const session = { mode: 'OIDC', audience: 'hon-calendar-split', secret: randomBytes(32).toString('hex') };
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
    controllers: [ClassSeriesController, CalendarCardsController, CalendarSettingsController, PublicShareCalendarController],
    providers: [HonIdentityGuard, HonIdentityService, ClassSeriesService, CalendarCardsService, CalendarSettingsService, { provide: RuntimeDatabaseService, useValue: database }],
  }).compile();
  app = module.createNestApplication({ logger: false });
  app.setGlobalPrefix('v1');
  app.useGlobalPipes(new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true }));
  app.useGlobalFilters(new HonExceptionFilter(app.get(HttpAdapterHost).httpAdapter));
  await app.listen(0, '127.0.0.1');
  origin = `http://127.0.0.1:${app.getHttpServer().address().port}`;
  process.env.HON_PUBLIC_ORIGIN = origin;
}

const COMMAND = { create: 'schedule.calendar.create', move: 'schedule.calendar.move', revise: 'schedule.series.revise', fill: 'schedule.series.fill',
  future: 'schedule.calendar.move_future', add: 'schedule.calendar.block_out.add', remove: 'schedule.calendar.block_out.remove', share: 'schedule.calendar.share.save' };
function call(actor, method, path, { body, key = randomUUID(), command, headers = {}, school = actor.school, organization = actor.org } = {}) {
  const target = new URL(`${origin}/v1/organizations/${organization}/schools/${school}/schedule/${path}`);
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
const cards = (actor, from, to, options = {}) => call(actor, 'GET', `calendar/cards?from=${from}&to=${to}`, options);
const create = (actor, body, options = {}) => call(actor, 'POST', 'calendar/cards', { body, command: COMMAND.create, ...options });
const move = (actor, id, body, options = {}) => call(actor, 'POST', `calendar/cards/${id}/move`, { body, command: COMMAND.move, ...options });
const revise = (actor, id, body, options = {}) => call(actor, 'POST', `class-series/${id}/revise`, { body, command: COMMAND.revise, ...options });
const seriesList = (actor) => call(actor, 'GET', 'class-series');
const fill = (actor, id, body, options = {}) => call(actor, 'POST', `class-series/${id}/fill`, { body, command: COMMAND.fill, ...options });
const moveFuture = (actor, id, body, options = {}) => call(actor, 'POST', `calendar/cards/${id}/move-future`, { body, command: COMMAND.future, ...options });
const addBlockOut = (actor, body, options = {}) => call(actor, 'POST', 'calendar/settings/block-outs', { body, command: COMMAND.add, ...options });
const removeBlockOut = (actor, id, body, options = {}) => call(actor, 'POST', `calendar/settings/block-outs/${id}/remove`, { body, command: COMMAND.remove, ...options });
const readBlockOuts = (actor, from, to) => call(actor, 'GET', `calendar/block-outs?from=${from}&to=${to}`);
const createShare = (actor, body, options = {}) => call(actor, 'POST', 'calendar/settings/share-calendars', { body, command: COMMAND.share, ...options });
function publicRead(publicId) {
  return new Promise((resolvePromise, reject) => {
    http.get(`${origin}/v1/public/calendars/${publicId}`, { headers: { Accept: 'application/json' } }, (response) => {
      let text = ''; response.setEncoding('utf8'); response.on('data', (c) => { text += c; });
      response.on('end', () => { try { resolvePromise({ status: response.statusCode, body: JSON.parse(text) }); } catch (error) { reject(error); } });
    }).on('error', reject);
  });
}

async function success(read, label) {
  const { status, body, headers } = await read();
  assert.equal(status, 200, `${label}: expected 200, got ${status} ${JSON.stringify(body).slice(0, 400)}`);
  ok(headers['cache-control'] === 'private, no-store', `${label}: never cached`);
  return body;
}
async function refused(read, expectedStatus, expectedCode, label) {
  const { status, body } = await read();
  assert.equal(status, expectedStatus, `${label}: expected ${expectedStatus}, got ${status} ${JSON.stringify(body).slice(0, 400)}`);
  if (expectedCode) assert.equal(body.code, expectedCode, `${label}: expected ${expectedCode}, got ${JSON.stringify(body).slice(0, 400)}`);
  ok(!('data' in body), `${label}: a refusal returns no data`);
}
async function rejectsSql(run, pattern, label) {
  await sql('SAVEPOINT expected_failure');
  try { await run(); } catch (error) { await sql('ROLLBACK TO SAVEPOINT expected_failure'); ok(pattern.test(error.message), `${label}: ${error.message}`); return; }
  await sql('ROLLBACK TO SAVEPOINT expected_failure');
  assert.fail(`${label}: expected a refusal`);
}

// Disposable-fixture cleanup only (as in the 0224 and 0240 proofs).
async function cleanup() {
  const tables = (await sql(`SELECT c.relname FROM pg_class c JOIN pg_attribute a ON a.attrelid=c.oid AND a.attname='organization_id' AND NOT a.attisdropped
    WHERE c.relnamespace='hon'::regnamespace AND c.relkind='r' ORDER BY 1`)).rows.map((row) => row.relname);
  await sql('BEGIN');
  try {
    await sql('SET CONSTRAINTS ALL IMMEDIATE'); // the kiosk-trial lead's deferred checks must not block ALTER TABLE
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
    const left = (await sql('SELECT count(*)::int n FROM hon.class_sessions WHERE organization_id = ANY($1::uuid[])', [[ids.organization, ids.otherOrganization]])).rows[0].n;
    if (left) throw new Error('fixture cleanup left class sessions behind');
    await sql('DELETE FROM hon.principal_role_grants WHERE principal_id IN (SELECT p.id FROM hon.principals p JOIN hon.users u ON u.id=p.user_id WHERE u.external_subject LIKE $1)', [`split-${ids.organization}-%`]);
    await sql('DELETE FROM hon.principals WHERE user_id IN (SELECT id FROM hon.users WHERE external_subject LIKE $1)', [`split-${ids.organization}-%`]);
    await sql('DELETE FROM hon.users WHERE external_subject LIKE $1', [`split-${ids.organization}-%`]);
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
  const user = randomUUID(), principal = randomUUID(), subject = `split-${ids.organization}-${label}`;
  await sql("INSERT INTO hon.users(id,external_subject,email,display_name) VALUES($1,$2,$3,'Cards Staff')", [user, subject, `${user}@example.test`]);
  await sql("INSERT INTO hon.principals(id,principal_type,user_id,display_name) VALUES($1,'HUMAN_USER',$2,'Cards Staff')", [principal, user]);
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
let OWN, MANAGER, READER, NONE, MIXED, OTHER_SCHOOL, PLANNER, COACH, today;
const programs = {};
const addDays = (date, days) => new Date(Date.parse(`${date}T00:00:00Z`) + days * 86400000).toISOString().slice(0, 10);
const isoDay = (date) => { const d = new Date(`${date}T00:00:00Z`).getUTCDay(); return d === 0 ? 7 : d; };
const datesBetween = (from, to, weekdays) => { const out = []; for (let d = from; d <= to; d = addDays(d, 1)) if (weekdays.includes(isoDay(d))) out.push(d); return out; };

async function seed() {
  await sql("INSERT INTO hon.organizations(id,legal_name,display_name) VALUES($1,'Split Org','Split Org'),($2,'Split Other Org','Split Other Org')", [ids.organization, ids.otherOrganization]);
  await sql("INSERT INTO hon.organization_entitlements(organization_id,tier,effective_from) VALUES($1,'CORE',clock_timestamp()-interval '1 day'),($2,'CORE',clock_timestamp()-interval '1 day')", [ids.organization, ids.otherOrganization]);
  for (const [school, org, slug] of [[ids.schoolA, ids.organization, 'a'], [ids.schoolB, ids.organization, 'b'], [ids.otherSchool, ids.otherOrganization, 'o']]) {
    await sql('INSERT INTO hon.schools(id,organization_id,name,slug,timezone) VALUES($1,$2,$3,$4,$5)', [school, org, `Split ${slug}`, `split-${slug}-${school.slice(0, 8)}`, LA]);
    programs[slug] = randomUUID();
    await sql("INSERT INTO hon.programs(id,organization_id,school_id,name,status) VALUES($1,$2,$3,'Adult Karate','SCHEDULED')", [programs[slug], org, school]);
  }
  today = (await sql('SELECT (clock_timestamp() AT TIME ZONE $1)::date::text d', [LA])).rows[0].d;
  OWN = await staff('owner', [await role(ids.organization, allPermissions, 'OWNER')]);
  MANAGER = await staff('manager', [await role(ids.organization, ['schedule.session.manage'])]);
  READER = await staff('reader', [await role(ids.organization, ['schedule.session.read'])]);
  NONE = await staff('none', [await role(ids.organization, ['people.read', 'crm.lead.read', 'attendance.record', 'program.manage'])]);
  MIXED = await staff('mixed', [await role(ids.organization, ['schedule.session.manage']), await role(ids.organization, ['people.read'], 'PARENT_PORTAL')]);
  OTHER_SCHOOL = await staff('other-school', [await role(ids.organization, allPermissions)], { school: ids.schoolB });
  PLANNER = await staff('planner', [await role(ids.organization, ['schedule.session.manage', 'schedule.session.read'])]);
  COACH = await staff('coach', [await role(ids.organization, ['attendance.record'])]);
}

const at = (iso, minutes) => new Date(Date.parse(iso) + minutes * 60000).toISOString();
const sessionRow = async (id) => (await sql(`SELECT id, version, session_kind, status::text status, to_char(starts_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') starts_at,
  to_char(ends_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') ends_at, to_char(starts_at AT TIME ZONE $2,'HH24:MI') local_start,
  (SELECT principal_id FROM hon.class_session_instructors i WHERE i.class_session_id=s.id AND i.assignment_role='LEAD') lead FROM hon.class_sessions s WHERE id=$1`, [id, LA])).rows[0];
const dayOf = async (id) => (await sql('SELECT (starts_at AT TIME ZONE $2)::date::text d FROM hon.class_sessions WHERE id=$1', [id, LA])).rows[0].d;
const rosterSessions = async (seriesId) => (await sql(`SELECT o.local_date::text local_date, s.id, s.session_kind, s.status::text status, to_char(s.starts_at AT TIME ZONE $2,'HH24:MI') local_start,
  (SELECT principal_id FROM hon.class_session_instructors i WHERE i.class_session_id=s.id AND i.assignment_role='LEAD') lead
  FROM hon.class_series_occurrences o JOIN hon.class_sessions s ON s.id=o.class_session_id WHERE o.series_id=$1 ORDER BY o.local_date`, [seriesId, LA])).rows;

const current = async (seriesId) => (await sql(`SELECT r.local_date::text local_date, s.id, s.version, s.status::text status, to_char(s.starts_at AT TIME ZONE $2,'HH24:MI') local_start,
  to_char(s.starts_at AT TIME ZONE $2,'YYYY-MM-DD') starts_day, round(extract(epoch FROM s.ends_at-s.starts_at)/60)::int minutes
  FROM hon.class_series_current_sessions($1) r JOIN hon.class_sessions s ON s.id=r.class_session_id ORDER BY r.local_date`, [seriesId, LA])).rows;
const series = async (id) => (await sql(`SELECT id, status, version, weekdays::int[] weekdays, to_char(local_start_time,'HH24:MI') local_start, duration_minutes,
  starts_on::text starts_on, ends_on::text ends_on, generated_through::text generated_through, end_reason FROM hon.class_series WHERE id=$1`, [id])).rows[0];
const oneOff = async (name, localDate, localTime) => {
  const id = randomUUID();
  await sql(`INSERT INTO hon.class_sessions(id,organization_id,school_id,program_id,name,starts_at,ends_at,capacity,booking_policy)
    VALUES($1,$2,$3,$4,$5,($6::date+$7::time) AT TIME ZONE $8,($6::date+$7::time) AT TIME ZONE $8+interval '1 hour',20,'OPTIONAL_BOOKING')`,
  [id, ids.organization, ids.schoolA, programs.a, name, localDate, localTime, LA]);
  return id;
};
const status = async (id) => (await sql('SELECT status::text s FROM hon.class_sessions WHERE id=$1', [id])).rows[0].s;
const bookingStatus = async (id) => (await sql('SELECT status::text s FROM hon.class_bookings WHERE id=$1', [id])).rows[0].s;
const localIso = async (localDate, localTime) => (await sql(`SELECT to_char((($1::date+$2::time) AT TIME ZONE $3) AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') t`, [localDate, localTime, LA])).rows[0].t;

try {
  await cleanup();
  await seed();
  await startApp();
  const person = randomUUID(), student = randomUUID();
  await sql("INSERT INTO hon.people(id,organization_id,school_id,given_name,family_name) VALUES($1,$2,$3,'Robin','Split')", [person, ids.organization, ids.schoolA]);
  await sql('INSERT INTO hon.student_profiles(id,organization_id,school_id,person_id) VALUES($1,$2,$3,$4)', [student, ids.organization, ids.schoolA, person]);
  const book = async (session, bookingStatusValue = 'BOOKED') => (await sql(`INSERT INTO hon.class_bookings(organization_id,school_id,class_session_id,student_profile_id,booking_kind,status,source)
    VALUES($1,$2,$3,$4,'REGULAR',$5,'STAFF') RETURNING id`, [ids.organization, ids.schoolA, session, student, bookingStatusValue])).rows[0].id;

  // 1. A weekly roster: one class a week from tomorrow, filled 84 days ahead.
  const d1 = addDays(today, 1), wd = isoDay(d1);
  const weekly = { kind: 'TRIAL', programId: programs.a, name: 'Split class', capacity: 10, bookingPolicy: 'OPTIONAL_BOOKING', instructorPrincipalId: COACH.principal,
    localDate: d1, localStartTime: '17:00', durationMinutes: 60, repeatWeekdays: [wd] };
  const A = (await success(() => create(MANAGER, weekly), 'create the roster')).data.seriesId;
  let S = await current(A);
  ok(S.length === datesBetween(d1, addDays(today, 84), [wd]).length && S.length >= 12, `the roster has ${S.length} classes`);
  const bookedBooking = await book(S[3].id);
  let row = await sessionRow(S[5].id);
  await success(() => move(MANAGER, S[5].id, { expectedVersion: row.version, startsAt: at(row.starts_at, 30), endsAt: at(row.ends_at, 30) }), 'move one roster class on its own');

  // 2. Closure (C1/C2) on the seventh class's day: the roster class and a booked one-off class are cancelled with the booking;
  // a class with a checked-in student is kept; the receipt says so.
  const closedDay = S[6].local_date;
  const extraBooked = await oneOff('Extra booked', closedDay, '09:00'), extraChecked = await oneOff('Extra checked in', closedDay, '11:00');
  const extraBooking = await book(extraBooked), checkedBooking = await book(extraChecked, 'CHECKED_IN');
  await refused(() => addBlockOut(MANAGER, { label: 'Holiday', firstDate: closedDay, lastDate: closedDay, cancelClasses: 'yes' }), 400, undefined, 'cancelClasses must be true or false');
  for (const actor of [READER, NONE]) await refused(() => addBlockOut(actor, { label: 'Holiday', firstDate: closedDay, lastDate: closedDay, cancelClasses: true }), 403, undefined, 'a closure needs schedule manage');
  const plainKey = randomUUID();
  const plain = (await success(() => addBlockOut(MANAGER, { label: 'Staff training', firstDate: closedDay, lastDate: closedDay }, { key: plainKey }), 'a block-out that cancels nothing')).data;
  ok(plain.cancelsClasses === false && plain.cancelledClasses === 0 && plain.closure === null && await status(S[6].id) === 'SCHEDULED', 'a plain block-out cancels nothing');
  const c1Key = randomUUID();
  const C1 = (await success(() => addBlockOut(MANAGER, { label: 'Holiday', firstDate: closedDay, lastDate: closedDay, cancelClasses: true }, { key: c1Key }), 'add a closure')).data;
  ok(C1.cancelsClasses === true && C1.closure.cancelledClasses === 2 && C1.closure.cancelledBookings === 1 && C1.cancelledClasses === 2, `closure receipt ${JSON.stringify(C1.closure)}`);
  ok(C1.closure.kept.length === 1 && C1.closure.kept[0].sessionId === extraChecked && C1.closure.kept[0].reason === 'CHECKED_IN' && C1.closure.kept[0].name === 'Extra checked in', 'the checked-in class is kept and named');
  ok(await status(S[6].id) === 'CANCELLED' && await status(extraBooked) === 'CANCELLED' && await status(extraChecked) === 'SCHEDULED', 'classes cancelled, the checked-in one kept');
  ok(await bookingStatus(extraBooking) === 'CANCELLED' && await bookingStatus(checkedBooking) === 'CHECKED_IN', 'the booking is cancelled, the check-in kept');
  ok((await sql('SELECT cancellation_reason r FROM hon.class_sessions WHERE id=$1', [S[6].id])).rows[0].r === 'Closed: Holiday', 'the cancel reason names the closure');
  const c1Replay = await success(() => addBlockOut(MANAGER, { label: 'Holiday', firstDate: closedDay, lastDate: closedDay, cancelClasses: true }, { key: c1Key }), 'closure replay');
  ok(c1Replay.meta.replayed === true && JSON.stringify(c1Replay.data) === JSON.stringify(C1), 'closure replay is exact');
  ok((await sql('SELECT count(*)::int n FROM hon.calendar_closure_cancellations WHERE block_out_id=$1', [C1.blockOutId])).rows[0].n === 2, 'two cancellation records');
  const listedOuts = (await success(() => readBlockOuts(READER, addDays(closedDay, -7), closedDay), 'block-outs read')).data;
  const listedC1 = listedOuts.blockOuts.find((b) => b.blockOutId === C1.blockOutId);
  ok(listedC1 && listedC1.cancelsClasses === true && listedC1.cancelledClasses === 2, 'the block-out list shows the closure and its cancelled classes');

  // 3. Cards read (F1): "this and all future" is offered on active roster classes only.
  let view = (await success(() => cards(READER, today, addDays(today, 42)), 'cards read')).data;
  const card = (id) => view.cards.find((c) => c.sessionId === id);
  let Arow = await series(A);
  ok(card(S[1].id).seriesId === A && card(S[1].id).rosterFuture === true && card(S[1].id).rosterVersion === Arow.version, 'a roster class offers all future');
  ok(card(S[5].id).rosterFuture === false && card(S[5].id).seriesId === A, 'a class moved on its own does not');
  const lone = await oneOff('Lone class', addDays(today, 3), '12:00');
  view = (await success(() => cards(READER, today, addDays(today, 42)), 'cards read again')).data;
  ok(card(lone).seriesId === null && card(lone).rosterVersion === null && card(lone).rosterFuture === false, 'a one-off class has no roster');

  // 4. Refusals before the split.
  row = await sessionRow(S[2].id);
  const target = await localIso(S[2].local_date, '18:30');
  const body = { expectedVersion: row.version, expectedRosterVersion: Arow.version, startsAt: target, endsAt: at(target, 45) };
  for (const actor of [READER, NONE, MIXED]) await refused(() => moveFuture(actor, S[2].id, body), 403, undefined, 'move future needs schedule manage');
  await refused(() => moveFuture(OTHER_SCHOOL, S[2].id, body), 404, 'CALENDAR_CARD_NOT_FOUND', 'another school');
  await refused(() => moveFuture(MANAGER, randomUUID(), body), 404, 'CALENDAR_CARD_NOT_FOUND', 'an unknown class');
  for (const [label, patch] of [['extra key', { notify: true }], ['four minutes', { endsAt: at(target, 4) }], ['601 minutes', { endsAt: at(target, 601) }],
    ['zero roster version', { expectedRosterVersion: 0 }], ['seconds', { startsAt: at(target, 0.5), endsAt: at(target, 45.5) }]]) {
    await refused(() => moveFuture(MANAGER, S[2].id, { ...body, ...patch }), 400, undefined, `validation: ${label}`);
  }
  { const { expectedRosterVersion, ...missing } = body; await refused(() => moveFuture(MANAGER, S[2].id, missing), 400, undefined, 'validation: no roster version'); }
  const weekLater = await localIso(addDays(S[2].local_date, 7), '18:30');
  await refused(() => moveFuture(MANAGER, S[2].id, { ...body, startsAt: weekLater, endsAt: at(weekLater, 45) }), 400, 'VALIDATION_FAILED', 'a week or more away');
  await refused(() => moveFuture(MANAGER, S[2].id, { ...body, expectedRosterVersion: Arow.version + 1 }), 409, 'VERSION_CONFLICT', 'a stale roster version');
  await refused(() => moveFuture(MANAGER, S[2].id, { ...body, expectedVersion: row.version + 1 }), 409, 'VERSION_CONFLICT', 'a stale class version');
  await refused(() => moveFuture(MANAGER, lone, { expectedVersion: 1, expectedRosterVersion: 1, startsAt: target, endsAt: at(target, 45) }), 409, 'CALENDAR_ROSTER_NOT_AVAILABLE', 'a one-off class');
  const r5 = await sessionRow(S[5].id);
  await refused(() => moveFuture(MANAGER, S[5].id, { expectedVersion: r5.version, expectedRosterVersion: Arow.version, startsAt: at(r5.starts_at, 60), endsAt: at(r5.ends_at, 60) }),
    409, 'CALENDAR_ROSTER_NOT_AVAILABLE', 'a class moved on its own');
  const past = new Date(Date.now() - 3600000); past.setUTCSeconds(0, 0);
  await refused(() => moveFuture(MANAGER, S[2].id, { ...body, startsAt: past.toISOString(), endsAt: at(past.toISOString(), 45) }), 400, 'CALENDAR_CARD_NOT_IN_FUTURE', 'into the past');

  // 5. Same-day split (F2-F4): this class and every later one move to 18:30 for 45 minutes; the booked class moves with its
  // booking; the class moved on its own stays put; the closed class moves but stays cancelled; nothing is created twice.
  const splitKey = randomUUID();
  const split = (await success(() => moveFuture(MANAGER, S[2].id, body, { key: splitKey }), 'move this and all future classes')).data;
  const later = S.slice(2);
  ok(split.oldSeriesId === A && split.newSeriesId !== A && split.cutoverDate === S[2].local_date && split.startsAt === target && split.endsAt === at(target, 45), 'split receipt');
  ok(split.moved === later.length - 2 && split.bookedMoved === 1 && split.kept === 1 && split.created === 0 && split.skippedDates.length === 0, `split counts ${JSON.stringify(split)}`);
  const B = split.newSeriesId;
  Arow = await series(A); let Brow = await series(B);
  ok(Arow.status === 'ENDED' && Arow.ends_on === addDays(S[2].local_date, -1) && Arow.end_reason === `Continued as a new roster from ${S[2].local_date}`, 'the old roster ends the day before');
  ok(Brow.status === 'ACTIVE' && Brow.starts_on === S[2].local_date && Brow.local_start === '18:30' && Brow.duration_minutes === 45 && Brow.weekdays.join() === String(wd)
    && Brow.generated_through === addDays(today, 84) && Brow.version === split.newSeriesVersion, 'the new roster starts at the cut-over with the new time');
  const Bs = await current(B);
  ok(Bs.length === later.length && Bs.every((x, i) => x.id === later[i].id), 'the new roster holds every later class, nothing new');
  ok(Bs.filter((x) => x.id !== S[5].id).every((x) => x.local_start === '18:30' && x.minutes === 45 && x.starts_day === x.local_date), 'every later class is at 18:30 for 45 minutes');
  ok((await sessionRow(S[5].id)).local_start === '17:30', 'the class moved on its own keeps its own time');
  ok(await status(S[6].id) === 'CANCELLED' && await bookingStatus(bookedBooking) === 'BOOKED', 'the closed class stays cancelled; the booking is kept');
  ok((await current(A)).map((x) => x.id).join() === [S[0].id, S[1].id].join(), 'the old roster keeps only the earlier classes');
  ok((await sessionRow(S[1].id)).local_start === '17:00', 'earlier classes are untouched');
  ok((await sql('SELECT count(*)::int n FROM hon.class_sessions WHERE school_id=$1 AND name=$2', [ids.schoolA, 'Split class'])).rows[0].n === S.length, 'no class was created twice');
  ok((await sessionRow(S[2].id)).lead === COACH.principal, 'the instructor stays');
  const replay = await success(() => moveFuture(MANAGER, S[2].id, body, { key: splitKey }), 'split replay');
  ok(replay.meta.replayed === true && JSON.stringify(replay.data) === JSON.stringify(split), 'exact replay');
  await refused(() => moveFuture(MANAGER, S[2].id, { ...body, endsAt: at(target, 50) }, { key: splitKey }), 409, 'IDEMPOTENCY_KEY_REUSED', 'key reused');
  ok((await sql("SELECT count(*)::int n FROM hon.audit_events WHERE entity_id=$1 AND action_code='schedule.calendar.move_future' AND source='HUMAN_UI'", [B])).rows[0].n === 1
    && (await sql("SELECT count(*)::int n FROM hon.outbox_events WHERE aggregate_id=$1 AND event_type='class_series.split'", [B])).rows[0].n === 1, 'one audit and one inert outbox event');
  view = (await success(() => cards(READER, today, addDays(today, 42)), 'cards after the split')).data;
  ok(card(S[3].id).seriesId === B && card(S[3].id).rosterFuture === true && card(S[3].id).rosterVersion === Brow.version, 'later classes now offer the new roster');
  ok(card(S[1].id).seriesId === A && card(S[1].id).rosterFuture === false, 'an ended roster class offers only this class');
  { const v1 = (await sessionRow(S[1].id)).version, t1 = await localIso(S[1].local_date, '18:00');
    await refused(() => moveFuture(MANAGER, S[1].id, { expectedVersion: v1, expectedRosterVersion: Arow.version, startsAt: t1, endsAt: at(t1, 60) }), 409, 'CALENDAR_ROSTER_NOT_AVAILABLE', 'a class of an ended roster'); }
  const listed = (await success(() => seriesList(MANAGER), 'rosters after the split')).data.series;
  ok(listed.find((x) => x.seriesId === B).futureSessions === later.length - 1 && listed.find((x) => x.seriesId === A).futureSessions === 2, 'future counts follow the current roster');

  // 6. Roster revise and fill follow adopted classes (F3).
  const revised = (await success(() => revise(MANAGER, B, { expectedVersion: Brow.version, name: 'Split class', capacity: 10, bookingPolicy: 'OPTIONAL_BOOKING', weekdays: [wd],
    localStartTime: '19:00', durationMinutes: 45 }), 'revise the new roster')).data;
  ok(revised.sessions.updated === later.length - 3 && revised.sessions.keptBooked === 1, `revise updates adopted classes ${JSON.stringify(revised.sessions)}`);
  ok((await sessionRow(S[4].id)).local_start === '19:00' && (await sessionRow(S[3].id)).local_start === '18:30' && (await sessionRow(S[5].id)).local_start === '17:30', 'revise moves adopted classes, not the booked or own-moved one');
  Brow = await series(B);
  const filled = (await success(() => fill(MANAGER, B, { expectedVersion: Brow.version, throughDate: addDays(today, 84) }), 'fill the new roster')).data;
  ok(filled.sessions.created === 0, 'fill never doubles an adopted day');

  // 7. Later-day and earlier-day splits; a weekday the roster already has is refused.
  const d2 = addDays(today, 3), wA = isoDay(d2), wB = isoDay(addDays(d2, 2));
  const A2 = (await success(() => create(MANAGER, { ...weekly, name: 'Two-day class', localDate: d2, localStartTime: '09:00', repeatWeekdays: [wA, wB] }), 'a two-day roster')).data.seriesId;
  let S2 = await current(A2), A2row = await series(A2);
  const s2a = S2.find((x) => x.local_date === addDays(d2, 7));
  let r = await sessionRow(s2a.id);
  const taken = await localIso(addDays(d2, 9), '09:00');
  await refused(() => moveFuture(MANAGER, s2a.id, { expectedVersion: r.version, expectedRosterVersion: A2row.version, startsAt: taken, endsAt: at(taken, 60) }), 409, 'CALENDAR_ROSTER_DAY_TAKEN', 'a weekday the roster has');
  const nextDay = await localIso(addDays(d2, 8), '10:00');
  const split2 = (await success(() => moveFuture(MANAGER, s2a.id, { expectedVersion: r.version, expectedRosterVersion: A2row.version, startsAt: nextDay, endsAt: at(nextDay, 60) }), 'move to the next day')).data;
  const B2row = await series(split2.newSeriesId), B2s = await current(split2.newSeriesId);
  const wA1 = wA === 7 ? 1 : wA + 1;
  ok(split2.cutoverDate === addDays(d2, 7) && B2row.weekdays.join() === [wA1, wB].sort((x, y) => x - y).join() && B2row.local_start === '10:00', 'the new roster has the new weekday and time');
  ok(B2s.every((x) => x.local_start === '10:00' && x.starts_day === x.local_date && [wA1, wB].includes(isoDay(x.local_date))) && new Set(B2s.map((x) => x.local_date)).size === B2s.length, 'every class on a roster weekday at 10:00, one a day');
  ok(B2s.some((x) => x.local_date === addDays(d2, 8) && x.id === s2a.id) && B2s.some((x) => x.local_date === addDays(d2, 9)), 'the dragged class moved a day; the other weekday moved time only');
  ok((await current(A2)).every((x) => x.local_date < addDays(d2, 7)), 'the old roster keeps only earlier classes');
  const d3 = addDays(today, 4);
  const A3 = (await success(() => create(MANAGER, { ...weekly, name: 'Earlier class', localDate: d3, repeatWeekdays: [isoDay(d3)] }), 'a third roster')).data.seriesId;
  const S3 = await current(A3), A3row = await series(A3);
  r = await sessionRow(S3[1].id);
  const dayBefore = await localIso(addDays(d3, 6), '17:00');
  const split3 = (await success(() => moveFuture(MANAGER, S3[1].id, { expectedVersion: r.version, expectedRosterVersion: A3row.version, startsAt: dayBefore, endsAt: at(dayBefore, 60) }), 'move a day earlier')).data;
  const A3after = await series(A3), B3 = await series(split3.newSeriesId);
  ok(split3.cutoverDate === addDays(d3, 6) && B3.starts_on === addDays(d3, 6) && A3after.ends_on === addDays(d3, 5) && (await current(A3)).length === 1, 'an earlier day cuts over on the new day');
  ok((await current(split3.newSeriesId)).every((x) => isoDay(x.local_date) === isoDay(addDays(d3, 6))), 'later classes moved a day earlier');

  // 8. A roster class made on a closure day is cancelled at once (C3); overlapping closures restore only when none is left (C4).
  const c2Day = addDays(today, 10);
  const C2 = (await success(() => addBlockOut(MANAGER, { label: 'Tournament', firstDate: c2Day, lastDate: c2Day, cancelClasses: true }), 'a closure before the classes exist')).data;
  const A4 = (await success(() => create(MANAGER, { ...weekly, name: 'Late class', localDate: c2Day, repeatWeekdays: [isoDay(c2Day)] }), 'a roster starting on the closure day')).data.seriesId;
  const S4 = await current(A4);
  ok(S4[0].local_date === c2Day && S4[0].status === 'CANCELLED' && S4.slice(1).every((x) => x.status === 'SCHEDULED'), 'the class on the closure day is cancelled, the rest kept');
  ok((await sql('SELECT count(*)::int n FROM hon.calendar_closure_cancellations WHERE block_out_id=$1 AND class_session_id=$2', [C2.blockOutId, S4[0].id])).rows[0].n === 1, 'and recorded on the closure');
  const overlapDay = addDays(today, 12), overlapClass = await oneOff('Overlap class', overlapDay, '15:00');
  const C3 = (await success(() => addBlockOut(MANAGER, { label: 'Snow', firstDate: overlapDay, lastDate: overlapDay, cancelClasses: true }), 'a first closure')).data;
  const C4 = (await success(() => addBlockOut(MANAGER, { label: 'Snow week', firstDate: addDays(overlapDay, -1), lastDate: addDays(overlapDay, 1), cancelClasses: true }), 'an overlapping closure')).data;
  ok(C3.closure.cancelledClasses >= 1 && C4.cancelledClasses === C3.closure.cancelledClasses + C4.closure.cancelledClasses, `the second closure also records the classes the first cancelled ${JSON.stringify([C3.closure, C4.closure, C4.cancelledClasses])}`);
  const off3 = (await success(() => removeBlockOut(MANAGER, C3.blockOutId, { expectedVersion: C3.version }), 'remove the first')).data;
  ok(off3.restoredClasses === 0 && await status(overlapClass) === 'CANCELLED', 'another closure still covers the day');
  const off4 = (await success(() => removeBlockOut(MANAGER, C4.blockOutId, { expectedVersion: C4.version }), 'remove the second')).data;
  ok(off4.restoredClasses === C4.cancelledClasses && await status(overlapClass) === 'SCHEDULED', 'the class comes back when no closure is left');

  // 8b. A walk-in kiosk trial (0537: a SCHEDULED CRM TRIAL appointment, not a class booking) keeps its class through a closure.
  const trialDay = addDays(today, 15), trialClass = await oneOff('Kiosk trial class', trialDay, '16:00'), tRow = await sessionRow(trialClass);
  const k = Object.fromEntries(['person', 'pipeline', 'stage', 'lead', 'appt', 'device', 'visit'].map((x) => [x, randomUUID()]));
  await sql("INSERT INTO hon.people(id,organization_id,school_id,given_name,family_name) VALUES($1,$2,$3,'Tia','Trial')", [k.person, ids.organization, ids.schoolA]);
  await sql("INSERT INTO hon.crm_pipelines(id,organization_id,school_id,name) VALUES($1,$2,$3,'Kiosk')", [k.pipeline, ids.organization, ids.schoolA]);
  await sql("INSERT INTO hon.crm_pipeline_stages(id,organization_id,school_id,pipeline_id,name,position) VALUES($1,$2,$3,$4,'New',1)", [k.stage, ids.organization, ids.schoolA, k.pipeline]);
  await sql("INSERT INTO hon.crm_leads(id,organization_id,school_id,primary_person_id,pipeline_id,pipeline_stage_id,status) VALUES($1,$2,$3,$4,$5,$6,'OPEN')", [k.lead, ids.organization, ids.schoolA, k.person, k.pipeline, k.stage]);
  await sql(`INSERT INTO hon.crm_appointments(id,organization_id,school_id,crm_lead_id,appointment_type,status,starts_at,ends_at,created_by_principal_id)
    VALUES($1,$2,$3,$4,'TRIAL','SCHEDULED',$5,$6,$7)`, [k.appt, ids.organization, ids.schoolA, k.lead, tRow.starts_at, tRow.ends_at, OWN.principal]);
  await sql('BEGIN');
  try { // The proof stands in for the kiosk: its guards are off only inside this transaction.
    for (const table of ['walkin_kiosk_devices', 'walkin_visits']) await sql(`ALTER TABLE hon.${table} DISABLE TRIGGER USER`);
    await sql(`INSERT INTO hon.walkin_kiosk_devices(id,organization_id,school_id,label,token_digest,started_by,ends_at)
      VALUES($1,$2,$3,'Front desk',$4,$5,clock_timestamp()+interval '1 hour')`, [k.device, ids.organization, ids.schoolA, 'b'.repeat(64), OWN.principal]);
    await sql(`INSERT INTO hon.walkin_visits(id,organization_id,school_id,device_id,lead_id,contact_person_id,language,settings_version,offer_key,offer_kind,offer_name,
      price_minor,currency,emergency_name,emergency_phone,heard_from,marketing_opt_in,local_date,payment_state,key_hash,payload_hash,trial_session_id,trial_appointment_id)
      VALUES($1,$2,$3,$4,$5,$6,'en',1,'trial','TRIAL','Trial class',2500,'USD','','','',false,current_date,'PAY_AT_DESK',$7,$7,$8,$9)`,
      [k.visit, ids.organization, ids.schoolA, k.device, k.lead, k.person, 'a'.repeat(64), trialClass, k.appt]);
    for (const table of ['walkin_kiosk_devices', 'walkin_visits']) await sql(`ALTER TABLE hon.${table} ENABLE TRIGGER USER`);
    await sql('COMMIT');
  } catch (error) { await sql('ROLLBACK'); throw error; }
  const CT = (await success(() => addBlockOut(MANAGER, { label: 'Trial day closed', firstDate: trialDay, lastDate: trialDay, cancelClasses: true }), 'a closure over a kiosk trial')).data;
  ok(CT.closure.kept.some((x) => x.sessionId === trialClass && x.reason === 'TRIAL') && await status(trialClass) === 'SCHEDULED', `the kiosk-trial class is kept and named ${JSON.stringify(CT.closure.kept)}`);
  ok((await sql('SELECT status::text s FROM hon.crm_appointments WHERE id=$1', [k.appt])).rows[0].s === 'SCHEDULED', 'the trial stays scheduled');

  // 8c. A roster split re-checks closures (classes move by UPDATE, so the occurrence trigger does not run): a class moved onto a
  // closure day is cancelled and recorded; a class a still-active closure cancelled, moved onto an open day, is scheduled again.
  const d5 = addDays(today, 16);
  const A5 = (await success(() => create(MANAGER, { ...weekly, name: 'Closure split class', localDate: d5, repeatWeekdays: [isoDay(d5)] }), 'a roster for the closure split')).data.seriesId;
  const S5 = await current(A5), A5row = await series(A5);
  const onto = (await success(() => addBlockOut(MANAGER, { label: 'Move onto', firstDate: addDays(d5, 8), lastDate: addDays(d5, 8), cancelClasses: true }), 'a closure the day after the second class')).data;
  const offC = (await success(() => addBlockOut(MANAGER, { label: 'Move off', firstDate: S5[2].local_date, lastDate: S5[2].local_date, cancelClasses: true }), 'a closure on the third class')).data;
  ok(await status(S5[1].id) === 'SCHEDULED' && await status(S5[2].id) === 'CANCELLED', 'before the split: the second class open, the third closed');
  const r5a = await sessionRow(S5[0].id), next5 = await localIso(addDays(d5, 1), '17:00');
  await success(() => moveFuture(MANAGER, S5[0].id, { expectedVersion: r5a.version, expectedRosterVersion: A5row.version, startsAt: next5, endsAt: at(next5, 60) }), 'split a day later');
  ok(await dayOf(S5[1].id) === addDays(d5, 8) && await status(S5[1].id) === 'CANCELLED', 'the class moved onto the closure day is cancelled');
  ok((await sql('SELECT count(*)::int n FROM hon.calendar_closure_cancellations WHERE block_out_id=$1 AND class_session_id=$2', [onto.blockOutId, S5[1].id])).rows[0].n === 1, 'and recorded on that closure');
  ok(await dayOf(S5[2].id) === addDays(S5[2].local_date, 1) && await status(S5[2].id) === 'SCHEDULED', 'the closed class moved off the closure day is open again');
  ok(offC.closure.cancelledClasses >= 1, 'the third class had been closed');

  // 9. Booking-type times skip closure days (C5).
  const bt = (await sql(`INSERT INTO hon.school_booking_types(organization_id,school_id,name,template,duration_minutes,spots_per_time,weekly_hours,horizon_days,notice_hours,audience,status,actor_principal_id)
    VALUES($1,$2,'Parent meeting','PARENT_MEETING',60,1,$3::jsonb,60,0,'OPEN','DRAFT',$4) RETURNING id`,
  [ids.organization, ids.schoolA, JSON.stringify([1, 2, 3, 4, 5, 6, 7].map((day) => ({ day, start: '09:00', end: '12:00' }))), OWN.principal])).rows[0].id;
  const times = async (d) => (await sql('SELECT count(*)::int n FROM hon.school_booking_types x, hon.school_booking_type_times(x,$2,500) t WHERE x.id=$1 AND t.local_date=$3', [bt, LA, d])).rows[0].n;
  const timeOk = async (d) => (await sql("SELECT hon.school_booking_type_time_ok(x,$2,(($3::date+time '10:00') AT TIME ZONE $2)) ok FROM hon.school_booking_types x WHERE x.id=$1", [bt, LA, d])).rows[0].ok;
  ok(await times(c2Day) === 0 && await times(addDays(c2Day, 1)) === 3, 'no booking times on a closure day');
  ok(await timeOk(c2Day) === false && await timeOk(addDays(c2Day, 1)) === true, 'a closure-day time is refused');
  ok(await times(closedDay) === 0, 'none on the holiday either');

  // 10. The public calendar lists closures of the next 28 days (C6).
  const share = (await success(() => createShare(OWN, { expectedVersion: null, kind: 'PROGRAM', name: 'Adult Karate', description: '', programId: programs.a, memberIds: [], ageMin: null, ageMax: null, enabled: true }), 'a public calendar')).data;
  const pub = await publicRead(share.publicId);
  ok(pub.status === 200 && Array.isArray(pub.body.data.closures), 'the public read has closures');
  const labels = pub.body.data.closures.map((c) => c.label);
  ok(labels.includes('Tournament') && !labels.includes('Snow') && !labels.includes('Holiday'), `closures of the next 28 days only: ${labels.join()}`);
  ok(pub.body.data.closures.every((c) => Object.keys(c).sort().join() === 'firstDate,label,lastDate'), 'label and dates only');
  ok(!pub.body.data.times.some((t) => t.localDate === c2Day && t.name === 'Late class'), 'a cancelled class is not offered');

  // 11. Removing a closure restores its future classes (C4): the moved roster class at its new time, the one-off class;
  // bookings stay cancelled.
  const c1Now = (await sql('SELECT version FROM hon.calendar_block_outs WHERE id=$1', [C1.blockOutId])).rows[0].version;
  await refused(() => removeBlockOut(MANAGER, C1.blockOutId, { expectedVersion: c1Now + 1 }), 409, 'VERSION_CONFLICT', 'a stale remove');
  const off1 = (await success(() => removeBlockOut(MANAGER, C1.blockOutId, { expectedVersion: c1Now }), 'remove the holiday')).data;
  ok(off1.status === 'REMOVED' && off1.restoredClasses === 2, `restored ${off1.restoredClasses}`);
  ok(await status(S[6].id) === 'SCHEDULED' && (await sessionRow(S[6].id)).local_start === '18:30' && await status(extraBooked) === 'SCHEDULED', 'classes are back, the roster one at its new time');
  ok(await bookingStatus(extraBooking) === 'CANCELLED', 'bookings stay cancelled');
  ok((await current(B)).some((x) => x.id === S[6].id), 'the restored class belongs to the new roster');

  // 12. A closure over more than 500 classes is refused whole (C2 limit).
  await sql(`INSERT INTO hon.class_sessions(organization_id,school_id,program_id,name,starts_at,ends_at,capacity,booking_policy)
    SELECT $1,$2,$3,'Bulk',(($4::date+time '06:00') AT TIME ZONE $5)+make_interval(mins=>g),(($4::date+time '06:00') AT TIME ZONE $5)+make_interval(mins=>g+5),5,'WALK_IN'
    FROM generate_series(1,501) g`, [ids.organization, ids.schoolB, (await sql('SELECT id FROM hon.programs WHERE school_id=$1', [ids.schoolB])).rows[0].id, addDays(today, 20), LA]);
  await refused(() => addBlockOut(OTHER_SCHOOL, { label: 'Too many', firstDate: addDays(today, 20), lastDate: addDays(today, 20), cancelClasses: true }), 409, 'CALENDAR_SETTINGS_LIMIT', 'more than 500 classes');
  ok((await sql("SELECT count(*)::int n FROM hon.class_sessions WHERE school_id=$1 AND status='CANCELLED'", [ids.schoolB])).rows[0].n === 0
    && (await sql("SELECT count(*)::int n FROM hon.calendar_block_outs WHERE school_id=$1", [ids.schoolB])).rows[0].n === 0, 'nothing changed');

  // 13. Immutable records; runtime ACL: EXECUTE on the new entry point only, nothing on the new tables or helpers.
  await sql('BEGIN');
  await rejectsSql(() => sql('DELETE FROM hon.class_series_adoptions WHERE series_id=$1', [B]), /./, 'adoptions cannot be deleted');
  await rejectsSql(() => sql('UPDATE hon.class_series_adoptions SET local_date=local_date WHERE series_id=$1', [B]), /./, 'adoptions are immutable');
  await rejectsSql(() => sql('UPDATE hon.calendar_closure_cancellations SET cancelled_bookings=0 WHERE block_out_id=$1', [C1.blockOutId]), /./, 'closure cancellations are immutable');
  await sql('ROLLBACK');
  { const fr = (await sql(`SELECT has_function_privilege($1,'hon.move_calendar_roster_from(text,uuid,jsonb,text,uuid,uuid)','EXECUTE') runtime, p.prosecdef,
      EXISTS(SELECT 1 FROM aclexplode(p.proacl) a WHERE a.grantee=0) public FROM pg_proc p WHERE p.oid='hon.move_calendar_roster_from(text,uuid,jsonb,text,uuid,uuid)'::regprocedure`, [CRM_CLOSE_RUNTIME_ROLE])).rows[0];
    ok(fr.runtime && fr.prosecdef && !fr.public, 'runtime may execute the definer split; PUBLIC may not'); }
  for (const fn of ['class_session_current_roster(uuid)', 'class_series_current_sessions(uuid)', 'calendar_closure_on(uuid,uuid,date)',
    'calendar_closure_cancel_session(hon.calendar_block_outs,uuid)', 'calendar_closure_apply(hon.calendar_block_outs)', 'class_series_occurrence_closure()']) {
    const fr = (await sql(`SELECT has_function_privilege($1,$2,'EXECUTE') runtime, EXISTS(SELECT 1 FROM aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a WHERE a.grantee=0) public
      FROM pg_proc p WHERE p.oid=$2::regprocedure`, [CRM_CLOSE_RUNTIME_ROLE, `hon.${fn}`])).rows[0];
    ok(!fr.runtime && !fr.public, `helper ${fn} is private`);
  }
  for (const table of ['class_series_adoptions', 'calendar_closure_cancellations']) {
    await assert.rejects(runtime.query(`SELECT * FROM hon.${table} LIMIT 1`), /permission denied/); checks += 1;
  }
  ok(!(await sql("SELECT has_column_privilege($1,'hon.calendar_block_outs','cancels_classes','SELECT') s", [CRM_CLOSE_RUNTIME_ROLE])).rows[0].s, 'runtime cannot read the closure column directly');
  { const verify = await readFile(resolve(repo, 'infra/postgres/011_verify_supabase_hon_runtime.sql'), 'utf8');
    const startMark = '-- Calendar roster split and closures exact verification (0796)', endMark = '-- End calendar roster split and closures exact verification.';
    const section = verify.split(startMark)[1]?.split(endMark)[0];
    ok(section, startMark);
    await sql(section.replace(/^[^\n]*\n/, '').replaceAll('hon_runtime', CRM_CLOSE_RUNTIME_ROLE)); checks += 1; }

  console.log(`PASS: calendar roster split and closures (0796): ${checks} checks.`);
} finally {
  if (app) await app.close();
  await cleanup().catch((error) => console.error('cleanup failed', error));
  await runtime.end();
  await admin.end();
}
