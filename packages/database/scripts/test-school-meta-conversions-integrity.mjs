/**
 * Meta Conversions API proof (0801) over signed HTTP (HON session cookie -> HonIdentityGuard + human UI guards ->
 * MetaCapiController -> protected definer functions on the restricted runtime role with forced RLS), plus the 0801 worker
 * functions and the API worker with a fake Meta transport, on the guarded disposable CRM-close fixture only. Synthetic ids,
 * a synthetic token and a throwaway vault key only; nothing is sent anywhere.
 */
import pg from 'pg';
import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { CRM_CLOSE_OWNER_ROLE, CRM_CLOSE_RUNTIME_ROLE, crmCloseProofTargets, verifyCrmCloseProofConnection } from './crm-close-proof-target.mjs';

const targets = crmCloseProofTargets(process.env);
const repo = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const apiRequire = createRequire(resolve(repo, 'apps/api/package.json'));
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
const MC = await load('marketing/meta-capi/meta-capi.controller.js');
const { MetaCapiService } = await load('marketing/meta-capi/meta-capi.service.js');
const { MetaCapiWorker } = await load('marketing/meta-capi/meta-capi-worker.js');
const { metaCapiVaultFromEnvironment } = await load('marketing/meta-capi/meta-capi-vault.js');

const admin = new pg.Client(targets.owner);
await admin.connect();
await verifyCrmCloseProofConnection(admin, CRM_CLOSE_OWNER_ROLE);
const runtime = new pg.Client(targets.runtime);
await runtime.connect();
await verifyCrmCloseProofConnection(runtime, CRM_CLOSE_RUNTIME_ROLE);

const session = { mode: 'OIDC', audience: 'hon-meta-capi', secret: randomBytes(32).toString('hex') };
process.env.HON_AUTH_MODE = session.mode; process.env.HON_SESSION_AUDIENCE = session.audience; process.env.HON_SESSION_JWT_SECRET = session.secret;
delete process.env.HON_META_CAPI_APPROVED;
process.env.HON_META_CAPI_VAULT_KEY = randomBytes(32).toString('base64');
process.env.HON_META_CAPI_VAULT_KEY_ID = 'proof-1';
const vault = metaCapiVaultFromEnvironment(process.env);

const ids = Object.fromEntries(['organization', 'otherOrganization', 'school', 'otherSchool', 'pipeline', 'stage', 'zForm'].map((key) => [key, randomUUID()]));
const PREFIX = `metacapi-${ids.organization}`;
const sql = (text, values = []) => admin.query(text, values);
let checks = 0;
const ok = (condition, message) => { checks += 1; assert.ok(condition, message); };
let app, origin;
const database = new RuntimeDatabaseService();
const DATASET = '123456789012345', OTHER_DATASET = '987654321098765';
const TOKEN = `EAAGproofToken_${randomBytes(12).toString('hex')}WXYZ`;

