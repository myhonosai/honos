/**
 * Find money and Power hour proof (0810) over signed HTTP (HON session cookie -> HonIdentityGuard + human UI guard +
 * FindMoneyController -> protected definer read on the restricted runtime role with forced RLS), on the guarded
 * disposable CRM-close fixture only. Synthetic names only; no AI provider is reachable and nothing is written.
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
const { FindMoneyController, FindMoneyReadHumanUiGuard } = await load('find-money/find-money.controller.js');
const { FindMoneyService } = await load('find-money/find-money.service.js');

const admin = new pg.Client(targets.owner);
await admin.connect();
await verifyCrmCloseProofConnection(admin, CRM_CLOSE_OWNER_ROLE);
const runtime = new pg.Client(targets.runtime);
await runtime.connect();
await verifyCrmCloseProofConnection(runtime, CRM_CLOSE_RUNTIME_ROLE);

const session = { mode: 'OIDC', audience: 'hon-find-money', secret: randomBytes(32).toString('hex') };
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
    controllers: [FindMoneyController],
    providers: [HonIdentityGuard, HonIdentityService, FindMoneyService, FindMoneyReadHumanUiGuard, { provide: RuntimeDatabaseService, useValue: database }],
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
  const target = new URL(`${origin}/v1/organizations/${organization}/schools/${school}/find-money${query ? `?${query}` : ''}`);
  const sent = {
    Cookie: `${HON_SESSION_COOKIE}=${issueSession({ externalSubject: actor.subject }, session)}`,
    Origin: origin, 'Sec-Fetch-Site': 'same-origin', 'Sec-Fetch-Mode': 'cors', 'Sec-Fetch-Dest': 'empty', Accept: 'application/json', ...headers,
  };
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
async function success(actor, query, label, options) {
  const { status, body, headers } = await call(actor, query, options);
  assert.equal(status, 200, `${label}: expected 200, got ${status} ${JSON.stringify(body).slice(0, 400)}`);
  ok(headers['cache-control'] === 'private, no-store', `${label}: never cached`);
  return body.data;
}
async function refused(actor, query, expectedStatus, expectedCode, label, options) {
  const { status, body } = await call(actor, query, options);
  assert.equal(status, expectedStatus, `${label}: expected ${expectedStatus}, got ${status} ${JSON.stringify(body).slice(0, 400)}`);
  if (expectedCode) assert.equal(body.code, expectedCode, `${label}: expected ${expectedCode}, got ${JSON.stringify(body).slice(0, 400)}`);
  ok(!('data' in body), `${label}: a refusal returns no data`);
}

const FIXTURE_TABLES = ['memberships', 'attendance_records', 'class_sessions', 'invoices', 'crm_appointments', 'crm_leads',
  'families', 'family_members', 'crm_lead_registration_conversions', 'crm_guardian_child_enrolled_children'];
const SUBJECT = `fm-${ids.organization}-%`;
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
          await sql('SET CONSTRAINTS ALL IMMEDIATE'); // crm_leads has deferred checks that would block re-enabling its triggers
          await sql(`ALTER TABLE hon.${table} ENABLE TRIGGER USER`);
          await sql('RELEASE SAVEPOINT cleanup_table');
        } catch { failed += 1; await sql('ROLLBACK TO SAVEPOINT cleanup_table'); }
      }
      if (!failed) break;
    }
    await sql('DELETE FROM hon.principal_role_grants WHERE principal_id IN (SELECT p.id FROM hon.principals p JOIN hon.users u ON u.id=p.user_id WHERE u.external_subject LIKE $1)', [SUBJECT]);
    await sql('DELETE FROM hon.principals WHERE user_id IN (SELECT id FROM hon.users WHERE external_subject LIKE $1)', [SUBJECT]);
    await sql('DELETE FROM hon.users WHERE external_subject LIKE $1', [SUBJECT]);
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
  const user = randomUUID(), principal = randomUUID(), subject = `fm-${ids.organization}-${label}`;
  await sql("INSERT INTO hon.users(id,external_subject,email,display_name) VALUES($1,$2,$3,'Find Money Staff')", [user, subject, `${user}@example.test`]);
  await sql("INSERT INTO hon.principals(id,principal_type,user_id,display_name) VALUES($1,'HUMAN_USER',$2,'Find Money Staff')", [principal, user]);
  const grants = [];
  for (const roleId of roles) {
    const grant = randomUUID();
    await sql("INSERT INTO hon.principal_role_grants(id,organization_id,school_id,principal_id,role_id,granted_by_principal_id,effective_from) VALUES($1,$2,$3,$4,$5,$4,clock_timestamp()-interval '1 day')", [grant, org, school, principal, roleId]);
    grants.push(grant);
  }
  return { subject, principal, grants, org, school };
}

const programs = {}, pipes = {};
async function schoolFixtures(school, org) {
  programs[school] = randomUUID();
  await sql("INSERT INTO hon.programs(id,organization_id,school_id,name,status) VALUES($1,$2,$3,'FM Program','SCHEDULED')", [programs[school], org, school]);
  const pipe = randomUUID(), stage = randomUUID();
  await sql("INSERT INTO hon.crm_pipelines(id,organization_id,school_id,name) VALUES($1,$2,$3,'Leads')", [pipe, org, school]);
  await sql("INSERT INTO hon.crm_pipeline_stages(id,organization_id,school_id,pipeline_id,name,position) VALUES($1,$2,$3,$4,'New',1)", [stage, org, school, pipe]);
  pipes[school] = { pipe, stage };
}
async function person(givenName, { school = ids.schoolA, org = ids.organization, phone = '+15550000001' } = {}) {
  const id = randomUUID();
  await sql("INSERT INTO hon.people(id,organization_id,school_id,given_name,family_name,email,phone_e164) VALUES($1,$2,$3,$4,'Synthetic','x@example.test',$5)", [id, org, school, givenName, phone]);
  return id;
}
async function member(givenName, { state = 'ACTIVE', ends = '4800 hours', school = ids.schoolA, org = ids.organization, attend = 2, phone } = {}) {
  const p = await person(givenName, { school, org, phone }), profile = randomUUID(), account = randomUUID(), membership = randomUUID();
  await sql('INSERT INTO hon.student_profiles(id,organization_id,school_id,person_id) VALUES($1,$2,$3,$4)', [profile, org, school, p]);
  await sql('INSERT INTO hon.billing_accounts(id,organization_id,school_id,responsible_person_id) VALUES($1,$2,$3,$4)', [account, org, school, p]);
  await sql(`INSERT INTO hon.memberships(id,organization_id,school_id,billing_account_id,participant_person_id,plan_code,state,term_started_at,term_ends_at)
    VALUES($1,$2,$3,$4,$5,'MONTHLY',$6,clock_timestamp()-interval '4800 hours',clock_timestamp()+$7::interval)`, [membership, org, school, account, p, state, ends]);
  const who = { person: p, profile, account, membership, school, org, givenName };
  if (attend !== null) await attended(who, attend);
  return who;
}
async function attended(who, daysAgo) {
  const session = randomUUID();
  await sql(`INSERT INTO hon.class_sessions(id,organization_id,school_id,program_id,name,starts_at,ends_at,capacity,booking_policy,status)
    VALUES($1,$2,$3,$4,'FM Class',clock_timestamp()-$5::interval,clock_timestamp()-$5::interval+interval '1 hour',20,'WALK_IN','COMPLETED')`,
  [session, who.org, who.school, programs[who.school], `${daysAgo * 24} hours`]);
  await sql("INSERT INTO hon.attendance_records(organization_id,school_id,class_session_id,student_profile_id,status,progression_enabled,progression_credit_milli) VALUES($1,$2,$3,$4,'PRESENT',false,0)", [who.org, who.school, session, who.profile]);
}
async function invoice(who, { total, due, paid = 0, status = 'ISSUED', accountOnly = false }) {
  const id = randomUUID();
  await sql(`INSERT INTO hon.invoices(id,organization_id,school_id,billing_account_id,membership_id,status,currency,subtotal_minor,total_minor,due_at)
    VALUES($1,$2,$3,$4,$5,$6,'USD',$7,$7,clock_timestamp()+$8::interval)`, [id, who.org, who.school, who.account, accountOnly ? null : who.membership, status, total, due]);
  if (paid) await sql(`INSERT INTO hon.invoice_payment_records(organization_id,school_id,invoice_id,amount_minor,currency,received_on,method,actor_principal_id)
      VALUES($1,$2,$3,$4,'USD',current_date-1,'CASH',$5)`, [who.org, who.school, id, paid, OWN.principal]);
  return id;
}
async function lead(givenName, trials, { status = 'OPEN', school = ids.schoolA, org = ids.organization, personId } = {}) {
  const p = personId ?? await person(givenName, { school, org, phone: '+15550000002' }), id = randomUUID();
  await sql('INSERT INTO hon.crm_leads(id,organization_id,school_id,primary_person_id,pipeline_id,pipeline_stage_id,status) VALUES($1,$2,$3,$4,$5,$6,$7)', [id, org, school, p, pipes[school].pipe, pipes[school].stage, status]);
  for (const [apptStatus, hoursAgo, type = 'TRIAL'] of trials) {
    await sql(`INSERT INTO hon.crm_appointments(organization_id,school_id,crm_lead_id,appointment_type,status,starts_at,ends_at,created_by_principal_id)
      VALUES($1,$2,$3,$4,$5,clock_timestamp()-$6::interval,clock_timestamp()-$6::interval+interval '1 hour',$7)`, [org, school, id, type, apptStatus, `${hoursAgo} hours`, OWN.principal]);
  }
  return { id, person: p, givenName };
}

let OWN, FRONT, LEADS, BILLING, RETENTION, NOPERM, MIXED, OTHER_SCHOOL, OTHER_ORG, REVOKED;
const s = {};
async function seed() {
  await sql("INSERT INTO hon.organizations(id,legal_name,display_name) VALUES($1,'FM Org','FM Org'),($2,'FM Other Org','FM Other Org')", [ids.organization, ids.otherOrganization]);
  await sql("INSERT INTO hon.organization_entitlements(organization_id,tier,effective_from) VALUES($1,'COMPLETE',clock_timestamp()-interval '1 day'),($2,'COMPLETE',clock_timestamp()-interval '1 day')", [ids.organization, ids.otherOrganization]);
  for (const [school, org, slug] of [[ids.schoolA, ids.organization, 'a'], [ids.schoolB, ids.organization, 'b'], [ids.otherSchool, ids.otherOrganization, 'o']]) {
    await sql('INSERT INTO hon.schools(id,organization_id,name,slug,timezone) VALUES($1,$2,$3,$4,$5)', [school, org, `FM ${slug}`, `fm-${slug}-${school.slice(0, 8)}`, LA]);
    await schoolFixtures(school, org);
  }
  OWN = await staff('owner', [await role(ids.organization, allPermissions, 'OWNER')]);
  FRONT = await staff('front', [await role(ids.organization, ['crm.lead.read', 'people.read'])]);
  LEADS = await staff('leads', [await role(ids.organization, ['crm.lead.read'])]);
  BILLING = await staff('billing', [await role(ids.organization, ['billing.invoice.issue', 'billing.membership.read'])]);
  RETENTION = await staff('retention', [await role(ids.organization, ['retention.review.read'])]);
  NOPERM = await staff('noperm', [await role(ids.organization, ['people.read'])]);
  MIXED = await staff('mixed', [await role(ids.organization, ['crm.lead.read']), await role(ids.organization, ['people.read'], 'PARENT_PORTAL')]);
  REVOKED = await staff('revoked', [await role(ids.organization, ['crm.lead.read'])]);
  OTHER_SCHOOL = await staff('other-school', [await role(ids.organization, allPermissions)], { school: ids.schoolB });
  OTHER_ORG = await staff('other-org', [await role(ids.otherOrganization, allPermissions, 'OWNER')], { org: ids.otherOrganization, school: ids.otherSchool });

  for (const table of FIXTURE_TABLES) await sql(`ALTER TABLE hon.${table} DISABLE TRIGGER USER`);
  s.ann = await member('Ann'); await invoice(s.ann, { total: 1000, due: '-72 hours', paid: 400 }); await invoice(s.ann, { total: 700, due: '120 hours' });
  await invoice(s.ann, { total: 300, due: '-72 hours', paid: 300 }); await invoice(s.ann, { total: 900, due: '-72 hours', status: 'DRAFT' });
  s.ben = await member('Ben', { ends: '128 hours' }); await invoice(s.ben, { total: 5000, due: '-240 hours', accountOnly: true });
  s.cara = await member('Cara', { ends: '488 hours' });
  s.dan = await member('Dan', { ends: '-232 hours' });
  s.old = await member('Olaf', { ends: '-1000 hours' }); // ended 41 days ago: outside the window
  s.eve = await member('Eve', { state: 'CANCELLATION_PENDING', ends: '248 hours' });
  s.leo = await member('Leo', { attend: null }); for (const d of [35, 38, 41, 44, 50]) await attended(s.leo, d);
  s.mia = await member('Mia', { attend: 20 });
  s.finn = await lead('Finn', [['COMPLETED', 72]]);
  s.gia = await lead('Gia', [['COMPLETED', 200], ['NO_SHOW', 48]]);
  s.hal = await lead('Hal', [['COMPLETED', 72], ['SCHEDULED', -24]]); // rebooked: not listed
  s.ivy = await lead('Ivy', [['COMPLETED', 72]], { status: 'WON' });
  s.jo = await lead('Jo', [['COMPLETED', 960]]); // 40 days ago
  s.kim = await lead('Kim', [['COMPLETED', 72]], { personId: (await member('Kim')).person }); // already joined
  s.lou = await lead('Lou', [['COMPLETED', 96], ['CANCELLED', 24]]); // a later cancelled trial does not hide the completed one
  s.con = await lead('Con', [['COMPLETED', 72, 'CONSULTATION']]); // not a trial
  // A parent's trial lead is closed out when their child joined: through the family (Pam) or through a 0176
  // guardian-child enrollment from that lead (Rex, who is deliberately not a family member here).
  s.pam = await lead('Pam', [['COMPLETED', 72]]);
  s.pip = await member('Pip');
  const pamFamily = randomUUID();
  await sql("INSERT INTO hon.families(id,organization_id,school_id,display_name) VALUES($1,$2,$3,'FM Pam family')", [pamFamily, ids.organization, ids.schoolA]);
  await sql("INSERT INTO hon.family_members(organization_id,school_id,family_id,person_id,member_role) VALUES($1,$2,$3,$4,'GUARDIAN'),($1,$2,$3,$5,'STUDENT')",
    [ids.organization, ids.schoolA, pamFamily, s.pam.person, s.pip.person]);
  s.rex = await lead('Rex', [['COMPLETED', 72]]);
  s.rae = await member('Rae');
  const rexFamily = randomUUID(), raeMember = randomUUID(), conversion = randomUUID();
  await sql("INSERT INTO hon.families(id,organization_id,school_id,display_name) VALUES($1,$2,$3,'FM Rex family')", [rexFamily, ids.organization, ids.schoolA]);
  await sql("INSERT INTO hon.family_members(id,organization_id,school_id,family_id,person_id,member_role) VALUES($1,$2,$3,$4,$5,'STUDENT')", [raeMember, ids.organization, ids.schoolA, rexFamily, s.rae.person]);
  await sql(`INSERT INTO hon.crm_lead_registration_conversions(id,organization_id,school_id,source_lead_id,original_contact_person_id,registration_path,
      resulting_student_profile_id,family_id,actor_principal_id,idempotency_key,fingerprint,response)
    VALUES($1,$2,$3,$4,$5,'GUARDIAN_CHILD',$6,$7,$8,$9,repeat('a',64),'{}'::jsonb)`,
  [conversion, ids.organization, ids.schoolA, s.rex.id, s.rex.person, s.rae.profile, rexFamily, OWN.principal, randomUUID()]);
  await sql(`INSERT INTO hon.crm_guardian_child_enrolled_children(student_profile_id,organization_id,school_id,conversion_id,source_lead_id,guardian_person_id,
      family_id,child_person_id,child_member_id,origin,given_name,family_name,birth_date,actor_principal_id)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,'CRM_REGISTRATION','Rae','Synthetic',date '2016-01-01',$10)`,
  [s.rae.profile, ids.organization, ids.schoolA, conversion, s.rex.id, s.rex.person, rexFamily, s.rae.person, raeMember, OWN.principal]);
  s.bOwe = await member('Sage', { school: ids.schoolB }); await invoice(s.bOwe, { total: 2000, due: '-48 hours' });
  s.oOwe = await member('Tatum', { school: ids.otherSchool, org: ids.otherOrganization }); await invoice(s.oOwe, { total: 3000, due: '-48 hours' });
  for (const table of FIXTURE_TABLES) await sql(`ALTER TABLE hon.${table} ENABLE TRIGGER USER`);
}

const snapshot = async () => (await sql(`SELECT md5(string_agg(t::text,'|' ORDER BY t::text)) h FROM (
  SELECT m::text t FROM hon.memberships m WHERE organization_id=$1 UNION ALL SELECT i::text FROM hon.invoices i WHERE organization_id=$1
  UNION ALL SELECT l::text FROM hon.crm_leads l WHERE organization_id=$1 UNION ALL SELECT c::text FROM hon.crm_appointments c WHERE organization_id=$1
  UNION ALL SELECT x::text FROM hon.audit_events x WHERE organization_id=$1 UNION ALL SELECT o::text FROM hon.outbox_events o WHERE organization_id=$1) z`, [ids.organization])).rows[0].h;
const names = (items) => items.map((item) => item.name.replace(' Synthetic', '')).join(',');

try {
  await cleanup();
  await seed();
  await startApp();
  const before = await snapshot();

  // 1. The owner sees every section and the ranked call list.
  const full = await success(OWN, '', 'owner read');
  ok(full.schemaVersion === 'FIND_MONEY_V1' && /^\d{4}-\d{2}-\d{2}$/.test(full.localToday) && !Number.isNaN(Date.parse(full.asOf)) && full.phonesShown === true, 'header');
  ok(full.pastDue.available && full.pastDue.count === 2 && JSON.stringify(full.pastDue.totals) === JSON.stringify([{ currency: 'USD', balanceMinor: 5600, count: 2 }]), `past due totals (got ${JSON.stringify(full.pastDue)})`);
  ok(names(full.pastDue.items) === 'Ben,Ann' && full.pastDue.items[0].balanceMinor === 5000 && full.pastDue.items[0].daysLate === 10 && full.pastDue.items[0].invoiceCount === 1
    && full.pastDue.items[1].balanceMinor === 600 && full.pastDue.items[1].daysLate === 3 && full.pastDue.items[1].personId === s.ann.person, 'past due: largest first; paid, draft and not-yet-due invoices ignored');
  ok(full.renewals.available && full.renewals.dueCount === 2 && full.renewals.lapsedCount === 1 && names(full.renewals.items) === 'Dan,Ben,Cara', `renewals: lapsed first, then soonest (got ${JSON.stringify(full.renewals)})`);
  const [dan, ben, cara] = full.renewals.items;
  ok(dan.status === 'LAPSED' && dan.daysLeft < 0 && ben.status === 'DUE' && ben.daysLeft >= 4 && ben.daysLeft <= 6 && cara.daysLeft >= 19 && cara.daysLeft <= 21 && ben.priceMinor === null, 'renewal days and status; cancellation pending and old terms left out');
  ok(full.trials.available && full.trials.count === 3 && names(full.trials.items) === 'Finn,Lou,Gia' && full.trials.items[2].outcome === 'NO_SHOW' && full.trials.items[0].leadId === s.finn.id, `trials: completed then no-show (got ${names(full.trials.items)})`);
  ok(full.atRisk.available && full.atRisk.highCount === 1 && full.atRisk.mediumCount === 2 && names(full.atRisk.items) === 'Leo,Ben,Mia', `at risk HIGH and MEDIUM from Maya (got ${JSON.stringify(full.atRisk)})`);
  ok(full.atRisk.items[0].level === 'HIGH' && full.atRisk.items[0].personId === s.leo.person && full.atRisk.items[1].score === 40, 'at risk rows carry the person');
  ok(!full.trials.items.some((x) => [s.pam.id, s.rex.id].includes(x.leadId)) && !full.callList.some((x) => [s.pam.person, s.rex.person].includes(x.personId)), 'a parent whose child joined (family or guardian-child enrollment) is not a trial to follow up');
  ok(names(full.callList) === 'Ben,Ann,Finn,Lou,Gia,Dan,Leo,Cara,Mia', `call list order (got ${names(full.callList)})`);
  const call = Object.fromEntries(full.callList.map((c) => [c.name.replace(' Synthetic', ''), c]));
  ok(call.Ben.reasons.map((r) => r.kind).join() === 'PAST_DUE,RENEWAL_DUE,AT_RISK' && call.Ben.opener === 'COLLECT_BALANCE', 'one row per person with every reason');
  ok(call.Finn.opener === 'BOOK_ENROLLMENT_TALK' && call.Gia.opener === 'REBOOK_TRIAL' && call.Dan.opener === 'WIN_BACK' && call.Leo.opener === 'CHECK_IN' && call.Cara.opener === 'RENEWAL_TALK', 'openers follow the first reason');
  ok(call.Ann.phone === '+15550000001' && call.Finn.phone === '+15550000002', 'phones shown with people.read');
  ok(!JSON.stringify(full).includes('example.test'), 'no email anywhere');

  // 2. Each section needs its own permission.
  const front = await success(FRONT, '', 'front desk read');
  ok(!front.pastDue.available && !front.renewals.available && !front.atRisk.available && front.trials.available && front.phonesShown, 'crm.lead.read: trials only (people.read adds phones)');
  ok(names(front.callList) === 'Finn,Lou,Gia' && front.callList[0].phone === '+15550000002', 'front desk call list holds trials only');
  ok(Object.keys(front.pastDue).join() === 'available', 'a hidden section carries nothing else');
  const leadsOnly = await success(LEADS, '', 'leads-only read');
  ok(leadsOnly.trials.available && !leadsOnly.phonesShown && leadsOnly.callList.every((c) => c.phone === null), 'phones need people.read (the contacts rule)');
  const billing = await success(BILLING, '', 'billing read');
  ok(billing.pastDue.available && billing.renewals.available && !billing.trials.available && !billing.atRisk.available && !billing.phonesShown, 'billing: past due and renewals');
  ok(names(billing.callList) === 'Ben,Ann,Dan,Cara' && billing.callList.every((c) => c.phone === null) && billing.callList[0].reasons.map((r) => r.kind).join() === 'PAST_DUE,RENEWAL_DUE', 'billing call list without phones or at-risk');
  const retention = await success(RETENTION, '', 'retention read');
  ok(retention.atRisk.available && !retention.pastDue.available && names(retention.atRisk.items) === 'Leo,Mia', 'retention: Maya without tuition (Ben drops to WATCH)');
  await refused(NOPERM, '', 403, 'FIND_MONEY_FORBIDDEN', 'staff with no section permission');
  await refused(MIXED, '', 403, 'FIND_MONEY_FORBIDDEN', 'a family-type role alongside');
  await sql('UPDATE hon.principal_role_grants SET effective_until=clock_timestamp() WHERE id=$1', [REVOKED.grants[0]]);
  await refused(REVOKED, '', 403, 'FIND_MONEY_FORBIDDEN', 'expired grant');

  // 3. School and organization isolation.
  const b = await success(OTHER_SCHOOL, '', 'school B read');
  ok(names(b.pastDue.items) === 'Sage' && b.trials.count === 0 && b.renewals.items.length === 0, 'school B sees only its own');
  await refused(OTHER_SCHOOL, '', 403, 'FIND_MONEY_FORBIDDEN', 'school-B staff at the school-A route', { school: ids.schoolA });
  await refused(OTHER_ORG, '', 403, 'FIND_MONEY_FORBIDDEN', 'other-organization owner at the school-A route', { school: ids.schoolA, organization: ids.organization });
  ok(names((await success(OTHER_ORG, '', 'other org read')).pastDue.items) === 'Tatum', 'other organization sees only its own');

  // 4. Request rules.
  await refused(OWN, 'x=1', 400, 'VALIDATION_FAILED', 'any query key');
  await refused(OWN, '', 409, 'IDEMPOTENCY_KEY_NOT_ACCEPTED', 'read with an idempotency key', { headers: { 'Idempotency-Key': 'x' } });
  await refused(OWN, '', 403, 'HUMAN_UI_REQUIRED', 'AI source header', { headers: { 'X-Hon-Source': 'AI_AGENT' } });
  await refused(OWN, '', 403, 'HUMAN_UI_REQUIRED', 'Action Engine header', { headers: { 'X-Hon-Action-Request-Id': randomUUID() } });
  await refused(OWN, '', 403, 'HUMAN_UI_REQUIRED', 'cross-site browser', { headers: { 'Sec-Fetch-Site': 'cross-site' } });

  // 5. Entitlement: Core keeps the record sections but not Maya; no entitlement reads nothing; suspended school reads nothing.
  await sql("UPDATE hon.organization_entitlements SET tier='CORE' WHERE organization_id=$1", [ids.organization]);
  const core = await success(OWN, '', 'core read');
  ok(core.pastDue.available && core.trials.available && !core.atRisk.available && !core.callList.some((c) => c.reasons.some((r) => r.kind === 'AT_RISK')), 'Core: no at-risk section');
  await refused(RETENTION, '', 403, 'FIND_MONEY_FORBIDDEN', 'Core with only retention.review.read');
  await sql("UPDATE hon.organization_entitlements SET effective_until=clock_timestamp() WHERE organization_id=$1", [ids.organization]);
  await refused(OWN, '', 403, 'FIND_MONEY_FORBIDDEN', 'no entitlement');
  await sql("UPDATE hon.organization_entitlements SET effective_until=NULL, tier='COMPLETE' WHERE organization_id=$1", [ids.organization]);
  await sql("UPDATE hon.schools SET status='SUSPENDED' WHERE id=$1", [ids.schoolA]);
  await refused(OWN, '', 403, undefined, 'suspended school');
  await sql("UPDATE hon.schools SET status='ACTIVE' WHERE id=$1", [ids.schoolA]);
  ok((await success(OWN, '', 'restored')).callList.length === full.callList.length, 'restored');

  // 6. The daily briefing email gains four counts-only figures.
  const figures = (await sql("SELECT hon.school_briefing_daily_figures($1,$2,clock_timestamp()-interval '1 day',clock_timestamp(),current_date-1,'{}'::jsonb) f", [ids.organization, ids.schoolA])).rows[0].f;
  ok(figures.length === 12 && (await sql('SELECT hon.school_briefing_figures_ok($1::jsonb) ok', [JSON.stringify(figures)])).rows[0].ok, 'twelve figures, within the email shape');
  ok(JSON.stringify(figures.slice(8)) === JSON.stringify([{ label: 'Past due', value: '$56.00 (2 accounts)' }, { label: 'Renewals in 30 days', value: '2' },
    { label: 'Trials to follow up', value: '3' }, { label: 'People to call', value: '7' }]), `find money figures (got ${JSON.stringify(figures.slice(8))})`);
  ok(figures.slice(0, 8).map((f) => f.label).join() === 'New leads,New sign-ups,Cancellations,Revenue,Appointments booked,Check-ins,New reviews,Open tasks', 'the 0756 figures unchanged and first');
  const empty = (await sql("SELECT hon.school_briefing_daily_figures($1,$2,clock_timestamp()-interval '1 day',clock_timestamp(),current_date-1,'{}'::jsonb) f", [ids.otherOrganization, ids.otherSchool])).rows[0].f;
  ok(empty[8].value === '$30.00 (1 account)' && empty[11].value === '1', 'one account reads singular');

  // 7. Direct database calls.
  await assert.rejects(runtime.query("SELECT hon.read_school_find_money('x','{}'::jsonb)"), /FIND_MONEY_FORBIDDEN|tenant|permission/); checks += 1;
  for (const fn of ["hon.find_money_staff('x',NULL)", "hon.find_money_sees_risk('x')", `hon.find_money_sections('${ids.organization}','${ids.schoolA}',now(),true,true,true)`,
    `hon.find_money_people_count('${ids.organization}','${ids.schoolA}',now())`, `hon.find_money_person_name('${s.ann.person}')`,
    `hon.school_briefing_daily_figures('${ids.organization}','${ids.schoolA}',now(),now(),current_date,'{}')`]) {
    await assert.rejects(runtime.query(`SELECT ${fn}`), /permission denied/, fn); checks += 1;
  }

  // 8. Nothing was written.
  ok(await snapshot() === before, 'no membership, invoice, lead, appointment, audit or outbox change');

  // 9. Runtime ACL and the deployment verifier's 0810 section.
  const entry = (await sql(`SELECT has_function_privilege($1,'hon.read_school_find_money(text,jsonb)','EXECUTE') runtime, p.prosecdef,
    EXISTS(SELECT 1 FROM aclexplode(p.proacl) a WHERE a.grantee=0) public FROM pg_proc p WHERE p.oid='hon.read_school_find_money(text,jsonb)'::regprocedure`, [CRM_CLOSE_RUNTIME_ROLE])).rows[0];
  ok(entry.runtime && entry.prosecdef && !entry.public, 'runtime may execute the definer read; PUBLIC may not');
  for (const fn of ['find_money_staff(text,text)', 'find_money_sees_risk(text)', 'find_money_person_name(uuid)', 'find_money_sections(uuid,uuid,timestamptz,boolean,boolean,boolean)', 'find_money_people_count(uuid,uuid,timestamptz)']) {
    const row = (await sql(`SELECT has_function_privilege($1,$2,'EXECUTE') runtime, EXISTS(SELECT 1 FROM aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a WHERE a.grantee=0) public
      FROM pg_proc p WHERE p.oid=$2::regprocedure`, [CRM_CLOSE_RUNTIME_ROLE, `hon.${fn}`])).rows[0];
    ok(!row.runtime && !row.public, `helper ${fn} is private`);
  }
  for (const fn of ['read_school_find_money(text,jsonb)', 'find_money_sections(uuid,uuid,timestamptz,boolean,boolean,boolean)', 'find_money_people_count(uuid,uuid,timestamptz)']) {
    ok(!/\b(INSERT|UPDATE|DELETE)\b/i.test((await sql('SELECT prosrc FROM pg_proc WHERE oid=$1::regprocedure', [`hon.${fn}`])).rows[0].prosrc), `${fn} contains no DML`);
  }
  { const verify = await readFile(resolve(repo, 'infra/postgres/011_verify_supabase_hon_runtime.sql'), 'utf8');
    const start = '-- Find money exact verification (0810)', end = '-- End Find money exact verification.';
    const section = verify.split(start)[1]?.split(end)[0];
    ok(section, start);
    await sql(section.replace(/^[^\n]*\n/, '').replaceAll('hon_runtime', CRM_CLOSE_RUNTIME_ROLE)); checks += 1; }

  console.log(`PASS: Find money and Power hour (0810): ${checks} checks.`);
} finally {
  if (app) await app.close();
  await cleanup().catch((error) => console.error('cleanup failed', error));
  await runtime.end();
  await admin.end();
}
