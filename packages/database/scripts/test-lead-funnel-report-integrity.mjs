/**
 * Lead funnel report proof (0822) over signed HTTP (HON session cookie -> HonIdentityGuard + human UI guard +
 * global ValidationPipe + HonExceptionFilter -> LeadFunnelReportController -> one protected definer function on the
 * restricted runtime role with forced RLS), on the guarded disposable CRM-close fixture only. Synthetic names only; nothing is
 * sent or charged.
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
const { LeadFunnelReportController } = await load('reports/school-reports.controller.js');
const { SchoolReportsService } = await load('reports/school-reports.service.js');

const admin = new pg.Client(targets.owner);
await admin.connect();
await verifyCrmCloseProofConnection(admin, CRM_CLOSE_OWNER_ROLE);
const runtime = new pg.Client(targets.runtime);
await runtime.connect();
await verifyCrmCloseProofConnection(runtime, CRM_CLOSE_RUNTIME_ROLE);

const session = { mode: 'OIDC', audience: 'hon-lead-funnel', secret: randomBytes(32).toString('hex') };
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
    controllers: [LeadFunnelReportController],
    providers: [HonIdentityGuard, HonIdentityService, SchoolReportsService, { provide: RuntimeDatabaseService, useValue: database }],
  }).compile();
  app = module.createNestApplication({ logger: false });
  app.setGlobalPrefix('v1');
  app.useGlobalPipes(new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true }));
  app.useGlobalFilters(new HonExceptionFilter(app.get(HttpAdapterHost).httpAdapter));
  await app.listen(0, '127.0.0.1');
  origin = `http://127.0.0.1:${app.getHttpServer().address().port}`;
  process.env.HON_PUBLIC_ORIGIN = origin;
}

function call(actor, query = '', { headers = {}, school = actor.school, organization = actor.org, method = 'GET' } = {}) {
  const target = new URL(`${origin}/v1/organizations/${organization}/schools/${school}/reports/lead-funnel${query ? `?${query}` : ''}`);
  const sent = {
    Cookie: `${HON_SESSION_COOKIE}=${issueSession({ externalSubject: actor.subject }, session)}`,
    Origin: origin, 'Sec-Fetch-Site': 'same-origin', 'Sec-Fetch-Mode': 'cors', 'Sec-Fetch-Dest': 'empty', Accept: 'application/json', ...headers,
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
    request.end();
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

const orgs = () => [ids.organization, ids.otherOrganization];
// Disposable fixture only: when the first read is not 200, repeat it on the runtime role and print the database error
// and any waiting or busy sessions, so an intermittent CI failure carries its cause. Synthetic data, no secrets.
async function diagnose(actor, elapsed) {
  console.log(`DIAGNOSE first read failed after ${elapsed}ms`);
  const busy = await sql(`SELECT a.pid, a.usename, a.state, a.wait_event_type, a.wait_event, round(extract(epoch from clock_timestamp()-a.xact_start)::numeric,1) AS xact_s,
      left(regexp_replace(a.query,'\\s+',' ','g'),90) AS query FROM pg_stat_activity a
    WHERE a.datname=current_database() AND a.pid<>pg_backend_pid() AND a.state IS DISTINCT FROM 'idle'`);
  console.log('DIAGNOSE sessions', JSON.stringify(busy.rows));
  const waiting = await sql(`SELECT l.pid, l.locktype, l.mode, l.relation::regclass::text AS relation FROM pg_locks l WHERE NOT l.granted`);
  console.log('DIAGNOSE waiting locks', JSON.stringify(waiting.rows));
  const started = Date.now();
  try {
    await runtime.query('BEGIN READ ONLY');
    await runtime.query(`SELECT set_config('app.hon_organization_id',$1,true), set_config('app.hon_school_id',$2,true), set_config('app.hon_principal_id',$3,true),
      set_config('app.hon_principal_type','HUMAN_USER',true), set_config('app.hon_request_id',$4,true)`, [actor.org, actor.school, actor.principal, randomUUID()]);
    await runtime.query("SET LOCAL statement_timeout='10s'; SET LOCAL lock_timeout='3s'");
    await runtime.query("SELECT set_config('app.hon_source','HUMAN_UI',true), set_config('app.hon_external_subject',$1,true), set_config('app.hon_action_request_id','',true), set_config('app.hon_delegated_by_principal_id','',true)", [actor.subject]);
    const result = await runtime.query("SELECT hon.read_lead_funnel_report($1,'{}'::jsonb) AS data", [actor.subject]);
    console.log(`DIAGNOSE direct read ok in ${Date.now() - started}ms`, JSON.stringify(result.rows[0].data).slice(0, 300));
  } catch (error) {
    console.log(`DIAGNOSE direct read failed in ${Date.now() - started}ms: ${error.code} ${error.message}`);
  } finally { await runtime.query('ROLLBACK').catch(() => {}); }
}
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
    await sql("DELETE FROM hon.principals WHERE principal_type<>'HUMAN_USER' AND display_name=$1", [`Funnel Bot ${ids.organization}`]);
    await sql('DELETE FROM hon.hq_operator_grants WHERE principal_id IN (SELECT p.id FROM hon.principals p JOIN hon.users u ON u.id=p.user_id WHERE u.external_subject LIKE $1)', [`funnel-${ids.organization}-%`]);
    await sql('DELETE FROM hon.principal_role_grants WHERE principal_id IN (SELECT p.id FROM hon.principals p JOIN hon.users u ON u.id=p.user_id WHERE u.external_subject LIKE $1)', [`funnel-${ids.organization}-%`]);
    await sql('DELETE FROM hon.principals WHERE user_id IN (SELECT id FROM hon.users WHERE external_subject LIKE $1)', [`funnel-${ids.organization}-%`]);
    await sql('DELETE FROM hon.users WHERE external_subject LIKE $1', [`funnel-${ids.organization}-%`]);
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
  const user = randomUUID(), principal = randomUUID(), subject = `funnel-${ids.organization}-${label}`;
  await sql("INSERT INTO hon.users(id,external_subject,email,display_name) VALUES($1,$2,$3,'Reports Staff')", [user, subject, `${user}@example.test`]);
  await sql("INSERT INTO hon.principals(id,principal_type,user_id,display_name) VALUES($1,'HUMAN_USER',$2,'Reports Staff')", [principal, user]);
  const grants = [];
  for (const roleId of roles) {
    const grant = randomUUID();
    await sql("INSERT INTO hon.principal_role_grants(id,organization_id,school_id,principal_id,role_id,granted_by_principal_id,effective_from) VALUES($1,$2,$3,$4,$5,$4,clock_timestamp()-interval '1 day')", [grant, org, school, principal, roleId]);
    grants.push(grant);
  }
  return { subject, principal, grants, org, school };
}

let OWN, REPORTER, NONE, MIXED, OTHER_SCHOOL, HQ;

async function seed() {
  await sql("INSERT INTO hon.organizations(id,legal_name,display_name) VALUES($1,'Funnel Org','Funnel Org'),($2,'Funnel Other Org','Funnel Other Org')", orgs());
  await sql("INSERT INTO hon.organization_entitlements(organization_id,tier,effective_from) VALUES($1,'CORE',clock_timestamp()-interval '1 day'),($2,'CORE',clock_timestamp()-interval '1 day')", orgs());
  for (const [school, org, slug] of [[ids.schoolA, ids.organization, 'a'], [ids.schoolB, ids.organization, 'b'], [ids.otherSchool, ids.otherOrganization, 'o']]) {
    await sql('INSERT INTO hon.schools(id,organization_id,name,slug,timezone) VALUES($1,$2,$3,$4,$5)', [school, org, `Funnel ${slug}`, `funnel-${slug}-${school.slice(0, 8)}`, LA]);
  }
  OWN = await staff('owner', [await role(ids.organization, allPermissions, 'OWNER')]);
  REPORTER = await staff('reporter', [await role(ids.organization, ['reporting.view'])]);
  NONE = await staff('none', [await role(ids.organization, ['people.read', 'crm.lead.read', 'billing.membership.read', 'marketing.social.manage'])]);
  MIXED = await staff('mixed', [await role(ids.organization, ['reporting.view']), await role(ids.organization, ['people.read'], 'PARENT_PORTAL')]);
  OTHER_SCHOOL = await staff('other-school', [await role(ids.organization, allPermissions)], { school: ids.schoolB });
  HQ = await staff('hq', [await role(ids.organization, ['reporting.view'])]);
  await sql("INSERT INTO hon.hq_operator_grants(principal_id,hq_role) VALUES($1,'HON_HQ_OWNER')", [HQ.principal]);
}


// Every school holds the same records; school B and the other organization must never reach school A's report.
// Leads, from newest: L8 2d free-text source; L4 3d walk-in, never booked; L1 5d Google, booked by the desk (SCHEDULED);
// L2 10d Google, attended (desk) and won; L3 20d Google, a cancelled desk booking then a no-show booked by HON (the first
// booking that was not cancelled credits HON); L5 35d attribution PUBLIC_FORM, attended (desk), not won; L6 40d no source,
// won with no booking; L7 100d IMPORT, attended (desk).
async function records(org, school, tag, desk, bot) {
  const person = async (given) => { const id = randomUUID(); await sql('INSERT INTO hon.people(id,organization_id,school_id,given_name,family_name) VALUES($1,$2,$3,$4,$5)', [id, org, school, given, `Fam${tag}`]); return id; };
  const pipeline = randomUUID(), stage = randomUUID();
  await sql("INSERT INTO hon.crm_pipelines(id,organization_id,school_id,name) VALUES($1,$2,$3,'Pipeline')", [pipeline, org, school]);
  await sql("INSERT INTO hon.crm_pipeline_stages(id,organization_id,school_id,pipeline_id,name,position) VALUES($1,$2,$3,$4,'New',1)", [stage, org, school, pipeline]);
  const lead = async (days, { source = null, attributed = null, won = false } = {}) => {
    const id = randomUUID();
    await raw('crm_leads', `INSERT INTO hon.crm_leads(id,organization_id,school_id,primary_person_id,pipeline_id,pipeline_stage_id,status,source_code,attribution,won_at,created_at)
      VALUES($1,$2,$3,$4,$5,$6,$7::hon.lead_status,$8,'{}'::jsonb,$9,clock_timestamp()-$10::interval)`,
      [id, org, school, await person(`Lead${days}`), pipeline, stage, won ? 'WON' : 'OPEN', source, won ? new Date() : null, `${days} days`]);
    if (attributed) await raw('crm_lead_attributions', `INSERT INTO hon.crm_lead_attributions(lead_id,organization_id,school_id,source_code,source_facts)
      VALUES($1,$2,$3,$4,'{}')`, [id, org, school, attributed]);
    return id;
  };
  const book = (leadId, status, by, hoursAfter) => raw('crm_appointments', `INSERT INTO hon.crm_appointments(organization_id,school_id,crm_lead_id,appointment_type,status,starts_at,ends_at,created_by_principal_id,created_at)
    SELECT $1,$2,$3,'TRIAL',$4::hon.crm_appointment_status,l.created_at+interval '1 day',l.created_at+interval '25 hours',$5,l.created_at+$6::interval FROM hon.crm_leads l WHERE l.id=$3`,
    [org, school, leadId, status, by, `${hoursAfter} hours`]);
  await lead(2, { source: 'Facebook group' });
  await lead(3, { source: 'WALK_IN_KIOSK' });
  await book(await lead(5, { source: 'GOOGLE_ADS' }), 'SCHEDULED', desk, 1);
  await book(await lead(10, { source: 'GOOGLE_ADS', won: true }), 'COMPLETED', desk, 1);
  const l3 = await lead(20, { source: 'GOOGLE_ADS' }); await book(l3, 'CANCELLED', desk, 1); await book(l3, 'NO_SHOW', bot, 2);
  await book(await lead(35, { attributed: 'PUBLIC_FORM' }), 'COMPLETED', desk, 1);
  await lead(40, { source: '', won: true }); // an empty source (0073 allows it) still reads UNKNOWN
  await book(await lead(100, { source: 'IMPORT' }), 'COMPLETED', desk, 1);
}

const src = (sourceCode, leads, intro, trial, member) => ({ sourceCode, leads, intro, trial, member });
const who = (principalId, name, intro, trial, member) => ({ principalId, name, intro, trial, member });

try {
  await cleanup();
  await seed();
  const DESK = await staff('desk', [await role(ids.organization, ['crm.lead.read'])]);
  await raw('principals', "UPDATE hon.principals SET display_name=$2 WHERE id=$1", [DESK.principal, 'Desk\u200b\u202eSam\u0007']);
  const BOT = randomUUID();
  await sql("INSERT INTO hon.principals(id,principal_type,display_name) VALUES($1,'AUTOMATION',$2)", [BOT, `Funnel Bot ${ids.organization}`]);
  await records(ids.organization, ids.schoolA, 'A', DESK.principal, BOT);
  await records(ids.organization, ids.schoolB, 'B', DESK.principal, BOT);
  await records(ids.otherOrganization, ids.otherSchool, 'O', DESK.principal, BOT);
  await startApp();
  const j = (v) => JSON.stringify(v);

  // 1. Authority: reporting.view at this school, a direct human, no HQ, family or other-school borrowing.
  const first = await success(async () => {
    const started = Date.now(), response = await call(REPORTER);
    if (response.status !== 200) await diagnose(REPORTER, Date.now() - started);
    return response;
  }, 'a reporting.view staff member');
  for (const [actor, label] of [[NONE, 'people and lead permissions without reporting.view'], [MIXED, 'a mixed parent role'], [HQ, 'an HQ operator']]) {
    await refused(() => call(actor), 403, undefined, `refused for ${label}`);
  }
  await refused(() => call(OTHER_SCHOOL, '', { school: ids.schoolA }), 403, undefined, 'school-B staff at the school-A route');
  await refused(() => call(REPORTER, '', { organization: ids.otherOrganization }), 403, undefined, 'a wrong organization in the route');
  await refused(() => call(REPORTER, '', { headers: { 'Idempotency-Key': 'x' } }), 409, 'IDEMPOTENCY_KEY_NOT_ACCEPTED', 'a read with an idempotency key');
  await refused(() => call(REPORTER, '', { headers: { 'Sec-Fetch-Site': 'cross-site' } }), 403, 'HUMAN_UI_REQUIRED', 'a cross-site read');
  for (const query of ['days=60', 'days=', 'days=ALL', 'days=90&days=30', 'days=90&x=1', 'months=3']) {
    await refused(() => call(REPORTER, query), 400, undefined, `query ${query}`);
  }

  // 2. Exact funnel for school A over the default 90 days.
  const R = first.data;
  ok(R.schoolId === ids.schoolA && R.schoolName === 'Funnel a' && R.days === 90 && R.sourcesTruncated === false && R.staffTruncated === false, `school A, 90 days ${j({ ...R, sources: 0, staff: 0 })}`);
  ok(Date.parse(R.generatedAt) - Date.parse(R.from) === 90 * 86400000, `from is 90 days before generatedAt ${R.from} ${R.generatedAt}`);
  ok(j(R.totals) === j({ leads: 7, intro: 5, trial: 3, member: 2 }), `totals: won counts all the way, a no-show is an intro, a cancelled booking is not ${j(R.totals)}`);
  ok(j(R.sources) === j([src('GOOGLE_ADS', 3, 3, 1, 1), src('Facebook group', 1, 0, 0, 0), src('PUBLIC_FORM', 1, 1, 1, 0), src('UNKNOWN', 1, 1, 1, 1), src('WALK_IN_KIOSK', 1, 0, 0, 0)]),
    `sources: own code, else attribution, else UNKNOWN; most leads first ${j(R.sources)}`);
  ok(j(R.staff) === j([who(DESK.principal, 'Desk Sam', 3, 2, 1), who(null, null, 1, 0, 0)]),
    `staff: the first booking that was not cancelled; a non-person booker is the online row; names cleaned ${j(R.staff)}`);
  ok(!/Fam[ABO]|Lead\d|Funnel Bot/.test(j(R)) && !j(R).includes(BOT), 'no lead names, person ids or the automated booker');

  // 3. Other periods and another school.
  const d30 = (await success(() => call(OWN, 'days=30'), '30 days')).data;
  ok(d30.days === 30 && j(d30.totals) === j({ leads: 5, intro: 3, trial: 1, member: 1 }) && j(d30.staff) === j([who(DESK.principal, 'Desk Sam', 2, 1, 1), who(null, null, 1, 0, 0)]), `30 days ${j(d30)}`);
  const d180 = (await success(() => call(OWN, 'days=180'), '180 days')).data;
  ok(j(d180.totals) === j({ leads: 8, intro: 6, trial: 4, member: 2 }) && d180.sources.some((x) => j(x) === j(src('IMPORT', 1, 1, 1, 0))) && d180.staff[0].intro === 4, `180 days ${j(d180)}`);
  const b = (await success(() => call(OTHER_SCHOOL), 'school B')).data;
  ok(b.schoolId === ids.schoolB && j({ t: b.totals, s: b.sources, f: b.staff }) === j({ t: R.totals, s: R.sources, f: R.staff }), 'school B: the same funnel from its own rows only');
  await raw('crm_appointments', 'DELETE FROM hon.crm_appointments WHERE school_id=$1', [ids.schoolB]);
  const bEmpty = (await success(() => call(OTHER_SCHOOL), 'school B without bookings')).data;
  ok(j(bEmpty.totals) === j({ leads: 7, intro: 2, trial: 2, member: 2 }) && j(bEmpty.staff) === '[]' && j((await call(REPORTER)).body.data.totals) === j(R.totals), `school B's change never moves school A ${j(bEmpty.totals)}`);

  // 4. Live authority: a revoked grant and a lapsed entitlement are refused at once.
  await sql('UPDATE hon.principal_role_grants SET revoked_at=clock_timestamp(),revoked_by_principal_id=$2 WHERE id=$1', [REPORTER.grants[0], OWN.principal]);
  await refused(() => call(REPORTER), 403, undefined, 'refused after the grant is revoked');
  await raw('organization_entitlements', 'UPDATE hon.organization_entitlements SET effective_until=clock_timestamp() WHERE organization_id=$1', [ids.organization]);
  await refused(() => call(OWN), 403, undefined, 'refused without an active entitlement');
  await raw('organization_entitlements', 'UPDATE hon.organization_entitlements SET effective_until=NULL WHERE organization_id=$1', [ids.organization]);
  ok((await call(OWN)).status === 200, 'allowed again once the entitlement is active');

  // 5. Database boundary: one stable definer read on the runtime role; the 011 section passes.
  const fns = (await sql(`SELECT has_function_privilege($1,p.oid,'EXECUTE') runtime,
      EXISTS(SELECT 1 FROM aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a WHERE a.grantee=0) public, p.prosecdef definer, p.proconfig config, p.provolatile
    FROM pg_proc p WHERE p.pronamespace='hon'::regnamespace AND p.proname='read_lead_funnel_report'`, [CRM_CLOSE_RUNTIME_ROLE])).rows;
  ok(fns.length === 1 && fns[0].definer && !fns[0].public && fns[0].runtime && fns[0].provolatile === 's' && j(fns[0].config) === '["search_path=pg_catalog, hon"]', 'one stable definer read, not public, fixed search path');
  await assert.rejects(runtime.query('SELECT hon.read_lead_funnel_report($1,$2::jsonb)', [OWN.subject, '{}']), /SCHOOL_REPORTS_FORBIDDEN|tenant|permission/i); checks += 1;
  { const verify = await readFile(resolve(repo, 'infra/postgres/011_verify_supabase_hon_runtime.sql'), 'utf8');
    const startMark = '-- Lead funnel report exact verification (0822)', endMark = '-- End lead funnel report exact verification.';
    const section = verify.split(startMark)[1]?.split(endMark)[0];
    ok(section, startMark);
    await sql(section.replace(/^[^\n]*\n/, '').replaceAll('hon_runtime', CRM_CLOSE_RUNTIME_ROLE)); checks += 1; }

  console.log(`PASS: lead funnel report (0822): ${checks} checks.`);

} finally {
  if (app) await app.close();
  await cleanup().catch((error) => console.error('cleanup failed', error));
  await runtime.end();
  await admin.end();
}
