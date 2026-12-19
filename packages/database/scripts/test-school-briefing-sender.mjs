// Weekly briefing sender (0756), TEST MODE, disposable database only (the 0243 communication delivery fixture).
// It proves: only the worker queues, claims and records, and the runtime only reads the four-week counts; nothing is
// queued outside Monday from the send hour to six hours later (school time), while the owner switch is off, or for anyone
// who did not turn on "Email me"; each subscriber gets one row per week, built with their own Command Center authority
// (counts only, never a name or an address), or a SKIPPED row (NO_ACCESS, NO_EMAIL); the claim re-checks the switch and the
// subscription (SKIPPED OFF) and the row's age (SKIPPED LATE), reads the address fresh and leases the row; only the live
// lease settles it (SENT, retry then FAILED after three attempts, UNKNOWN), a late answer is not recorded and an expired
// lease is UNKNOWN; settled rows never change and nothing is deleted; the canonical 011 block passes and refuses an extra grant.
import pg from 'pg';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';

const { Client } = pg;
for (const key of ['DATABASE_URL', 'HON_RUNTIME_DATABASE_URL', 'HON_COMMUNICATION_WORKER_DATABASE_URL']) {
  if (!process.env[key]) throw new Error(`${key} is required for weekly briefing sender tests.`);
}
if (Object.keys(process.env).some((key) => /^(?:OPENAI|ANTHROPIC|OPENROUTER|STRIPE|SQUARE|TWILIO|SENDGRID|SUPABASE|AWS)(?:_|$)/i.test(key))) {
  throw new Error('Provider credentials are forbidden.');
}
const local = (url) => {
  const parsed = new URL(url);
  if (!['localhost', '127.0.0.1'].includes(parsed.hostname) || parsed.port !== '5432') throw new Error('Disposable localhost:5432 target required.');
  return { connectionString: url, ssl: false };
};
const admin = new Client(local(process.env.DATABASE_URL));
const runtime = new Client(local(process.env.HON_RUNTIME_DATABASE_URL));
const worker = new Client(local(process.env.HON_COMMUNICATION_WORKER_DATABASE_URL));

let passed = 0;
const eq = (actual, expected, message) => { assert.deepEqual(actual, expected, message); passed += 1; };
const ok = (condition, message) => { assert.ok(condition, message); passed += 1; };
async function refuse(code, work, message) {
  await admin.query('SAVEPOINT r');
  try { await work(); } catch (error) {
    await admin.query('ROLLBACK TO SAVEPOINT r');
    assert.equal(error?.code, code, `${message}: ${error?.message}`); passed += 1; return;
  }
  assert.fail(`${message}: expected ${code}`);
}
const one = async (client, sql, params) => (await client.query(sql, params)).rows[0];
const KEYS = ['A', 'B'];
const orgs = Object.fromEntries(KEYS.map((k) => [k, randomUUID()]));
const sch = Object.fromEntries(KEYS.map((k) => [k, randomUUID()]));
const ownerRole = Object.fromEntries(KEYS.map((k) => [k, randomUUID()]));
const staffRole = randomUUID();
const humans = Object.fromEntries(['ownerA', 'coachA', 'badMailA', 'quietA', 'ownerB']
  .map((k) => [k, { id: randomUUID(), user: randomUUID(), subject: `briefing-${k}-${randomUUID()}`,
    email: k === 'badMailA' ? 'not an address' : `${k}-${randomUUID().slice(0, 8)}@example.test` }]));
const P = (k) => humans[k].id;
const SECRET_NAME = 'Zelda Secretname';
// Monday 2027-01-04 in Los Angeles: 09:00 is inside the 08:00 window, 14:30 is after it, 07:30 is before it.
const MONDAY_IN = '2027-01-04T09:00:00-08:00', MONDAY_LATE = '2027-01-04T14:30:00-08:00', MONDAY_EARLY = '2027-01-04T07:30:00-08:00';
const TUESDAY = '2027-01-05T09:00:00-08:00';