async function startApp() {
  const module = await Test.createTestingModule({
    controllers: [MC.MetaCapiController],
    providers: [HonIdentityGuard, HonIdentityService, MetaCapiService, MC.MetaCapiReadGuard, MC.MetaCapiSaveGuard, { provide: RuntimeDatabaseService, useValue: database }],
  }).compile();
  app = module.createNestApplication({ logger: false, bodyParser: false });
  app.use(json({ limit: '1mb', strict: true }));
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
      response.on('end', () => { try { resolvePromise({ status: response.statusCode, headers: response.headers, body: JSON.parse(text), text }); } catch (error) { reject(error); } });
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
const path = (actor) => `/organizations/${actor.org}/schools/${actor.school}/meta-conversions`;
const read = (actor, options = {}) => call(actor, 'GET', path(actor), options);
const save = (actor, body, options = {}) => call(actor, 'POST', path(actor), { body, command: 'marketing.meta_capi.save', ...options });

async function success(request, label, expectedStatus = 200) {
  const { status, body, headers, text } = await request();
  assert.equal(status, expectedStatus, `${label}: expected ${expectedStatus}, got ${status} ${JSON.stringify(body).slice(0, 400)}`);
  ok(/no-store/.test(headers['cache-control'] ?? ''), `${label}: never cached`);
  ok(!text.includes(TOKEN) && !text.includes('v1.'), `${label}: the token and its sealed text never come back`);
  return body;
}
async function refused(request, expectedStatus, expectedCode, label) {
  const { status, body } = await request();
  assert.equal(status, expectedStatus, `${label}: expected ${expectedStatus}, got ${status} ${JSON.stringify(body).slice(0, 400)}`);
  if (expectedCode) assert.equal(body.code, expectedCode, `${label}: expected ${expectedCode}, got ${JSON.stringify(body).slice(0, 400)}`);
  ok(!('data' in body), `${label}: a refusal returns no data`);
}

// Disposable-fixture cleanup only (as in the 0286 and 0329 proofs).
async function cleanup() {
  // Leads first, one statement at a time: crm_leads has deferred checks that block ALTER TABLE later in one transaction.
  for (const table of ['school_meta_capi_events', 'school_meta_capi_settings', 'zernio_lead_receipts', 'crm_leads', 'people', 'zernio_lead_forms']) {
    await raw(table, `DELETE FROM hon.${table} WHERE organization_id = ANY($1::uuid[])`, [[ids.organization, ids.otherOrganization]]);
  }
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
async function raw(table, text, values) {
  await sql(`ALTER TABLE hon.${table} DISABLE TRIGGER USER`);
  try { return await sql(text, values); } finally { await sql(`ALTER TABLE hon.${table} ENABLE TRIGGER USER`); }
}
async function person(label, name = 'Person') {
  const user = randomUUID(), principal = randomUUID(), subject = `${PREFIX}-${label}`;
  await sql('INSERT INTO hon.users(id,external_subject,email,display_name) VALUES($1,$2,$3,$4)', [user, subject, `${user}@example.test`, name]);
  await sql("INSERT INTO hon.principals(id,principal_type,user_id,display_name) VALUES($1,'HUMAN_USER',$2,$3)", [principal, user, name]);
  return { subject, principal, org: ids.organization, school: ids.school };
}
async function role(org, permissions) {
  const id = randomUUID();
  await sql('INSERT INTO hon.roles(id,organization_id,code,name,is_system_role) VALUES($1,$2,$3,$3,false)', [id, org, `STAFF_${id.slice(0, 8)}`]);
  for (const permission of permissions) await sql('INSERT INTO hon.role_permissions(role_id,organization_id,permission_code) VALUES($1,$2,$3)', [id, org, permission]);
  return id;
}
async function staff(label, permissions, { org = ids.organization, school = ids.school } = {}) {
  const actor = await person(label, 'Coach Secret-Staff-Name');
  await sql("INSERT INTO hon.principal_role_grants(id,organization_id,school_id,principal_id,role_id,granted_by_principal_id,effective_from) VALUES($1,$2,$3,$4,$5,$4,clock_timestamp()-interval '1 day')",
    [randomUUID(), org, school, actor.principal, await role(org, permissions)]);
  return { ...actor, org, school };
}

let OWNER, READER, OUTSIDER, OWNER_B, ZERNIO_SVC;
async function seed() {
  await sql("INSERT INTO hon.organizations(id,legal_name,display_name) VALUES($1,'Meta Org','Meta Org'),($2,'Meta Other Org','Meta Other Org')", [ids.organization, ids.otherOrganization]);
  await sql("INSERT INTO hon.organization_entitlements(organization_id,tier,effective_from) VALUES($1,'CORE',clock_timestamp()-interval '1 day'),($2,'CORE',clock_timestamp()-interval '1 day')", [ids.organization, ids.otherOrganization]);
  await sql("INSERT INTO hon.schools(id,organization_id,name,slug,timezone) VALUES($1,$2,'Meta Dojo',$3,'America/Los_Angeles'),($4,$2,'Meta Dojo B',$5,'America/Los_Angeles')",
    [ids.school, ids.organization, `metacapi-a-${ids.school.slice(0, 8)}`, ids.otherSchool, `metacapi-b-${ids.otherSchool.slice(0, 8)}`]);
  await sql("INSERT INTO hon.crm_pipelines(id,organization_id,school_id,name) VALUES($1,$2,$3,'Leads')", [ids.pipeline, ids.organization, ids.school]);
  await sql("INSERT INTO hon.crm_pipeline_stages(id,organization_id,school_id,pipeline_id,name,position) VALUES($1,$2,$3,$4,'New',1)", [ids.stage, ids.organization, ids.school, ids.pipeline]);
  OWNER = await staff('owner', ['marketing.social.ads']);
  READER = await staff('reader', ['marketing.social.read', 'crm.lead.read']);
  OUTSIDER = await person('outsider');
  OWNER_B = await staff('owner-b', ['marketing.social.ads'], { school: ids.otherSchool });
  ZERNIO_SVC = OWNER.principal;
  await sql(`INSERT INTO hon.zernio_lead_forms(id,organization_id,school_id,account_id,form_id,pipeline_id,pipeline_stage_id,field_map,status,set_by_principal_id)
    VALUES($1,$2,$3,'mcacct',$4,$5,$6,'{"fullName":"full_name","email":"email"}'::jsonb,'ACTIVE',$7)`,
  [ids.zForm, ids.organization, ids.school, `f${ids.zForm.slice(0, 8)}`, ids.pipeline, ids.stage, ZERNIO_SVC]);
}
let leadSeq = 0;
async function lead({ won = null, metaLead = true, school = ids.school } = {}) {
  const id = randomUUID(), who = randomUUID();
  leadSeq += 1;
  await raw('people', "INSERT INTO hon.people(id,organization_id,school_id,given_name,family_name) VALUES($1,$2,$3,'Lead',$4)", [who, ids.organization, school, `N${leadSeq}`]);
  await raw('crm_leads', `INSERT INTO hon.crm_leads(id,organization_id,school_id,primary_person_id,pipeline_id,pipeline_stage_id,status,won_at)
    VALUES($1,$2,$3,$4,$5,$6,$7::hon.lead_status,$8)`, [id, ids.organization, school, who, ids.pipeline, ids.stage, won ? 'WON' : 'OPEN', won]);
  const leadgen = metaLead === true ? String(100000000000000 + Math.floor(Math.random() * 1e12) + leadSeq) : `${metaLead}_${randomUUID().slice(0, 8)}`;
  if (metaLead !== false) {
    await raw('zernio_lead_receipts', `INSERT INTO hon.zernio_lead_receipts(organization_id,school_id,form_mapping_id,form_mapping_version,event_id,leadgen_id,outcome,lead_id,lead_created_at)
      VALUES($1,$2,$3,1,$4,$5,'CREATED',$6,clock_timestamp())`, [ids.organization, school, ids.zForm, `ev-${id}`, leadgen, id]);
  }
  return { id, leadgen };
}
const events = () => sql('SELECT * FROM hon.school_meta_capi_events WHERE organization_id=$1 ORDER BY created_at, id', [ids.organization]).then((r) => r.rows);
const claim = (limit = 100, lease = 60) => sql('SELECT * FROM hon.claim_school_meta_capi_events($1,$2)', [limit, lease]).then((r) => r.rows.filter((row) => row.school_id === ids.school || row.school_id === ids.otherSchool));
const record = (e, outcome) => sql('SELECT hon.record_school_meta_capi_send($1::uuid,$2::uuid,$3::jsonb) AS data', [e.event_id, e.lease_token, JSON.stringify(outcome)]).then((r) => r.rows[0].data);
const minutesAgo = (m) => new Date(Date.now() - m * 60_000);

await cleanup();
await seed();
await startApp();
try {
  // 1. Off by default: the page reads, and only staff with marketing.social.ads of this school.
  const first = (await success(() => read(OWNER), 'owner reads')).data;
  ok(first.settings.enabled === false && first.settings.version === 0 && first.settings.tokenSaved === false && first.sending === false, 'off and never saved; this server does not send');
  await refused(() => read(READER), 403, 'META_CAPI_FORBIDDEN', 'reader without marketing.social.ads');
  await refused(() => read(OUTSIDER), 403, 'META_CAPI_FORBIDDEN', 'person with no role');
  await refused(() => read({ ...OWNER_B, school: ids.school }), 403, 'META_CAPI_FORBIDDEN', 'other school owner on this school');
  await refused(() => read({ ...OWNER, school: ids.otherSchool }), 403, 'META_CAPI_FORBIDDEN', 'this owner on the other school');
  await refused(() => call(OWNER, 'GET', `${path(OWNER)}?schoolId=${ids.otherSchool}`), 400, 'META_CAPI_SELECTORS_NOT_ACCEPTED', 'query selectors');
  await refused(() => read(OWNER, { headers: { 'X-Hon-Source': 'AI_AGENT' } }), 403, undefined, 'a source header on the read');

  // 2. Save: closed body, the token sealed by the API and never returned, exact version, replay, key reuse.
  await refused(() => save(OWNER, { datasetId: DATASET, enabled: true, expectedVersion: 0 }), 400, 'META_CAPI_TOKEN_REQUIRED', 'turning on with no token');
  await refused(() => save(OWNER, { datasetId: DATASET, enabled: false, expectedVersion: 0, accessToken: 'short' }), 400, 'VALIDATION_FAILED', 'bad token shape');
  await refused(() => save(OWNER, { datasetId: DATASET, enabled: false, expectedVersion: 0, token: { sealed: 'v1.x' } }), 400, undefined, 'a sealed token from the browser');
  await refused(() => save(OWNER, { datasetId: DATASET, enabled: false, expectedVersion: 0 }, { command: 'marketing.meta_capi.read' }), 403, undefined, 'wrong command header');
  await refused(() => save(READER, { datasetId: DATASET, enabled: false, expectedVersion: 0 }), 403, 'META_CAPI_FORBIDDEN', 'reader cannot save');
  await refused(() => save(OWNER, { datasetId: DATASET, enabled: false, expectedVersion: 0 }, { key: '' }), 409, 'IDEMPOTENCY_KEY_REQUIRED', 'no key');
  const key = randomUUID();
  const saved = (await success(() => save(OWNER, { datasetId: DATASET, enabled: false, expectedVersion: 0, accessToken: TOKEN }, { key }), 'save token off')).data;
  ok(saved.version === 1 && saved.tokenSaved && saved.tokenHint === TOKEN.slice(-4) && saved.datasetId === DATASET && !saved.enabled, 'receipt: hint only, still off');
  const replay = await success(() => save(OWNER, { datasetId: DATASET, enabled: false, expectedVersion: 0, accessToken: TOKEN }, { key }), 'replay');
  ok(replay.meta.replayed === true && replay.data.version === 1, 'same key and body replays the receipt');
  await refused(() => save(OWNER, { datasetId: DATASET, enabled: true, expectedVersion: 0, accessToken: TOKEN }, { key }), 409, 'IDEMPOTENCY_KEY_REUSED', 'same key, other body');
  await refused(() => save(OWNER, { datasetId: DATASET, enabled: true, expectedVersion: 0 }), 409, 'VERSION_CONFLICT', 'stale version');
  const row = (await sql('SELECT * FROM hon.school_meta_capi_settings WHERE school_id=$1', [ids.school])).rows[0];
  ok(row.sealed_token.startsWith('v1.') && !row.sealed_token.includes(TOKEN) && row.token_key_id === 'proof-1' && row.token_hint === TOKEN.slice(-4), 'database holds only the sealed token');
  ok(vault.open({ schoolId: ids.school, datasetId: DATASET }, 'proof-1', row.sealed_token) === TOKEN, 'the sealed token opens for this school and dataset');
  assert.throws(() => vault.open({ schoolId: ids.otherSchool, datasetId: DATASET }, 'proof-1', row.sealed_token)); checks += 1;
  const digest = createHash('sha256').update(TOKEN).digest('hex');
  const stored = (await sql(`SELECT count(*)::int n FROM hon.idempotency_records WHERE organization_id=$1 AND (response_body::text LIKE '%'||$2||'%' OR response_body::text LIKE '%v1.%')`, [ids.organization, digest])).rows[0].n;
  const audits = (await sql(`SELECT count(*)::int n FROM hon.audit_events WHERE organization_id=$1 AND action_code='school_meta_capi.set' AND (prior_state::text||next_state::text) !~ 'v1\\.|${TOKEN}'`, [ids.organization])).rows[0].n;
  const outbox = (await sql(`SELECT payload FROM hon.outbox_events WHERE organization_id=$1 AND event_type='school_meta_capi.updated'`, [ids.organization])).rows;
  ok(stored === 0 && audits === 1 && outbox.length === 1 && Object.keys(outbox[0].payload).sort().join() === 'datasetSet,enabled,tokenSaved,version', 'audit and outbox are ids and flags only');

  // 3. A changed dataset needs the token again (the token is sealed to its dataset); turning on records now.
  await refused(() => save(OWNER, { datasetId: OTHER_DATASET, enabled: false, expectedVersion: 1 }), 400, 'META_CAPI_TOKEN_REQUIRED', 'dataset change keeps the old token');
  const before = (await sql('SELECT clock_timestamp() t')).rows[0].t;
  const oldWin = await lead({ won: minutesAgo(30) });
  const on = (await success(() => save(OWNER, { datasetId: DATASET, enabled: true, expectedVersion: 1 }), 'turn on')).data;
  ok(on.enabled && on.version === 2 && new Date(on.enabledSince) >= before, 'on from now');

  // 4. Discovery: only Meta lead-ad leads that joined after it was turned on, within 7 days, once each.
  const joined = await lead({ won: new Date(Date.now() + 1000) });
  const notMeta = await lead({ won: new Date(Date.now() + 1000), metaLead: false });
  const zernioNonNumeric = await lead({ won: new Date(Date.now() + 1000), metaLead: 'abc_not_meta' });
  const open = await lead({ won: null });
  await new Promise((r) => setTimeout(r, 1200));
  let claimed = await claim();
  ok(claimed.length === 1 && claimed[0].meta_lead_id === joined.leadgen && claimed[0].dataset_id === DATASET && claimed[0].sealed_token === row.sealed_token, 'exactly the joined Meta lead is claimed');
  const all = await events();
  ok(all.length === 1 && !all.some((e) => [oldWin.id, notMeta.id, zernioNonNumeric.id, open.id].includes(e.lead_id)), 'no event for a win before turning on, a non-Meta lead, a non-numeric lead id or an open lead');
  ok(Object.keys(claimed[0]).sort().join() === 'attempts,dataset_id,event_id,event_name,event_time,lease_token,meta_lead_id,school_id,sealed_token,token_key_id', 'claim columns are closed (no names, emails or phones)');
  ok((await claim()).length === 0, 'a leased event is not claimed twice');
  const sent = await record(claimed[0], { outcome: 'SENT', traceId: 'TRACE1' });
  ok(sent.recorded === true, 'SENT recorded');
  ok((await record(claimed[0], { outcome: 'SENT', traceId: 'TRACE1' })).recorded === false, 'a finished lease cannot be recorded again');
  ok((await events())[0].status === 'SENT' && (await events())[0].trace_id === 'TRACE1', 'event SENT with trace id');
  await assert.rejects(() => record({ event_id: claimed[0].event_id, lease_token: randomUUID() }, { outcome: 'SENT', traceId: 'x', extra: 1 })); checks += 1;
  await assert.rejects(() => sql("UPDATE hon.school_meta_capi_events SET status='QUEUED' WHERE id=$1", [claimed[0].event_id])); checks += 1;
  await assert.rejects(() => sql('DELETE FROM hon.school_meta_capi_events WHERE id=$1', [claimed[0].event_id])); checks += 1;
  await assert.rejects(() => sql('DELETE FROM hon.school_meta_capi_settings WHERE school_id=$1', [ids.school])); checks += 1;

  // 5. Retry, then FAILED after three attempts; expired lease goes back to the queue.
  const retry = await lead({ won: new Date(Date.now() + 500) });
  await new Promise((r) => setTimeout(r, 700));
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    const [e] = await claim();
    ok(e && e.attempts === attempt, `retry attempt ${attempt}`);
    const answer = await record(e, { outcome: 'RETRYABLE', failureCode: 'META_SERVER_ERROR' });
    ok(answer.recorded === true, `retry ${attempt} recorded`);
  }
  const failed = (await sql('SELECT status, failure_code FROM hon.school_meta_capi_events WHERE lead_id=$1', [retry.id])).rows[0];
  ok(failed.status === 'FAILED' && failed.failure_code === 'META_SERVER_ERROR', 'FAILED after three attempts');
  const leaseLead = await lead({ won: new Date(Date.now() + 500) });
  await new Promise((r) => setTimeout(r, 700));
  const [leased] = await claim(100, 30);
  await raw('school_meta_capi_events', "UPDATE hon.school_meta_capi_events SET lease_until=clock_timestamp()-interval '1 second' WHERE id=$1", [leased.event_id]);
  const [again] = await claim();
  ok(again && again.event_id === leased.event_id && again.attempts === 2 && again.lease_token !== leased.lease_token, 'expired lease is claimed again with a new lease');
  ok((await record(leased, { outcome: 'SENT', traceId: 'old' })).recorded === false, 'the old lease cannot record');
  await record(again, { outcome: 'FAILED', failureCode: 'META_TOKEN_INVALID' });
  ok((await sql('SELECT status FROM hon.school_meta_capi_events WHERE lead_id=$1', [leaseLead.id])).rows[0].status === 'FAILED', 'FAILED is final');

  // 6. Skips: a lead taken back from WON, a stale event and the switch turned off are never sent.
  const withdrawn = await lead({ won: new Date(Date.now() + 300) });
  const stale = await lead({ won: new Date(Date.now() + 300) });
  await new Promise((r) => setTimeout(r, 500));
  await sql('SELECT hon.school_meta_capi_discover(clock_timestamp())');
  await raw('crm_leads', "UPDATE hon.crm_leads SET status='OPEN', won_at=NULL WHERE id=$1", [withdrawn.id]);
  await raw('school_meta_capi_events', "UPDATE hon.school_meta_capi_events SET event_time=clock_timestamp()-interval '8 days' WHERE lead_id=$1", [stale.id]);
  ok((await claim()).length === 0, 'withdrawn and stale events are not claimed');
  const skipped = (await sql('SELECT lead_id, status, failure_code FROM hon.school_meta_capi_events WHERE lead_id = ANY($1::uuid[])', [[withdrawn.id, stale.id]])).rows;
  ok(skipped.length === 2 && skipped.every((e) => e.status === 'SKIPPED') && skipped.find((e) => e.lead_id === withdrawn.id).failure_code === 'WITHDRAWN'
    && skipped.find((e) => e.lead_id === stale.id).failure_code === 'STALE', 'skipped as WITHDRAWN and STALE');
  const late = await lead({ won: new Date(Date.now() + 300) });
  await new Promise((r) => setTimeout(r, 500));
  await sql('SELECT hon.school_meta_capi_discover(clock_timestamp())');
  const off = (await success(() => save(OWNER, { datasetId: DATASET, enabled: false, expectedVersion: 2 }), 'turn off')).data;
  ok(!off.enabled && off.enabledSince === null && off.tokenSaved, 'off keeps the token');
  ok((await claim()).length === 0, 'nothing claimed while off');
  ok((await sql('SELECT failure_code FROM hon.school_meta_capi_events WHERE lead_id=$1', [late.id])).rows[0].failure_code === 'SWITCHED_OFF', 'queued event skipped as SWITCHED_OFF');

  // 7. Counts on the page, and removing the token.
  const page = (await success(() => read(OWNER), 'owner reads counts')).data.settings;
  ok(page.last7Days.sent === 1 && page.last7Days.failed === 2 && page.last7Days.skipped === 3 && page.waiting === 0
    && page.lastFailure && page.lastFailure.code === 'META_TOKEN_INVALID', `counts and last failure ${JSON.stringify(page)}`);
  const removed = (await success(() => save(OWNER, { datasetId: DATASET, enabled: false, expectedVersion: 3, accessToken: null }), 'remove token')).data;
  ok(!removed.tokenSaved && removed.tokenHint === null, 'token removed');
  ok((await sql('SELECT sealed_token FROM hon.school_meta_capi_settings WHERE school_id=$1', [ids.school])).rows[0].sealed_token === null, 'sealed token gone from the database');

  // 8. The API worker: nothing at all unless approved; when approved it opens the token, sends once and records.
  const relink = (await success(() => save(OWNER, { datasetId: DATASET, enabled: true, expectedVersion: 4, accessToken: TOKEN }), 'save again on')).data;
  ok(relink.enabled && relink.tokenSaved, 'on again');
  const workerLead = await lead({ won: new Date(Date.now() + 300) });
  await new Promise((r) => setTimeout(r, 500));
  const store = { isConfigured: () => true,
    claim: (limit, lease) => sql('SELECT * FROM hon.claim_school_meta_capi_events($1,$2)', [limit, lease]).then((r) => r.rows.filter((x) => x.school_id === ids.school).map((x) => ({
      eventId: x.event_id, leaseToken: x.lease_token, schoolId: x.school_id, datasetId: x.dataset_id, sealedToken: x.sealed_token, tokenKeyId: x.token_key_id,
      metaLeadId: x.meta_lead_id, eventName: x.event_name, eventTime: x.event_time, attempts: x.attempts }))),
    record: (eventId, leaseToken, outcome) => sql('SELECT hon.record_school_meta_capi_send($1::uuid,$2::uuid,$3::jsonb) AS data', [eventId, leaseToken, JSON.stringify(outcome)]).then((r) => r.rows[0].data),
  };
  const sentToMeta = [];
  const worker = new MetaCapiWorker(store, { send: async (event) => { sentToMeta.push(event); return { outcome: 'SENT', traceId: 'W1' }; } });
  const offRun = await worker.runOnce(25, 120, { ...process.env, HON_META_CAPI_APPROVED: 'false', HON_COMMUNICATION_WORKER_DATABASE_URL: 'postgresql://x' });
  ok(offRun.claimed === 0 && sentToMeta.length === 0 && (await events()).every((e) => e.lead_id !== workerLead.id), 'not approved: nothing claimed, found or sent');
  const onRun = await worker.runOnce(25, 120, { ...process.env, HON_META_CAPI_APPROVED: 'true', HON_COMMUNICATION_WORKER_DATABASE_URL: 'postgresql://x' });
  ok(onRun.sent === 1 && sentToMeta.length === 1 && sentToMeta[0].accessToken === TOKEN && sentToMeta[0].metaLeadId === workerLead.leadgen
    && sentToMeta[0].datasetId === DATASET && sentToMeta[0].eventName === 'Joined', 'approved: token opened in memory and one Joined event sent');

  // 9. Grants, RLS and the 011 section (run against this fixture's runtime role).
  const R = CRM_CLOSE_RUNTIME_ROLE;
  const can = (role, fn) => sql("SELECT has_function_privilege($1,$2,'EXECUTE') r", [role, `hon.${fn}`]).then((r) => r.rows[0].r);
  const fns = ['read_school_meta_capi(text)', 'set_school_meta_capi(text,jsonb,text,uuid,uuid)'];
  const workerFns = ['claim_school_meta_capi_events(integer,integer)', 'record_school_meta_capi_send(uuid,uuid,jsonb)'];
  const internal = ['guard_school_meta_capi_settings()', 'guard_school_meta_capi_event()', 'school_meta_capi_discover(timestamp with time zone)',
    'school_meta_capi_skip(hon.school_meta_capi_events,timestamp with time zone)', 'require_school_meta_capi_actor(text)', 'school_meta_capi_json(uuid,uuid)'];
  for (const fn of fns) ok(await can(R, fn), `runtime runs ${fn}`);
  for (const fn of [...workerFns, ...internal]) ok(!(await can(R, fn)), `runtime cannot run ${fn}`);
  for (const fn of [...fns, ...workerFns, ...internal]) ok(!(await can('public', fn)), `public cannot run ${fn}`);
  if ((await sql("SELECT 1 FROM pg_roles WHERE rolname='hon_communication_worker'")).rowCount === 1) {
    for (const fn of workerFns) ok(await can('hon_communication_worker', fn), `worker runs ${fn}`);
    for (const fn of [...fns, ...internal]) ok(!(await can('hon_communication_worker', fn)), `worker cannot run ${fn}`);
  }
  for (const table of ['school_meta_capi_settings', 'school_meta_capi_events']) {
    const t = (await sql(`SELECT c.relrowsecurity, c.relforcerowsecurity, has_table_privilege($1,c.oid,'SELECT') sel, has_table_privilege($1,c.oid,'INSERT') ins,
      has_table_privilege($1,c.oid,'UPDATE') upd, has_table_privilege($1,c.oid,'DELETE') del FROM pg_class c WHERE c.oid=$2::regclass`, [R, `hon.${table}`])).rows[0];
    ok(t.relrowsecurity && t.relforcerowsecurity && !t.sel && !t.ins && !t.upd && !t.del, `${table}: forced RLS and no runtime table privilege`);
    await assert.rejects(runtime.query(`SELECT * FROM hon.${table}`)); checks += 1;
  }
  { const verify = await readFile(resolve(repo, 'infra/postgres/011_verify_supabase_hon_runtime.sql'), 'utf8');
    const startMark = '-- Meta conversions exact verification (0801)', endMark = '-- End Meta conversions exact verification.';
    const section = verify.split(startMark)[1]?.split(endMark)[0];
    ok(section, startMark);
    await sql(section.replace(/^[^\n]*\n[^\n]*\n/, '').replaceAll('hon_runtime', R)); checks += 1; }
  const grants = await readFile(resolve(repo, 'infra/postgres/013_supabase_hon_communication_worker.sql'), 'utf8');
  ok(grants.includes('claim_school_meta_capi_events') && grants.includes('record_school_meta_capi_send'), '013 grants the worker functions');
} catch (error) {
  console.error('PROOF FAILED:', error);
  process.exitCode = 1;
} finally {
  await app?.close();
  try { await cleanup(); } catch (error) { console.error('cleanup failed:', error.message); process.exitCode = 1; }
  await runtime.end();
  await admin.end();
}
if (!process.exitCode) console.log(`PASS 0801 Meta conversions proof: ${checks} checks`);
