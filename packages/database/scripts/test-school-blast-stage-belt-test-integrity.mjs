/**
 * School blast audience by pipeline stage and belt test proof (0790) over signed HTTP (HON session cookie ->
 * HonIdentityGuard + human UI guards + global ValidationPipe + HonExceptionFilter -> SchoolBlastController -> protected
 * definer functions on the restricted runtime role with forced RLS), on the guarded disposable CRM-close fixture only.
 * Synthetic contacts only. Messages are only QUEUED for the 0243 worker; no provider is called and nothing is paid.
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
const { SchoolBlastController } = await load('school-blasts/school-blast.controller.js');
const { SchoolBlastService } = await load('school-blasts/school-blast.service.js');

const admin = new pg.Client(targets.owner);
await admin.connect();
await verifyCrmCloseProofConnection(admin, CRM_CLOSE_OWNER_ROLE);
const runtime = new pg.Client(targets.runtime);
await runtime.connect();
await verifyCrmCloseProofConnection(runtime, CRM_CLOSE_RUNTIME_ROLE);

const session = { mode: 'OIDC', audience: 'hon-school-blast-stage-belt-test', secret: randomBytes(32).toString('hex') };
process.env.HON_AUTH_MODE = session.mode; process.env.HON_SESSION_AUDIENCE = session.audience; process.env.HON_SESSION_JWT_SECRET = session.secret;

const ids = Object.fromEntries(['organization', 'otherOrganization', 'schoolA', 'schoolB', 'otherSchool'].map((key) => [key, randomUUID()]));
const sql = (text, values = []) => admin.query(text, values);
let checks = 0;
const ok = (condition, message) => { checks += 1; assert.ok(condition, message); };

let app, origin;
const database = new RuntimeDatabaseService();
async function startApp() {
  const module = await Test.createTestingModule({
    controllers: [SchoolBlastController],
    providers: [HonIdentityGuard, HonIdentityService, SchoolBlastService, { provide: RuntimeDatabaseService, useValue: database }],
  }).compile();
  app = module.createNestApplication({ logger: false });
  app.setGlobalPrefix('v1');
  app.useGlobalPipes(new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true }));
  app.useGlobalFilters(new HonExceptionFilter(app.get(HttpAdapterHost).httpAdapter));
  await app.listen(0, '127.0.0.1');
  origin = `http://127.0.0.1:${app.getHttpServer().address().port}`;
  process.env.HON_PUBLIC_ORIGIN = origin;
}
function call(actor, method, { body, key = randomUUID(), command, headers = {}, school = actor.school, organization = actor.org, query = '', path = '' } = {}) {
  const target = new URL(`${origin}/v1/organizations/${organization}/schools/${school}/marketing/blasts${path}${query}`);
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
const read = (actor, id, options = {}) => call(actor, 'GET', { path: `/${id}`, ...options });
const audience = (actor, id, options = {}) => call(actor, 'GET', { path: `/${id}/audience`, ...options });
const save = (actor, body, options = {}) => call(actor, 'POST', { command: 'marketing_blast.save', body, ...options });
const send = (actor, body, options = {}) => call(actor, 'POST', { path: '/send', command: 'marketing_blast.send', body, ...options });
async function success(run, label) {
  const { status, body, headers } = await run();
  assert.equal(status, 200, `${label}: expected 200, got ${status} ${JSON.stringify(body).slice(0, 400)}`);
  ok(headers['cache-control'] === 'private, no-store', `${label}: never cached`);
  return body;
}
async function refused(run, expectedStatus, expectedCode, label) {
  const { status, body } = await run();
  assert.equal(status, expectedStatus, `${label}: expected ${expectedStatus}, got ${status} ${JSON.stringify(body).slice(0, 400)}`);
  if (expectedCode) assert.equal(body.code, expectedCode, `${label}: expected ${expectedCode}, got ${JSON.stringify(body).slice(0, 400)}`);
  ok(!('data' in body), `${label}: a refusal returns no data`);
}

// Disposable-fixture cleanup only (as in the 0478 proof).
async function cleanup(orgs = [ids.organization, ids.otherOrganization], subjects = `%bl9-${ids.organization}-%`) {
  const tables = (await sql(`SELECT c.relname FROM pg_class c JOIN pg_attribute a ON a.attrelid=c.oid AND a.attname='organization_id' AND NOT a.attisdropped
    WHERE c.relnamespace='hon'::regnamespace AND c.relkind='r' ORDER BY 1`)).rows.map((row) => row.relname);
  await sql('BEGIN');
  await sql('SET CONSTRAINTS ALL IMMEDIATE'); // crm_leads carries deferred checks; fire them now so its triggers can be switched off
  try {
    for (let pass = 0; pass < 10; pass += 1) {
      let failed = 0;
      for (const table of tables) {
        await sql('SAVEPOINT cleanup_table');
        try {
          await sql(`ALTER TABLE hon.${table} DISABLE TRIGGER USER`);
          await sql(`DELETE FROM hon.${table} WHERE organization_id = ANY($1::uuid[])`, [orgs]);
          await sql(`ALTER TABLE hon.${table} ENABLE TRIGGER USER`);
          await sql('RELEASE SAVEPOINT cleanup_table');
        } catch { failed += 1; await sql('ROLLBACK TO SAVEPOINT cleanup_table'); }
      }
      if (!failed) break;
    }
    const left = (await sql('SELECT count(*)::int n FROM hon.school_blasts WHERE organization_id = ANY($1::uuid[])', [orgs])).rows[0].n;
    if (left) throw new Error('fixture cleanup left a blast behind');
    await sql('DELETE FROM hon.principal_role_grants WHERE principal_id IN (SELECT p.id FROM hon.principals p JOIN hon.users u ON u.id=p.user_id WHERE u.external_subject LIKE $1)', [subjects]);
    await sql('DELETE FROM hon.principals WHERE user_id IN (SELECT id FROM hon.users WHERE external_subject LIKE $1)', [subjects]);
    await sql('DELETE FROM hon.users WHERE external_subject LIKE $1', [subjects]);
    await sql('DELETE FROM hon.schools WHERE organization_id = ANY($1::uuid[])', [orgs]);
    await sql('DELETE FROM hon.organizations WHERE id = ANY($1::uuid[])', [orgs]);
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
  const user = randomUUID(), principal = randomUUID(), subject = `bl9-${ids.organization}-${label}`;
  await sql("INSERT INTO hon.users(id,external_subject,email,display_name) VALUES($1,$2,$3,'Blast Staff')", [user, subject, `${user}@example.test`]);
  await sql("INSERT INTO hon.principals(id,principal_type,user_id,display_name) VALUES($1,'HUMAN_USER',$2,$3)", [principal, user, `Coach ${label}`]);
  const grants = [];
  for (const roleId of roles) {
    const grant = randomUUID();
    await sql("INSERT INTO hon.principal_role_grants(id,organization_id,school_id,principal_id,role_id,granted_by_principal_id,effective_from) VALUES($1,$2,$3,$4,$5,$4,clock_timestamp()-interval '1 day')", [grant, org, school, principal, roleId]);
    grants.push(grant);
  }
  return { subject, principal, grants, org, school, label };
}
async function person(given, family, { email = null, phone = null, consent = [], school = ids.schoolA, org = ids.organization, first = null } = {}) {
  const id = first ? first + randomUUID().slice(1) : randomUUID();
  await sql('INSERT INTO hon.people(id,organization_id,school_id,given_name,family_name,email,phone_e164) VALUES($1,$2,$3,$4,$5,$6,$7)', [id, org, school, given, family, email, phone]);
  for (const channel of consent) {
    await sql("INSERT INTO hon.communication_consents(organization_id,school_id,person_id,channel,status,source,captured_at,updated_by_principal_id) VALUES($1,$2,$3,$4,'OPTED_IN','STAFF',clock_timestamp(),$5)", [org, school, id, channel, OWN.principal]);
  }
  return id;
}
async function raw(table, text, values) {
  await sql(`ALTER TABLE hon.${table} DISABLE TRIGGER USER`);
  try { return await sql(text, values); } finally { await sql(`ALTER TABLE hon.${table} ENABLE TRIGGER USER`); }
}
const draft = (audienceValue, patch = {}) => ({ blastId: null, expectedVersion: 0, name: 'Belt test reminder', channel: 'EMAIL', subject: 'Hi {{first_name}}',
  body: 'Hello {{first_name}}, see you at {{school_name}}.', audience: audienceValue, ...patch });
const resolveIds = async (aud, school = ids.schoolA, org = ids.organization) =>
  (await sql('SELECT person_id::text p FROM hon.school_blast_resolve($1,$2,$3,$4::jsonb) ORDER BY 1', [org, school, 'EMAIL', JSON.stringify(aud)])).rows.map((r) => r.p);
const auditOk = async (aud) => (await sql('SELECT hon.school_blast_audience_ok($1::jsonb) ok', [JSON.stringify(aud)])).rows[0].ok;


let OWN, SENDER, READER, P = {}, S = {};
async function seed() {
  await sql("INSERT INTO hon.organizations(id,legal_name,display_name) VALUES($1,'BL9 Org','BL9 Org'),($2,'BL9 Other Org','BL9 Other Org')", [ids.organization, ids.otherOrganization]);
  await sql("INSERT INTO hon.organization_entitlements(organization_id,tier,status,effective_from) VALUES($1,'CORE','ACTIVE',clock_timestamp()-interval '1 day'),($2,'CORE','ACTIVE',clock_timestamp()-interval '1 day')", [ids.organization, ids.otherOrganization]);
  for (const [school, org, slug, name] of [[ids.schoolA, ids.organization, 'a', 'Tiger Dojo'], [ids.schoolB, ids.organization, 'b', 'Crane Dojo'], [ids.otherSchool, ids.otherOrganization, 'o', 'Other Dojo']]) {
    await sql("INSERT INTO hon.schools(id,organization_id,name,slug,timezone) VALUES($1,$2,$3,$4,'America/Los_Angeles')", [school, org, name, `bl9-${slug}-${school.slice(0, 8)}`]);
  }
  OWN = await staff('owner', [await role(ids.organization, allPermissions, 'OWNER')]);
  SENDER = await staff('sender', [await role(ids.organization, ['marketing.blast.send', 'marketing.blast.read'])]);
  READER = await staff('reader', [await role(ids.organization, ['marketing.blast.read'])]);
  const both = (n) => ({ email: `${n}@example.test`, phone: `+1415555${String(2000 + Object.keys(P).length).slice(-4)}`, consent: ['EMAIL', 'SMS'] });
  // Leads in stages: Nora no-show (open), Owen new (open), Wes won (stays in its won stage), Bea in school B's no-show stage.
  for (const name of ['nora', 'owen', 'wes', 'sam', 'tia', 'uma', 'vic', 'ana']) P[name] = await person(name[0].toUpperCase() + name.slice(1), 'Test', both(name));
  P.bea = await person('Bea', 'B', { ...both('bea'), school: ids.schoolB });
  async function pipeline(school, names) {
    const id = randomUUID();
    await raw('crm_pipelines', 'INSERT INTO hon.crm_pipelines(id,organization_id,school_id,name) VALUES($1,$2,$3,$4)', [id, ids.organization, school, 'Leads']);
    const stages = {};
    for (const [i, n] of names.entries()) {
      stages[n] = randomUUID();
      await raw('crm_pipeline_stages', 'INSERT INTO hon.crm_pipeline_stages(id,organization_id,school_id,pipeline_id,name,position,terminal_status) VALUES($1,$2,$3,$4,$5,$6,$7)',
        [stages[n], ids.organization, school, id, n, i, n === 'Won' ? 'WON' : null]);
    }
    return { id, stages };
  }
  S.a = await pipeline(ids.schoolA, ['New', 'No-show', 'Won']);
  S.b = await pipeline(ids.schoolB, ['No-show']);
  const lead = (school, pipe, stage, personId, status = 'OPEN') => raw('crm_leads',
    'INSERT INTO hon.crm_leads(organization_id,school_id,primary_person_id,pipeline_id,pipeline_stage_id,status) VALUES($1,$2,$3,$4,$5,$6)',
    [ids.organization, school, personId, pipe.id, pipe.stages[stage], status]);
  await lead(ids.schoolA, S.a, 'No-show', P.nora); await lead(ids.schoolA, S.a, 'New', P.owen); await lead(ids.schoolA, S.a, 'Won', P.wes, 'WON');
  await lead(ids.schoolB, S.b, 'No-show', P.bea);
  // A belt system with a test. Sam testing and paid, Tia testing and unpaid, Uma withdrawn, Vic eligible only,
  // Ana's enrollment ended (not eligible) but she is still on the test and testing.
  const curriculum = randomUUID(), white = randomUUID(), yellow = randomUUID();
  await raw('curricula', "INSERT INTO hon.curricula(id,organization_id,school_id,name,model_code) VALUES($1,$2,$3,'Karate','LINEAR')", [curriculum, ids.organization, ids.schoolA]);
  for (const [rid, name, order] of [[white, 'White', 1], [yellow, 'Yellow', 2]]) {
    await raw('curriculum_ranks', 'INSERT INTO hon.curriculum_ranks(id,organization_id,school_id,curriculum_id,name,progression_order) VALUES($1,$2,$3,$4,$5,$6)', [rid, ids.organization, ids.schoolA, curriculum, name, order]);
  }
  S.test = randomUUID(); S.otherTest = randomUUID();
  for (const [tid, school] of [[S.test, ids.schoolA], [S.otherTest, ids.schoolA]]) {
    await raw('testing_events', "INSERT INTO hon.testing_events(id,organization_id,school_id,curriculum_id,name,starts_at) VALUES($1,$2,$3,$4,'Spring test',clock_timestamp()+interval '20 days')", [tid, ids.organization, school, curriculum]);
  }
  const enrolled = {};
  for (const [name, active] of [['sam', true], ['tia', true], ['uma', true], ['vic', true], ['ana', false]]) {
    const profile = randomUUID(), enrollment = randomUUID();
    await raw('student_profiles', 'INSERT INTO hon.student_profiles(id,organization_id,school_id,person_id) VALUES($1,$2,$3,$4)', [profile, ids.organization, ids.schoolA, P[name]]);
    await raw('student_curriculum_enrollments', `INSERT INTO hon.student_curriculum_enrollments(id,organization_id,school_id,student_profile_id,curriculum_id,current_rank_id,status)
      VALUES($1,$2,$3,$4,$5,$6,$7)`, [enrollment, ids.organization, ids.schoolA, profile, curriculum, white, active ? 'ACTIVE' : 'ARCHIVED']);
    enrolled[name] = enrollment;
  }
  const candidate = async (name, result, paid, test = S.test) => {
    const id = randomUUID();
    await raw('testing_candidates', 'INSERT INTO hon.testing_candidates(id,organization_id,school_id,testing_event_id,student_curriculum_enrollment_id,target_rank_id,result) VALUES($1,$2,$3,$4,$5,$6,$7)',
      [id, ids.organization, ids.schoolA, test, enrolled[name], yellow, result]);
    await raw('belt_test_entries', 'INSERT INTO hon.belt_test_entries(testing_candidate_id,organization_id,school_id,paid_at,paid_by_principal_id) VALUES($1,$2,$3,$4,$5)',
      [id, ids.organization, ids.schoolA, paid ? new Date() : null, paid ? OWN.principal : null]);
  };
  await candidate('sam', 'PENDING', true); await candidate('tia', 'PENDING', false); await candidate('uma', 'WITHDRAWN', false); await candidate('ana', 'PENDING', false);
  await candidate('vic', 'PENDING', false, S.otherTest);
}

try {
  await cleanup();
  await seed();
  await startApp();
  const sorted = (...list) => [...list].sort();
  const same = async (aud, expected, label, channel = 'EMAIL', school = ids.schoolA) => {
    const got = (await sql('SELECT person_id::text p FROM hon.school_blast_resolve($1,$2,$3,$4::jsonb) ORDER BY 1', [ids.organization, school, channel, JSON.stringify(aud)])).rows.map((r) => r.p);
    ok(JSON.stringify(got) === JSON.stringify(sorted(...expected)), `${label}: ${JSON.stringify(got)}`);
  };
  const all = (filters, more = {}) => ({ groups: ['ALL_CONTACTS'], tags: [], ...(filters ? { filters } : {}), ...more });
  const fake = randomUUID();

  // S0: the shape. Older audiences stay valid; the new keys are closed and the test group comes only with a test.
  for (const [aud, label] of [[all(), '0621 audience'], [all({ ageMax: 99 }), '0695 filters'], [all(null, { excludeTags: ['x'] }), '0762 left-out tag'],
    [all({ stageId: fake }), 'stage'], [all({ beltTestId: fake, beltTestGroup: 'TESTING' }), 'test testing'],
    [all({ beltTestId: fake, beltTestGroup: 'ELIGIBLE' }), 'test eligible'], [all({ beltTestId: fake, beltTestGroup: 'UNPAID', stageId: fake, rankId: fake }), 'all together']]) {
    ok(await auditOk(aud), `accepted: ${label}`);
  }
  for (const [aud, label] of [[all({ stageId: 'x' }), 'stage not an id'], [all({ stageId: fake.toUpperCase() }), 'stage upper case'], [all({ stageId: 1 }), 'stage a number'],
    [all({ beltTestId: fake }), 'test without group'], [all({ beltTestGroup: 'TESTING' }), 'group without test'],
    [all({ beltTestId: fake, beltTestGroup: 'ALL' }), 'unknown group'], [all({ beltTestId: fake, beltTestGroup: 1 }), 'group a number'],
    [all({ stage: fake }), 'misspelt key']]) {
    ok(!(await auditOk(aud)), `refused: ${label}`);
  }

  // S1: pipeline stage.
  await same(all({ stageId: S.a.stages['No-show'] }), [P.nora], 'leads in No-show');
  await same(all({ stageId: S.a.stages.New }), [P.owen], 'leads in New');
  await same(all({ stageId: S.a.stages.Won }), [P.wes], 'a won lead still sits in its stage');
  await same(all({ stageId: S.b.stages['No-show'] }), [], 'another school\'s stage matches nobody here');
  await same(all({ stageId: S.b.stages['No-show'] }), [P.bea], 'and its own school reaches its lead', 'EMAIL', ids.schoolB);
  await same(all({ stageId: S.a.stages['No-show'] }, { excludeTags: ['nobody'] }), [P.nora], 'with a left-out tag list');
  await same({ groups: ['PROSPECTS'], tags: [], filters: { stageId: S.a.stages['No-show'] } }, [P.nora], 'narrows a group', 'SMS');
  await same({ groups: ['ACTIVE_STUDENTS'], tags: [], filters: { stageId: S.a.stages['No-show'] } }, [], 'ANDed with the group');

  // S2: belt test groups (0757 roster rules).
  await same(all({ beltTestId: S.test, beltTestGroup: 'TESTING' }), [P.sam, P.tia, P.ana], 'testing: on the test and not withdrawn');
  await same(all({ beltTestId: S.test, beltTestGroup: 'UNPAID' }), [P.tia, P.ana], 'unpaid: testing without a paid mark');
  await same(all({ beltTestId: S.test, beltTestGroup: 'ELIGIBLE' }), [P.sam, P.tia, P.uma, P.vic], 'eligible: every active student in the belt system');
  await same(all({ beltTestId: S.otherTest, beltTestGroup: 'TESTING' }), [P.vic], 'each test has its own roster');
  await same(all({ beltTestId: fake, beltTestGroup: 'ELIGIBLE' }), [], 'an unknown test matches nobody');
  await same(all({ beltTestId: S.test, beltTestGroup: 'ELIGIBLE' }), [], 'school B never sees school A\'s test', 'EMAIL', ids.schoolB);
  await same(all({ beltTestId: S.test, beltTestGroup: 'TESTING', stageId: S.a.stages['No-show'] }), [], 'stage and test are ANDed');

  // Over HTTP: save, read back, preview and send agree with the database.
  const saved = (await success(() => save(SENDER, draft(all({ beltTestId: S.test, beltTestGroup: 'UNPAID' }))), 'save with a belt test')).data;
  ok(JSON.stringify(saved.audience.filters) === JSON.stringify({ beltTestId: S.test, beltTestGroup: 'UNPAID' }), `saved ${JSON.stringify(saved.audience)}`);
  ok(JSON.stringify((await success(() => read(READER, saved.blastId), 'read back')).data.audience.filters) === JSON.stringify(saved.audience.filters), 'read back keeps the filters');
  const preview = (await success(() => audience(READER, saved.blastId), 'audience preview')).data;
  ok(preview.matched === 2 && preview.outcomes.QUEUED === 2, `preview counts ${JSON.stringify(preview)}`);
  const stageBlast = (await success(() => save(SENDER, draft(all({ stageId: S.a.stages['No-show'] }), { channel: 'SMS', subject: null })), 'save with a stage')).data;
  ok(stageBlast.audience.filters.stageId === S.a.stages['No-show'], 'stage saved');
  for (const [bad, label] of [[all({ beltTestId: S.test }), 'test without group'], [all({ beltTestGroup: 'UNPAID' }), 'group without test'],
    [all({ stageId: 'no' }), 'bad stage'], [all({ beltTestId: S.test, beltTestGroup: 'SOME' }), 'bad group']]) {
    await refused(() => save(SENDER, draft(bad)), 400, undefined, `HTTP refused: ${label}`);
  }
  const sent = (await success(() => send(SENDER, { blastId: saved.blastId, expectedVersion: saved.version, sendAt: null }), 'send')).data;
  ok(sent.status === 'QUEUED' && sent.recipientCount === 2, `sent ${JSON.stringify(sent)}`);
  const queued = (await sql("SELECT r.person_id::text p FROM hon.school_blast_recipients r WHERE r.blast_id=$1 AND r.outcome='QUEUED' ORDER BY 1", [saved.blastId])).rows.map((r) => r.p);
  ok(JSON.stringify(queued) === JSON.stringify(sorted(P.tia, P.ana)), `queued ${JSON.stringify(queued)}`);
  const paidMessages = (await sql('SELECT count(*)::int n FROM hon.communication_messages WHERE organization_id=$1 AND recipient_person_id = ANY($2::uuid[])', [ids.organization, [P.sam, P.uma, P.vic]])).rows[0].n;
  ok(paidMessages === 0, 'nobody outside the group got a message');

  // S4: both helpers stay private; the 0621 exact verification still passes.
  for (const f of ['hon.school_blast_audience_ok(jsonb)', 'hon.school_blast_resolve(uuid,uuid,text,jsonb)']) {
    ok(!(await sql('SELECT has_function_privilege($1,$2::regprocedure,\'EXECUTE\') x', [CRM_CLOSE_RUNTIME_ROLE, f])).rows[0].x, `${f} is not runtime-callable`);
  }
  { const verify = await readFile(resolve(repo, 'infra/postgres/011_verify_supabase_hon_runtime.sql'), 'utf8');
    const section = verify.split('-- School blasts exact verification (0621)')[1]?.split('-- End school blasts exact verification.')[0];
    ok(section, '0621 verification section');
    await sql(section.replaceAll('hon_runtime', CRM_CLOSE_RUNTIME_ROLE)); checks += 1; }

  console.log(`PASS: school blast audience by pipeline stage and belt test (0790): ${checks} checks.`);
} finally {
  if (app) await app.close();
  await cleanup().catch((error) => console.error('cleanup failed', error));
  await runtime.end();
  await admin.end();
}