await Promise.all([admin.connect(), runtime.connect(), worker.connect()]);
try {
  // ---------- 0. posture ----------
  const has = async (client, sig) => (await one(client, "SELECT has_function_privilege(current_user,$1,'EXECUTE') a", ['hon.' + sig])).a;
  const workerFns = ['queue_due_school_briefings(integer)', 'claim_school_briefing_issues(integer,integer)', 'record_school_briefing_result(uuid,uuid,text,text)'];
  for (const sig of workerFns) { eq(await has(worker, sig), true, `worker runs ${sig}`); eq(await has(runtime, sig), false, `runtime cannot run ${sig}`); }
  eq(await has(runtime, 'read_school_briefing_history(text)'), true, 'runtime reads the history');
  eq(await has(worker, 'read_school_briefing_history(text)'), false, 'worker cannot read the history');
  eq(await has(runtime, 'set_my_daily_school_briefing(text,jsonb,text,uuid,uuid)'), true, 'runtime sets one\'s own daily email');
  eq(await has(worker, 'set_my_daily_school_briefing(text,jsonb,text,uuid,uuid)'), false, 'worker cannot set the daily email');
  for (const sig of ['guard_school_briefing_issue()', 'school_briefing_address(uuid)', 'school_briefing_queue_at(integer,timestamptz)',
    'school_briefing_figures_ok(jsonb)', 'school_briefing_money(jsonb)', 'school_briefing_daily_figures(uuid,uuid,timestamptz,timestamptz,date,jsonb)',
    'school_briefing_weekly_figures(jsonb)', 'school_briefing_daily_email(jsonb,text,date)']) {
    eq(await has(runtime, sig), false, `runtime cannot run internal ${sig}`);
    eq(await has(worker, sig), false, `worker cannot run internal ${sig}`);
  }
  for (const sig of [...workerFns, 'read_school_briefing_history(text)', 'school_briefing_queue_at(integer,timestamptz)'])
    eq((await one(admin, "SELECT has_function_privilege('public',$1,'EXECUTE') a", ['hon.' + sig])).a, false, `PUBLIC cannot run ${sig}`);
  for (const priv of ['SELECT', 'INSERT', 'UPDATE', 'DELETE']) {
    eq((await one(runtime, 'SELECT has_table_privilege(current_user,$1,$2) a', ['hon.school_briefing_issues', priv])).a, false, `runtime issues ${priv}`);
    eq((await one(worker, 'SELECT has_table_privilege(current_user,$1,$2) a', ['hon.school_briefing_issues', priv])).a, false, `worker issues ${priv}`);
  }
  eq(await one(admin, "SELECT relrowsecurity r, relforcerowsecurity f FROM pg_class WHERE oid='hon.school_briefing_issues'::regclass"), { r: true, f: true }, 'issues forced RLS');
  const canonical = await readFile(new URL('../../../infra/postgres/011_verify_supabase_hon_runtime.sql', import.meta.url), 'utf8');
  const block = canonical.split('-- Weekly briefing sender exact verification (0756)')[1]?.split('-- End weekly briefing sender exact verification.')[0]
    ?.replace(/^[^\n]*\n/, '');
  if (!block) throw new Error('Missing canonical 0756 verification.');
  const runtimeRole = (await one(runtime, 'SELECT current_user r')).r, workerRole = (await one(worker, 'SELECT current_user r')).r;
  const fixtureBlock = block.replaceAll("'hon_runtime'", `'${runtimeRole}'`).replaceAll("'hon_communication_worker'", `'${workerRole}'`);
  await admin.query(fixtureBlock); eq(true, true, 'canonical 011 block passes');
  for (const bad of [`GRANT EXECUTE ON FUNCTION hon.queue_due_school_briefings(integer) TO ${runtimeRole}`,
    `GRANT SELECT ON hon.school_briefing_issues TO ${workerRole}`, `GRANT EXECUTE ON FUNCTION hon.school_briefing_address(uuid) TO ${workerRole}`]) {
    await admin.query('BEGIN');
    try { await admin.query(bad); await assert.rejects(admin.query(fixtureBlock), /briefing/); eq(true, true, `canonical block refuses: ${bad.split(' TO ')[0]}`); }
    finally { await admin.query('ROLLBACK'); }
  }
  // Outside its window the worker's own entry point writes nothing here (no school of this proof exists yet).
  eq((await one(worker, 'SELECT hon.queue_due_school_briefings(5) d')).d.busy, false, 'the worker entry point runs');

  // ---------- fixture (one admin transaction, rolled back at the end) ----------
  // Fixture records are written straight into their tables; foreign keys and guard triggers on the fixture-only tables
  // (entitlements, role grants) are lifted inside this transaction only. Every CHECK constraint still holds. The worker
  // functions run on this connection as the migration owner (their EXECUTE posture is proven above).
  await admin.query('BEGIN');
  for (const t of ['organization_entitlements']) {
    for (const { conname } of (await admin.query("SELECT conname FROM pg_constraint WHERE conrelid=('hon.'||$1)::regclass AND contype='f'", [t])).rows)
      await admin.query(`ALTER TABLE hon.${t} DROP CONSTRAINT ${conname}`);
    await admin.query(`ALTER TABLE hon.${t} DISABLE TRIGGER USER`);
  }
  for (const [k, h] of Object.entries(humans)) {
    const name = k === 'coachA' ? SECRET_NAME : 'Fixture person';
    await admin.query('INSERT INTO hon.users(id,external_subject,email,display_name) VALUES($1,$2,$3,$4)', [h.user, h.subject, h.email, name]);
    await admin.query("INSERT INTO hon.principals(id,user_id,principal_type,display_name,is_active) VALUES($1,$2,'HUMAN_USER',$3,true)", [h.id, h.user, name]);
  }
  for (const k of KEYS) {
    const name = { A: 'Alpha Dojo', B: 'Bravo Karate' }[k];
    await admin.query(`INSERT INTO hon.organizations(id,legal_name,display_name,status,created_at) VALUES($1,$2,$2,'ACTIVE',clock_timestamp())`, [orgs[k], `${name} LLC`]);
    await admin.query(`INSERT INTO hon.schools(id,organization_id,name,slug,timezone,status,created_at) VALUES($1::uuid,$2,$3,$1::text,'America/Los_Angeles','ACTIVE',clock_timestamp())`,
      [sch[k], orgs[k], name]);
    await admin.query("INSERT INTO hon.roles(id,organization_id,code,name,is_system_role) VALUES($1,$2,'OWNER','School Owner',true)", [ownerRole[k], orgs[k]]);
    for (const perm of ['reporting.view', 'ai.school_briefing.manage'])
      await admin.query('INSERT INTO hon.role_permissions(role_id,organization_id,permission_code) VALUES($1,$2,$3) ON CONFLICT DO NOTHING', [ownerRole[k], orgs[k], perm]);
    await admin.query(`INSERT INTO hon.organization_entitlements(organization_id,tier,status,effective_from,effective_until,version)
      VALUES($1,'COMPLETE','ACTIVE',clock_timestamp()-interval '30 days',NULL,1)`, [orgs[k]]);
  }
  await admin.query("INSERT INTO hon.roles(id,organization_id,code,name,is_system_role) VALUES($1,$2,'COACH','Coach',false)", [staffRole, orgs.A]);
  for (const [who, k, role] of [['ownerA', 'A', ownerRole.A], ['coachA', 'A', staffRole], ['badMailA', 'A', ownerRole.A], ['quietA', 'A', ownerRole.A], ['ownerB', 'B', ownerRole.B]]) {
    await admin.query(`INSERT INTO hon.principal_role_grants(organization_id,school_id,principal_id,role_id,granted_by_principal_id,effective_from)
      VALUES($1,$2,$3,$4,$3,clock_timestamp()-interval '1 hour')`, [orgs[k], sch[k], P(who), role]);
  }
  // Settings and subscriptions (0257's own commands are proven in AI-0 INV-35).
  await admin.query('INSERT INTO hon.school_briefing_settings(organization_id,school_id,enabled,send_hour,updated_by) VALUES($1,$2,true,8,$3),($4,$5,false,8,$6)',
    [orgs.A, sch.A, P('ownerA'), orgs.B, sch.B, P('ownerB')]);
  for (const [who, k, on] of [['ownerA', 'A', true], ['coachA', 'A', true], ['badMailA', 'A', true], ['quietA', 'A', false], ['ownerB', 'B', true]])
    await admin.query('INSERT INTO hon.school_briefing_subscriptions(organization_id,school_id,principal_id,email_enabled) VALUES($1,$2,$3,$4)', [orgs[k], sch[k], P(who), on]);

  await refuse('22023', () => admin.query('SELECT hon.queue_due_school_briefings(0)'), 'limit bounds');
  const queueAt = async (at, limit = 200) => (await one(admin, 'SELECT hon.school_briefing_queue_at($1,$2::timestamptz) d', [limit, at])).d;
  const issues = async () => (await admin.query(`SELECT i.*, (SELECT u.external_subject FROM hon.principals p JOIN hon.users u ON u.id=p.user_id WHERE p.id=i.principal_id) who
    FROM hon.school_briefing_issues i WHERE i.organization_id = ANY($1::uuid[]) ORDER BY i.created_at, i.id`, [Object.values(orgs)])).rows;
  const whoIs = (row) => Object.keys(humans).find((k) => humans[k].subject === row.who);

  // ---------- 1. the Monday window ----------
  for (const at of [MONDAY_EARLY, MONDAY_LATE, TUESDAY]) eq((await queueAt(at)).queued, 0, `nothing queued at ${at}`);
  eq((await issues()).length, 0, 'no rows outside the window');
  // A row whose email cannot be built is settled SKIPPED BUILD_FAILED; the rest of the tick still queues.
  await admin.query('SAVEPOINT build_failed');
  await admin.query(`CREATE OR REPLACE FUNCTION hon.school_briefing_weekly_figures(p_metrics jsonb) RETURNS jsonb LANGUAGE plpgsql AS $f$
    BEGIN RAISE EXCEPTION 'fixture: broken reader'; END $f$`);
  const broken = await queueAt(MONDAY_IN);
  eq([broken.queued, broken.skipped], [0, 3], 'a failing build does not stop the tick');
  eq((await issues()).filter((r) => whoIs(r) === 'ownerA').map((r) => [r.status, r.skip_reason, r.subject]), [['SKIPPED', 'BUILD_FAILED', null]],
    'the row that could not be built is SKIPPED BUILD_FAILED with no email');
  await admin.query('ROLLBACK TO SAVEPOINT build_failed');
  eq((await issues()).length, 0, 'the broken-reader rehearsal is undone');
  const first = await queueAt(MONDAY_IN);
  eq([first.queued, first.skipped], [1, 2], 'one queued and two skipped at school A');
  let rows = await issues();
  const byWho = Object.fromEntries(rows.map((r) => [whoIs(r), r]));
  eq(Object.keys(byWho).sort(), ['badMailA', 'coachA', 'ownerA'], 'only school A subscribers with "Email me" on; the switched-off school and the unsubscribed person get nothing');
  eq(byWho.ownerA.status, 'QUEUED', 'the owner with reporting.view is queued');
  eq([byWho.coachA.status, byWho.coachA.skip_reason, byWho.coachA.subject], ['SKIPPED', 'NO_ACCESS', null], 'a subscriber without reporting.view is skipped with no email built');
  eq([byWho.badMailA.status, byWho.badMailA.skip_reason], ['SKIPPED', 'NO_EMAIL'], 'a subscriber without a usable address is skipped');
  eq(byWho.ownerA.send_date.toISOString?.().slice(0, 10) ?? String(byWho.ownerA.send_date), '2027-01-04', 'the week is the Monday in school time');
  eq(byWho.ownerA.subject, 'HON weekly briefing: Alpha Dojo', 'the subject names the school');
  ok(byWho.ownerA.body.includes('New leads in the last 24 hours') && byWho.ownerA.body.includes('Counts only'), 'the body is the 0257 counts-only template');
  ok(!byWho.ownerA.body.includes(SECRET_NAME) && !byWho.ownerA.body.includes('@'), 'no person name or address in the email');
  eq((await queueAt(MONDAY_IN)).queued + (await queueAt('2027-01-04T13:59:00-08:00')).queued, 0, 'each person once per week');
  eq((await issues()).length, 3, 'still three rows');

  // ---------- 2. claim and record ----------
  const claim = async (limit = 10, lease = 60) => (await admin.query('SELECT * FROM hon.claim_school_briefing_issues($1,$2)', [limit, lease])).rows;
  const record = async (id, token, outcome, provider = null) => one(admin, 'SELECT * FROM hon.record_school_briefing_result($1,$2,$3,$4)', [id, token, outcome, provider]);
  await refuse('22023', () => claim(0), 'claim bounds');
  await refuse('22023', () => claim(1, 5), 'lease bounds');
  let claimed = await claim();
  eq(claimed.length, 1, 'one email to send');
  eq([claimed[0].issue_id, claimed[0].organization_id, claimed[0].school_id, claimed[0].school_name, claimed[0].recipient_address, claimed[0].subject, claimed[0].attempt],
    [byWho.ownerA.id, orgs.A, sch.A, 'Alpha Dojo', humans.ownerA.email, byWho.ownerA.subject, 1], 'the claim hands over the school, the fresh account address, the subject and the attempt');
  eq((await claim()).length, 0, 'a leased row is not claimed twice');
  await refuse('22023', () => record(claimed[0].issue_id, claimed[0].lease_token, 'ACCEPTED', null), 'ACCEPTED needs a provider id');
  eq(await record(claimed[0].issue_id, randomUUID(), 'ACCEPTED', 'sg-1'), { status: 'SENDING', accepted: false }, 'a wrong lease is not recorded');
  eq(await record(claimed[0].issue_id, claimed[0].lease_token, 'RETRYABLE'), { status: 'QUEUED', accepted: true }, 'a retryable error goes back to the queue');
  eq((await claim()).length, 0, 'not before the retry time');
  await admin.query('ALTER TABLE hon.school_briefing_issues DISABLE TRIGGER guarded');
  await admin.query("UPDATE hon.school_briefing_issues SET next_attempt_at = now() - interval '1 second' WHERE id=$1", [byWho.ownerA.id]);
  await admin.query('ALTER TABLE hon.school_briefing_issues ENABLE TRIGGER guarded');
  claimed = await claim();
  eq(claimed[0].attempt, 2, 'second attempt');
  eq(await record(claimed[0].issue_id, claimed[0].lease_token, 'ACCEPTED', 'sg-1'), { status: 'SENT', accepted: true }, 'accepted is SENT');
  eq(await record(claimed[0].issue_id, claimed[0].lease_token, 'ACCEPTED', 'sg-1'), { status: 'SENT', accepted: false }, 'a repeat answer is not recorded');
  eq((await one(admin, 'SELECT provider_message_id p FROM hon.school_briefing_issues WHERE id=$1', [claimed[0].issue_id])).p, 'sg-1', 'provider id kept');

  // Three retryable attempts end FAILED; an UNKNOWN answer is final; an expired lease is UNKNOWN at the next claim.
  const insertQueued = async (who, k, week, createdAgo = '0 seconds') => (await one(admin, `INSERT INTO hon.school_briefing_issues
    (organization_id,school_id,principal_id,kind,send_date,status,subject,body,figures,created_at) VALUES($1,$2,$3,'WEEKLY',$4::date,'QUEUED','HON weekly briefing: Alpha Dojo','Counts only.','[{"label":"New leads","value":"0"}]',now()-$5::interval) RETURNING id`,
    [orgs[k], sch[k], P(who), week, createdAgo])).id;
  const retryId = await insertQueued('ownerA', 'A', '2026-12-28');
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    await admin.query('ALTER TABLE hon.school_briefing_issues DISABLE TRIGGER guarded');
    await admin.query("UPDATE hon.school_briefing_issues SET next_attempt_at = now() - interval '1 second' WHERE id=$1", [retryId]);
    await admin.query('ALTER TABLE hon.school_briefing_issues ENABLE TRIGGER guarded');
    const [c] = await claim(1);
    eq(c.issue_id, retryId, `retry attempt ${attempt} claimed`);
    eq((await record(c.issue_id, c.lease_token, 'RETRYABLE')).status, attempt < 3 ? 'QUEUED' : 'FAILED', `attempt ${attempt}`);
  }
  const unknownId = await insertQueued('ownerA', 'A', '2026-12-21');
  let [u] = await claim(1);
  eq((await record(u.issue_id, u.lease_token, 'UNKNOWN')).status, 'UNKNOWN', 'an unknown answer is final');
  const expiredId = await insertQueued('ownerA', 'A', '2026-12-14');
  [u] = await claim(1, 15);
  await admin.query('ALTER TABLE hon.school_briefing_issues DISABLE TRIGGER guarded');
  await admin.query("UPDATE hon.school_briefing_issues SET lease_expires_at = now() - interval '1 second' WHERE id=$1", [expiredId]);
  await admin.query('ALTER TABLE hon.school_briefing_issues ENABLE TRIGGER guarded');
  eq(await record(u.issue_id, u.lease_token, 'ACCEPTED', 'sg-late'), { status: 'UNKNOWN', accepted: false }, 'an answer after the lease is UNKNOWN, never SENT');

  // The claim re-checks: switch off, "Email me" off, too old, no address.
  const lateId = await insertQueued('ownerA', 'A', '2026-12-07', '13 hours');
  eq((await claim()).length, 0, 'a row older than 12 hours is not sent');
  eq((await one(admin, 'SELECT status, skip_reason FROM hon.school_briefing_issues WHERE id=$1', [lateId])), { status: 'SKIPPED', skip_reason: 'LATE' }, 'LATE');
  const offId = await insertQueued('ownerA', 'A', '2026-11-30');
  await admin.query('ALTER TABLE hon.school_briefing_settings DISABLE TRIGGER USER');
  await admin.query('UPDATE hon.school_briefing_settings SET enabled=false WHERE school_id=$1', [sch.A]);
  eq((await claim()).length, 0, 'switched off before sending');
  eq((await one(admin, 'SELECT status, skip_reason FROM hon.school_briefing_issues WHERE id=$1', [offId])), { status: 'SKIPPED', skip_reason: 'OFF' }, 'OFF');
  await admin.query('UPDATE hon.school_briefing_settings SET enabled=true WHERE school_id=$1', [sch.A]);
  await admin.query('ALTER TABLE hon.school_briefing_settings ENABLE TRIGGER USER');
  const unsubId = await insertQueued('quietA', 'A', '2026-11-30');
  eq((await claim()).length, 0, 'a person who turned "Email me" off is not sent');
  eq((await one(admin, 'SELECT skip_reason FROM hon.school_briefing_issues WHERE id=$1', [unsubId])).skip_reason, 'OFF', 'OFF for the person');
  const noMailId = await insertQueued('badMailA', 'A', '2026-11-23');
  eq((await claim()).length, 0, 'no usable address at send time');
  eq((await one(admin, 'SELECT skip_reason FROM hon.school_briefing_issues WHERE id=$1', [noMailId])).skip_reason, 'NO_EMAIL', 'NO_EMAIL at claim');
  const lostId = await insertQueued('coachA', 'A', '2026-11-16');
  eq((await claim()).length, 0, 'access that ended after queueing stops the email');
  eq((await one(admin, 'SELECT status, skip_reason FROM hon.school_briefing_issues WHERE id=$1', [lostId])), { status: 'SKIPPED', skip_reason: 'NO_ACCESS' }, 'NO_ACCESS at claim');

  // ---------- 3. settled rows never change; nothing is deleted ----------
  await refuse('42501', () => admin.query("UPDATE hon.school_briefing_issues SET status='QUEUED' WHERE id=$1", [byWho.ownerA.id]), 'SENT never changes');
  await refuse('42501', () => admin.query("UPDATE hon.school_briefing_issues SET status='SENDING' WHERE id=$1", [byWho.coachA.id]), 'SKIPPED never changes');
  await refuse('42501', () => admin.query('DELETE FROM hon.school_briefing_issues WHERE id=$1', [byWho.ownerA.id]), 'no delete');
  await refuse('42501', () => admin.query('TRUNCATE hon.school_briefing_issues'), 'no truncate');
  const fig = '[{"label":"New leads","value":"0"}]';
  await refuse('23514', () => admin.query(`INSERT INTO hon.school_briefing_issues(organization_id,school_id,principal_id,kind,send_date,status,subject,body,figures)
    VALUES($1,$2,$3,'WEEKLY','2027-01-05','QUEUED','x','y',$4)`, [orgs.A, sch.A, P('quietA'), fig]), 'a weekly row is always a Monday');
  await refuse('23514', () => admin.query(`INSERT INTO hon.school_briefing_issues(organization_id,school_id,principal_id,kind,send_date,status)
    VALUES($1,$2,$3,'WEEKLY','2027-01-11','QUEUED')`, [orgs.A, sch.A, P('quietA')]), 'a queued row carries its email');
  for (const bad of ['[]', '[{"label":"x"}]', '[{"label":"<b>","value":"1"}]', '[{"label":"x","value":"1","extra":"y"}]', '{"label":"x","value":"1"}'])
    await refuse('23514', () => admin.query(`INSERT INTO hon.school_briefing_issues(organization_id,school_id,principal_id,kind,send_date,status,subject,body,figures)
      VALUES($1,$2,$3,'DAILY','2027-01-12','QUEUED','x','y',$4)`, [orgs.A, sch.A, P('quietA'), bad]), `figures refused: ${bad}`);
  await refuse('23514', () => admin.query(`INSERT INTO hon.school_briefing_issues(organization_id,school_id,principal_id,kind,send_date,status,subject,body,figures)
    VALUES($1,$2,$3,'MONTHLY','2027-01-11','QUEUED','x','y',$4)`, [orgs.A, sch.A, P('quietA'), fig]), 'only WEEKLY or DAILY');
  await refuse('23505', () => insertQueued('ownerA', 'A', '2027-01-04'), 'one row per person per week');

  // ---------- 4. the card's four-week counts, and "Email me daily" ----------
  const asStaff = async (who, k) => {
    await admin.query(`SELECT set_config('app.hon_organization_id',$1,true), set_config('app.hon_school_id',$2,true), set_config('app.hon_principal_id',$3,true),
      set_config('app.hon_principal_type','HUMAN_USER',true), set_config('app.hon_request_id',$4,true), set_config('app.hon_source','HUMAN_UI',true),
      set_config('app.hon_action_request_id','',true), set_config('app.hon_delegated_by_principal_id','',true)`, [orgs[k], sch[k], P(who), randomUUID()]);
  };
  const history = async (who, k) => { await asStaff(who, k); return (await one(admin, 'SELECT hon.read_school_briefing_history($1) d', [humans[who].subject])).d; };
  const setDaily = async (who, k, daily, key = randomUUID()) => {
    await asStaff(who, k);
    return (await one(admin, "SELECT hon.set_my_daily_school_briefing($1,$2::jsonb,$3,current_setting('app.hon_request_id')::uuid,current_setting('app.hon_request_id')::uuid) d",
      [humans[who].subject, JSON.stringify({ daily }), key])).d;
  };
  // The read uses the school's own clock: shift every fixture week into the last four weeks so the counts are visible.
  const h = await history('ownerA', 'A');
  ok(Array.isArray(h.weeks) && h.weeks.every((w) => /^\d{4}-\d{2}-\d{2}$/.test(w.weekDate) && Object.keys(w).sort().join() === 'notSent,sent,skipped,waiting,weekDate'),
    'counts only: week, sent, waiting, not sent, skipped');
  ok(!JSON.stringify(h).includes('@') && !JSON.stringify(h).includes(SECRET_NAME), 'no address or name in the read');
  await refuse('42501', () => history('ownerB', 'A'), 'another school\'s staff cannot read it');
  eq(h.daily, false, 'daily email is off by default');

  // "Email me daily": closed input, needs the Command Center permission to turn on, replay by key; off always allowed.
  for (const bad of [{ daily: 'yes' }, { daily: true, email: true }, {}]) {
    await asStaff('ownerA', 'A');
    await refuse('22023', () => admin.query("SELECT hon.set_my_daily_school_briefing($1,$2::jsonb,$3,current_setting('app.hon_request_id')::uuid,current_setting('app.hon_request_id')::uuid)",
      [humans.ownerA.subject, JSON.stringify(bad), randomUUID()]), `daily input refused: ${JSON.stringify(bad)}`);
  }
  await refuse('42501', () => setDaily('coachA', 'A', true), 'daily on needs reporting.view');
  const dayKey = randomUUID();
  eq((await setDaily('ownerA', 'A', true, dayKey)).replayed, false, 'owner turns daily on');
  eq((await setDaily('ownerA', 'A', true, dayKey)).replayed, true, 'same key replays');
  eq((await history('ownerA', 'A')).daily, true, 'the card shows daily on');
  eq((await one(admin, "SELECT count(*)::int n FROM hon.audit_events WHERE organization_id=$1 AND action_code='hon.school_briefing.daily'", [orgs.A])).n, 1, 'one audit row');
  eq((await one(admin, 'SELECT email_enabled e FROM hon.school_briefing_subscriptions WHERE principal_id=$1', [P('ownerA')])).e, true, 'weekly "Email me" unchanged');

  // Tuesday 09:00: the daily email for Monday Jan 4 (school time), no weekly email.
  const tue = await queueAt(TUESDAY);
  eq([tue.queued, tue.skipped], [1, 0], 'one daily email on Tuesday');
  const daily = await one(admin, "SELECT * FROM hon.school_briefing_issues WHERE principal_id=$1 AND kind='DAILY'", [P('ownerA')]);
  eq(String(daily.send_date.toISOString?.().slice(0, 10) ?? daily.send_date), '2027-01-05', 'sent on Tuesday');
  eq(daily.subject, 'Daily summary, Jan 4, 2027: Alpha Dojo', 'the subject names the day it covers and the school');
  eq(daily.figures.map((f) => f.label), ['New leads', 'New sign-ups', 'Cancellations', 'Revenue', 'Appointments booked', 'Check-ins', 'New reviews', 'Open tasks',
    'Past due', 'Renewals in 30 days', 'Trials to follow up', 'People to call'], 'the daily figures (0810 adds the Find money counts)');
  eq(daily.figures.slice(0, 7).map((f) => f.value), ['0', '0', '0', '$0.00', '0', '0', '0'], 'an empty day is zeros');
  eq(daily.figures.slice(8).map((f) => f.value), ['none', '0', '0', '0'], 'nothing to collect or call about');
  ok(daily.body.includes('Revenue: $0.00') && daily.body.includes('Email me daily') && !daily.body.includes(SECRET_NAME), 'text part says the same, no names');
  eq((await queueAt('2027-01-05T10:00:00-08:00')).queued, 0, 'once per day');
  const [dc] = await claim();
  eq([dc.kind, dc.issue_id, dc.figures.length], ['DAILY', daily.id, 12], 'the claim hands over the kind and figures');
  await record(dc.issue_id, dc.lease_token, 'ACCEPTED', 'sg-daily');
  await setDaily('ownerA', 'A', false);
  eq((await queueAt('2027-01-06T09:00:00-08:00')).queued, 0, 'daily off: nothing on Wednesday');

  // Money and day maths are fixed text.
  eq((await one(admin, `SELECT hon.school_briefing_money('[{"currency":"USD","minor":123450}]') m`)).m, '$1,234.50', 'USD');
  eq((await one(admin, `SELECT hon.school_briefing_money('[{"currency":"EUR","minor":500},{"currency":"USD","minor":300}]') m`)).m, 'EUR 5.00 + USD 3.00', 'two currencies');
  eq((await one(admin, "SELECT hon.school_briefing_money('[]') m")).m, '$0.00', 'none');

  await admin.query('ROLLBACK');
  console.log(`PASS weekly briefing sender proof: ${passed} checks`);
} catch (error) {
  await admin.query('ROLLBACK').catch(() => {});
  throw error;
} finally {
  await Promise.allSettled([admin.end(), runtime.end(), worker.end()]);
}
