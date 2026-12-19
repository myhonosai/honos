// Staff alert events (0795), TEST MODE, disposable database only (the 0243 communication delivery fixture).
// It proves: the eight new helpers and the sweep table are closed to the runtime, the worker and PUBLIC; the own-switch read
// and command carry six switches (OWNER on by default, others off), keep accepting the 0780 two-switch input without
// touching the other four, and refuse turning a kind on without its permission; a family's booking (parent app class,
// booking type, event slot) queues NEW_BOOKING for staff who can read the schedule, a staff booking never does; a charge
// attempt that ends FAILED queues PAYMENT_FAILED (not to the person who made it), a pending or succeeded one never does; a
// promotion decision that becomes PROMOTED queues PROMOTION (not to the instructor who decided); the sweep queues
// MEMBERSHIP_EXPIRING once per membership, end date and person for ACTIVE memberships ending within 7 days that nobody
// renewed, at most every 15 minutes; the claim builds subject, text and path for each kind and skips RESOLVED records
// (cancelled booking, payment later succeeded, renewed membership, reversed promotion), GONE and OFF; 60 per kind per
// school per hour; the canonical 011 block passes and refuses an extra grant.
import pg from 'pg';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';

const { Client } = pg;
for (const key of ['DATABASE_URL', 'HON_RUNTIME_DATABASE_URL', 'HON_COMMUNICATION_WORKER_DATABASE_URL']) {
  if (!process.env[key]) throw new Error(`${key} is required for staff alert event tests.`);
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
const coachRole = randomUUID();
// ownerA and teacherA: OWNER (every permission, on by default); coachA: people.read + schedule.session.read only; ownerB: the
// other school's owner.
const humans = Object.fromEntries(['ownerA', 'teacherA', 'coachA', 'ownerB']
  .map((k) => [k, { id: randomUUID(), user: randomUUID(), subject: `alert-events-${k}-${randomUUID()}`, email: `${k}-${randomUUID().slice(0, 8)}@example.test` }]));
const P = (k) => humans[k].id;
const SIX = ['newLeads', 'newMessages', 'newBookings', 'paymentFailures', 'expiringMemberships', 'promotions'];
const CAN = ['canLeads', 'canMessages', 'canBookings', 'canPaymentFailures', 'canExpiringMemberships', 'canPromotions'];
const view = (on, can, version) => ({ ...Object.fromEntries(SIX.map((k, i) => [k, on[i]])), ...Object.fromEntries(CAN.map((k, i) => [k, can[i]])), version });

await Promise.all([admin.connect(), runtime.connect(), worker.connect()]);
try {
  // ---------- 0. posture ----------
  const has = async (client, sig) => (await one(client, "SELECT has_function_privilege(current_user,$1,'EXECUTE') a", ['hon.' + sig])).a;
  const internal = ['staff_alert_queue_record(uuid,uuid,text,text,uuid,date,uuid)', 'staff_alert_on_booking()', 'staff_alert_on_charge()', 'staff_alert_on_promotion()',
    'staff_alert_membership_due(uuid)', 'staff_alert_sweep_expiring()', 'staff_alert_failure_label(text)', 'staff_alert_money(bigint,text)'];
  for (const sig of internal) {
    eq(await has(runtime, sig), false, `runtime cannot run ${sig}`);
    eq(await has(worker, sig), false, `worker cannot run ${sig}`);
    eq((await one(admin, "SELECT has_function_privilege('public',$1,'EXECUTE') a", ['hon.' + sig])).a, false, `PUBLIC cannot run ${sig}`);
  }
  for (const priv of ['SELECT', 'INSERT', 'UPDATE', 'DELETE']) {
    eq((await one(runtime, 'SELECT has_table_privilege(current_user,$1,$2) a', ['hon.staff_alert_sweeps', priv])).a, false, `runtime sweeps ${priv}`);
    eq((await one(worker, 'SELECT has_table_privilege(current_user,$1,$2) a', ['hon.staff_alert_sweeps', priv])).a, false, `worker sweeps ${priv}`);
  }
  eq(await one(admin, "SELECT relrowsecurity r, relforcerowsecurity f FROM pg_class WHERE oid='hon.staff_alert_sweeps'::regclass"), { r: true, f: true }, 'sweeps forced RLS');
  const canonical = await readFile(new URL('../../../infra/postgres/011_verify_supabase_hon_runtime.sql', import.meta.url), 'utf8');
  const runtimeRole = (await one(runtime, 'SELECT current_user r')).r, workerRole = (await one(worker, 'SELECT current_user r')).r;
  const section = (start, end) => canonical.split(start)[1]?.split(end)[0]?.replace(/^[^\n]*\n/, '')
    ?.replaceAll("'hon_runtime'", `'${runtimeRole}'`).replaceAll("'hon_communication_worker'", `'${workerRole}'`);
  const block = section('-- Staff alert events exact verification (0795)', '-- End staff alert events exact verification.');
  const block0780 = section('-- Staff alerts exact verification (0780)', '-- End staff alerts exact verification.');
  if (!block || !block0780) throw new Error('Missing canonical 0780/0795 verification.');
  await admin.query(block); eq(true, true, 'canonical 0795 011 block passes');
  await admin.query(block0780); eq(true, true, 'canonical 0780 011 block passes with the 0795 bodies');
  for (const bad of [`GRANT EXECUTE ON FUNCTION hon.staff_alert_sweep_expiring() TO ${workerRole}`, `GRANT SELECT ON hon.staff_alert_sweeps TO ${runtimeRole}`,
    `GRANT EXECUTE ON FUNCTION hon.staff_alert_queue_record(uuid,uuid,text,text,uuid,date,uuid) TO ${runtimeRole}`, 'DROP TRIGGER staff_alert ON hon.school_event_bookings']) {
    await admin.query('BEGIN');
    try { await admin.query(bad); await assert.rejects(admin.query(block), /[Ss]taff alert/); eq(true, true, `canonical block refuses: ${bad.split(' TO ')[0]}`); }
    finally { await admin.query('ROLLBACK'); }
  }

  // ---------- fixture (one admin transaction, rolled back at the end) ----------
  // Foreign keys of the fixture-only tables are lifted and their own triggers disabled by name inside this transaction only;
  // the 0795 staff_alert triggers stay on.
  await admin.query('BEGIN');
  const lifted = ['organization_entitlements', 'people', 'class_sessions', 'student_profiles', 'class_bookings', 'school_booking_types', 'school_booking_type_bookings',
    'school_events', 'school_event_slots', 'school_event_bookings', 'billing_accounts', 'school_pay_charge_attempts', 'memberships', 'membership_plans',
    'membership_plan_versions', 'curriculum_ranks', 'student_curriculum_enrollments', 'promotion_decisions'];
  for (const t of lifted) {
    for (const { conname } of (await admin.query("SELECT conname FROM pg_constraint WHERE conrelid=('hon.'||$1)::regclass AND contype='f'", [t])).rows)
      await admin.query(`ALTER TABLE hon.${t} DROP CONSTRAINT ${conname}`);
    for (const { tgname } of (await admin.query("SELECT tgname FROM pg_trigger WHERE tgrelid=('hon.'||$1)::regclass AND NOT tgisinternal AND tgname NOT LIKE 'staff_alert%'", [t])).rows)
      await admin.query(`ALTER TABLE hon.${t} DISABLE TRIGGER ${tgname}`);
  }
  await admin.query("UPDATE hon.staff_alert_sweeps SET last_run_at=now()");   // no sweep until this proof asks for one
  for (const [k, h] of Object.entries(humans)) {
    await admin.query('INSERT INTO hon.users(id,external_subject,email,display_name) VALUES($1,$2,$3,$4)', [h.user, h.subject, h.email, 'Fixture person']);
    await admin.query("INSERT INTO hon.principals(id,user_id,principal_type,display_name,is_active) VALUES($1,$2,'HUMAN_USER',$3,true)", [h.id, h.user, k]);
  }
  const allPerms = ['people.read', 'conversation.read', 'schedule.session.read', 'school_pay.read', 'billing.membership.read'];
  for (const k of KEYS) {
    const name = { A: 'Alpha Dojo', B: 'Bravo Karate' }[k];
    await admin.query(`INSERT INTO hon.organizations(id,legal_name,display_name,status,created_at) VALUES($1,$2,$2,'ACTIVE',clock_timestamp())`, [orgs[k], `${name} LLC`]);
    await admin.query(`INSERT INTO hon.schools(id,organization_id,name,slug,timezone,status,created_at) VALUES($1::uuid,$2,$3,$1::text,'America/Los_Angeles','ACTIVE',clock_timestamp())`,
      [sch[k], orgs[k], name]);
    await admin.query("INSERT INTO hon.roles(id,organization_id,code,name,is_system_role) VALUES($1,$2,'OWNER','School Owner',true)", [ownerRole[k], orgs[k]]);
    for (const perm of allPerms)
      await admin.query('INSERT INTO hon.role_permissions(role_id,organization_id,permission_code) VALUES($1,$2,$3) ON CONFLICT DO NOTHING', [ownerRole[k], orgs[k], perm]);
    await admin.query(`INSERT INTO hon.organization_entitlements(organization_id,tier,status,effective_from,effective_until,version)
      VALUES($1,'COMPLETE','ACTIVE',clock_timestamp()-interval '30 days',NULL,1)`, [orgs[k]]);
  }
  await admin.query("INSERT INTO hon.roles(id,organization_id,code,name,is_system_role) VALUES($1,$2,'COACH','Coach',false)", [coachRole, orgs.A]);
  for (const perm of ['people.read', 'schedule.session.read'])
    await admin.query('INSERT INTO hon.role_permissions(role_id,organization_id,permission_code) VALUES($1,$2,$3)', [coachRole, orgs.A, perm]);
  for (const [who, k, role] of [['ownerA', 'A', ownerRole.A], ['teacherA', 'A', ownerRole.A], ['coachA', 'A', coachRole], ['ownerB', 'B', ownerRole.B]]) {
    await admin.query(`INSERT INTO hon.principal_role_grants(organization_id,school_id,principal_id,role_id,granted_by_principal_id,effective_from)
      VALUES($1,$2,$3,$4,$3,clock_timestamp()-interval '1 hour')`, [orgs[k], sch[k], P(who), role]);
  }
  const person = async (k, given, family) => {
    const id = randomUUID();
    await admin.query('INSERT INTO hon.people(id,organization_id,school_id,given_name,family_name) VALUES($1,$2,$3,$4,$5)', [id, orgs[k], sch[k], given, family]);
    return id;
  };
  const rows = async (filter = '', params = []) => (await admin.query(`SELECT e.*, (SELECT p.display_name FROM hon.principals p WHERE p.id=e.recipient_principal_id) who
    FROM hon.staff_alert_emails e WHERE e.organization_id = ANY($1::uuid[]) ${filter} ORDER BY e.created_at, who`, [Object.values(orgs), ...params])).rows;
  const whoFor = async (id) => (await rows('AND e.record_id=$2', [id])).map((r) => r.who).sort();
  const hex = () => randomUUID().replaceAll('-', '').repeat(2);

  // ---------- 1. own switches ----------
  const ctx = async (who, k) => admin.query(`SELECT set_config('app.hon_organization_id',$1,true),set_config('app.hon_school_id',$2,true),set_config('app.hon_principal_id',$3,true),
    set_config('app.hon_principal_type','HUMAN_USER',true),set_config('app.hon_request_id',$4,true),set_config('app.hon_source','HUMAN_UI',true),
    set_config('app.hon_external_subject',$5,true),set_config('app.hon_action_request_id','',true),set_config('app.hon_delegated_by_principal_id','',true)`,
    [orgs[k], sch[k], P(who), randomUUID(), humans[who].subject]);
  const readMine = async (who, k) => { await ctx(who, k); return (await one(admin, 'SELECT hon.read_my_staff_alerts($1) d', [humans[who].subject])).d; };
  const setMine = async (who, k, input, key = randomUUID()) => {
    await ctx(who, k);
    const request = (await one(admin, "SELECT current_setting('app.hon_request_id') r")).r;
    return (await one(admin, 'SELECT hon.set_my_staff_alerts($1,$2::jsonb,$3,$4,$4) d', [humans[who].subject, JSON.stringify(input), key, request])).d;
  };
  const T = true, F = false;
  eq(await readMine('ownerA', 'A'), view([T, T, T, T, T, T], [T, T, T, T, T, T], 0), 'owner reads six switches, all on by default');
  eq(await readMine('coachA', 'A'), view([F, F, F, F, F, F], [T, F, T, F, F, T], 0), 'coach reads six switches, all off, can leads/bookings/promotions');
  const six = (v) => Object.fromEntries(SIX.map((k, i) => [k, v[i]]));
  await refuse('42501', () => setMine('coachA', 'A', six([F, F, T, T, F, F])), 'coach cannot turn on failed-payment alerts without school_pay.read');
  await refuse('42501', () => setMine('coachA', 'A', six([F, F, F, F, T, F])), 'coach cannot turn on expiring-membership alerts without billing.membership.read');
  const coachOn = await setMine('coachA', 'A', six([F, F, T, F, F, T]), 'coach-six');
  eq(coachOn, { record: view([F, F, T, F, F, T], [T, F, T, F, F, T], 1), replayed: false }, 'coach turns booking and promotion alerts on');
  eq((await setMine('coachA', 'A', six([F, F, T, F, F, T]), 'coach-six')).replayed, true, 'exact replay');
  await refuse('23505', () => setMine('coachA', 'A', six([F, F, F, F, F, F]), 'coach-six'), 'key reuse with other input');
  const legacyOn = await setMine('coachA', 'A', { newLeads: true, newMessages: false });
  eq(legacyOn.record, view([T, F, T, F, F, T], [T, F, T, F, F, T], 2), 'the 0780 two-switch input leaves the other four as they are');
  for (const bad of [{ newBookings: true }, { ...six([F, F, F, F, F, F]), extra: true }, { ...six([F, F, F, F, F, F]), promotions: 'yes' },
    { newLeads: true, newMessages: false, newBookings: true }, []])
    await refuse('22023', () => setMine('coachA', 'A', bad), `closed input refused: ${JSON.stringify(bad)}`);
  const audit = await one(admin, `SELECT count(*)::int n FROM hon.audit_events WHERE action_code='staff.alerts.set' AND actor_principal_id=$1
    AND prior_state->>'newLeads'='false' AND prior_state->>'promotions'='true' AND next_state->>'newLeads'='true' AND next_state->>'newBookings'='true'
    AND (SELECT count(*) FROM jsonb_object_keys(prior_state))=6 AND (next_state->>'version')::int=2`, [P('coachA')]);
  eq(audit.n, 1, 'audit keeps before and after values of all six');
  // teacherA (an owner) turns everything off and back on again later where a test needs it.
  await setMine('teacherA', 'A', six([T, T, F, F, F, F]));

  // ---------- 2. bookings ----------
  const program = randomUUID();
  const session = async (k, name, startsIn = '2 days') => {
    const id = randomUUID();
    await admin.query(`INSERT INTO hon.class_sessions(id,organization_id,school_id,program_id,name,starts_at,ends_at,capacity,booking_policy)
      VALUES($1,$2,$3,$4,$5,date_trunc('hour',now()+$6::interval),date_trunc('hour',now()+$6::interval)+interval '1 hour',10,'OPTIONAL_BOOKING')`, [id, orgs[k], sch[k], program, name, startsIn]);
    return id;
  };
  const student = async (k, given, family) => {
    const id = randomUUID(), pid = await person(k, given, family);
    await admin.query('INSERT INTO hon.student_profiles(id,organization_id,school_id,person_id) VALUES($1,$2,$3,$4)', [id, orgs[k], sch[k], pid]);
    return { id, pid };
  };
  const classBooking = async (k, sessionId, studentId, source) => {
    const id = randomUUID();
    await admin.query(`INSERT INTO hon.class_bookings(id,organization_id,school_id,class_session_id,student_profile_id,booking_kind,status,source)
      VALUES($1,$2,$3,$4,$5,'REGULAR','BOOKED',$6)`, [id, orgs[k], sch[k], sessionId, studentId, source]);
    return id;
  };
  const kids = await session('A', 'Kids Karate');
  const mia = await student('A', 'Mia', 'Lopez');
  const parentBooking = await classBooking('A', kids, mia.id, 'PARENT_APP');
  eq(await whoFor(parentBooking), ['coachA', 'ownerA'], 'a parent-app class booking alerts staff who can read the schedule with the switch on');
  // A parent cancels and books the same class again (0329 re-books the row in place): a new alert for that day.
  await admin.query("UPDATE hon.class_bookings SET status='CANCELLED',cancelled_at=now(),version=version+1 WHERE id=$1", [parentBooking]);
  eq(await whoFor(parentBooking), ['coachA', 'ownerA'], 'cancelling a booking queues nothing more');
  await admin.query("UPDATE hon.class_bookings SET status='BOOKED',cancelled_at=NULL,version=version+1 WHERE id=$1", [parentBooking]);
  eq(await whoFor(parentBooking), ['coachA', 'coachA', 'ownerA', 'ownerA'], 'booking the class again from the parent app alerts again');
  eq((await rows('AND e.record_id=$2 AND e.record_due IS NOT NULL', [parentBooking])).length, 2, 'the re-booking alert carries the day it was made');
  await admin.query("UPDATE hon.class_bookings SET status='CANCELLED',cancelled_at=now(),version=version+1 WHERE id=$1", [parentBooking]);
  await admin.query("UPDATE hon.class_bookings SET status='BOOKED',cancelled_at=NULL,version=version+1 WHERE id=$1", [parentBooking]);
  eq((await rows('AND e.record_id=$2', [parentBooking])).length, 4, 'a second re-booking on the same day is not alerted twice');
  const staffBooking = await classBooking('A', kids, (await student('A', 'Sam', 'Staff')).id, 'STAFF');
  await admin.query("UPDATE hon.class_bookings SET status='CANCELLED',cancelled_at=now(),version=version+1 WHERE id=$1", [staffBooking]);
  await admin.query("UPDATE hon.class_bookings SET status='BOOKED',cancelled_at=NULL,version=version+1 WHERE id=$1", [staffBooking]);
  eq(await whoFor(staffBooking), [], 'a staff booking alerts nobody');
  const bType = randomUUID();
  await admin.query(`INSERT INTO hon.school_booking_types(id,organization_id,school_id,name,template,duration_minutes,spots_per_time,weekly_hours,horizon_days,notice_hours,audience,actor_principal_id)
    VALUES($1,$2,$3,'Parent meeting','PARENT_MEETING',30,1,$5,30,2,'OPEN',$4)`, [bType, orgs.A, sch.A, P('ownerA'), JSON.stringify([{ day: 1, start: '16:00', end: '18:00' }])]);
  const typeBooking = randomUUID();
  await admin.query(`INSERT INTO hon.school_booking_type_bookings(id,type_id,organization_id,school_id,starts_at,ends_at,local_date,local_start,family_name,email,questions,answers,key_hash,payload_hash,code_hash)
    VALUES($1,$2,$3,$4,date_trunc('hour',now()+interval '3 days'),date_trunc('hour',now()+interval '3 days')+interval '30 minutes',current_date+3,'17:00','Kim family','kim@example.test','[]','[]',$5,$6,$7)`,
  [typeBooking, bType, orgs.A, sch.A, hex(), hex(), hex()]);
  eq(await whoFor(typeBooking), ['coachA', 'ownerA'], 'a booking type booking alerts');
  const ev = randomUUID(), slot = randomUUID(), evBooking = randomUUID();
  await admin.query(`INSERT INTO hon.school_events(id,organization_id,school_id,title,local_date,opens_at,closes_at,slot_minutes,spots_per_slot,actor_principal_id)
    VALUES($1,$2,$3,'Open house',current_date+5,'10:00','12:00',30,5,$4)`, [ev, orgs.A, sch.A, P('ownerA')]);
  await admin.query(`INSERT INTO hon.school_event_slots(id,event_id,organization_id,school_id,position,local_start,local_end,starts_at,ends_at)
    VALUES($1,$2,$3,$4,1,'10:00','10:30',date_trunc('hour',now()+interval '5 days'),date_trunc('hour',now()+interval '5 days')+interval '30 minutes')`, [slot, ev, orgs.A, sch.A]);
  await admin.query(`INSERT INTO hon.school_event_bookings(id,event_id,slot_id,organization_id,school_id,family_name,mobile,key_hash,payload_hash,code_hash)
    VALUES($1,$2,$3,$4,$5,'Park family','+13105550123',$6,$7,$8)`, [evBooking, ev, slot, orgs.A, sch.A, hex(), hex(), hex()]);
  eq(await whoFor(evBooking), ['coachA', 'ownerA'], 'an event slot booking alerts');
  ok((await rows("AND e.kind='NEW_BOOKING' AND e.record_id<>$2", [parentBooking])).every((r) => r.record_due === null && r.lead_id === null && r.status === 'QUEUED'), 'booking rows carry the record only');
  const bKids = await session('B', 'Little Dragons');
  const bBooking = await classBooking('B', bKids, (await student('B', 'Ben', 'Bravo')).id, 'PARENT_APP');
  eq(await whoFor(bBooking), ['ownerB'], 'the other school alerts only its own owner');

  // ---------- 3. failed payments ----------
  const payer = await person('A', 'Dana', 'Payer'), account = randomUUID();
  await admin.query('INSERT INTO hon.billing_accounts(id,organization_id,school_id,responsible_person_id) VALUES($1,$2,$3,$4)', [account, orgs.A, sch.A, payer]);
  const cycle = randomUUID();
  const charge = async (by, state = 'PENDING', failure = null, cycleId = cycle) => {
    const id = randomUUID();
    await admin.query(`INSERT INTO hon.school_pay_charge_attempts(id,organization_id,school_id,billing_account_id,cycle_id,plan_id,method_id,connection_id,provider_code,amount_minor,currency,
      state,failure_class,provider_charge_ref,finished_at,created_by_principal_id)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,'STRIPE',12000,'USD',$9,$10,$11,$12,$13)`,
    [id, orgs.A, sch.A, account, cycleId, randomUUID(), randomUUID(), randomUUID(), state, failure,
      state === 'SUCCEEDED' || state === 'PROCESSING' ? `ch_${randomUUID().slice(0, 8)}` : null, ['SUCCEEDED', 'FAILED'].includes(state) ? new Date() : null, by]);
    return id;
  };
  const pending = await charge(P('teacherA'));
  eq(await whoFor(pending), [], 'a pending charge alerts nobody');
  await admin.query("UPDATE hon.school_pay_charge_attempts SET state='FAILED',failure_class='DECLINED',finished_at=now(),version=version+1 WHERE id=$1", [pending]);
  eq(await whoFor(pending), ['ownerA'], 'a charge that fails alerts staff with the switch on and school_pay.read (not the coach, not a teacher who is off)');
  const byOwner = await charge(P('ownerA'), 'FAILED', 'EXPIRED_CARD', randomUUID());
  eq(await whoFor(byOwner), [], 'the person who made the charge is not alerted about it');
  await admin.query("UPDATE hon.school_pay_charge_attempts SET version=version+1 WHERE id=$1", [pending]);
  eq((await rows('AND e.record_id=$2', [pending])).length, 1, 'touching the failed charge again queues nothing more');
  const succeeded = await charge(P('teacherA'), 'SUCCEEDED', null, randomUUID());
  eq(await whoFor(succeeded), [], 'a succeeded charge alerts nobody');

  // ---------- 4. promotions ----------
  const curriculum = randomUUID(), white = randomUUID(), yellow = randomUUID();
  await admin.query(`INSERT INTO hon.curriculum_ranks(id,organization_id,school_id,curriculum_id,name,progression_order) VALUES($1,$3,$4,$5,'White',1),($2,$3,$4,$5,'Yellow',2)`,
    [white, yellow, orgs.A, sch.A, curriculum]);
  const leo = await student('A', 'Leo', 'Kim'), enrollment = randomUUID();
  await admin.query('INSERT INTO hon.student_curriculum_enrollments(id,organization_id,school_id,student_profile_id,curriculum_id,current_rank_id) VALUES($1,$2,$3,$4,$5,$6)',
    [enrollment, orgs.A, sch.A, leo.id, curriculum, white]);
  const decision = randomUUID();
  await admin.query(`INSERT INTO hon.promotion_decisions(id,organization_id,school_id,testing_candidate_id,student_curriculum_enrollment_id,prior_rank_id,target_rank_id)
    VALUES($1,$2,$3,$4,$5,$6,$7)`, [decision, orgs.A, sch.A, randomUUID(), enrollment, white, yellow]);
  eq(await whoFor(decision), [], 'a pending promotion decision alerts nobody');
  await admin.query("UPDATE hon.promotion_decisions SET status='PROMOTED',instructor_principal_id=$2,decided_at=now(),rationale='Ready',version=version+1 WHERE id=$1", [decision, P('ownerA')]);
  eq(await whoFor(decision), ['coachA'], 'a promotion alerts staff with the switch on, never the instructor who decided');
  const direct = randomUUID();
  await admin.query(`INSERT INTO hon.promotion_decisions(id,organization_id,school_id,testing_candidate_id,student_curriculum_enrollment_id,prior_rank_id,target_rank_id,status,instructor_principal_id,decided_at,rationale)
    VALUES($1,$2,$3,$4,$5,$6,$7,'PROMOTED',$8,now(),'Ready')`, [direct, orgs.A, sch.A, randomUUID(), enrollment, null, yellow, P('coachA')]);
  eq(await whoFor(direct), ['ownerA'], 'a decision recorded as PROMOTED at once alerts too (not its instructor)');

  // ---------- 5. expiring memberships ----------
  const plan = randomUUID();
  await admin.query("INSERT INTO hon.membership_plans(id,organization_id,school_id,plan_code,current_version,created_by_principal_id) VALUES($1,$2,$3,'BLACK_BELT_CLUB',1,$4)",
    [plan, orgs.A, sch.A, P('ownerA')]);
  await admin.query(`INSERT INTO hon.membership_plan_versions(plan_id,version,organization_id,school_id,display_name,availability,currency,price_minor,billing_frequency,term_kind,actor_principal_id)
    VALUES($1,1,$2,$3,'Black Belt Club','AVAILABLE','USD',19900,'MONTHLY','OPEN_ENDED',$4)`, [plan, orgs.A, sch.A, P('ownerA')]);
  const membership = async (k, who, endsIn, state = 'ACTIVE', code = 'BLACK_BELT_CLUB') => {
    const id = randomUUID();
    await admin.query(`INSERT INTO hon.memberships(id,organization_id,school_id,billing_account_id,participant_person_id,plan_code,state,term_started_at,term_ends_at)
      VALUES($1,$2,$3,$4,$5,$6,$7,now()-interval '300 days',CASE WHEN $8::text IS NULL THEN NULL ELSE now()+$8::interval END)`, [id, orgs[k], sch[k], account, who, code, state, endsIn]);
    return id;
  };
  const ava = await person('A', 'Ava', 'Ends'), ren = await person('A', 'Ren', 'Renewed'), far = await person('A', 'Far', 'Away');
  const ending = await membership('A', ava, '3 days');
  const renewedOld = await membership('A', ren, '2 days');
  await membership('A', ren, '400 days');
  const later = await membership('A', far, '10 days');
  const frozen = await membership('A', await person('A', 'Fay', 'Frozen'), '2 days', 'FROZEN');
  eq((await rows("AND e.kind='MEMBERSHIP_EXPIRING'")).length, 0, 'nothing is queued for memberships before a sweep');
  const sweep = async () => (await one(admin, 'SELECT hon.staff_alert_sweep_expiring() n')).n;
  eq(await sweep(), 0, 'the sweep waits 15 minutes after the last one');
  await admin.query("UPDATE hon.staff_alert_sweeps SET last_run_at=now()-interval '16 minutes'");
  ok(await sweep() >= 1, 'the sweep runs after 15 minutes');
  eq(await whoFor(ending), ['ownerA'], 'an ACTIVE membership ending within 7 days alerts staff who can read memberships with the switch on');
  const due = (await rows('AND e.record_id=$2', [ending]))[0].record_due;
  ok(due instanceof Date, 'the alert keeps the school-local end date');
  for (const [id, label] of [[renewedOld, 'renewed'], [later, 'ending in 10 days'], [frozen, 'frozen']])
    eq(await whoFor(id), [], `a membership ${label} alerts nobody`);
  await admin.query("UPDATE hon.staff_alert_sweeps SET last_run_at=now()-interval '16 minutes'");
  await sweep();
  eq((await rows('AND e.record_id=$2', [ending])).length, 1, 'a second sweep never repeats the same membership, end date and person');
  // Already-queued memberships are skipped, and one school gets at most 50 per sweep.
  const many = [];
  for (let i = 0; i < 55; i += 1) many.push(await membership('A', await person('A', `Many${i}`, 'Ending'), '4 days'));
  await admin.query("UPDATE hon.staff_alert_sweeps SET last_run_at=now()-interval '16 minutes'");
  eq(await sweep(), 50, 'one sweep queues at most 50 memberships of a school (one owner each), skipping the ones already queued');
  await admin.query("UPDATE hon.staff_alert_sweeps SET last_run_at=now()-interval '16 minutes'");
  eq(await sweep(), 5, 'the next sweep queues the rest');
  eq((await one(admin, "SELECT count(*)::int n FROM hon.staff_alert_emails WHERE kind='MEMBERSHIP_EXPIRING' AND record_id=ANY($1)", [many])).n, 55, 'every one of them is queued once');

  // ---------- 6. claim ----------
  const claim = async (limit = 100) => (await admin.query('SELECT * FROM hon.claim_staff_alert_emails($1,60)', [limit])).rows;
  // Resolve some records before the claim.
  await admin.query("UPDATE hon.school_event_bookings SET status='CANCELLED',cancelled_by='FAMILY',cancelled_at=now(),version=version+1 WHERE id=$1", [evBooking]);
  const resolvedCharge = await charge(P('teacherA'), 'FAILED', 'INSUFFICIENT_FUNDS', randomUUID());
  const resolvedCycle = (await one(admin, 'SELECT cycle_id c FROM hon.school_pay_charge_attempts WHERE id=$1', [resolvedCharge])).c;
  await charge(P('teacherA'), 'SUCCEEDED', null, resolvedCycle);
  await admin.query("UPDATE hon.promotion_decisions SET status='DEFERRED',version=version+1 WHERE id=$1", [direct]);
  await setMine('coachA', 'A', six([T, F, F, F, F, T]));   // coach turns booking alerts off again: OFF
  await admin.query("UPDATE hon.staff_alert_sweeps SET last_run_at=now()");
  const claimed = await claim();
  const settled = Object.fromEntries((await rows("AND e.kind<>'NEW_LEAD' AND e.kind<>'NEW_MESSAGE'")).map((r) => [`${r.record_id}:${r.who}`, r]));
  const st = (id, who) => { const r = settled[`${id}:${who}`]; return r.status === 'SKIPPED' ? r.skip_reason : r.status; };
  eq(st(evBooking, 'ownerA'), 'RESOLVED', 'a cancelled booking is RESOLVED');
  eq(st(parentBooking, 'coachA'), 'OFF', 'a switch turned off is OFF');
  eq(st(parentBooking, 'ownerA'), 'SENDING', 'a live booking alert is claimed');
  eq(st(resolvedCharge, 'ownerA'), 'RESOLVED', 'a failed payment that later succeeded is RESOLVED');
  eq(st(direct, 'ownerA'), 'RESOLVED', 'a reversed promotion is RESOLVED');
  eq(st(ending, 'ownerA'), 'SENDING', 'an expiring membership alert is claimed');
  const byKind = (kind, id) => claimed.find((c) => c.kind === kind && settled[`${id}:ownerA`]?.id === c.email_id);
  const book = byKind('NEW_BOOKING', parentBooking);
  eq([book.subject, book.contact_name, book.source_label, book.open_path], ['New booking: Mia Lopez', 'Mia Lopez', 'Kids Karate', '/staff/schedule'], 'booking subject, name, class and path');
  ok(/ at \d{1,2}:\d{2} (AM|PM)$/.test(book.preview) && book.body.includes('Booked: Kids Karate') && book.body.includes('When: '), 'booking text says what and when (school time)');
  const typeRow = claimed.find((c) => c.email_id === settled[`${typeBooking}:ownerA`].id);
  eq([typeRow.subject, typeRow.source_label], ['New booking: Kim family', 'Parent meeting'], 'booking type uses the family name and type name');
  const pay = byKind('PAYMENT_FAILED', pending);
  eq([pay.subject, pay.source_label, pay.preview, pay.open_path], ['Payment failed: Dana Payer', 'Card declined', '$120.00', '/staff/billing/autopay'], 'failed payment subject, reason, amount and path');
  ok(pay.body.includes('Amount: $120.00') && pay.body.includes('Why: Card declined') && pay.body.includes('failed payment alerts are on'), 'failed payment text');
  const exp = byKind('MEMBERSHIP_EXPIRING', ending);
  eq([exp.subject, exp.source_label, exp.open_path], ['Membership ending soon: Ava Ends', 'Black Belt Club', `/staff/people?person=${ava}`], 'expiring membership subject, plan and path');
  ok(/^Ends \w+, \w+ \d{1,2}$/.test(exp.preview) && exp.body.includes('has not been renewed'), 'expiring membership text says the end date');
  const promo = byKind('PROMOTION', decision) ?? claimed.find((c) => c.kind === 'PROMOTION');
  eq([promo.subject, promo.source_label, promo.preview, promo.open_path], ['Promoted: Leo Kim', 'Yellow', 'Was White', `/staff/people?person=${leo.pid}`], 'promotion subject, belt and path');
  ok(claimed.every((c) => c.recipient_address && c.attempt === 1 && ['Alpha Dojo', 'Bravo Karate'].includes(c.school_name)), 'every claim has an address and attempt 1');
  ok(claimed.every((c) => !/[\u0000-\u0008\u000b-\u001f]/.test(c.subject + c.body)), 'no control characters');
  // A record removed before the claim is GONE.
  const gone = await classBooking('A', await session('A', 'Gone class'), (await student('A', 'Gil', 'Gone')).id, 'PARENT_APP');
  await admin.query('ALTER TABLE hon.class_bookings DISABLE TRIGGER USER');
  await admin.query('DELETE FROM hon.class_bookings WHERE id=$1', [gone]);
  await admin.query('ALTER TABLE hon.class_bookings ENABLE TRIGGER USER');
  for (const { tgname } of (await admin.query("SELECT tgname FROM pg_trigger WHERE tgrelid='hon.class_bookings'::regclass AND NOT tgisinternal AND tgname NOT LIKE 'staff_alert%'")).rows)
    await admin.query(`ALTER TABLE hon.class_bookings DISABLE TRIGGER ${tgname}`);
  await claim();
  eq((await rows('AND e.record_id=$2', [gone])).map((r) => r.skip_reason), ['GONE'], 'a booking removed before the claim is GONE');
  // A membership whose date moved after it was queued is RESOLVED.
  const moving = await membership('A', await person('A', 'Moe', 'Moved'), '4 days');
  await admin.query("UPDATE hon.staff_alert_sweeps SET last_run_at='-infinity'");
  await sweep();
  await admin.query("UPDATE hon.memberships SET term_ends_at=now()+interval '60 days' WHERE id=$1", [moving]);
  await claim();
  eq((await rows('AND e.record_id=$2', [moving])).map((r) => r.skip_reason), ['RESOLVED'], 'a membership extended after the alert was queued is RESOLVED');
  // The claim runs the sweep itself.
  const viaClaim = await membership('A', await person('A', 'Cy', 'Claim'), '1 day');
  await admin.query("UPDATE hon.staff_alert_sweeps SET last_run_at='-infinity'");
  await claim();
  eq((await rows('AND e.record_id=$2', [viaClaim])).map((r) => r.status), ['SENDING'], 'the worker claim runs the sweep and claims what it queued');

  // ---------- 7. hourly budget ----------
  for (let i = 0; i < 62; i += 1) await classBooking('A', kids, (await student('A', `Kid${i}`, 'Burst')).id, 'PARENT_APP');
  const hour = (await one(admin, "SELECT count(*)::int n FROM hon.staff_alert_emails WHERE school_id=$1 AND kind='NEW_BOOKING' AND created_at>now()-interval '1 hour'", [sch.A])).n;
  eq(hour, 60, 'at most 60 booking alerts per school per hour');
  const fresh = await charge(P('teacherA'), 'FAILED', 'OTHER', randomUUID());
  eq(await whoFor(fresh), ['ownerA'], 'a booking burst does not use up the failed-payment budget');

  await admin.query('ROLLBACK');
  console.log(`PASS: staff alert events (0795) - ${passed} assertions`);
} finally {
  await Promise.allSettled([admin.end(), runtime.end(), worker.end()]);
}
