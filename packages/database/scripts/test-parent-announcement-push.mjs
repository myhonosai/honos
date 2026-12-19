/**
 * Parent announcement push proof (0601, with 0658 staff-chosen alerts for announcements and family-message replies) over signed HTTP (HON session cookie -> HonIdentityGuard + human UI guards ->
 * ParentPushController / SchoolAnnouncementsController -> protected definer functions on the restricted runtime role with
 * forced RLS), plus the 0601 worker functions and the API worker with a fake Expo transport, on the guarded disposable
 * CRM-close fixture only. Synthetic names and tokens only; nothing is sent anywhere.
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
const M = await load('announcements/school-announcements.controller.js');
const { SchoolAnnouncementsService } = await load('announcements/school-announcements.service.js');
const P = await load('parent-push/parent-push.controller.js');
const { ParentPushService } = await load('parent-push/parent-push.service.js');
const { ParentPushWorker } = await load('parent-push/parent-push-worker.js');
const FM = await load('families/family-messages.controller.js');
const AA = await load('announcements/parent-auto-alerts.controller.js');
const { ParentAutoAlertsService } = await load('announcements/parent-auto-alerts.service.js');
const { FamilyMessagesService } = await load('families/family-messages.service.js');

const admin = new pg.Client(targets.owner);
await admin.connect();
await verifyCrmCloseProofConnection(admin, CRM_CLOSE_OWNER_ROLE);
const runtime = new pg.Client(targets.runtime);
await runtime.connect();
await verifyCrmCloseProofConnection(runtime, CRM_CLOSE_RUNTIME_ROLE);

const session = { mode: 'OIDC', audience: 'hon-parent-push', secret: randomBytes(32).toString('hex') };
process.env.HON_AUTH_MODE = session.mode; process.env.HON_SESSION_AUDIENCE = session.audience; process.env.HON_SESSION_JWT_SECRET = session.secret;

const LA = 'America/Los_Angeles';
const ids = Object.fromEntries(['organization', 'otherOrganization', 'school', 'otherSchool', 'family', 'otherFamily', 'busyFamily'].map((key) => [key, randomUUID()]));
const PREFIX = `ppush-${ids.organization}`;
const sql = (text, values = []) => admin.query(text, values);
let checks = 0;
const ok = (condition, message) => { checks += 1; assert.ok(condition, message); };
let app, origin;
const database = new RuntimeDatabaseService();

async function startApp() {
  const module = await Test.createTestingModule({
    controllers: [P.ParentPushController, M.SchoolAnnouncementsController, FM.ParentFamilyMessagesController, FM.FamilyMessagesInboxController, AA.ParentAutoAlertsController],
    providers: [HonIdentityGuard, HonIdentityService, SchoolAnnouncementsService, ParentPushService, P.ParentPushRegisterGuard, P.ParentPushUnregisterGuard, P.ParentPushStatusGuard,
      FamilyMessagesService, FM.ParentFamilyMessagesReadGuard, FM.ParentFamilyMessagesSendGuard, FM.FamilyMessagesInboxReadGuard, FM.FamilyMessagesMarkReadGuard, FM.FamilyMessagesReplyGuard,
      M.SchoolAnnouncementsReadGuard, M.SchoolAnnouncementsPublishGuard, M.SchoolAnnouncementsWithdrawGuard,
      ParentAutoAlertsService, AA.ParentAutoAlertsReadGuard, AA.ParentAutoAlertsSetGuard, { provide: RuntimeDatabaseService, useValue: database }],
  }).compile();
  app = module.createNestApplication({ logger: false, bodyParser: false });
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
function call(actor, method, path, { body, key = randomUUID(), command, headers = {} } = {}) {
  const sent = {
    Cookie: `${HON_SESSION_COOKIE}=${issueSession({ externalSubject: actor.subject }, session)}`,
    Origin: origin, 'Sec-Fetch-Site': 'same-origin', 'Sec-Fetch-Mode': 'cors', 'Sec-Fetch-Dest': 'empty', Accept: 'application/json',
    ...(method === 'POST' ? { 'Content-Type': 'application/json', ...(command ? { 'X-Hon-Human-Command': command } : {}), ...(key ? { 'Idempotency-Key': key } : {}) } : {}),
    ...headers,
  };
  for (const [name, value] of Object.entries(sent)) if (value === undefined) delete sent[name];
  return send(new URL(`${origin}/v1${path}`), method, sent, body === undefined ? undefined : JSON.stringify(body));
}
const base = (actor) => `/organizations/${actor.org}/schools/${actor.school}/announcements`;
const register = (actor, body, options = {}) => call(actor, 'POST', '/parent/push-devices', { body, command: 'parent.push_device.register', ...options });
const unregister = (actor, body, options = {}) => call(actor, 'POST', '/parent/push-devices/unregister', { body, command: 'parent.push_device.unregister', ...options });
const publish = (actor, body, options = {}) => call(actor, 'POST', base(actor), { body, command: 'school_announcements.publish', ...options });
const withdraw = (actor, id, body, options = {}) => call(actor, 'POST', `${base(actor)}/${id}/withdraw`, { body, command: 'school_announcements.withdraw', ...options });

async function success(read, label, expectedStatus = 200) {
  const { status, body, headers } = await read();
  assert.equal(status, expectedStatus, `${label}: expected ${expectedStatus}, got ${status} ${JSON.stringify(body).slice(0, 400)}`);
  ok(/no-store/.test(headers['cache-control'] ?? ''), `${label}: never cached`);
  return body;
}
async function refused(read, expectedStatus, expectedCode, label) {
  const { status, body } = await read();
  assert.equal(status, expectedStatus, `${label}: expected ${expectedStatus}, got ${status} ${JSON.stringify(body).slice(0, 400)}`);
  if (expectedCode) assert.equal(body.code, expectedCode, `${label}: expected ${expectedCode}, got ${JSON.stringify(body).slice(0, 400)}`);
  ok(!('data' in body), `${label}: a refusal returns no data`);
}

// Disposable-fixture cleanup only (as in the 0286 and 0329 proofs).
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
    await sql('DELETE FROM hon.principal_role_grants WHERE principal_id IN (SELECT p.id FROM hon.principals p JOIN hon.users u ON u.id=p.user_id WHERE u.external_subject LIKE $1)', [`${PREFIX}-%`]);
    await sql('DELETE FROM hon.principals WHERE user_id IN (SELECT id FROM hon.users WHERE external_subject LIKE $1)', [`${PREFIX}-%`]);
    await sql('DELETE FROM hon.users WHERE external_subject LIKE $1', [`${PREFIX}-%`]);
    await sql('DELETE FROM hon.schools WHERE organization_id = ANY($1::uuid[])', [[ids.organization, ids.otherOrganization]]);
    await sql('DELETE FROM hon.organizations WHERE id = ANY($1::uuid[])', [[ids.organization, ids.otherOrganization]]);
    await sql('COMMIT');
  } catch (error) { await sql('ROLLBACK'); throw error; }
}

async function person(label, name = 'Person') {
  const user = randomUUID(), principal = randomUUID(), subject = `${PREFIX}-${label}`;
  await sql('INSERT INTO hon.users(id,external_subject,email,display_name) VALUES($1,$2,$3,$4)', [user, subject, `${user}@example.test`, name]);
  await sql("INSERT INTO hon.principals(id,principal_type,user_id,display_name) VALUES($1,'HUMAN_USER',$2,$3)", [principal, user, name]);
  return { subject, principal, org: ids.organization, school: ids.school };
}
async function grant(actor, family, level) {
  await sql("INSERT INTO hon.family_access_grants(organization_id,school_id,family_id,principal_id,access_level,effective_from,granted_by_principal_id) VALUES($1,$2,$3,$4,$5,clock_timestamp()-interval '1 day',$4)",
    [ids.organization, ids.school, family, actor.principal, level]);
}
async function role(org, permissions, code) {
  const id = randomUUID();
  await sql('INSERT INTO hon.roles(id,organization_id,code,name,is_system_role) VALUES($1,$2,$3,$3,false)', [id, org, code ?? `STAFF_${id.slice(0, 8)}`]);
  for (const permission of permissions) await sql('INSERT INTO hon.role_permissions(role_id,organization_id,permission_code) VALUES($1,$2,$3)', [id, org, permission]);
  return id;
}
async function staff(label, roleId, { org = ids.organization, school = ids.school } = {}) {
  const actor = await person(label, 'Coach Secret-Staff-Name');
  const id = randomUUID();
  await sql("INSERT INTO hon.principal_role_grants(id,organization_id,school_id,principal_id,role_id,granted_by_principal_id,effective_from) VALUES($1,$2,$3,$4,$5,$4,clock_timestamp()-interval '1 day')",
    [id, org, school, actor.principal, roleId]);
  return { ...actor, org, school, grant: id };
}

let GUARDIAN, VIEWER, OUTSIDER, TWO, OTHER_PARENT, COACH, COACH_B, MANY;
async function seed() {
  await sql("INSERT INTO hon.organizations(id,legal_name,display_name) VALUES($1,'Push Org','Push Org'),($2,'Push Other Org','Push Other Org')", [ids.organization, ids.otherOrganization]);
  await sql("INSERT INTO hon.organization_entitlements(organization_id,tier,effective_from) VALUES($1,'CORE',clock_timestamp()-interval '1 day'),($2,'CORE',clock_timestamp()-interval '1 day')", [ids.organization, ids.otherOrganization]);
  await sql('INSERT INTO hon.schools(id,organization_id,name,slug,timezone) VALUES($1,$2,$3,$4,$5),($6,$2,$7,$8,$5)',
    [ids.school, ids.organization, 'Push Dojo', `ppush-a-${ids.school.slice(0, 8)}`, LA, ids.otherSchool, 'Push Dojo B', `ppush-b-${ids.otherSchool.slice(0, 8)}`]);
  await sql("INSERT INTO hon.families(id,organization_id,school_id,display_name) VALUES($1,$3,$4,'Kim Family'),($2,$3,$4,'Other Family')",
    [ids.family, ids.otherFamily, ids.organization, ids.school]);
  await sql("INSERT INTO hon.families(id,organization_id,school_id,display_name) VALUES($1,$2,$3,'B Family')", [ids.busyFamily, ids.organization, ids.otherSchool]);
  GUARDIAN = await person('guardian', 'Secret-Parent-Name'); VIEWER = await person('viewer'); OUTSIDER = await person('outsider'); TWO = await person('two');
  OTHER_PARENT = await person('other-parent'); MANY = await person('many');
  await grant(GUARDIAN, ids.family, 'PRIMARY_GUARDIAN'); await grant(VIEWER, ids.family, 'VIEWER'); await grant(MANY, ids.otherFamily, 'PRIMARY_GUARDIAN');
  await grant(TWO, ids.family, 'PRIMARY_GUARDIAN'); await grant(TWO, ids.otherFamily, 'PRIMARY_GUARDIAN');
  await sql("INSERT INTO hon.family_access_grants(organization_id,school_id,family_id,principal_id,access_level,effective_from,granted_by_principal_id) VALUES($1,$2,$3,$4,'PRIMARY_GUARDIAN',clock_timestamp()-interval '1 day',$4)",
    [ids.organization, ids.otherSchool, ids.busyFamily, OTHER_PARENT.principal]);
  OTHER_PARENT.school = ids.otherSchool;
  COACH = await staff('coach', await role(ids.organization, ['family_messages.manage']));
  COACH_B = await staff('coach-b', await role(ids.organization, ['family_messages.manage']), { school: ids.otherSchool });
}

const tokenOf = (label) => `ExponentPushToken[${(label + 'xxxxxxxxxxxxxxxx').replace(/[^A-Za-z0-9]/g, 'x').slice(0, 22)}]`;
const devices = (principal) => sql('SELECT * FROM hon.parent_push_devices WHERE principal_id=$1 ORDER BY registered_at, id', [principal]).then((r) => r.rows);
const delivery = (id) => sql('SELECT * FROM hon.parent_push_deliveries WHERE id=$1', [id]).then((r) => r.rows[0]);
const claim = (limit = 100, lease = 60) => sql('SELECT * FROM hon.claim_parent_push_deliveries($1,$2)', [limit, lease]).then((r) => r.rows);
const recordSend = (d, outcome) => sql('SELECT hon.record_parent_push_send($1::uuid,$2::uuid,$3::jsonb) AS data', [d.delivery_id, d.lease_token, JSON.stringify(outcome)]).then((r) => r.rows[0].data);
const claimReceipts = (limit = 100, lease = 60) => sql('SELECT * FROM hon.claim_parent_push_receipts($1,$2)', [limit, lease]).then((r) => r.rows);
const recordReceipt = (d, outcome) => sql('SELECT hon.record_parent_push_receipt($1::uuid,$2::uuid,$3::jsonb) AS data', [d.delivery_id, d.lease_token, JSON.stringify(outcome)]).then((r) => r.rows[0].data);
async function backdate(sqlText, values) {
  await sql('ALTER TABLE hon.parent_push_deliveries DISABLE TRIGGER parent_push_deliveries_guard');
  try { await sql(sqlText, values); } finally { await sql('ALTER TABLE hon.parent_push_deliveries ENABLE TRIGGER parent_push_deliveries_guard'); }
}
// 0658: staff tick "Also send as a phone alert"; every 0601 step below posts with the box ticked.
async function post(actor, title, phoneAlert = true) {
  return (await success(() => publish(actor, { title, body: `Secret body text for ${title}`, ...(phoneAlert === 'absent' ? {} : { phoneAlert }) }), `publish ${title}`, 201)).data.announcement;
}
const ours = (rows) => rows.filter((r) => r.title === 'Push Dojo' || r.title === 'Push Dojo B');

try {
  await cleanup();
  await seed();
  await startApp();
  // Other fixtures' leftovers would be claimed too; the fixture is disposable, so start from an empty queue.
  ok((await sql("SELECT count(*)::int n FROM hon.parent_push_deliveries WHERE status IN ('QUEUED','SENDING')")).rows[0].n === 0, 'empty queue to start');

  // 0. Status: whether the server sends at all (off here); signed in only, no selectors.
  delete process.env.HON_PARENT_PUSH_APPROVED;
  ok((await success(() => call(GUARDIAN, 'GET', '/parent/push-devices/status'), 'status')).data.sending === false, 'status: not sending');
  await refused(() => call(GUARDIAN, 'GET', '/parent/push-devices/status?schoolId=x'), 400, 'PARENT_PUSH_SELECTORS_NOT_ACCEPTED', 'status takes no selector');
  await refused(() => call(GUARDIAN, 'GET', '/parent/push-devices/status', { headers: { 'X-Hon-Source': 'AI_AGENT' } }), 403, 'HUMAN_UI_REQUIRED', 'status refuses a delegated source');

  // 1. Register: closed body, Expo token shape, platform, key, command, one live grant.
  const T1 = tokenOf('guardian-phone');
  for (const [label, body] of [['no token', { platform: 'ios' }], ['bad token', { expoPushToken: 'abc', platform: 'ios' }],
    ['bad platform', { expoPushToken: T1, platform: 'web' }], ['extra key', { expoPushToken: T1, platform: 'ios', schoolId: ids.school }],
    ['not text', { expoPushToken: 1, platform: 'ios' }], ['short token', { expoPushToken: 'ExponentPushToken[abc]', platform: 'ios' }]]) {
    await refused(() => register(GUARDIAN, body), 400, 'VALIDATION_FAILED', `register validation: ${label}`);
  }
  await refused(() => register(GUARDIAN, { expoPushToken: T1, platform: 'ios' }, { key: null }), 409, 'IDEMPOTENCY_KEY_REQUIRED', 'register without a key');
  await refused(() => register(GUARDIAN, { expoPushToken: T1, platform: 'ios' }, { command: 'parent.push_device.unregister' }), 403, 'HUMAN_UI_REQUIRED', 'register under another command');
  await refused(() => register(GUARDIAN, { expoPushToken: T1, platform: 'ios' }, { headers: { 'Sec-Fetch-Site': 'cross-site' } }), 403, 'HUMAN_UI_REQUIRED', 'cross-site register');
  await refused(() => register(OUTSIDER, { expoPushToken: T1, platform: 'ios' }), 403, 'PARENT_PUSH_FORBIDDEN', 'no family grant');
  await refused(() => register(TWO, { expoPushToken: T1, platform: 'ios' }), 403, 'PARENT_PUSH_FORBIDDEN', 'two families are ambiguous');
  await refused(() => register(COACH, { expoPushToken: T1, platform: 'ios' }), 403, 'PARENT_PUSH_FORBIDDEN', 'staff are not a family');
  await refused(() => call(GUARDIAN, 'POST', '/parent/push-devices?schoolId=x', { body: { expoPushToken: T1, platform: 'ios' }, command: 'parent.push_device.register' }), 400, 'PARENT_PUSH_SELECTORS_NOT_ACCEPTED', 'no selector');
  const first = (await success(() => register(GUARDIAN, { expoPushToken: T1, platform: 'ios' }), 'guardian registers')).data;
  ok(first.replayed === false && first.device.platform === 'ios', 'a new phone');
  const again = (await success(() => register(GUARDIAN, { expoPushToken: T1, platform: 'ios' }), 'guardian registers again')).data;
  ok(again.replayed === true && again.device.deviceId === first.device.deviceId, 'the same phone again is the same row');
  let rows = await devices(GUARDIAN.principal);
  ok(rows.length === 1 && rows[0].school_id === ids.school && rows[0].revoked_at === null && rows[0].last_seen_at >= rows[0].registered_at, 'one live phone at the grant school');
  ok((await sql("SELECT count(*)::int n FROM hon.audit_events WHERE entity_type='PARENT_PUSH_DEVICE' AND entity_id=$1", [first.device.deviceId])).rows[0].n === 1, 'one audit row, no repeat for the same phone');
  ok((await sql("SELECT count(*)::int n FROM hon.audit_events WHERE entity_type='PARENT_PUSH_DEVICE' AND (next_state::text LIKE '%PushToken%' OR prior_state::text LIKE '%PushToken%')")).rows[0].n === 0, 'tokens never enter the audit log');

  // 2. The same phone signed in by someone else moves to them; the first person's row is let go.
  const TV = tokenOf('shared-phone');
  const g2 = (await success(() => register(GUARDIAN, { expoPushToken: TV, platform: 'android' }), 'guardian second phone')).data;
  const moved = (await success(() => register(VIEWER, { expoPushToken: TV, platform: 'android' }), 'viewer signs in on it')).data;
  ok(moved.replayed === false && moved.device.deviceId !== g2.device.deviceId, 'a new row for the new person');
  ok((await sql('SELECT revoke_reason FROM hon.parent_push_devices WHERE id=$1', [g2.device.deviceId])).rows[0].revoke_reason === 'REPLACED', 'the old row is let go as REPLACED');
  ok((await sql('SELECT count(*)::int n FROM hon.parent_push_devices WHERE expo_token=$1 AND revoked_at IS NULL', [TV])).rows[0].n === 1, 'one live owner per token');

  // 3. At most 10 live phones per person; the least recently seen goes first.
  const manyTokens = Array.from({ length: 11 }, (_, i) => tokenOf(`many-${i}`));
  for (const t of manyTokens) { await success(() => register(MANY, { expoPushToken: t, platform: 'android' }), 'many phones'); await new Promise((r) => setTimeout(r, 2)); }
  rows = await devices(MANY.principal);
  ok(rows.filter((r) => !r.revoked_at).length === 10 && rows.find((r) => r.expo_token === manyTokens[0]).revoke_reason === 'DEVICE_LIMIT', '10 live phones; the oldest let go');

  // 4. Unregister: only the person's own live token; nothing to let go is not an error.
  ok((await success(() => unregister(VIEWER, { expoPushToken: T1 }), 'viewer cannot let go of the guardian phone')).data.unregistered === false, 'not your phone');
  ok((await success(() => unregister(MANY, { expoPushToken: manyTokens[1] }), 'many signs out')).data.unregistered === true, 'signed out');
  ok((await success(() => unregister(MANY, { expoPushToken: manyTokens[1] }), 'twice')).data.unregistered === false, 'second sign out is a no-op');
  ok((await sql('SELECT revoke_reason FROM hon.parent_push_devices WHERE expo_token=$1', [manyTokens[1]])).rows[0].revoke_reason === 'SIGNED_OUT', 'SIGNED_OUT');
  await refused(() => unregister(GUARDIAN, { expoPushToken: 'nope' }), 400, 'VALIDATION_FAILED', 'unregister validation');
  await refused(() => unregister(OUTSIDER, { expoPushToken: T1 }), 403, 'PARENT_PUSH_FORBIDDEN', 'unregister without a grant');
  // Other school phone (to prove no cross-school fanout).
  const TB = tokenOf('other-school-phone');
  await success(() => register(OTHER_PARENT, { expoPushToken: TB, platform: 'ios' }), 'other school parent registers');

  // 5. Nothing is fanned out or sent while the worker is off: publishing alone writes no delivery.
  const A = await post(COACH, 'Closed Monday');
  ok((await sql('SELECT count(*)::int n FROM hon.parent_push_deliveries WHERE announcement_id=$1', [A.announcementId])).rows[0].n === 0, 'publishing queues nothing by itself');
  const offStore = { isConfigured: () => true, claim: async () => { throw new Error('must not claim'); } };
  const offWorker = new ParentPushWorker(offStore, { readiness: () => 'NOT_APPROVED' });
  ok((await offWorker.runOnce()).claimed === 0, 'the worker does nothing until sends are approved');
  ok((await sql('SELECT count(*)::int n FROM hon.parent_push_fanouts WHERE announcement_id=$1', [A.announcementId])).rows[0].n === 0, 'not fanned out while off');

  // 6. Claim: fan out once to the school's live phones only, then lease with the school name and the title only.
  const claimed = ours(await claim());
  const live = (await sql("SELECT d.id FROM hon.parent_push_devices d WHERE d.school_id=$1 AND d.revoked_at IS NULL", [ids.school])).rows.map((r) => r.id);
  ok(live.length === 11 && claimed.length === 11, `one delivery per live phone at the school (guardian, viewer, 9 of many), got ${claimed.length}/${live.length}`);
  ok(claimed.every((c) => c.title === 'Push Dojo' && c.body === 'Closed Monday' && c.push_kind === 'school_announcement' && c.announcement_id === A.announcementId && c.thread_id === null && c.attempts === 1), 'school name and title only');
  ok(!JSON.stringify(claimed).includes('Secret body text') && !JSON.stringify(claimed).includes('Secret-Parent-Name'), 'no body text or names reach the worker');
  ok(!claimed.some((c) => c.expo_token === TB) && !claimed.some((c) => c.expo_token === manyTokens[0] || c.expo_token === manyTokens[1]), 'no other school and no let-go phones');
  ok(ours(await claim()).length === 0, 'fanned out exactly once');
  await assert.rejects(sql('SELECT * FROM hon.claim_parent_push_deliveries(0,60)')); checks += 1;
  await assert.rejects(sql('SELECT * FROM hon.claim_parent_push_deliveries(10,5)')); checks += 1;

  // 7. Recording a send: exact lease only; SENT, FAILED, UNKNOWN, RETRYABLE; DeviceNotRegistered lets the phone go.
  const byToken = Object.fromEntries(claimed.map((c) => [c.expo_token, c]));
  const g = byToken[T1], v = byToken[TV];
  const m = claimed.filter((c) => manyTokens.includes(c.expo_token));
  ok((await sql('SELECT hon.record_parent_push_send($1::uuid,$2::uuid,$3::jsonb) AS data', [g.delivery_id, randomUUID(), JSON.stringify({ outcome: 'SENT', ticketId: 'abc' })])).rows[0].data.recorded === false, 'a wrong lease records nothing');
  await assert.rejects(recordSend(g, { outcome: 'SENT' })); checks += 1;
  await assert.rejects(recordSend(g, { outcome: 'SENT', ticketId: 'bad ticket!' })); checks += 1;
  await assert.rejects(recordSend(g, { outcome: 'FAILED', failureCode: 'x', extra: 1 })); checks += 1;
  ok((await recordSend(g, { outcome: 'SENT', ticketId: 'ticket-guardian-1' })).status === 'SENT', 'sent with a ticket');
  ok((await recordSend(g, { outcome: 'FAILED', failureCode: 'Late' })).recorded === false, 'a recorded send cannot be recorded again');
  ok((await recordSend(v, { outcome: 'FAILED', failureCode: 'DeviceNotRegistered' })).status === 'FAILED', 'failed');
  ok((await sql('SELECT revoke_reason FROM hon.parent_push_devices WHERE expo_token=$1 AND principal_id=$2', [TV, VIEWER.principal])).rows[0].revoke_reason === 'DEVICE_NOT_REGISTERED', 'DeviceNotRegistered lets the phone go');
  ok((await recordSend(m[0], { outcome: 'UNKNOWN', failureCode: 'NO_ANSWER' })).status === 'UNKNOWN', 'no answer is UNKNOWN');
  ok((await recordSend(m[1], { outcome: 'RETRYABLE', failureCode: 'RATE_LIMITED' })).status === 'QUEUED', 'a definite refusal goes back to the queue');
  let retry = ours(await claim()).find((c) => c.delivery_id === m[1].delivery_id);
  ok(retry && retry.attempts === 2, 'claimed again as attempt 2');
  ok((await recordSend(retry, { outcome: 'RETRYABLE', failureCode: 'RATE_LIMITED' })).status === 'QUEUED', 'attempt 2 refused');
  retry = ours(await claim()).find((c) => c.delivery_id === m[1].delivery_id);
  ok(retry && retry.attempts === 3, 'attempt 3');
  const exhausted = await recordSend(retry, { outcome: 'RETRYABLE', failureCode: 'RATE_LIMITED' });
  ok(exhausted.status === 'FAILED' && (await delivery(m[1].delivery_id)).failure_code === 'RETRIES_EXHAUSTED', 'three attempts at most');

  // 8. A send lease that runs out is UNKNOWN on the next claim and is never sent again.
  await backdate("UPDATE hon.parent_push_deliveries SET lease_until=clock_timestamp()-interval '1 second' WHERE id=$1", [m[2].delivery_id]);
  ok(!ours(await claim()).some((c) => c.delivery_id === m[2].delivery_id), 'not claimed again');
  let row = await delivery(m[2].delivery_id);
  ok(row.status === 'UNKNOWN' && row.failure_code === 'LEASE_EXPIRED' && row.lease_token === null, 'lost lease is UNKNOWN');
  ok((await recordSend(m[2], { outcome: 'SENT', ticketId: 'late' })).recorded === false, 'a late answer after the lease records nothing');

  // 9. Re-checks: withdrawn before fanout is never fanned out; fanout takes live people only; at claim time a withdrawn
  // or stale announcement, a let-go phone or a person no longer live is SKIPPED.
  const B = await post(COACH, 'Belt test');
  await success(() => withdraw(COACH, B.announcementId, { expectedVersion: 1 }), 'take B down');
  await sql("UPDATE hon.family_access_grants SET effective_until=clock_timestamp()-interval '1 second' WHERE principal_id=$1", [MANY.principal]);
  const C = await post(COACH, 'Picture day');
  const cClaim = ours(await claim());
  ok((await sql('SELECT count(*)::int n FROM hon.parent_push_fanouts WHERE announcement_id=$1', [B.announcementId])).rows[0].n === 0, 'a withdrawn announcement is never fanned out');
  ok(cClaim.length === 1 && cClaim[0].expo_token === T1 && cClaim[0].body === 'Picture day', 'only the live guardian phone (MANY no longer live, VIEWER phone let go)');
  ok((await sql('SELECT count(*)::int n FROM hon.parent_push_deliveries WHERE announcement_id=$1', [C.announcementId])).rows[0].n === 1, 'one delivery for C');
  ok((await recordSend(cClaim[0], { outcome: 'SENT', ticketId: 'ticket-c' })).status === 'SENT', 'C sent');
  const queue = async (announcement, deviceId) => {
    await sql('INSERT INTO hon.parent_push_fanouts(announcement_id,organization_id,school_id) VALUES($1,$2,$3) ON CONFLICT DO NOTHING', [announcement.announcementId, ids.organization, ids.school]);
    return (await sql('INSERT INTO hon.parent_push_deliveries(organization_id,school_id,announcement_id,device_id) VALUES($1,$2,$3,$4) RETURNING id', [ids.organization, ids.school, announcement.announcementId, deviceId])).rows[0].id;
  };
  const t1Device = (await sql('SELECT id FROM hon.parent_push_devices WHERE expo_token=$1 AND revoked_at IS NULL', [T1])).rows[0].id;
  const T2 = tokenOf('guardian-phone-2');
  await success(() => register(GUARDIAN, { expoPushToken: T2, platform: 'ios' }), 'guardian second phone');
  const t2Device = (await sql('SELECT id FROM hon.parent_push_devices WHERE expo_token=$1 AND revoked_at IS NULL', [T2])).rows[0].id;
  const D = await post(COACH, 'Open mat'); const qD = await queue(D, t1Device);
  await success(() => withdraw(COACH, D.announcementId, { expectedVersion: 1 }), 'take D down after fanout');
  const G = await post(COACH, 'Seminar'); const qG = await queue(G, t2Device);
  await success(() => unregister(GUARDIAN, { expoPushToken: T2 }), 'guardian signs out the second phone');
  const St = await post(COACH, 'Yesterday'); const qSt = await queue(St, t1Device);
  await sql('ALTER TABLE hon.school_announcements DISABLE TRIGGER school_announcements_guard');
  await sql("UPDATE hon.school_announcements SET published_at=clock_timestamp()-interval '25 hours' WHERE id=$1", [St.announcementId]);
  await sql('ALTER TABLE hon.school_announcements ENABLE TRIGGER school_announcements_guard');
  ok(ours(await claim()).length === 0, 'nothing leased for withdrawn, stale or let-go');
  for (const [id, reason] of [[qD, 'WITHDRAWN'], [qG, 'DEVICE_REVOKED'], [qSt, 'STALE']]) {
    row = await delivery(id);
    ok(row.status === 'SKIPPED' && row.failure_code === reason && row.finished_at, `SKIPPED ${reason}`);
  }
  const H = await post(COACH, 'Camp'); const qH = await queue(H, t1Device);
  await sql("UPDATE hon.schools SET status='SUSPENDED' WHERE id=$1", [ids.school]);
  ok(ours(await claim()).length === 0, 'nothing leased while the school is suspended');
  await sql("UPDATE hon.schools SET status='ACTIVE' WHERE id=$1", [ids.school]);
  row = await delivery(qH);
  ok(row.status === 'SKIPPED' && row.failure_code === 'NOT_LIVE', 'SKIPPED NOT_LIVE');
  const S = await post(COACH, 'Old news');
  await sql('ALTER TABLE hon.school_announcements DISABLE TRIGGER school_announcements_guard');
  await sql("UPDATE hon.school_announcements SET published_at=clock_timestamp()-interval '25 hours' WHERE id=$1", [S.announcementId]);
  await sql('ALTER TABLE hon.school_announcements ENABLE TRIGGER school_announcements_guard');
  ok(ours(await claim()).length === 0 && (await sql('SELECT count(*)::int n FROM hon.parent_push_fanouts WHERE announcement_id=$1', [S.announcementId])).rows[0].n === 0, 'older than 24 hours is never fanned out');

  // 10. Receipts: due after 15 minutes; DELIVERED, PENDING (check later), FAILED DeviceNotRegistered; 24 hours -> UNKNOWN.
  ok(!(await claimReceipts()).some((r) => r.delivery_id === g.delivery_id), 'not due before 15 minutes');
  await backdate("UPDATE hon.parent_push_deliveries SET next_check_at=clock_timestamp()-interval '1 second' WHERE id=ANY($1::uuid[])", [[g.delivery_id, cClaim[0].delivery_id]]);
  let due = await claimReceipts();
  const rg = due.find((r) => r.delivery_id === g.delivery_id);
  ok(rg && rg.ticket_id === 'ticket-guardian-1', 'receipt claimed with its ticket');
  ok((await recordReceipt(rg, { outcome: 'PENDING' })).status === 'SENT', 'no receipt yet: check again later');
  ok(!(await claimReceipts()).some((r) => r.delivery_id === g.delivery_id), 'not checked again at once');
  await backdate("UPDATE hon.parent_push_deliveries SET next_check_at=clock_timestamp()-interval '1 second' WHERE id=$1", [g.delivery_id]);
  const rg2 = (await claimReceipts()).find((r) => r.delivery_id === g.delivery_id);
  ok((await recordReceipt(rg2, { outcome: 'DELIVERED' })).status === 'DELIVERED' && (await delivery(g.delivery_id)).finished_at, 'handed to Apple or Google');
  ok((await recordReceipt(rg2, { outcome: 'DELIVERED' })).recorded === false, 'a closed receipt records nothing');
  const rs = due.find((r) => r.delivery_id === cClaim[0].delivery_id);
  ok(rs && (await recordReceipt(rs, { outcome: 'FAILED', failureCode: 'DeviceNotRegistered' })).status === 'FAILED', 'receipt failure');
  ok((await sql('SELECT revoke_reason FROM hon.parent_push_devices WHERE id=$1', [t1Device])).rows[0].revoke_reason === 'DEVICE_NOT_REGISTERED', 'a receipt DeviceNotRegistered lets the phone go');
  const T4 = tokenOf('guardian-phone-4');
  await success(() => register(GUARDIAN, { expoPushToken: T4, platform: 'ios' }), 'guardian registers again after the phone was let go');
  await assert.rejects(recordReceipt(rg2, { outcome: 'FAILED' })); checks += 1;
  // A lost receipt lease goes back to SENT; 24 hours without a receipt is UNKNOWN.
  const K = await post(COACH, 'Receipt timing');
  const k = ours(await claim());
  ok(k.length === 1 && k[0].body === 'Receipt timing', 'one phone for K');
  await recordSend(k[0], { outcome: 'SENT', ticketId: 'ticket-k' });
  await backdate("UPDATE hon.parent_push_deliveries SET next_check_at=clock_timestamp()-interval '1 second' WHERE id=$1", [k[0].delivery_id]);
  const rk = (await claimReceipts()).find((r) => r.delivery_id === k[0].delivery_id);
  await backdate("UPDATE hon.parent_push_deliveries SET lease_until=clock_timestamp()-interval '1 second' WHERE id=$1", [k[0].delivery_id]);
  ok((await recordReceipt(rk, { outcome: 'DELIVERED' })).recorded === false, 'an expired receipt lease records nothing');
  await claimReceipts();
  ok(['SENT', 'CHECKING'].includes((await delivery(k[0].delivery_id)).status), 'a lost receipt lease is checked again');
  await backdate("UPDATE hon.parent_push_deliveries SET status='SENT',lease_token=NULL,lease_until=NULL,sent_at=clock_timestamp()-interval '25 hours' WHERE id=$1", [k[0].delivery_id]);
  await claimReceipts();
  row = await delivery(k[0].delivery_id);
  ok(row.status === 'UNKNOWN' && row.failure_code === 'RECEIPT_EXPIRED', 'no receipt within 24 hours is UNKNOWN');

  // 11. The API worker end to end with a fake Expo transport (nothing leaves the machine).
  const L = await post(COACH, 'Worker run');
  const store = {
    isConfigured: () => true,
    claim: async (limit, lease) => (await claim(limit, lease)).filter((r) => r.title === 'Push Dojo').map((r) => ({ deliveryId: r.delivery_id, leaseToken: r.lease_token, expoToken: r.expo_token, title: r.title, body: r.body,
      attempts: r.attempts, ...(r.push_kind === 'school_message' ? { kind: 'school_message', threadId: r.thread_id }
        : r.push_kind === 'school_update' ? { kind: 'school_update', screen: r.alert_screen } : { kind: 'school_announcement', announcementId: r.announcement_id }) })),
    recordSend: async (id, lease, outcome) => (await sql('SELECT hon.record_parent_push_send($1::uuid,$2::uuid,$3::jsonb) AS data', [id, lease, JSON.stringify(outcome)])).rows[0].data,
    claimReceipts: async () => [],
    recordReceipt: async () => ({ recorded: false }),
  };
  const sent = [];
  const fake = { readiness: () => 'READY', send: async (messages) => { sent.push(...messages); return messages.map((_, i) => ({ outcome: 'SENT', ticketId: `fake-${i}` })); }, receipts: async () => new Map() };
  const summary = await new ParentPushWorker(store, fake).runOnce();
  ok(summary.claimed === 1 && summary.sent === 1 && sent.length === 1, `worker sent one (${JSON.stringify(summary)})`);
  ok(sent[0].title === 'Push Dojo' && sent[0].body === 'Worker run' && JSON.stringify(sent[0].data) === JSON.stringify({ type: 'school_announcement', announcementId: L.announcementId }), 'message: school name, title, typed data only');
  ok(!JSON.stringify(sent).includes('Secret'), 'no body or names in the message');
  const lostStore = { ...store, recordSend: async () => { throw new Error('connection lost'); } };
  await post(COACH, 'Lost record');
  const lost = await new ParentPushWorker(lostStore, fake).runOnce(100, 30);
  ok(lost.claimed === 1 && lost.errors === 1, 'a lost record is counted, never retried by the worker');

  // 13. 0658: staff choose. No tick (absent or false) is never pushed; a tick is recorded once with an audit row; the
  // choice is part of the exact request; a ticked family-message reply goes to that family's live phones only, without its text.
  for (const [label, phoneAlert] of [['absent', 'absent'], ['false', false]]) {
    const quiet = await post(COACH, `Quiet ${label}`, phoneAlert);
    { const got = ours(await claim()); ok(got.length === 0, `no tick (${label}): nothing claimed ${JSON.stringify(got.map((g) => [g.body, g.push_kind]))}`); }
    ok((await sql('SELECT (SELECT count(*) FROM hon.parent_push_fanouts WHERE announcement_id=$1)+(SELECT count(*) FROM hon.parent_push_requests WHERE announcement_id=$1) n', [quiet.announcementId])).rows[0].n === '0',
      `no tick (${label}): no request and never fanned out`);
  }
  for (const phoneAlert of ['true', 1, null]) await refused(() => publish(COACH, { title: 'Bad', body: 'x', phoneAlert }), 400, 'VALIDATION_FAILED', `phoneAlert must be a boolean (${JSON.stringify(phoneAlert)})`);
  { const key = randomUUID();
    await success(() => publish(COACH, { title: 'Same key', body: 'x' }, { key }), 'quiet post with a key', 201);
    await refused(() => publish(COACH, { title: 'Same key', body: 'x', phoneAlert: true }, { key }), 409, 'IDEMPOTENCY_KEY_REUSED', 'the same key with a phone alert is another command');
    const replay = await success(() => publish(COACH, { title: 'Same key', body: 'x', phoneAlert: false }, { key }), 'false replays the quiet post');
    ok(replay.meta?.replayed === true || replay.data?.announcement, 'replayed'); }
  const Q = await post(COACH, 'Ticked');
  ok((await sql("SELECT count(*)::int n FROM hon.parent_push_requests WHERE announcement_id=$1 AND kind='ANNOUNCEMENT' AND requested_by_principal_id=$2", [Q.announcementId, COACH.principal])).rows[0].n === 1, 'a ticked post records one request');
  ok((await sql("SELECT count(*)::int n FROM hon.audit_events a JOIN hon.parent_push_requests r ON r.id=a.entity_id WHERE a.action_code='parent_push.request' AND r.announcement_id=$1", [Q.announcementId])).rows[0].n === 1, 'and one audit row');
  const q = ours(await claim());
  ok(q.length === 1 && q[0].body === 'Ticked' && q[0].push_kind === 'school_announcement', 'a ticked post is pushed');
  ok((await sql('SELECT fanned_out_at IS NOT NULL f FROM hon.parent_push_requests WHERE announcement_id=$1', [Q.announcementId])).rows[0].f, 'the request is marked fanned out');
  await recordSend(q[0], { outcome: 'SENT', ticketId: 'ticket-q' });

  // Family messages: GUARDIAN (family) has a live phone (T4); MANY's grant ended; register a phone for a guardian of the other family.
  const FAM2 = await person('fam2-guardian'); await grant(FAM2, ids.otherFamily, 'PRIMARY_GUARDIAN');
  const TF2 = tokenOf('other-family-phone');
  await success(() => register(FAM2, { expoPushToken: TF2, platform: 'android' }), 'other family guardian registers');
  const sentFamily = await success(() => call(GUARDIAN, 'POST', '/parent/messages/school', { body: { body: 'Secret family question' }, command: 'parent.family_messages.send' }), 'family writes', 201);
  const threadId = sentFamily.data.threadId, familyMessageId = sentFamily.data.message.messageId;
  const replies = `/organizations/${ids.organization}/schools/${ids.school}/family-messages/${threadId}/replies`;
  const reply = (body, options = {}) => call(COACH, 'POST', replies, { body, command: 'family_messages.reply', ...options });
  await success(() => reply({ body: 'Secret quiet reply', throughMessageId: familyMessageId }), 'quiet reply', 201);
  ok(ours(await claim()).length === 0 && (await sql("SELECT count(*)::int n FROM hon.parent_push_requests WHERE thread_id=$1", [threadId])).rows[0].n === 0, 'a reply without the tick is never pushed');
  await refused(() => reply({ body: 'x', throughMessageId: familyMessageId, phoneAlert: 'yes' }), 400, 'VALIDATION_FAILED', 'reply phoneAlert must be a boolean');
  const loud = await success(() => reply({ body: 'Secret loud reply', throughMessageId: familyMessageId, phoneAlert: true }), 'ticked reply', 201);
  const req = (await sql("SELECT * FROM hon.parent_push_requests WHERE thread_id=$1", [threadId])).rows;
  ok(req.length === 1 && req[0].kind === 'FAMILY_MESSAGE' && req[0].message_id === loud.data.message.messageId && req[0].family_id === ids.family, 'one family-message request');
  const fm = ours(await claim());
  ok(fm.length === 1 && fm[0].expo_token === T4 && fm[0].push_kind === 'school_message' && fm[0].thread_id === threadId && fm[0].announcement_id === null,
    `only the family's live phone, as a message alert (${JSON.stringify(fm.map((x) => x.expo_token))})`);
  ok(fm[0].title === 'Push Dojo' && fm[0].body === 'You have a new message from the school.' && !JSON.stringify(fm).includes('Secret'), 'school name and a fixed line, never the message text');
  ok(ours(await claim()).length === 0, 'a reply is fanned out once');
  // The worker sends it with the thread only.
  const msgSent = [];
  const msgFake = { readiness: () => 'READY', send: async (messages) => { msgSent.push(...messages); return messages.map(() => ({ outcome: 'SENT', ticketId: 'fake-m' })); }, receipts: async () => new Map() };
  await success(() => reply({ body: 'Secret second reply', throughMessageId: familyMessageId, phoneAlert: true }), 'second ticked reply', 201);
  const run = await new ParentPushWorker(store, msgFake).runOnce();
  ok(run.sent === 1 && JSON.stringify(msgSent[0].data) === JSON.stringify({ type: 'school_message', threadId }) && !JSON.stringify(msgSent).includes('Secret'), `worker: thread only (${JSON.stringify(run)})`);
  // A family member whose grant to the family ended before the send is SKIPPED NOT_LIVE; a stale request is never fanned out.
  await success(() => reply({ body: 'Secret third reply', throughMessageId: familyMessageId, phoneAlert: true }), 'third ticked reply', 201);
  const third = (await sql("SELECT message_id FROM hon.parent_push_requests WHERE thread_id=$1 ORDER BY requested_at DESC LIMIT 1", [threadId])).rows[0].message_id;
  await sql("UPDATE hon.parent_push_requests SET fanned_out_at=clock_timestamp() WHERE message_id=$1", [third]);
  const t4Device = (await sql('SELECT id FROM hon.parent_push_devices WHERE expo_token=$1 AND revoked_at IS NULL', [T4])).rows[0].id;
  const qm = (await sql('INSERT INTO hon.parent_push_deliveries(organization_id,school_id,message_id,device_id) VALUES($1,$2,$3,$4) RETURNING id', [ids.organization, ids.school, third, t4Device])).rows[0].id;
  await sql("UPDATE hon.family_access_grants SET effective_until=clock_timestamp()-interval '1 second' WHERE principal_id=$1", [GUARDIAN.principal]);
  ok(ours(await claim()).length === 0, 'nothing leased for someone no longer in the family');
  row = await delivery(qm);
  ok(row.status === 'SKIPPED' && row.failure_code === 'NOT_LIVE', 'message delivery SKIPPED NOT_LIVE');
  await sql("UPDATE hon.family_access_grants SET effective_until=NULL WHERE principal_id=$1", [GUARDIAN.principal]);
  await success(() => reply({ body: 'Secret old reply', throughMessageId: familyMessageId, phoneAlert: true }), 'old ticked reply', 201);
  await sql('ALTER TABLE hon.parent_push_requests DISABLE TRIGGER parent_push_requests_guard');
  await sql("UPDATE hon.parent_push_requests SET requested_at=clock_timestamp()-interval '25 hours' WHERE thread_id=$1 AND fanned_out_at IS NULL", [threadId]);
  await sql('ALTER TABLE hon.parent_push_requests ENABLE TRIGGER parent_push_requests_guard');
  ok(ours(await claim()).length === 0, 'a request older than 24 hours is never fanned out');
  // Requests: never deleted, only marked fanned out once, never written by the runtime.
  await assert.rejects(sql('DELETE FROM hon.parent_push_requests WHERE announcement_id=$1', [Q.announcementId])); checks += 1;
  await assert.rejects(sql('UPDATE hon.parent_push_requests SET fanned_out_at=clock_timestamp() WHERE announcement_id=$1', [Q.announcementId])); checks += 1;
  await assert.rejects(sql('UPDATE hon.parent_push_requests SET family_id=$2 WHERE announcement_id=$1', [Q.announcementId, ids.family])); checks += 1;
  await assert.rejects(sql("INSERT INTO hon.parent_push_requests(organization_id,school_id,kind,announcement_id,requested_by_principal_id,fanned_out_at) VALUES($1,$2,'ANNOUNCEMENT',$3,$4,clock_timestamp())",
    [ids.organization, ids.school, A.announcementId, COACH.principal])); checks += 1;
  await assert.rejects(sql("INSERT INTO hon.parent_push_deliveries(organization_id,school_id,announcement_id,message_id,device_id) VALUES($1,$2,$3,$4,$5)", [ids.organization, ids.school, A.announcementId, third, t4Device])); checks += 1;
  await assert.rejects(runtime.query('SELECT * FROM hon.parent_push_requests')); checks += 1;
  await assert.rejects(runtime.query("SELECT hon.request_parent_push($1,$2,$3,'ANNOUNCEMENT',$4,NULL,NULL,NULL,$5,$5)", [ids.organization, ids.school, COACH.principal, A.announcementId, randomUUID()])); checks += 1;
  // 13b. 0799: a ticked alert goes out when the announcement goes live (not before, and not after 24 hours of it), and only
  // to phones whose family the audience reaches; the audience is checked again when the alert is leased.
  await sql('ALTER TABLE hon.school_announcements DISABLE TRIGGER school_announcements_guard');
  await sql("UPDATE hon.school_announcements SET published_at=published_at-interval '1 day 1 minute' WHERE school_id=$1 AND published_at>clock_timestamp()-interval '1 day'", [ids.school]);
  await sql('ALTER TABLE hon.school_announcements ENABLE TRIGGER school_announcements_guard');
  const shift = async (id, text) => {
    await sql('ALTER TABLE hon.school_announcements DISABLE TRIGGER school_announcements_guard');
    try { await sql(`UPDATE hon.school_announcements SET published_at=published_at-interval '${text}', visible_from=visible_from-interval '${text}' WHERE id=$1`, [id]); }
    finally { await sql('ALTER TABLE hon.school_announcements ENABLE TRIGGER school_announcements_guard'); }
  };
  const tokensOf = (rows) => rows.map((r) => r.expo_token).filter((t) => t === T4 || t === TF2).sort();
  const soon = new Date(Date.now() + 3600_000).toISOString();
  const SCH = (await success(() => publish(COACH, { title: 'Scheduled news', body: 'x', visibleFrom: soon, phoneAlert: true }), 'scheduled ticked post', 201)).data.announcement;
  ok(tokensOf(ours(await claim())).length === 0 && !(await sql('SELECT 1 FROM hon.parent_push_fanouts WHERE announcement_id=$1', [SCH.announcementId])).rowCount, 'no alert before the scheduled time');
  await shift(SCH.announcementId, '2 hours');
  { const got = ours(await claim()).filter((r) => r.announcement_id === SCH.announcementId);
    ok(JSON.stringify(tokensOf(got)) === JSON.stringify([T4, TF2].sort()) && got.every((r) => r.body === 'Scheduled news'), `the alert goes out once it is live (${JSON.stringify(tokensOf(got))})`);
    for (const r of got) await recordSend(r, { outcome: 'SENT', ticketId: 'ticket-s' }); }
  const SCH2 = (await success(() => publish(COACH, { title: 'Old scheduled', body: 'x', visibleFrom: soon, phoneAlert: true }), 'second scheduled post', 201)).data.announcement;
  await shift(SCH2.announcementId, '26 hours');
  ok(!ours(await claim()).some((r) => r.announcement_id === SCH2.announcementId), 'an alert more than 24 hours after its live time is never sent');
  // Only the family with a current membership gets a members-only alert.
  const fixtureTables = ['people', 'family_members', 'billing_accounts', 'memberships'];
  const [kid, account, membership] = [randomUUID(), randomUUID(), randomUUID()];
  for (const t of fixtureTables) await sql(`ALTER TABLE hon.${t} DISABLE TRIGGER USER`);
  try {
    await sql("INSERT INTO hon.people(id,organization_id,school_id,given_name,family_name) VALUES($1,$2,$3,'Kid','Push')", [kid, ids.organization, ids.school]);
    await sql("INSERT INTO hon.family_members(organization_id,school_id,family_id,person_id,member_role) VALUES($1,$2,$3,$4,'STUDENT')", [ids.organization, ids.school, ids.family, kid]);
    await sql('INSERT INTO hon.billing_accounts(id,organization_id,school_id,responsible_person_id) VALUES($1,$2,$3,$4)', [account, ids.organization, ids.school, kid]);
    await sql("INSERT INTO hon.memberships(id,organization_id,school_id,billing_account_id,participant_person_id,plan_code,state,term_started_at) VALUES($1,$2,$3,$4,$5,'KIDS','ACTIVE',clock_timestamp()-interval '5 days')",
      [membership, ids.organization, ids.school, account, kid]);
  } finally { for (const t of fixtureTables) await sql(`ALTER TABLE hon.${t} ENABLE TRIGGER USER`); }
  const MEM = (await success(() => publish(COACH, { title: 'Members only', body: 'x', audience: { kind: 'MEMBERS' }, phoneAlert: true }), 'members ticked post', 201)).data.announcement;
  { const got = ours(await claim()).filter((r) => r.announcement_id === MEM.announcementId);
    ok(JSON.stringify(tokensOf(got)) === JSON.stringify([T4]), `a members-only alert reaches the member family only (${JSON.stringify(tokensOf(got))})`);
    for (const r of got) await recordSend(r, { outcome: 'SENT', ticketId: 'ticket-m' }); }
  // The membership ends after the fan-out but before the send: SKIPPED NOT_LIVE.
  const MEM2 = (await success(() => publish(COACH, { title: 'Members again', body: 'x', audience: { kind: 'MEMBERS' }, phoneAlert: true }), 'second members post', 201)).data.announcement;
  await sql("UPDATE hon.parent_push_requests SET fanned_out_at=clock_timestamp() WHERE announcement_id=$1", [MEM2.announcementId]);
  await sql('INSERT INTO hon.parent_push_fanouts(announcement_id,organization_id,school_id) VALUES($1,$2,$3)', [MEM2.announcementId, ids.organization, ids.school]);
  const memDelivery = (await sql('INSERT INTO hon.parent_push_deliveries(organization_id,school_id,announcement_id,device_id) VALUES($1,$2,$3,$4) RETURNING id', [ids.organization, ids.school, MEM2.announcementId, t4Device])).rows[0].id;
  await sql('ALTER TABLE hon.memberships DISABLE TRIGGER USER');
  await sql("UPDATE hon.memberships SET state='CANCELLED' WHERE id=$1", [membership]);
  await sql('ALTER TABLE hon.memberships ENABLE TRIGGER USER');
  ok(!ours(await claim()).some((r) => r.announcement_id === MEM2.announcementId), 'nothing leased once the family is outside the audience');
  row = await delivery(memDelivery);
  ok(row.status === 'SKIPPED' && row.failure_code === 'NOT_LIVE', 'members-only delivery SKIPPED NOT_LIVE');
  // 13c. 0800: automatic alerts. Four switches, off until staff turn one on; only things after that, within 24 hours (a
  // reminder: a booked class within 2 hours); only the student's family's live phones; fixed text, the screen only.
  const alertsPath = (actor) => `/organizations/${actor.org}/schools/${actor.school}/parent-alerts`;
  const readAlerts = (actor, options = {}) => call(actor, 'GET', alertsPath(actor), { command: 'parent_alerts.read', key: null, ...options });
  const setAlerts = (actor, body, options = {}) => call(actor, 'POST', alertsPath(actor), { body, command: 'parent_alerts.set', ...options });
  const allOff = { invoiceIssued: false, paymentReceived: false, beltResult: false, classReminder: false };
  let settings = (await success(() => readAlerts(COACH), 'switches start off')).data;
  ok(JSON.stringify(settings) === JSON.stringify({ ...allOff, version: 0, updatedAt: null, sentLast7Days: { invoiceIssued: 0, paymentReceived: 0, beltResult: 0, classReminder: 0 } }), 'all four switches start off');
  await refused(() => readAlerts(GUARDIAN), 403, 'PARENT_ALERTS_FORBIDDEN', 'a parent cannot read the switches');
  await refused(() => readAlerts(COACH, { headers: { 'X-Hon-Source': 'AI_AGENT' } }), 403, 'HUMAN_UI_REQUIRED', 'the read refuses a delegated source');
  await refused(() => setAlerts(COACH, { ...allOff, expectedVersion: 0 }, { command: 'parent_alerts.read' }), 403, 'HUMAN_UI_REQUIRED', 'save under another command');
  await refused(() => setAlerts(COACH, { ...allOff, classReminder: true }), 400, 'VALIDATION_FAILED', 'expectedVersion is required');
  await refused(() => setAlerts(COACH, { ...allOff, classReminder: 'yes', expectedVersion: 0 }), 400, 'VALIDATION_FAILED', 'switches are booleans');
  await refused(() => setAlerts(COACH, { ...allOff, expectedVersion: 3 }), 409, 'VERSION_CONFLICT', 'a stale version is refused');
  await refused(() => setAlerts(GUARDIAN, { ...allOff, expectedVersion: 0 }), 403, 'PARENT_ALERTS_FORBIDDEN', 'a parent cannot set the switches');
  await refused(() => call(COACH_B, 'POST', alertsPath(COACH), { body: { ...allOff, expectedVersion: 0 }, command: 'parent_alerts.set' }), 403, 'PARENT_ALERTS_FORBIDDEN', 'another school cannot set them');
  // Fixtures: the family's student, a membership, a running program and class, a belt test. Things before the switch are never alerted.
  const fixtureOwners = ['student_profiles', 'programs', 'curricula', 'curriculum_ranks', 'testing_events', 'student_curriculum_enrollments', 'testing_candidates',
    'invoices', 'invoice_payment_records', 'class_sessions', 'class_bookings'];
  const replica = async (statements) => {
    for (const t of fixtureOwners) await sql(`ALTER TABLE hon.${t} DISABLE TRIGGER USER`);
    try { for (const [text, values] of statements) await sql(text, values); } finally { for (const t of fixtureOwners) await sql(`ALTER TABLE hon.${t} ENABLE TRIGGER USER`); }
  };
  const [profile, program, enrollment, rank, curriculum] = [randomUUID(), randomUUID(), randomUUID(), randomUUID(), randomUUID()];
  await replica([
    ["INSERT INTO hon.student_profiles(id,organization_id,school_id,person_id) VALUES($1,$2,$3,$4)", [profile, ids.organization, ids.school, kid]],
    ["INSERT INTO hon.programs(id,organization_id,school_id,name,status) VALUES($1,$2,$3,'Kids','SCHEDULED')", [program, ids.organization, ids.school]],
    ["INSERT INTO hon.curricula(id,organization_id,school_id,name,model_code) VALUES($1,$2,$3,'Kids belts','LINEAR')", [curriculum, ids.organization, ids.school]],
    ["INSERT INTO hon.curriculum_ranks(id,organization_id,school_id,curriculum_id,name,progression_order) VALUES($1,$2,$3,$4,'Yellow',1)", [rank, ids.organization, ids.school, curriculum]],
    ["INSERT INTO hon.student_curriculum_enrollments(id,organization_id,school_id,student_profile_id,curriculum_id) VALUES($1,$2,$3,$4,$5)", [enrollment, ids.organization, ids.school, profile, curriculum]],
  ]);
  const invoice = async (status = 'ISSUED') => { const id = randomUUID(); await replica([["INSERT INTO hon.invoices(id,organization_id,school_id,billing_account_id,membership_id,status,currency,subtotal_minor,total_minor) VALUES($1,$2,$3,$4,$5,$6,'USD',12345,12345)",
    [id, ids.organization, ids.school, account, membership, status]]]); return id; };
  const payment = async (inv) => { const id = randomUUID(); await replica([["INSERT INTO hon.invoice_payment_records(id,organization_id,school_id,invoice_id,amount_minor,currency,received_on,method,actor_principal_id) VALUES($1,$2,$3,$4,12345,'USD',current_date,'CASH',$5)",
    [id, ids.organization, ids.school, inv, COACH.principal]]]); return id; };
  const beltResult = async (result = 'PASSED') => { const [id, ev] = [randomUUID(), randomUUID()]; await replica([
    ["INSERT INTO hon.testing_events(id,organization_id,school_id,curriculum_id,name,starts_at) VALUES($1,$2,$3,$4,'Belt test',clock_timestamp())", [ev, ids.organization, ids.school, curriculum]],
    ["INSERT INTO hon.testing_candidates(id,organization_id,school_id,testing_event_id,student_curriculum_enrollment_id,target_rank_id,result) VALUES($1,$2,$3,$4,$5,$6,'PENDING')",
      [id, ids.organization, ids.school, ev, enrollment, rank]]]);
    // The result is given with triggers on, so 0800 records when it was given.
    if (result !== 'PENDING') await sql('UPDATE hon.testing_candidates SET result=$2::hon.testing_candidate_result, version=version+1, updated_at=clock_timestamp() WHERE id=$1', [id, result]);
    return id; };
  const booking = async (inMinutes, sessionStatus = 'SCHEDULED') => {
    const [session, id] = [randomUUID(), randomUUID()];
    await replica([
      ["INSERT INTO hon.class_sessions(id,organization_id,school_id,program_id,name,starts_at,ends_at,capacity,booking_policy,status,cancellation_reason) VALUES($1,$2,$3,$4,'Little Dragons',clock_timestamp()+make_interval(mins=>$5),clock_timestamp()+make_interval(mins=>$5+45),10,'OPTIONAL_BOOKING',$6::hon.schedule_item_status,CASE WHEN $6='CANCELLED' THEN 'Snow' END)",
        [session, ids.organization, ids.school, program, inMinutes, sessionStatus]],
      ["INSERT INTO hon.class_bookings(id,organization_id,school_id,class_session_id,student_profile_id,booking_kind,source) VALUES($1,$2,$3,$4,$5,'REGULAR','STAFF')", [id, ids.organization, ids.school, session, profile]],
    ]);
    return id;
  };
  const autoRows = async () => ours(await claim()).filter((r) => r.push_kind === 'school_update');
  const beforeInvoice = await invoice(); await payment(beforeInvoice); const oldBelt = await beltResult();
  ok((await autoRows()).length === 0 && !(await sql('SELECT 1 FROM hon.parent_auto_alerts WHERE school_id=$1', [ids.school])).rowCount, 'nothing is alerted while every switch is off');
  const skey = randomUUID();
  const on = { invoiceIssued: true, paymentReceived: true, beltResult: true, classReminder: true, expectedVersion: 0 };
  const saved = await success(() => setAlerts(COACH, on, { key: skey }), 'turn all four on');
  ok(saved.data.version === 1 && saved.data.invoiceIssued && saved.data.classReminder && !saved.meta.replayed, 'switches on at version 1');
  ok((await success(() => setAlerts(COACH, on, { key: skey }), 'replay')).meta.replayed, 'the same save replays');
  await refused(() => setAlerts(COACH, { ...on, beltResult: false }, { key: skey }), 409, 'IDEMPOTENCY_KEY_REUSED', 'the same key with other switches');
  ok((await sql("SELECT count(*)::int n FROM hon.audit_events WHERE entity_id=$1 AND action_code='parent_auto_alerts.set'", [ids.school])).rows[0].n === 1
    && (await sql("SELECT payload FROM hon.outbox_events WHERE aggregate_id=$1 AND event_type='parent_auto_alerts.updated'", [ids.school])).rows[0].payload.version === 1, 'audited once, with an ids-only outbox event');
  ok((await autoRows()).length === 0, 'an invoice, payment or result from before the switch went on is never alerted');
  // New things after the switch: one alert each, to the student's family's live phones only.
  const inv = await invoice(); const pay = await payment(inv); const belt = await beltResult('NOT_PASSED'); const soonClass = await booking(60);
  await booking(180); await booking(30, 'CANCELLED'); await invoice('DRAFT'); await beltResult('PENDING');
  let auto = await autoRows();
  const bodies = Object.fromEntries(auto.map((r) => [r.body, r.alert_screen]));
  ok(auto.length === 4 && auto.every((r) => r.expo_token === T4 && r.title === 'Push Dojo' && r.announcement_id === null && r.thread_id === null),
    `four alerts, the student's family's phone only (${JSON.stringify(auto.map((r) => [r.expo_token === T4, r.body]))})`);
  ok(bodies['You have a new invoice in the app.'] === 'home' && bodies['Your payment was received. Thank you!'] === 'home'
    && bodies['A belt test result is ready in the app.'] === 'home' && bodies['Reminder: you have a class in the next 2 hours.'] === 'schedule', 'one fixed line per kind and the screen to open');
  // Only the text a phone shows is checked: random ids in the row can contain '123' by chance.
  const shown = JSON.stringify(auto.map((r) => [r.title, r.body, r.alert_screen]));
  ok(!shown.includes('123') && !shown.includes('Kid') && !shown.includes('NOT_PASSED') && !shown.includes('Little Dragons'), 'no amount, name, result or class name');
  const kinds = (await sql('SELECT kind, source_id FROM hon.parent_auto_alerts WHERE school_id=$1 ORDER BY kind', [ids.school])).rows;
  ok(JSON.stringify(kinds.map((k) => [k.kind, k.source_id])) === JSON.stringify([['BELT_RESULT', belt], ['CLASS_REMINDER', soonClass], ['INVOICE', inv], ['PAYMENT', pay]]), 'a later class, a cancelled class, a draft or a pending result is never alerted');
  ok((await autoRows()).length === 0, 'each alert is fanned out once');
  // A late edit to a result given before the switch went on is not a new result (reviewer P3-2: keyed on when the result was given).
  await sql("UPDATE hon.testing_candidates SET version=version+1, updated_at=clock_timestamp() WHERE id=$1", [oldBelt]);
  ok((await autoRows()).length === 0 && !(await sql("SELECT 1 FROM hon.parent_auto_alerts WHERE source_id=$1", [oldBelt])).rowCount, 'a late edit to an old result is never alerted');
  ok((await sql('SELECT result FROM hon.parent_auto_alert_belt_results WHERE candidate_id=$1', [belt])).rows[0]?.result === 'NOT_PASSED', 'the time a result was given is kept');
  for (const r of auto) await recordSend(r, { outcome: 'SENT', ticketId: `ticket-auto-${r.alert_screen}` });
  settings = (await success(() => readAlerts(COACH), 'sent counts')).data;
  ok(JSON.stringify(settings.sentLast7Days) === JSON.stringify({ invoiceIssued: 1, paymentReceived: 1, beltResult: 1, classReminder: 1 }), 'staff see what was sent in the last 7 days');
  // The API worker sends an automatic alert with the screen only.
  const autoSent = [];
  const autoFake = { readiness: () => 'READY', send: async (messages) => { autoSent.push(...messages); return messages.map(() => ({ outcome: 'SENT', ticketId: 'fake-auto' })); }, receipts: async () => new Map() };
  await booking(90);
  const autoRun = await new ParentPushWorker(store, autoFake).runOnce();
  ok(autoRun.sent === 1 && JSON.stringify(autoSent[0].data) === JSON.stringify({ type: 'school_update', screen: 'schedule' }), `worker: the screen only (${JSON.stringify(autoRun)})`);
  // At lease: a voided payment, a result taken back, a cancelled booking are WITHDRAWN; a switch turned off is SWITCHED_OFF.
  const queueAuto = async (kind, source) => {
    const alert = (await sql("INSERT INTO hon.parent_auto_alerts(organization_id,school_id,kind,source_id,family_id,due_until) VALUES($1,$2,$3,$4,$5,clock_timestamp()+interval '1 hour') RETURNING id",
      [ids.organization, ids.school, kind, source, ids.family])).rows[0].id;
    await sql('UPDATE hon.parent_auto_alerts SET fanned_out_at=clock_timestamp() WHERE id=$1', [alert]);
    return (await sql('INSERT INTO hon.parent_push_deliveries(organization_id,school_id,auto_alert_id,device_id) VALUES($1,$2,$3,$4) RETURNING id', [ids.organization, ids.school, alert, t4Device])).rows[0].id;
  };
  const inv2 = await invoice(); const pay2 = await payment(inv2); const belt2 = await beltResult(); const class2 = await booking(100);
  const [dPay, dBelt, dClass, dInv] = [await queueAuto('PAYMENT', pay2), await queueAuto('BELT_RESULT', belt2), await queueAuto('CLASS_REMINDER', class2), await queueAuto('INVOICE', inv2)];
  await replica([
    ["UPDATE hon.invoice_payment_records SET voided_at=clock_timestamp(), voided_by_principal_id=$2, void_reason='Mistake' WHERE id=$1", [pay2, COACH.principal]],
    ["UPDATE hon.testing_candidates SET result='WITHDRAWN' WHERE id=$1", [belt2]],
    ["UPDATE hon.class_bookings SET status='CANCELLED', cancelled_at=clock_timestamp() WHERE id=$1", [class2]],
  ]);
  ok((await success(() => setAlerts(COACH, { ...on, invoiceIssued: false, expectedVersion: 1 }), 'turn invoices off')).data.version === 2, 'invoice alerts off at version 2');
  ok((await autoRows()).length === 0, 'nothing withdrawn or switched off is leased');
  const why = async (id) => { const d = await delivery(id); return `${d.status}:${d.failure_code}`; };
  ok(await why(dPay) === 'SKIPPED:WITHDRAWN' && await why(dBelt) === 'SKIPPED:WITHDRAWN' && await why(dClass) === 'SKIPPED:WITHDRAWN' && await why(dInv) === 'SKIPPED:SWITCHED_OFF',
    `re-checked at lease (${await why(dPay)} ${await why(dBelt)} ${await why(dClass)} ${await why(dInv)})`);
  await invoice();
  ok((await autoRows()).length === 0, 'a new invoice after the switch went off is not alerted');
  // A family member whose grant ended is NOT_LIVE; an alert past its time is STALE.
  const dLate = await queueAuto('PAYMENT', await payment(await invoice()));
  await sql("UPDATE hon.family_access_grants SET effective_until=clock_timestamp()-interval '1 second' WHERE principal_id=$1", [GUARDIAN.principal]);
  ok((await autoRows()).length === 0 && await why(dLate) === 'SKIPPED:NOT_LIVE', 'someone no longer in the family is never alerted');
  await sql("UPDATE hon.family_access_grants SET effective_until=NULL WHERE principal_id=$1", [GUARDIAN.principal]);
  const staleAlert = (await sql("INSERT INTO hon.parent_auto_alerts(organization_id,school_id,kind,source_id,family_id,due_until) VALUES($1,$2,'PAYMENT',$3,$4,clock_timestamp()+interval '1 second') RETURNING id",
    [ids.organization, ids.school, await payment(await invoice()), ids.family])).rows[0].id;
  await sql('UPDATE hon.parent_auto_alerts SET fanned_out_at=clock_timestamp() WHERE id=$1', [staleAlert]);
  const dStale = (await sql('INSERT INTO hon.parent_push_deliveries(organization_id,school_id,auto_alert_id,device_id) VALUES($1,$2,$3,$4) RETURNING id', [ids.organization, ids.school, staleAlert, t4Device])).rows[0].id;
  await new Promise((r) => setTimeout(r, 1200));
  ok((await autoRows()).length === 0 && await why(dStale) === 'SKIPPED:STALE', 'an alert past its time is STALE');
  // An alert whose time ran out before it was fanned out is closed with no delivery (reviewer P3-1).
  const expired = (await sql("INSERT INTO hon.parent_auto_alerts(organization_id,school_id,kind,source_id,family_id,due_until) VALUES($1,$2,'PAYMENT',$3,$4,clock_timestamp()+interval '1 second') RETURNING id",
    [ids.organization, ids.school, await payment(await invoice()), ids.family])).rows[0].id;
  await new Promise((r) => setTimeout(r, 1200));
  ok((await autoRows()).length === 0, 'an expired alert sends nothing');
  const closed = (await sql('SELECT fanned_out_at FROM hon.parent_auto_alerts WHERE id=$1', [expired])).rows[0];
  ok(closed.fanned_out_at !== null && !(await sql('SELECT 1 FROM hon.parent_push_deliveries WHERE auto_alert_id=$1', [expired])).rowCount, 'an expired alert is closed, never left open');
  // Turning a switch on again starts from then; switching every switch off stops discovery.
  ok((await success(() => setAlerts(COACH, { ...allOff, expectedVersion: 2 }), 'all off')).data.version === 3, 'all off at version 3');
  await invoice(); await booking(45);
  ok((await autoRows()).length === 0, 'nothing is alerted with every switch off');
  // Tables and rows: never deleted, fanned out once, nothing for the runtime.
  await assert.rejects(sql('DELETE FROM hon.parent_auto_alert_settings WHERE school_id=$1', [ids.school])); checks += 1;
  await assert.rejects(sql('UPDATE hon.parent_auto_alert_settings SET version=version+2 WHERE school_id=$1', [ids.school])); checks += 1;
  await assert.rejects(sql('DELETE FROM hon.parent_auto_alerts WHERE id=$1', [staleAlert])); checks += 1;
  await assert.rejects(sql('UPDATE hon.parent_auto_alerts SET fanned_out_at=clock_timestamp() WHERE id=$1', [staleAlert])); checks += 1;
  await assert.rejects(sql("INSERT INTO hon.parent_auto_alerts(organization_id,school_id,kind,source_id,family_id,due_until,fanned_out_at) VALUES($1,$2,'PAYMENT',$3,$4,clock_timestamp(),clock_timestamp())",
    [ids.organization, ids.school, randomUUID(), ids.family])); checks += 1;
  await assert.rejects(sql("INSERT INTO hon.parent_push_deliveries(organization_id,school_id,announcement_id,auto_alert_id,device_id) VALUES($1,$2,$3,$4,$5)", [ids.organization, ids.school, A.announcementId, staleAlert, t4Device])); checks += 1;
  await assert.rejects(sql('UPDATE hon.parent_push_deliveries SET auto_alert_id=NULL WHERE id=$1', [dStale])); checks += 1;
  for (const table of ['parent_auto_alert_settings', 'parent_auto_alerts']) {
    const t = (await sql(`SELECT c.relrowsecurity, c.relforcerowsecurity, has_table_privilege($1,c.oid,'SELECT') sel FROM pg_class c WHERE c.oid=$2::regclass`, [CRM_CLOSE_RUNTIME_ROLE, `hon.${table}`])).rows[0];
    ok(t.relrowsecurity && t.relforcerowsecurity && !t.sel, `${table}: forced RLS and no runtime table privilege`);
    await assert.rejects(runtime.query(`SELECT * FROM hon.${table}`)); checks += 1;
  }
  for (const fn of ['read_parent_auto_alert_settings(text)', 'set_parent_auto_alert_settings(text,jsonb,text,uuid,uuid)']) {
    ok((await sql("SELECT has_function_privilege($1,$2,'EXECUTE') r", [CRM_CLOSE_RUNTIME_ROLE, `hon.${fn}`])).rows[0].r, `runtime may execute ${fn}`);
  }
  for (const fn of ['parent_auto_alert_discover(timestamp with time zone)', 'parent_auto_alert_skip(hon.parent_auto_alerts,timestamp with time zone)', 'parent_auto_alert_settings_json(uuid,uuid)',
    'parent_auto_alert_membership_families(uuid,uuid,uuid)', 'parent_auto_alert_student_families(uuid,uuid,uuid)', 'require_parent_auto_alerts_actor(text)', 'parent_auto_alert_text(text)']) {
    ok(!(await sql("SELECT has_function_privilege($1,$2,'EXECUTE') r", [CRM_CLOSE_RUNTIME_ROLE, `hon.${fn}`])).rows[0].r, `helper ${fn} is private`);
  }
  { const verify = await readFile(resolve(repo, 'infra/postgres/011_verify_supabase_hon_runtime.sql'), 'utf8');
    const startMark = '-- Automatic parent app alerts exact verification (0800)', endMark = '-- End automatic parent app alerts exact verification.';
    const section = verify.split(startMark)[1]?.split(endMark)[0];
    ok(section, startMark);
    await sql(section.replace(/^[^\n]*\n[^\n]*\n/, '').replaceAll('hon_runtime', CRM_CLOSE_RUNTIME_ROLE)); checks += 1; }
  { const verify = await readFile(resolve(repo, 'infra/postgres/011_verify_supabase_hon_runtime.sql'), 'utf8');
    const startMark = '-- Staff-chosen phone alerts exact verification (0658)', endMark = '-- End staff-chosen phone alerts exact verification.';
    const section = verify.split(startMark)[1]?.split(endMark)[0];
    ok(section, startMark);
    await sql(section.replace(/^[^\n]*\n/, '').replaceAll('hon_runtime', CRM_CLOSE_RUNTIME_ROLE)); checks += 1; }

  // 12. Rows never change except forward and are never deleted.
  const anyDevice = (await devices(GUARDIAN.principal))[0];
  await assert.rejects(sql('DELETE FROM hon.parent_push_devices WHERE id=$1', [anyDevice.id])); checks += 1;
  await assert.rejects(sql('UPDATE hon.parent_push_devices SET principal_id=$2 WHERE id=$1', [anyDevice.id, VIEWER.principal])); checks += 1;
  await assert.rejects(sql("UPDATE hon.parent_push_devices SET revoked_at=NULL, revoke_reason=NULL WHERE id=$1 AND revoked_at IS NOT NULL", [anyDevice.id]).then((r) => { if (!r.rowCount) throw new Error('no row'); })); checks += 1;
  await assert.rejects(sql("UPDATE hon.parent_push_deliveries SET status='QUEUED' WHERE id=$1", [g.delivery_id])); checks += 1;
  await assert.rejects(sql('DELETE FROM hon.parent_push_deliveries WHERE id=$1', [g.delivery_id])); checks += 1;
  await assert.rejects(sql("UPDATE hon.parent_push_deliveries SET status='SENDING', lease_token=gen_random_uuid(), lease_until=clock_timestamp() WHERE id=$1", [m[0].delivery_id])); checks += 1;
  await assert.rejects(sql('DELETE FROM hon.parent_push_fanouts WHERE announcement_id=$1', [A.announcementId])); checks += 1;
  await assert.rejects(sql("INSERT INTO hon.parent_push_deliveries(organization_id,school_id,announcement_id,device_id,status) VALUES($1,$2,$3,$4,'SENT')", [ids.organization, ids.school, A.announcementId, anyDevice.id])); checks += 1;

  // 13. Database boundary: runtime may run only the two parent commands; worker functions, helpers and tables are private.
  const entry = ['register_parent_push_device(text,jsonb,text,uuid,uuid)', 'unregister_parent_push_device(text,jsonb,text,uuid,uuid)'];
  const privateFns = ['parent_push_token_ok(text)', 'guard_parent_push_device()', 'guard_parent_push_delivery()', 'parent_push_principal_live_at(uuid,uuid,uuid)', 'parent_push_scope(text)',
    'claim_parent_push_deliveries(integer,integer)', 'record_parent_push_send(uuid,uuid,jsonb)', 'claim_parent_push_receipts(integer,integer)', 'record_parent_push_receipt(uuid,uuid,jsonb)'];
  for (const fn of entry) {
    const r = (await sql(`SELECT has_function_privilege($1,$2,'EXECUTE') runtime, p.prosecdef, EXISTS(SELECT 1 FROM aclexplode(p.proacl) a WHERE a.grantee=0) public
      FROM pg_proc p WHERE p.oid=$2::regprocedure`, [CRM_CLOSE_RUNTIME_ROLE, `hon.${fn}`])).rows[0];
    ok(r.runtime && r.prosecdef && !r.public, `runtime may execute definer ${fn}; PUBLIC may not`);
  }
  for (const fn of privateFns) {
    const r = (await sql(`SELECT has_function_privilege($1,$2,'EXECUTE') runtime, EXISTS(SELECT 1 FROM aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a WHERE a.grantee=0) public
      FROM pg_proc p WHERE p.oid=$2::regprocedure`, [CRM_CLOSE_RUNTIME_ROLE, `hon.${fn}`])).rows[0];
    ok(!r.runtime && !r.public, `${fn} is not the runtime's`);
    const w = (await sql("SELECT EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_communication_worker') AND has_function_privilege('hon_communication_worker',$1,'EXECUTE') AS w", [`hon.${fn}`])).rows[0].w;
    const workerFn = fn.startsWith('claim_') || fn.startsWith('record_');
    const hasWorker = (await sql("SELECT EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_communication_worker') e")).rows[0].e;
    if (hasWorker) ok(w === workerFn, `worker executes ${fn}: ${workerFn}`);
  }
  for (const table of ['parent_push_devices', 'parent_push_fanouts', 'parent_push_deliveries']) {
    const t = (await sql(`SELECT c.relrowsecurity, c.relforcerowsecurity, has_table_privilege($1,c.oid,'SELECT') sel, has_table_privilege($1,c.oid,'INSERT') ins
      FROM pg_class c WHERE c.oid=$2::regclass`, [CRM_CLOSE_RUNTIME_ROLE, `hon.${table}`])).rows[0];
    ok(t.relrowsecurity && t.relforcerowsecurity && !t.sel && !t.ins, `${table}: forced RLS and no runtime table privilege`);
    await assert.rejects(runtime.query(`SELECT * FROM hon.${table}`)); checks += 1;
  }
  await assert.rejects(runtime.query('SELECT * FROM hon.claim_parent_push_deliveries(1,60)')); checks += 1;
  { const verify = await readFile(resolve(repo, 'infra/postgres/011_verify_supabase_hon_runtime.sql'), 'utf8');
    const startMark = '-- Parent announcement push exact verification (0601)', endMark = '-- End parent announcement push exact verification.';
    const section = verify.split(startMark)[1]?.split(endMark)[0];
    ok(section, startMark);
    await sql(section.replace(/^[^\n]*\n/, '').replaceAll('hon_runtime', CRM_CLOSE_RUNTIME_ROLE)); checks += 1; }

  console.log(`PASS: parent announcement push (0601) with staff-chosen alerts (0658), scheduled, audience-checked alerts (0799) and automatic alerts (0800): ${checks} checks.`);
} finally {
  if (app) await app.close();
  await cleanup().catch(() => {});
  await admin.end();
  await runtime.end();
}
