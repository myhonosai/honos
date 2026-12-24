// Staff alert texts (0820), TEST MODE, disposable database only (the 0243 communication delivery fixture).
// It proves: the runtime only reads / sets / verifies its own number, the worker only claims and records, nobody has table
// access; setting a number queues a code text (3 per person, 20 per school per hour), the claim makes the code and keeps only its hash, the code verifies
// (wrong codes counted, 5 tries, expiry) and changing the number clears verification; turning the switch on needs people.read;
// an outside lead queues NEW_LEAD texts only for people on shift (scheduled shift or clocked in) with a verified number and the
// switch on, never for staff-made or imported leads; an outside lead gets one reply check where someone has lead texts on; the sweep marks a lead ANSWERED
// when a person texted, called or changed it (reads, drafts, automations and AI do not count) or closed it, QUIET at night,
// and otherwise queues NO_REPLY for owners only (NO_ONE when none is ready); the claim re-checks age, number, switch, access,
// sender and (NO_REPLY) answered, and builds the text; only the live lease settles; 60 alert texts per school per hour; a broken
// queue never blocks the lead; rows never change once settled and are never deleted; the canonical 011 block passes.
import pg from 'pg';
import assert from 'node:assert/strict';
import { randomUUID, createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';

const { Client } = pg;
for (const key of ['DATABASE_URL', 'HON_RUNTIME_DATABASE_URL', 'HON_COMMUNICATION_WORKER_DATABASE_URL']) {
  if (!process.env[key]) throw new Error(`${key} is required for staff alert text tests.`);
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
const coachRole = randomUUID(), deskRole = randomUUID();
// ownerA: OWNER; coachA / clockA: people.read (coach on a scheduled shift, clock clocked in); offA: people.read, not on shift;
// deskA: conversation.read only; ownerB: the other school's owner.
const humans = Object.fromEntries(['ownerA', 'coachA', 'clockA', 'offA', 'deskA', 'ownerB']
  .map((k) => [k, { id: randomUUID(), user: randomUUID(), subject: `texts-${k}-${randomUUID()}`, email: `${k}-${randomUUID().slice(0, 8)}@example.test` }]));
const P = (k) => humans[k].id;
const PHONE = { ownerA: '+13105550101', coachA: '+13105550102', clockA: '+13105550103', offA: '+13105550104', deskA: '+13105550105', ownerB: '+13105550106' };

await Promise.all([admin.connect(), runtime.connect(), worker.connect()]);
try {
  // ---------- 0. posture ----------
  const has = async (client, sig) => (await one(client, "SELECT has_function_privilege(current_user,$1,'EXECUTE') a", ['hon.' + sig])).a;
  const workerFns = ['claim_staff_alert_texts(integer,integer)', 'record_staff_alert_text_result(uuid,uuid,text,text)'];
  const runtimeFns = ['read_my_staff_alert_phone(text)', 'set_my_staff_alert_phone(text,jsonb,text,uuid,uuid)', 'verify_my_staff_alert_phone(text,jsonb,text,uuid,uuid)'];
  for (const sig of workerFns) { eq(await has(worker, sig), true, `worker runs ${sig}`); eq(await has(runtime, sig), false, `runtime cannot run ${sig}`); }
  for (const sig of runtimeFns) { eq(await has(runtime, sig), true, `runtime runs ${sig}`); eq(await has(worker, sig), false, `worker cannot run ${sig}`); }
  const internal = ['guard_staff_alert_phone()', 'staff_alert_phone_view(uuid)', 'staff_alert_phone_command(text,text,jsonb,text,uuid,uuid)',
    'guard_staff_alert_text()', 'guard_staff_alert_lead_check()', 'staff_alert_on_shift(uuid,uuid,uuid)', 'staff_alert_is_owner(uuid,uuid,uuid)',
    'staff_alert_text_ready(uuid,uuid,uuid)', 'staff_alert_lead_answered(uuid)', 'staff_alert_text_queue(uuid,uuid,text,uuid)', 'staff_alert_text_on_lead()',
    'staff_alert_text_sweep()'];
  for (const sig of internal) {
    eq(await has(runtime, sig), false, `runtime cannot run internal ${sig}`);
    eq(await has(worker, sig), false, `worker cannot run internal ${sig}`);
  }
  for (const sig of [...workerFns, ...runtimeFns, ...internal])
    eq((await one(admin, "SELECT has_function_privilege('public',$1,'EXECUTE') a", ['hon.' + sig])).a, false, `PUBLIC cannot run ${sig}`);
  for (const table of ['hon.staff_alert_phones', 'hon.staff_alert_texts', 'hon.staff_alert_lead_checks']) {
    for (const priv of ['SELECT', 'INSERT', 'UPDATE', 'DELETE']) {
      eq((await one(runtime, 'SELECT has_table_privilege(current_user,$1,$2) a', [table, priv])).a, false, `runtime ${table} ${priv}`);
      eq((await one(worker, 'SELECT has_table_privilege(current_user,$1,$2) a', [table, priv])).a, false, `worker ${table} ${priv}`);
    }
    eq(await one(admin, 'SELECT relrowsecurity r, relforcerowsecurity f FROM pg_class WHERE oid=$1::regclass', [table]), { r: true, f: true }, `${table} forced RLS`);
  }
  const canonical = await readFile(new URL('../../../infra/postgres/011_verify_supabase_hon_runtime.sql', import.meta.url), 'utf8');
  const block = canonical.split('-- Staff alert texts exact verification (0820)')[1]?.split('-- End staff alert texts exact verification.')[0]?.replace(/^[^\n]*\n/, '');
  if (!block) throw new Error('Missing canonical 0820 verification.');
  const runtimeRole = (await one(runtime, 'SELECT current_user r')).r, workerRole = (await one(worker, 'SELECT current_user r')).r;
  const fixtureBlock = block.replaceAll("'hon_runtime'", `'${runtimeRole}'`).replaceAll("'hon_communication_worker'", `'${workerRole}'`);
  await admin.query(fixtureBlock); eq(true, true, 'canonical 011 block passes');
  for (const bad of [`GRANT EXECUTE ON FUNCTION hon.claim_staff_alert_texts(integer,integer) TO ${runtimeRole}`,
    `GRANT SELECT ON hon.staff_alert_phones TO ${workerRole}`, `GRANT EXECUTE ON FUNCTION hon.staff_alert_text_sweep() TO ${workerRole}`]) {
    await admin.query('BEGIN');
    try { await admin.query(bad); await assert.rejects(admin.query(fixtureBlock), /[Ss]taff alert text/, bad); eq(true, true, `canonical block refuses: ${bad.split(' TO ')[0]}`); }
    finally { await admin.query('ROLLBACK'); }
  }
  eq((await worker.query('SELECT * FROM hon.claim_staff_alert_texts(5,60)')).rowCount, 0, 'the worker entry point runs (nothing due)');

  // ---------- fixture (one admin transaction, rolled back at the end) ----------
  await admin.query('BEGIN');
  for (const t of ['organization_entitlements', 'crm_leads', 'people', 'school_text_senders', 'staff_shifts', 'staff_time_entries', 'school_calls', 'communication_messages', 'audit_events']) {
    for (const { conname } of (await admin.query("SELECT conname FROM pg_constraint WHERE conrelid=('hon.'||$1)::regclass AND contype IN ('f','c')", [t])).rows)
      await admin.query(`ALTER TABLE hon.${t} DROP CONSTRAINT ${conname}`);
    for (const { tgname } of (await admin.query("SELECT tgname FROM pg_trigger WHERE tgrelid=('hon.'||$1)::regclass AND NOT tgisinternal AND tgname NOT IN ('staff_alert','staff_alert_text')", [t])).rows)
      await admin.query(`ALTER TABLE hon.${t} DISABLE TRIGGER ${tgname}`);
  }
  for (const [k, h] of Object.entries(humans)) {
    await admin.query('INSERT INTO hon.users(id,external_subject,email,display_name) VALUES($1,$2,$3,$4)', [h.user, h.subject, h.email, 'Fixture person']);
    await admin.query("INSERT INTO hon.principals(id,user_id,principal_type,display_name,is_active) VALUES($1,$2,'HUMAN_USER',$3,true)", [h.id, h.user, k]);
  }
  const bot = randomUUID();
  await admin.query("INSERT INTO hon.principals(id,principal_type,display_name,is_active) VALUES($1,'AUTOMATION','Automations',true)", [bot]);
  for (const k of KEYS) {
    const name = { A: 'Alpha Dojo', B: 'Bravo Karate' }[k];
    await admin.query(`INSERT INTO hon.organizations(id,legal_name,display_name,status,created_at) VALUES($1,$2,$2,'ACTIVE',clock_timestamp())`, [orgs[k], `${name} LLC`]);
    // UTC here; the reply-check cases set the school clock to 2 am and 2 pm explicitly.
    await admin.query(`INSERT INTO hon.schools(id,organization_id,name,slug,timezone,status,created_at) VALUES($1::uuid,$2,$3,$1::text,'UTC','ACTIVE',clock_timestamp())`,
      [sch[k], orgs[k], name]);
    await admin.query("INSERT INTO hon.roles(id,organization_id,code,name,is_system_role) VALUES($1,$2,'OWNER','School Owner',true)", [ownerRole[k], orgs[k]]);
    for (const perm of ['people.read', 'conversation.read'])
      await admin.query('INSERT INTO hon.role_permissions(role_id,organization_id,permission_code) VALUES($1,$2,$3) ON CONFLICT DO NOTHING', [ownerRole[k], orgs[k], perm]);
    await admin.query(`INSERT INTO hon.organization_entitlements(organization_id,tier,status,effective_from,effective_until,version)
      VALUES($1,'COMPLETE','ACTIVE',clock_timestamp()-interval '30 days',NULL,1)`, [orgs[k]]);
  }
  await admin.query("INSERT INTO hon.roles(id,organization_id,code,name,is_system_role) VALUES($1,$2,'COACH','Coach',false),($3,$2,'DESK','Front desk',false)",
    [coachRole, orgs.A, deskRole]);
  await admin.query('INSERT INTO hon.role_permissions(role_id,organization_id,permission_code) VALUES($1,$2,$3),($4,$2,$5)', [coachRole, orgs.A, 'people.read', deskRole, 'conversation.read']);
  for (const [who, k, role] of [['ownerA', 'A', ownerRole.A], ['coachA', 'A', coachRole], ['clockA', 'A', coachRole], ['offA', 'A', coachRole], ['deskA', 'A', deskRole], ['ownerB', 'B', ownerRole.B]]) {
    await admin.query(`INSERT INTO hon.principal_role_grants(organization_id,school_id,principal_id,role_id,granted_by_principal_id,effective_from)
      VALUES($1,$2,$3,$4,$3,clock_timestamp()-interval '1 hour')`, [orgs[k], sch[k], P(who), role]);
  }
  await admin.query(`INSERT INTO hon.school_text_senders(organization_id,school_id,phone_e164,messaging_service_sid,status,mms_converter_confirmed,set_by_principal_id)
    VALUES($1,$2,'+13105559000',$3,'ACTIVE',true,$4)`, [orgs.A, sch.A, `MG${'a'.repeat(32)}`, P('ownerA')]);
  // coachA on a scheduled shift now; clockA clocked in; offA's shift is tomorrow.
  const shift = (who, from, to) => admin.query(`INSERT INTO hon.staff_shifts(organization_id,school_id,principal_id,local_date,start_time,end_time,timezone,starts_at,ends_at,status,created_by_principal_id,updated_by_principal_id)
    VALUES($1,$2,$3,current_date,'00:00','23:59','UTC',${from},${to},'SCHEDULED',$3,$3)`, [orgs.A, sch.A, P(who)]);
  await shift('coachA', "clock_timestamp()-interval '1 hour'", "clock_timestamp()+interval '2 hours'");
  await shift('offA', "clock_timestamp()+interval '20 hours'", "clock_timestamp()+interval '24 hours'");
  await admin.query(`INSERT INTO hon.staff_time_entries(organization_id,school_id,principal_id,local_date,timezone,clock_in_at,origin,created_by_principal_id,updated_by_principal_id)
    VALUES($1,$2,$3,current_date,'UTC',clock_timestamp()-interval '30 minutes','CLOCK',$3,$3)`, [orgs.A, sch.A, P('clockA')]);

  const pipeline = randomUUID(), stage = randomUUID();
  const person = async (k, given, family) => {
    const id = randomUUID();
    await admin.query('INSERT INTO hon.people(id,organization_id,school_id,given_name,family_name) VALUES($1,$2,$3,$4,$5)', [id, orgs[k], sch[k], given, family]);
    return id;
  };
  // ageMinutes > 10 makes the reply check due right away (now() is fixed inside this transaction).
  const lead = async (k, source, { given = 'Jane', family = 'Doe', ageMinutes = 0, attribution = {} } = {}) => {
    const id = randomUUID(), pid = await person(k, given, family);
    await admin.query(`INSERT INTO hon.crm_leads(id,organization_id,school_id,primary_person_id,pipeline_id,pipeline_stage_id,source_code,attribution,created_at)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,now()-make_interval(mins=>$9))`, [id, orgs[k], sch[k], pid, pipeline, stage, source, attribution, ageMinutes]);
    return { id, pid };
  };
  const texts = async (filter = '', params = []) => (await admin.query(`SELECT t.*, (SELECT p.display_name FROM hon.principals p WHERE p.id=t.recipient_principal_id) who
    FROM hon.staff_alert_texts t WHERE t.organization_id = ANY($1::uuid[]) ${filter} ORDER BY t.created_at, who`, [Object.values(orgs), ...params])).rows;
  const whoFor = async (filter, params) => (await texts(filter, params)).map((r) => r.who).sort();

  // ---------- 1. own number ----------
  const ctx = async (who, k) => admin.query(`SELECT set_config('app.hon_organization_id',$1,true),set_config('app.hon_school_id',$2,true),set_config('app.hon_principal_id',$3,true),
    set_config('app.hon_principal_type','HUMAN_USER',true),set_config('app.hon_request_id',$4,true),set_config('app.hon_source','HUMAN_UI',true),
    set_config('app.hon_external_subject',$5,true),set_config('app.hon_action_request_id','',true),set_config('app.hon_delegated_by_principal_id','',true)`,
    [orgs[k], sch[k], P(who), randomUUID(), humans[who].subject]);
  const readMine = async (who, k = 'A') => { await ctx(who, k); return (await one(admin, 'SELECT hon.read_my_staff_alert_phone($1) d', [humans[who].subject])).d; };
  const command = async (fn, who, input, key = randomUUID(), k = 'A') => {
    await ctx(who, k);
    const request = (await one(admin, "SELECT current_setting('app.hon_request_id') r")).r;
    return (await one(admin, `SELECT hon.${fn}($1,$2::jsonb,$3,$4,$4) d`, [humans[who].subject, JSON.stringify(input), key, request])).d;
  };
  const setMine = (who, input, key, k) => command('set_my_staff_alert_phone', who, input, key, k);
  const verifyMine = (who, code, key) => command('verify_my_staff_alert_phone', who, { code }, key);
  const claim = async (limit = 100) => (await admin.query('SELECT * FROM hon.claim_staff_alert_texts($1,60)', [limit])).rows;
  const record = (c, outcome, id = null) => one(admin, 'SELECT * FROM hon.record_staff_alert_text_result($1,$2,$3,$4)', [c.text_id, c.lease_token, outcome, id]);

  eq(await readMine('ownerA'), { phoneE164: null, verified: false, codePending: false, leadTexts: false, canLeads: true, schoolCanText: true, version: 0 }, 'owner starts with no number and texts off');
  eq((await readMine('deskA')).canLeads, false, 'desk cannot turn lead texts on');
  await refuse('42501', () => setMine('deskA', { phoneE164: PHONE.deskA, leadTexts: true }), 'turning lead texts on needs people.read');
  for (const bad of [{ phoneE164: '3105550101', leadTexts: true }, { phoneE164: PHONE.ownerA }, { phoneE164: PHONE.ownerA, leadTexts: true, x: 1 }, { phoneE164: PHONE.ownerA, leadTexts: 'on' }])
    await refuse('22023', () => setMine('ownerA', bad), `closed input ${JSON.stringify(bad)}`);
  const set1 = await setMine('ownerA', { phoneE164: PHONE.ownerA, leadTexts: true }, 'owner-key');
  eq({ codeQueued: set1.codeQueued, replayed: set1.replayed, verified: set1.record.verified, phone: set1.record.phoneE164, on: set1.record.leadTexts, v: set1.record.version },
    { codeQueued: true, replayed: false, verified: false, phone: PHONE.ownerA, on: true, v: 1 }, 'setting a number queues a code');
  eq((await setMine('ownerA', { phoneE164: PHONE.ownerA, leadTexts: true }, 'owner-key')).replayed, true, 'exact replay');
  await refuse('23505', () => setMine('ownerA', { phoneE164: null, leadTexts: false }, 'owner-key'), 'key reuse with other input');
  eq(await whoFor("AND t.kind='VERIFY'"), ['ownerA'], 'one code text queued');
  await refuse('P0001', () => verifyMine('ownerA', '123456'), 'no code until the text is sent');

  // The claim makes the code and keeps only its hash.
  let batch = await claim();
  eq(batch.length, 1, 'the code text is claimed');
  const codeText = batch[0];
  const code = /alert code is (\d{6})\./.exec(codeText.body)?.[1];
  ok(code, `code body: ${codeText.body}`);
  eq({ to: codeText.recipient_address, kind: codeText.kind, service: codeText.sender_service_id, path: codeText.open_path },
    { to: PHONE.ownerA, kind: 'VERIFY', service: `MG${'a'.repeat(32)}`, path: null }, 'code goes to the pending number from the school sender');
  const stored = await one(admin, 'SELECT id, code_hash FROM hon.staff_alert_phones WHERE principal_id=$1', [P('ownerA')]);
  eq(stored.code_hash, createHash('sha256').update(`${stored.id}:${code}`).digest('hex'), 'only the hash is stored');
  eq(await record(codeText, 'ACCEPTED', `SM${'1'.repeat(32)}`), { status: 'SENT', accepted: true }, 'code text SENT');
  eq((await readMine('ownerA')).codePending, true, 'a code is waiting');
  const wrong = code === '000000' ? '000001' : '000000';
  eq((await verifyMine('ownerA', wrong)).codeAccepted, false, 'a wrong code is refused');
  eq((await one(admin, "SELECT result::text r FROM hon.audit_events WHERE action_code='staff.alert_phone.code_wrong' AND actor_principal_id=$1", [P('ownerA')])).r, 'DENIED', 'a wrong code is audited as denied');
  const good = await verifyMine('ownerA', code);
  eq({ ok: good.codeAccepted, verified: good.record.verified, pending: good.record.codePending }, { ok: true, verified: true, pending: false }, 'the right code verifies');
  await refuse('P0001', () => verifyMine('ownerA', code), 'a used code cannot verify again');
  const audit = await one(admin, "SELECT next_state::text s FROM hon.audit_events WHERE action_code='staff.alert_phone.set' AND actor_principal_id=$1", [P('ownerA')]);
  ok(!audit.s.includes('3105550101'), 'the audit row never holds the number');
  eq((await one(admin, "SELECT payload->>'internalOnly' i FROM hon.outbox_events WHERE event_type='staff.alert_phone.verified' AND aggregate_id=$1", [P('ownerA')])).i, 'true', 'outbox event is internal only');

  // Five wrong tries burn the code; three codes an hour.
  await setMine('coachA', { phoneE164: PHONE.coachA, leadTexts: true });
  batch = await claim(); const coachCode = /(\d{6})/.exec(batch[0].body)[1]; await record(batch[0], 'ACCEPTED', `SM${'2'.repeat(32)}`);
  const bad = coachCode === '111111' ? '222222' : '111111';
  for (let i = 0; i < 5; i += 1) eq((await verifyMine('coachA', bad)).codeAccepted, false, `wrong try ${i + 1}`);
  await refuse('P0001', () => verifyMine('coachA', coachCode), 'after five wrong tries the code is gone');
  await setMine('coachA', { phoneE164: PHONE.coachA, leadTexts: true });
  await setMine('coachA', { phoneE164: PHONE.coachA, leadTexts: true });
  await refuse('P0001', () => setMine('coachA', { phoneE164: PHONE.coachA, leadTexts: true }), 'a fourth code within the hour is refused');
  batch = await claim();
  eq(batch.map((b) => b.kind), ['VERIFY', 'VERIFY'], 'both queued code texts are sent; each claim replaces the code');
  const lastCode = /(\d{6})/.exec(batch.at(-1).body)[1];
  for (const b of batch) await record(b, 'ACCEPTED', `SM${randomUUID().replaceAll('-', '')}`);
  eq((await verifyMine('coachA', lastCode)).codeAccepted, true, 'coach verifies with the newest code');
  // clockA and offA verify through the same path.
  for (const who of ['clockA', 'offA']) {
    await setMine(who, { phoneE164: PHONE[who], leadTexts: true });
    const [c] = await claim(); await record(c, 'ACCEPTED', `SM${randomUUID().replaceAll('-', '')}`);
    eq((await verifyMine(who, /(\d{6})/.exec(c.body)[1])).record.verified, true, `${who} verified`);
  }
  // Changing the number clears verification.
  await setMine('offA', { phoneE164: '+13105550199', leadTexts: true });
  eq((await readMine('offA')).verified, false, 'a new number is not verified');
  const [offCode] = await claim(); await record(offCode, 'ACCEPTED', `SM${randomUUID().replaceAll('-', '')}`);
  await verifyMine('offA', /(\d{6})/.exec(offCode.body)[1]);
  await refuse('42501', () => admin.query('DELETE FROM hon.staff_alert_phones WHERE principal_id=$1', [P('offA')]), 'numbers are never deleted');

  // ---------- 2. new lead texts ----------
  const web = await lead('A', 'PUBLIC_API');
  eq(await whoFor("AND t.lead_id=$2 AND t.kind='NEW_LEAD'", [web.id]), ['clockA', 'coachA'], 'a website lead texts the people on shift (scheduled or clocked in), not the owner or offA');
  for (const source of ['ZERNIO_META', 'GOOGLE_ADS', 'WALK_IN_KIOSK', 'FAMILY_APP']) {
    const l = await lead('A', source);
    eq((await texts("AND t.lead_id=$2 AND t.kind='NEW_LEAD'", [l.id])).length, 2, `${source} lead is texted`);
  }
  for (const source of [null, 'IMPORT', 'WALK_IN', 'CONVERSATION_SMS', 'REFERRAL']) {
    const l = await lead('A', source);
    eq((await texts('AND t.lead_id=$2', [l.id])).length, 0, `${source ?? 'staff-made'} lead texts nobody`);
    eq((await one(admin, 'SELECT count(*)::int n FROM hon.staff_alert_lead_checks WHERE lead_id=$1', [l.id])).n, 0, `${source ?? 'staff-made'} lead gets no reply check`);
  }
  const imported = await lead('A', 'GOOGLE_ADS', { attribution: { migration: { batchId: randomUUID(), rowIndex: 1 } } });
  eq((await texts('AND t.lead_id=$2', [imported.id])).length, 0, 'an imported row texts nobody');
  eq((await one(admin, 'SELECT k.status, k.due_at=l.created_at+interval \'10 minutes\' d FROM hon.staff_alert_lead_checks k JOIN hon.crm_leads l ON l.id=k.lead_id WHERE k.lead_id=$1', [web.id])),
    { status: 'PENDING', d: true }, 'an outside lead gets one reply check due 10 minutes later');
  const nobodyOn = await lead('B', 'PUBLIC_API');
  eq((await one(admin, 'SELECT count(*)::int n FROM hon.staff_alert_lead_checks WHERE lead_id=$1', [nobodyOn.id])).n, 0,
    'no reply check at a school where nobody has a confirmed number with lead texts on');
  await setMine('clockA', { phoneE164: PHONE.clockA, leadTexts: false });
  const second = await lead('A', 'PUBLIC_API', { given: 'Sam', family: 'Lee' });
  eq(await whoFor('AND t.lead_id=$2', [second.id]), ['coachA'], 'the switch decides who is texted');
  await setMine('clockA', { phoneE164: PHONE.clockA, leadTexts: true });

  // ---------- 3. reply checks and escalation ----------
  const quietLead = await lead('A', 'PUBLIC_API', { given: 'Night', family: 'Owl', ageMinutes: 11 });
  const unanswered = await lead('A', 'GOOGLE_ADS', { given: 'Ava', family: 'Kim', ageMinutes: 11 });
  const texted = await lead('A', 'PUBLIC_API', { given: 'Tex', family: 'Ted', ageMinutes: 11 });
  const autoTexted = await lead('A', 'PUBLIC_API', { given: 'Auto', family: 'Only', ageMinutes: 11 });
  const drafted = await lead('A', 'PUBLIC_API', { given: 'Draft', family: 'Only', ageMinutes: 11 });
  const called = await lead('A', 'PUBLIC_API', { given: 'Cal', family: 'Led', ageMinutes: 11 });
  const moved = await lead('A', 'PUBLIC_API', { given: 'Mo', family: 'Ved', ageMinutes: 11 });
  const looked = await lead('A', 'PUBLIC_API', { given: 'Lou', family: 'Ked', ageMinutes: 11 });
  const closed = await lead('A', 'PUBLIC_API', { given: 'Clo', family: 'Sed', ageMinutes: 11 });
  const old = await lead('A', 'PUBLIC_API', { given: 'Old', family: 'Lead', ageMinutes: 200 });
  // At school B only someone with no access there has lead texts on: the lead gets a check, but nobody can be texted.
  await admin.query('ALTER TABLE hon.staff_alert_phones DISABLE TRIGGER guarded');
  await admin.query("INSERT INTO hon.staff_alert_phones(organization_id,school_id,principal_id,phone_e164,verified_at,lead_texts) VALUES($1,$2,$3,$4,now(),true)",
    [orgs.B, sch.B, P('deskA'), PHONE.deskA]);
  await admin.query('ALTER TABLE hon.staff_alert_phones ENABLE TRIGGER guarded');
  const bNoOne = await lead('B', 'PUBLIC_API', { given: 'Bee', family: 'Lead', ageMinutes: 11 });
  const message = (pid, by, lifecycle = 'QUEUED') => admin.query(`INSERT INTO hon.communication_messages(organization_id,school_id,recipient_person_id,channel,content,lifecycle,created_by_principal_id,queued_by_principal_id)
    VALUES($1,$2,$3,'SMS','Hi from the dojo',$4,$5,$6)`, [orgs.A, sch.A, pid, lifecycle, by, lifecycle === 'QUEUED' ? by : null]);
  await message(texted.pid, P('deskA'));
  await message(autoTexted.pid, bot);
  await message(drafted.pid, P('deskA'), 'DRAFT');
  await admin.query(`INSERT INTO hon.school_calls(organization_id,school_id,direction,status,school_number_e164,remote_e164,person_id,staff_principal_id)
    VALUES($1,$2,'OUT','COMPLETED','+13105559000','+13105550777',$3,$4)`, [orgs.A, sch.A, called.pid, P('coachA')]);
  const auditLead = (leadId, code) => admin.query(`INSERT INTO hon.audit_events(organization_id,school_id,actor_principal_id,source,action_code,entity_type,entity_id,result,request_id,correlation_id)
    VALUES($1,$2,$3,'HUMAN_UI',$4,'CRM_LEAD',$5,'SUCCEEDED',$6,$6)`, [orgs.A, sch.A, P('coachA'), code, leadId, randomUUID()]);
  await auditLead(moved.id, 'crm.lead.stage.move');
  await auditLead(looked.id, 'crm.lead.read');
  await admin.query("UPDATE hon.crm_leads SET status='WON' WHERE id=$1", [closed.id]);
  // The quiet-hours lead is checked alone first, with school A's clock set to 2 am.
  const offset = (await one(admin, "SELECT extract(hour FROM now() AT TIME ZONE 'UTC')::int h")).h;
  const zoneAt = (hour) => { const diff = ((hour - offset) % 24 + 24) % 24; const n = diff > 12 ? diff - 24 : diff; return n === 0 ? 'UTC' : `Etc/GMT${n > 0 ? '-' : '+'}${Math.abs(n)}`; };
  await admin.query('UPDATE hon.schools SET timezone=$2 WHERE id=$1', [sch.A, zoneAt(2)]);
  await admin.query("ALTER TABLE hon.staff_alert_lead_checks DISABLE TRIGGER guarded");
  await admin.query("UPDATE hon.staff_alert_lead_checks SET due_at=now()+interval '1 day' WHERE lead_id<>$1 AND status='PENDING'", [quietLead.id]);
  await admin.query("ALTER TABLE hon.staff_alert_lead_checks ENABLE TRIGGER guarded");
  const quietBatch = await claim();
  eq((await one(admin, 'SELECT status FROM hon.staff_alert_lead_checks WHERE lead_id=$1', [quietLead.id])).status, 'QUIET', 'no escalation at 2 am school time');
  // Every school checked below is set to 2 pm, so the result never depends on the real hour (UTC night is quiet hours).
  await admin.query('UPDATE hon.schools SET timezone=$2 WHERE id=ANY($1::uuid[])', [Object.values(sch), zoneAt(14)]);
  await admin.query("ALTER TABLE hon.staff_alert_lead_checks DISABLE TRIGGER guarded");
  await admin.query("UPDATE hon.staff_alert_lead_checks k SET due_at=l.created_at+interval '10 minutes' FROM hon.crm_leads l WHERE l.id=k.lead_id AND k.status='PENDING'");
  await admin.query("ALTER TABLE hon.staff_alert_lead_checks ENABLE TRIGGER guarded");
  batch = await claim();
  const check = async (l) => (await one(admin, 'SELECT status FROM hon.staff_alert_lead_checks WHERE lead_id=$1', [l.id])).status;
  eq(await check(unanswered), 'ESCALATED', 'an unanswered lead escalates');
  eq(await whoFor("AND t.kind='NO_REPLY' AND t.lead_id=$2", [unanswered.id]), ['ownerA'], 'escalation texts owners only');
  eq(await check(texted), 'ANSWERED', 'a person texting the lead counts as answered');
  eq(await check(autoTexted), 'ESCALATED', 'an automation text does not count as answered');
  eq(await check(drafted), 'ESCALATED', 'a draft does not count as answered');
  eq(await check(called), 'ANSWERED', 'a call counts as answered');
  eq(await check(moved), 'ANSWERED', 'a stage move counts as answered');
  eq(await check(looked), 'ESCALATED', 'only opening the lead does not count');
  eq(await check(closed), 'ANSWERED', 'a closed lead counts as answered');
  eq(await check(old), 'LATE', 'a lead past two hours is not escalated');
  eq(await check(bNoOne), 'NO_ONE', 'no owner ready: NO_ONE, nothing queued');
  eq(await check(web), 'PENDING', 'a new lead is not checked before 10 minutes');
  await refuse('42501', () => admin.query("UPDATE hon.staff_alert_lead_checks SET status='PENDING',checked_at=NULL WHERE lead_id=$1", [unanswered.id]), 'a check is final');
  const noReply = batch.find((b) => b.kind === 'NO_REPLY' && b.open_path === `/staff/people?person=${unanswered.pid}`);
  ok(noReply && noReply.body === 'HON: Nobody has answered Ava K. yet (Google lead form, 11 min ago) at Alpha Dojo.', `escalation text: ${noReply?.body}`);
  eq(noReply.recipient_address, PHONE.ownerA, 'escalation goes to the owner\'s verified number');
  const newLead = quietBatch.find((b) => b.kind === 'NEW_LEAD' && b.open_path === `/staff/people?person=${web.pid}`);
  eq(newLead.body, 'HON: New lead at Alpha Dojo: Jane D. (Website form). Reply fast:', 'new lead text');

  // ---------- 4. claim re-checks ----------
  const late = await lead('A', 'PUBLIC_API', { given: 'Late', family: 'One' });
  await admin.query("ALTER TABLE hon.staff_alert_texts DISABLE TRIGGER guarded");
  await admin.query("UPDATE hon.staff_alert_texts SET created_at=now()-interval '31 minutes' WHERE lead_id=$1", [late.id]);
  await admin.query("ALTER TABLE hon.staff_alert_texts ENABLE TRIGGER guarded");
  const offLead = await lead('A', 'PUBLIC_API', { given: 'Off', family: 'Lead' });
  await setMine('clockA', { phoneE164: PHONE.clockA, leadTexts: false });
  const goneLead = await lead('A', 'PUBLIC_API', { given: 'Gone', family: 'Lead' });
  await admin.query('DELETE FROM hon.crm_leads WHERE id=$1', [goneLead.id]);
  const noPhoneLead = await lead('A', 'PUBLIC_API', { given: 'No', family: 'Phone' });
  await admin.query('ALTER TABLE hon.staff_alert_texts DISABLE TRIGGER guarded');
  await admin.query("UPDATE hon.staff_alert_texts SET created_at=now()-interval '2 hours' WHERE kind='VERIFY'"); // a new hour for codes
  await admin.query('ALTER TABLE hon.staff_alert_texts ENABLE TRIGGER guarded');
  await setMine('coachA', { phoneE164: '+13105550222', leadTexts: true });
  batch = await claim();
  const skipped = async (l) => (await texts("AND t.lead_id=$2 AND t.status='SKIPPED'", [l.id])).map((r) => `${r.who}:${r.skip_reason}`).sort();
  eq(await skipped(late), ['clockA:LATE', 'coachA:LATE'], 'alerts older than 30 minutes are LATE');
  eq(await skipped(offLead), ['clockA:OFF', 'coachA:NO_PHONE'], 'switch turned off before the send: OFF; number changed: NO_PHONE');
  eq(await skipped(goneLead), ['coachA:GONE'], 'a removed lead: GONE');
  eq(await skipped(noPhoneLead), ['coachA:NO_PHONE'], 'a changed (unverified) number: NO_PHONE');
  const escalated2 = await lead('A', 'PUBLIC_API', { given: 'Esc', family: 'Two', ageMinutes: 11 });
  await claim(); // sweep queues NO_REPLY and claims it
  const answeredLater = await lead('A', 'PUBLIC_API', { given: 'Ans', family: 'Later', ageMinutes: 11 });
  await admin.query("ALTER TABLE hon.staff_alert_lead_checks DISABLE TRIGGER guarded");
  await admin.query("UPDATE hon.staff_alert_lead_checks SET due_at=now()+interval '1 hour' WHERE lead_id=$1", [answeredLater.id]);
  await admin.query("ALTER TABLE hon.staff_alert_lead_checks ENABLE TRIGGER guarded");
  await admin.query("SELECT hon.staff_alert_text_queue($1,$2,'NO_REPLY',$3)", [orgs.A, sch.A, answeredLater.id]);
  await message(answeredLater.pid, P('deskA'));
  await claim();
  eq(await skipped(answeredLater), ['ownerA:ANSWERED'], 'a NO_REPLY text is dropped when someone answered before the send');
  eq((await texts("AND t.lead_id=$2 AND t.kind='NO_REPLY'", [escalated2.id])).length, 1, 'escalation is queued once per lead and owner');
  await setMine('clockA', { phoneE164: PHONE.clockA, leadTexts: true });
  await admin.query("UPDATE hon.school_text_senders SET status='DISABLED' WHERE school_id=$1", [sch.A]);
  eq((await readMine('clockA')).schoolCanText, false, 'the read says the school has no active number');
  const noSender = await lead('A', 'PUBLIC_API', { given: 'No', family: 'Sender' });
  await claim();
  eq(await skipped(noSender), ['clockA:NO_SENDER'], 'no ACTIVE school number: NO_SENDER');
  await admin.query("UPDATE hon.school_text_senders SET status='ACTIVE' WHERE school_id=$1", [sch.A]);

  // ---------- 5. settle ----------
  const forLead = async (l) => (await claim()).find((b) => b.open_path === `/staff/people?person=${l.pid}`);
  const s1 = await forLead(await lead('A', 'PUBLIC_API', { given: 'Set', family: 'Tle' }));
  const s2 = await forLead(await lead('A', 'PUBLIC_API', { given: 'Set', family: 'Two' }));
  eq(await record(s1, 'RETRYABLE'), { status: 'QUEUED', accepted: true }, 'retryable -> QUEUED with backoff');
  eq(await record(s1, 'ACCEPTED', `SM${'3'.repeat(32)}`), { status: 'QUEUED', accepted: false }, 'a second answer on an old lease is not recorded');
  await refuse('22023', () => record(s2, 'ACCEPTED'), 'accepted needs a provider id');
  await admin.query('ALTER TABLE hon.staff_alert_texts DISABLE TRIGGER guarded');
  await admin.query("UPDATE hon.staff_alert_texts SET lease_expires_at=now()-interval '1 second' WHERE id=$1", [s2.text_id]);
  await admin.query('ALTER TABLE hon.staff_alert_texts ENABLE TRIGGER guarded');
  eq(await record(s2, 'ACCEPTED', `SM${'4'.repeat(32)}`), { status: 'UNKNOWN', accepted: false }, 'an expired lease is UNKNOWN, never resent');
  await refuse('42501', () => admin.query("UPDATE hon.staff_alert_texts SET status='QUEUED' WHERE id=$1", [s2.text_id]), 'settled rows never change');
  await refuse('42501', () => admin.query('DELETE FROM hon.staff_alert_texts WHERE id=$1', [s2.text_id]), 'rows are never deleted');

  // ---------- 6. limits and resilience ----------
  for (let i = 0; i < 40; i += 1) await lead('A', 'PUBLIC_API', { given: `Burst${i}`, family: 'Lead' });
  eq((await one(admin, "SELECT count(*)::int n FROM hon.staff_alert_texts WHERE school_id=$1 AND kind<>'VERIFY' AND created_at>now()-interval '1 hour'", [sch.A])).n, 60,
    'at most 60 alert texts per school per hour');
  // Code texts: at most 20 per school per hour, whoever asks (each person still at most 3).
  await admin.query("ALTER TABLE hon.staff_alert_texts DISABLE TRIGGER guarded; UPDATE hon.staff_alert_texts SET created_at=now()-interval '2 hours' WHERE kind='VERIFY'; ALTER TABLE hon.staff_alert_texts ENABLE TRIGGER guarded");
  await admin.query("INSERT INTO hon.staff_alert_texts(organization_id,school_id,recipient_principal_id,kind,status,skip_reason,created_at) SELECT $1,$2,$3,'VERIFY','SKIPPED','LATE',now() FROM generate_series(1,20)", [orgs.A, sch.A, P('ownerA')]);
  await refuse('P0001', () => setMine('coachA', { phoneE164: '+13105550199', leadTexts: true }), 'a 21st code text at the school within the hour is refused');
  await admin.query("SAVEPOINT broken; ALTER TABLE hon.staff_alert_texts ADD CONSTRAINT fixture_broken CHECK (kind='NONE') NOT VALID");
  const survived = await lead('B', 'PUBLIC_API', { given: 'Still', family: 'Here' });
  eq((await one(admin, 'SELECT count(*)::int n FROM hon.crm_leads WHERE id=$1', [survived.id])).n, 1, 'a failing text queue never blocks the lead');
  await admin.query('ROLLBACK TO SAVEPOINT broken');

  await admin.query('ROLLBACK');
  console.log(`PASS: staff alert texts (0820) - ${passed} assertions`);
} finally {
  await Promise.allSettled([admin.end(), runtime.end(), worker.end()]);
}
