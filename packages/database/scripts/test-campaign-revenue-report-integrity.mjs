/**
 * Campaign-to-revenue report proof (CR1, 0765) over signed HTTP (HON session cookie -> HonIdentityGuard + human UI guard +
 * global ValidationPipe + HonExceptionFilter -> CampaignRevenueReportController -> one protected definer function on the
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
const { CampaignRevenueReportController } = await load('reports/school-reports.controller.js');
const { SchoolReportsService } = await load('reports/school-reports.service.js');

const admin = new pg.Client(targets.owner);
await admin.connect();
await verifyCrmCloseProofConnection(admin, CRM_CLOSE_OWNER_ROLE);
const runtime = new pg.Client(targets.runtime);
await runtime.connect();
await verifyCrmCloseProofConnection(runtime, CRM_CLOSE_RUNTIME_ROLE);

const session = { mode: 'OIDC', audience: 'hon-campaign-revenue', secret: randomBytes(32).toString('hex') };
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
    controllers: [CampaignRevenueReportController],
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
  const target = new URL(`${origin}/v1/organizations/${organization}/schools/${school}/reports/campaign-revenue${query ? `?${query}` : ''}`);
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
    const result = await runtime.query("SELECT hon.read_school_campaign_revenue($1,'{}'::jsonb) AS data", [actor.subject]);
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
    await sql('DELETE FROM hon.hq_operator_grants WHERE principal_id IN (SELECT p.id FROM hon.principals p JOIN hon.users u ON u.id=p.user_id WHERE u.external_subject LIKE $1)', [`camprev-${ids.organization}-%`]);
    await sql('DELETE FROM hon.principal_role_grants WHERE principal_id IN (SELECT p.id FROM hon.principals p JOIN hon.users u ON u.id=p.user_id WHERE u.external_subject LIKE $1)', [`camprev-${ids.organization}-%`]);
    await sql('DELETE FROM hon.principals WHERE user_id IN (SELECT id FROM hon.users WHERE external_subject LIKE $1)', [`camprev-${ids.organization}-%`]);
    await sql('DELETE FROM hon.users WHERE external_subject LIKE $1', [`camprev-${ids.organization}-%`]);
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
  const user = randomUUID(), principal = randomUUID(), subject = `camprev-${ids.organization}-${label}`;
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
  await sql("INSERT INTO hon.organizations(id,legal_name,display_name) VALUES($1,'Camprev Org','Camprev Org'),($2,'Camprev Other Org','Camprev Other Org')", orgs());
  await sql("INSERT INTO hon.organization_entitlements(organization_id,tier,effective_from) VALUES($1,'CORE',clock_timestamp()-interval '1 day'),($2,'CORE',clock_timestamp()-interval '1 day')", orgs());
  for (const [school, org, slug] of [[ids.schoolA, ids.organization, 'a'], [ids.schoolB, ids.organization, 'b'], [ids.otherSchool, ids.otherOrganization, 'o']]) {
    await sql('INSERT INTO hon.schools(id,organization_id,name,slug,timezone) VALUES($1,$2,$3,$4,$5)', [school, org, `Camprev ${slug}`, `camprev-${slug}-${school.slice(0, 8)}`, LA]);
  }
  OWN = await staff('owner', [await role(ids.organization, allPermissions, 'OWNER')]);
  REPORTER = await staff('reporter', [await role(ids.organization, ['reporting.view'])]);
  NONE = await staff('none', [await role(ids.organization, ['people.read', 'crm.lead.read', 'billing.membership.read', 'marketing.social.manage'])]);
  MIXED = await staff('mixed', [await role(ids.organization, ['reporting.view']), await role(ids.organization, ['people.read'], 'PARENT_PORTAL')]);
  OTHER_SCHOOL = await staff('other-school', [await role(ids.organization, allPermissions)], { school: ids.schoolB });
  HQ = await staff('hq', [await role(ids.organization, ['reporting.view'])]);
  await sql("INSERT INTO hon.hq_operator_grants(principal_id,hq_role) VALUES($1,'HON_HQ_OWNER')", [HQ.principal]);
}

const ago = (days) => `${days} days`;
// Every school holds the same records; school B and the other organization must never reach school A's report.
async function records(org, school, tag, actor) {
  const person = async (given) => { const id = randomUUID(); await sql('INSERT INTO hon.people(id,organization_id,school_id,given_name,family_name) VALUES($1,$2,$3,$4,$5)', [id, org, school, given, `Fam${tag}`]); return id; };
  const pipeline = randomUUID(), stage = randomUUID();
  await sql("INSERT INTO hon.crm_pipelines(id,organization_id,school_id,name) VALUES($1,$2,$3,'Pipeline')", [pipeline, org, school]);
  await sql("INSERT INTO hon.crm_pipeline_stages(id,organization_id,school_id,pipeline_id,name,position) VALUES($1,$2,$3,$4,'New',1)", [stage, org, school, pipeline]);
  const campaign = randomUUID();
  await raw('marketing_campaigns', `INSERT INTO hon.marketing_campaigns(id,organization_id,school_id,version,code,name,goal,offer_label,channel,status,starts_at,ends_at,planned_budget_minor,currency)
    VALUES($1,$2,$3,1,'SPRING','Spring trial','Leads','Free week','FACEBOOK','ACTIVE',clock_timestamp()-interval '60 days',clock_timestamp()+interval '30 days',50000,'USD')`, [campaign, org, school]);
  await raw('marketing_campaign_versions', `INSERT INTO hon.marketing_campaign_versions(campaign_id,organization_id,school_id,version,actor_principal_id,source,request_id,snapshot)
    VALUES($1,$2,$3,1,$4,'HUMAN_UI',$5,'{}')`, [campaign, org, school, actor, randomUUID()]);
  const lead = async (who, days, { source = null, attribution = {}, won = false, campaignId = null } = {}) => {
    const id = randomUUID();
    await raw('crm_leads', `INSERT INTO hon.crm_leads(id,organization_id,school_id,primary_person_id,pipeline_id,pipeline_stage_id,status,source_code,attribution,won_at,created_at)
      VALUES($1,$2,$3,$4,$5,$6,$7::hon.lead_status,$8,$9::jsonb,$10,clock_timestamp()-$11::interval)`,
      [id, org, school, who, pipeline, stage, won ? 'WON' : 'OPEN', source, JSON.stringify(attribution), won ? new Date() : null, ago(days)]);
    if (campaignId) await raw('crm_lead_attributions', `INSERT INTO hon.crm_lead_attributions(lead_id,organization_id,school_id,campaign_id,campaign_version,campaign_snapshot,source_code,source_facts)
      VALUES($1,$2,$3,$4,1,'{}','PUBLIC_FORM','{}')`, [id, org, school, campaignId]);
    return id;
  };
  const account = async (payer) => { const id = randomUUID(); await sql('INSERT INTO hon.billing_accounts(id,organization_id,school_id,responsible_person_id) VALUES($1,$2,$3,$4)', [id, org, school, payer]); return id; };
  const membership = async (accountId, participant, days, state = 'ACTIVE') => {
    const id = randomUUID();
    await raw('memberships', `INSERT INTO hon.memberships(id,organization_id,school_id,billing_account_id,participant_person_id,plan_code,state,term_started_at,created_at)
      VALUES($1,$2,$3,$4,$5,'MONTHLY',$6,$7,clock_timestamp()-$8::interval)`, [id, org, school, accountId, participant, state, state === 'DRAFT' ? null : new Date(), ago(days)]);
    return id;
  };
  const invoice = async (accountId) => { const id = randomUUID(); await raw('invoices', "INSERT INTO hon.invoices(id,organization_id,school_id,billing_account_id,status,currency,subtotal_minor,total_minor) VALUES($1,$2,$3,$4,'ISSUED','USD',99999,99999)", [id, org, school, accountId]); return id; };
  const recorded = (invoiceId, amount, days, voided = false) => raw('invoice_payment_records', `INSERT INTO hon.invoice_payment_records(organization_id,school_id,invoice_id,amount_minor,currency,received_on,method,actor_principal_id,recorded_at,voided_at,voided_by_principal_id,void_reason)
    VALUES($1,$2,$3,$4,'USD',current_date,'CASH',$5,clock_timestamp()-$6::interval,$7,$8,$9)`, [org, school, invoiceId, amount, actor, ago(days), voided ? new Date() : null, voided ? actor : null, voided ? 'Mistake' : null]);
  const online = (invoiceId, amount, days, state = 'SUCCEEDED') => raw('payment_attempts', `INSERT INTO hon.payment_attempts(organization_id,school_id,invoice_id,provider_code,provider_account_reference,provider_idempotency_reference,state,amount_minor,currency,initiated_at)
    VALUES($1,$2,$3,'FIXTURE_INERT','FIXTURE',$4,$5::hon.payment_state,$6,'USD',clock_timestamp()-$7::interval)`, [org, school, invoiceId, randomUUID(), state, amount, ago(days)]);

  // An adult from the HON campaign: won, enrolled, paid in cash and online (a failed and a voided payment never count).
  const adult = await person('Adult'), adultAccount = await account(adult);
  await lead(adult, 10, { won: true, campaignId: campaign });
  await membership(adultAccount, adult, 5);
  const adultInvoice = await invoice(adultAccount);
  await recorded(adultInvoice, 12000, 4); await online(adultInvoice, 8000, 3); await online(adultInvoice, 5000, 2, 'FAILED'); await recorded(adultInvoice, 999, 2, true);
  // A parent from a Google lead form enrols a child; the child also has a later walk-in lead and the parent a later Facebook lead.
  // The membership and its payments count once, for the parent's earlier Google lead; money before that lead never counts.
  const parent = await person('Parent'), child = await person('Child'), familyAccount = await account(parent);
  await lead(parent, 20, { source: 'GOOGLE_ADS', attribution: { source: 'GOOGLE_ADS', google: { campaignId: 'g-123' } } });
  await lead(child, 12, { source: 'WALK_IN_KIOSK' });
  await lead(parent, 5, { source: 'ZERNIO_META', attribution: { source: 'ZERNIO_META', zernio: { adCampaignId: 'm-9' } } });
  await membership(familyAccount, child, 15);
  const familyInvoice = await invoice(familyAccount);
  await recorded(familyInvoice, 15000, 14); await recorded(familyInvoice, 7000, 30);
  // An ad campaign id that is not a plain id is dropped; a draft membership never counts.
  const odd = await person('Odd'); await lead(odd, 7, { source: 'ZERNIO_META', attribution: { zernio: { adCampaignId: 'bad id!' } } });
  const drafted = await person('Drafted'); await lead(drafted, 6, { source: 'PUBLIC_FORM' }); await membership(await account(drafted), drafted, 3, 'DRAFT');
  // Older leads: 40 days (no source: UNKNOWN) and 100 days (IMPORT).
  await lead(await person('Older'), 40); await lead(await person('Oldest'), 100, { source: 'IMPORT' });
  // Someone with money but no lead in the period never counts.
  const walkIn = await person('NoLead'), walkInAccount = await account(walkIn); await membership(walkInAccount, walkIn, 2); await recorded(await invoice(walkInAccount), 4000, 1);
  return { campaign, people: [adult, parent, child, odd, drafted, walkIn] };
}

const row = (o) => ({ kind: 'SOURCE', campaignId: null, campaignName: null, campaignStatus: null, plannedBudgetMinor: null, budgetCurrency: null, sourceCode: null,
  adCampaignId: null, leads: 1, won: 0, newMemberships: 0, collected: [], ...o });
const usd = (amountMinor) => [{ currency: 'USD', amountMinor }];

try {
  await cleanup();
  await seed();
  const A = await records(ids.organization, ids.schoolA, 'A', OWN.principal);
  await records(ids.organization, ids.schoolB, 'B', OWN.principal);
  await records(ids.otherOrganization, ids.otherSchool, 'O', OWN.principal);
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

  // 2. Exact rows for school A over the default 90 days.
  const R = first.data;
  const expected90 = [
    row({ kind: 'CAMPAIGN', campaignId: A.campaign, campaignName: 'Spring trial', campaignStatus: 'ACTIVE', plannedBudgetMinor: 50000, budgetCurrency: 'USD', won: 1, newMemberships: 1, collected: usd(20000) }),
    row({ sourceCode: 'GOOGLE_ADS', adCampaignId: 'g-123', newMemberships: 1, collected: usd(15000) }),
    row({ sourceCode: 'PUBLIC_FORM' }),
    row({ sourceCode: 'UNKNOWN' }),
    row({ sourceCode: 'WALK_IN_KIOSK' }),
    row({ sourceCode: 'ZERNIO_META' }),
    row({ sourceCode: 'ZERNIO_META', adCampaignId: 'm-9' }),
  ];
  ok(R.schoolId === ids.schoolA && R.schoolName === 'Camprev a' && R.days === 90 && R.truncated === false, `school A, 90 days ${j({ ...R, rows: 0 })}`);
  ok(j(R.rows) === j(expected90), `rows: each membership and payment once, for the earliest first lead ${j(R.rows)}`);
  ok(j(R.totals) === j({ leads: 7, won: 1, newMemberships: 2, collected: usd(35000) }), `totals ${j(R.totals)}`);
  ok(!/Fam[ABO]|Adult|Parent|Child|Odd|Drafted|NoLead|bad id/.test(j(R)) && !A.people.some((id) => j(R).includes(id)), 'no names, person ids or unsafe ad ids');

  // 3. Other periods and another school.
  const d30 = (await success(() => call(OWN, 'days=30'), '30 days')).data;
  ok(d30.days === 30 && j(d30.rows) === j(expected90.filter((x) => x.sourceCode !== 'UNKNOWN')) && d30.totals.leads === 6, `30 days ${j(d30.rows)}`);
  const d180 = (await success(() => call(OWN, 'days=180'), '180 days')).data;
  ok(j(d180.rows) === j([...expected90.slice(0, 2), row({ sourceCode: 'IMPORT' }), ...expected90.slice(2)]) && d180.totals.leads === 8, `180 days ${j(d180.rows)}`);
  const b = (await success(() => call(OTHER_SCHOOL), 'school B')).data;
  const strip = (d) => j({ r: d.rows.map((x) => ({ ...x, campaignId: x.campaignId && 'c' })), t: d.totals });
  ok(b.schoolId === ids.schoolB && strip(b) === strip(R) && b.rows[0].campaignId !== A.campaign, 'school B: the same totals from its own rows only');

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
    FROM pg_proc p WHERE p.pronamespace='hon'::regnamespace AND p.proname='read_school_campaign_revenue'`, [CRM_CLOSE_RUNTIME_ROLE])).rows;
  ok(fns.length === 1 && fns[0].definer && !fns[0].public && fns[0].runtime && fns[0].provolatile === 's' && j(fns[0].config) === '["search_path=pg_catalog, hon"]', 'one stable definer read, not public, fixed search path');
  await assert.rejects(runtime.query('SELECT hon.read_school_campaign_revenue($1,$2::jsonb)', [OWN.subject, '{}']), /SCHOOL_REPORTS_FORBIDDEN|tenant|permission/i); checks += 1;
  { const verify = await readFile(resolve(repo, 'infra/postgres/011_verify_supabase_hon_runtime.sql'), 'utf8');
    const startMark = '-- Campaign-to-revenue report exact verification (CR1 0765)', endMark = '-- End campaign-to-revenue report exact verification.';
    const section = verify.split(startMark)[1]?.split(endMark)[0];
    ok(section, startMark);
    await sql(section.replace(/^[^\n]*\n/, '').replaceAll('hon_runtime', CRM_CLOSE_RUNTIME_ROLE)); checks += 1; }

  console.log(`PASS: campaign revenue report (0765): ${checks} checks.`);

} finally {
  if (app) await app.close();
  await cleanup().catch((error) => console.error('cleanup failed', error));
  await runtime.end();
  await admin.end();
}
