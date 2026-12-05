// Trial emails TE1 (0744), TEST MODE, disposable database only (the 0243 communication delivery fixture).
// It proves: the HQ switch starts off and only the HQ owner changes it (versioned, exact-request idempotent); HQ people
// holding ONBOARDING read it, other HQ people and school staff cannot; while off the worker writes nothing; when on, each
// (trial, school, step) is recorded exactly once: due steps become one QUEUED ONBOARDING email per school (subject,
// trial_email_step, counts only, the founding owner's language) with one delivery per reachable owner, and LATE, PAID,
// ENDED, INACTIVE and NO_RECIPIENT are recorded as skips without a message; the claim hands the subject and body to the
// sender; records are append-only; the runtime and the worker each run only their own function and no table; the canonical
// 011 block passes and refuses an extra grant.
import pg from 'pg';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';

const { Client } = pg;
for (const key of ['DATABASE_URL', 'HON_RUNTIME_DATABASE_URL', 'HON_COMMUNICATION_WORKER_DATABASE_URL']) {
  if (!process.env[key]) throw new Error(`${key} is required for HQ trial email tests.`);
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
  try { await work(); } catch (error) { assert.equal(error?.code, code, `${message}: ${error?.message}`); passed += 1; return; }
  assert.fail(`${message}: expected ${code}`);
}
const K = () => randomUUID();
const KEYS = ['A', 'B', 'C', 'D', 'E', 'F'];
const orgs = Object.fromEntries(KEYS.map((k) => [k, randomUUID()]));
const sch = Object.fromEntries(KEYS.map((k) => [k, randomUUID()]));
const roles = Object.fromEntries(KEYS.map((k) => [k, randomUUID()]));
const humans = Object.fromEntries(['hqOwner', 'supportOp', 'marketingOp', 'ownerA', 'ownerA2', 'ownerB', 'ownerC', 'ownerD', 'ownerE', 'ownerF']
  .map((k) => [k, { id: randomUUID(), user: randomUUID(), subject: `trialmail-${k}-${randomUUID()}`, email: `${k}-${randomUUID().slice(0, 8)}@example.test` }]));
const H = (k) => humans[k].subject, P = (k) => humans[k].id;
const one = async (client, sql, params) => (await client.query(sql, params)).rows[0];
const call = async (fn, args, types) => (await one(runtime, `SELECT hon.${fn}(${args.map((_, i) => `$${i + 1}${types?.[i] ?? ''}`).join(',')}) AS d`, args)).d;
const CMD = ['', '::jsonb', '::uuid', '::uuid', '::uuid'];
const setSwitch = (who, input, key = K()) => call('set_hq_trial_emails', [H(who), JSON.stringify(input), key, K(), K()], CMD);
const read = (who) => call('read_hq_trial_emails', [H(who)]);
const queue = async (limit = 200) => (await one(worker, 'SELECT hon.queue_due_hq_trial_emails($1) d', [limit])).d;
const mine = async () => (await admin.query(`SELECT e.*, m.subject, m.content, m.purpose, m.channel, m.trial_email_step, m.created_by
  FROM hon.hq_trial_emails e LEFT JOIN hon.hq_messages m ON m.id = e.message_id WHERE e.organization_id = ANY($1::uuid[]) ORDER BY e.school_id, e.due_at`,
  [Object.values(orgs)])).rows;

async function cleanup() {
  await admin.query('ROLLBACK').catch(() => {});
  await admin.query('BEGIN');
  try {
    const os = Object.values(orgs);
    const us0 = Object.values(humans).map((h) => h.user), ps0 = Object.values(humans).map((h) => h.id);
    const guarded = ['hq_trial_emails', 'hq_trial_email_requests', 'hq_trial_email_settings', 'hq_message_delivery_events', 'hq_message_deliveries',
      'hq_messages', 'hq_contact_preferences', 'hq_communication_requests', 'hq_communication_senders', 'user_language_preferences'];
    for (const t of guarded) await admin.query(`ALTER TABLE hon.${t} DISABLE TRIGGER USER`);
    await admin.query(`DELETE FROM hon.hq_message_delivery_events WHERE delivery_id IN (SELECT id FROM hon.hq_message_deliveries WHERE organization_id=ANY($1::uuid[]))`, [os]);
    for (const t of ['hq_trial_emails', 'hq_message_deliveries', 'hq_messages']) await admin.query(`DELETE FROM hon.${t} WHERE organization_id=ANY($1::uuid[])`, [os]);
    await admin.query('DELETE FROM hon.hq_trial_email_requests WHERE actor_principal_id=ANY($1::uuid[])', [ps0]);
    await admin.query('DELETE FROM hon.hq_contact_preferences WHERE user_id=ANY($1::uuid[])', [us0]);
    await admin.query('DELETE FROM hon.hq_communication_requests WHERE actor_principal_id=ANY($1::uuid[])', [ps0]);
    await admin.query('DELETE FROM hon.hq_communication_senders WHERE created_by=ANY($1::uuid[]) OR retired_by=ANY($1::uuid[])', [ps0]);
    await admin.query("UPDATE hon.hq_trial_email_settings SET enabled=false, version=1, updated_by=NULL WHERE id=1");
    for (const t of ['organization_entitlements', 'school_language_defaults', 'audit_events'])
      await admin.query(`DELETE FROM hon.${t} WHERE organization_id=ANY($1::uuid[])`, [os]);
    const us = Object.values(humans).map((h) => h.user), ps = Object.values(humans).map((h) => h.id);
    await admin.query('DELETE FROM hon.user_language_preferences WHERE user_id=ANY($1::uuid[])', [us]);
    for (const t of ['principal_role_grants', 'roles', 'schools']) await admin.query(`DELETE FROM hon.${t} WHERE organization_id=ANY($1::uuid[])`, [os]);
    await admin.query('DELETE FROM hon.organizations WHERE id=ANY($1::uuid[])', [os]);
    await admin.query('DELETE FROM hon.hq_operator_grants WHERE principal_id=ANY($1::uuid[])', [ps]);
    await admin.query('DELETE FROM hon.principals WHERE id=ANY($1::uuid[])', [ps]);
    await admin.query('DELETE FROM hon.users WHERE id=ANY($1::uuid[])', [us]);
    for (const t of guarded) await admin.query(`ALTER TABLE hon.${t} ENABLE TRIGGER USER`);
    await admin.query('COMMIT');
  } catch (error) { await admin.query('ROLLBACK'); throw error; }
}

await Promise.all([admin.connect(), runtime.connect(), worker.connect()]);
try {
  // ---------- 0. posture ----------
  const has = async (client, sig) => (await one(client, "SELECT has_function_privilege(current_user,$1,'EXECUTE') a", ['hon.' + sig])).a;
  for (const sig of ['read_hq_trial_emails(text)', 'set_hq_trial_emails(text,jsonb,uuid,uuid,uuid)']) {
    eq(await has(runtime, sig), true, `runtime runs ${sig}`);
    eq(await has(worker, sig), false, `worker cannot run ${sig}`);
  }
  eq(await has(worker, 'queue_due_hq_trial_emails(integer)'), true, 'worker queues due steps');
  eq(await has(runtime, 'queue_due_hq_trial_emails(integer)'), false, 'runtime cannot queue');
  for (const sig of ['hq_trial_email_facts(uuid,uuid,timestamptz,timestamptz)', 'hq_trial_email_render(text,text,text,jsonb,date)',
    'hq_trial_email_language(uuid,uuid)', 'hq_trial_email_settings_json(hon.hq_trial_email_settings)', 'guard_hq_trial_email_settings()',
    'queue_due_hq_trial_emails(integer)', 'read_hq_trial_emails(text)', 'set_hq_trial_emails(text,jsonb,uuid,uuid,uuid)']) {
    eq((await one(admin, "SELECT has_function_privilege('public',$1,'EXECUTE') a", ['hon.' + sig])).a, false, `PUBLIC cannot run ${sig}`);
    if (!sig.startsWith('queue') && !sig.startsWith('read') && !sig.startsWith('set')) {
      eq(await has(runtime, sig), false, `runtime cannot run internal ${sig}`);
      eq(await has(worker, sig), false, `worker cannot run internal ${sig}`);
    }
  }
  for (const t of ['hq_trial_email_settings', 'hq_trial_email_requests', 'hq_trial_emails']) {
    for (const priv of ['SELECT', 'INSERT', 'UPDATE', 'DELETE']) {
      eq((await one(runtime, 'SELECT has_table_privilege(current_user,$1,$2) a', ['hon.' + t, priv])).a, false, `runtime ${t} ${priv}`);
      eq((await one(worker, 'SELECT has_table_privilege(current_user,$1,$2) a', ['hon.' + t, priv])).a, false, `worker ${t} ${priv}`);
    }
    eq(await one(admin, 'SELECT relrowsecurity r, relforcerowsecurity f FROM pg_class WHERE oid=$1::regclass', ['hon.' + t]), { r: true, f: true }, `${t} forced RLS`);
  }
  const canonical = await readFile(new URL('../../../infra/postgres/011_verify_supabase_hon_runtime.sql', import.meta.url), 'utf8');
  const block = canonical.split('-- HQ trial emails exact verification (0744)')[1]?.split('-- End HQ trial emails exact verification.')[0]
    ?.replace(/^[^\n]*\n/, '');
  if (!block) throw new Error('Missing canonical 0744 verification.');
  const runtimeRole = (await one(runtime, 'SELECT current_user r')).r, workerRole = (await one(worker, 'SELECT current_user r')).r;
  const fixtureBlock = block.replaceAll("'hon_runtime'", `'${runtimeRole}'`).replaceAll("'hon_communication_worker'", `'${workerRole}'`);
  await admin.query(fixtureBlock); eq(true, true, 'canonical 011 block passes');
  for (const bad of [`GRANT EXECUTE ON FUNCTION hon.queue_due_hq_trial_emails(integer) TO ${runtimeRole}`,
    `GRANT SELECT ON hon.hq_trial_emails TO ${runtimeRole}`, `GRANT EXECUTE ON FUNCTION hon.hq_trial_email_facts(uuid,uuid,timestamptz,timestamptz) TO ${workerRole}`]) {
    await admin.query('BEGIN');
    try { await admin.query(bad); await assert.rejects(admin.query(fixtureBlock), /trial email/); eq(true, true, `canonical block refuses: ${bad.split(' TO ')[0]}`); }
    finally { await admin.query('ROLLBACK'); }
  }
  await cleanup();

  // ---------- fixture ----------
  // A: trial started 1 hour ago (DAY0 due), Korean founding owner, second owner opted out of HQ email.
  // B: started 2.5 days ago: DAY0 is LATE, DAY2 is due.  C: started 10.2 days ago, already subscribed: DAY10 PAID, earlier LATE.
  // D: started 1 hour ago but the trial no longer owns the entitlement: DAY0 ENDED.  E: only owner opted out: NO_RECIPIENT.
  // F: school suspended: INACTIVE.
  await admin.query('BEGIN');
  for (const [k, h] of Object.entries(humans)) {
    const name = { ownerA: 'Avery Stone', ownerB: 'Blake Park' }[k] ?? 'Fixture person';
    await admin.query('INSERT INTO hon.users(id,external_subject,email,display_name) VALUES($1,$2,$3,$4)', [h.user, h.subject, h.email, name]);
    await admin.query("INSERT INTO hon.principals(id,user_id,principal_type,display_name,is_active) VALUES($1,$2,'HUMAN_USER',$3,true)", [h.id, h.user, name]);
  }
  const grant = "INSERT INTO hon.hq_operator_grants(principal_id,hq_role,permission_codes,effective_from) VALUES($1,$2,$3,clock_timestamp()-interval '1 hour')";
  await admin.query(grant, [P('hqOwner'), 'HON_HQ_OWNER', '{}']);
  await admin.query(grant, [P('supportOp'), 'HON_HQ_SUPPORT', '{hq.support.manage,hq.onboarding.manage}']);
  await admin.query(grant, [P('marketingOp'), 'HON_HQ_OPERATOR', '{hq.marketing.manage}']);
  const rows = { A: ['Alpha Dojo', 'ACTIVE', '1 hour'], B: ['Bravo Martial Arts', 'ACTIVE', '60 hours'], C: ['Charlie Karate', 'ACTIVE', '245 hours'],
    D: ['Delta Taekwondo', 'ACTIVE', '1 hour'], E: ['Echo Jiu Jitsu', 'ACTIVE', '1 hour'], F: ['Foxtrot Kickboxing', 'SUSPENDED', '1 hour'] };
  for (const k of KEYS) {
    const [name, status] = rows[k];
    await admin.query(`INSERT INTO hon.organizations(id,legal_name,display_name,status,created_at) VALUES($1,$2,$2,'ACTIVE',clock_timestamp())`, [orgs[k], `${name} LLC`]);
    await admin.query(`INSERT INTO hon.schools(id,organization_id,name,slug,timezone,status,created_at) VALUES($1::uuid,$2,$3,$1::text,'America/Los_Angeles',$4,clock_timestamp())`,
      [sch[k], orgs[k], name, status]);
    await admin.query("INSERT INTO hon.roles(id,organization_id,code,name,is_system_role) VALUES($1,$2,'OWNER','School Owner',true)", [roles[k], orgs[k]]);
  }
  for (const [who, k] of [['ownerA', 'A'], ['ownerA2', 'A'], ['ownerB', 'B'], ['ownerC', 'C'], ['ownerD', 'D'], ['ownerE', 'E'], ['ownerF', 'F']]) {
    await admin.query(`INSERT INTO hon.principal_role_grants(organization_id,school_id,principal_id,role_id,granted_by_principal_id,effective_from)
      VALUES($1,$2,$3,$4,$3,clock_timestamp()-interval '1 hour')`, [orgs[k], sch[k], P(who), roles[k]]);
  }
  for (const who of ['ownerA2', 'ownerE']) {
    await admin.query("INSERT INTO hon.hq_contact_preferences(user_id,channel,status,source,captured_at) VALUES($1,'EMAIL','OPTED_OUT','RECIPIENT',clock_timestamp())", [humans[who].user]);
  }
  await admin.query("INSERT INTO hon.user_language_preferences(user_id,language,version,created_at,updated_at) VALUES($1,'ko',1,now(),now())", [humans.ownerA.user]);
  await admin.query('COMMIT');

  // ---------- 1. the switch ----------
  let view = await read('hqOwner');
  eq(view.settings.enabled, false, 'the switch starts off');
  eq(view.canChange, true, 'the HQ owner can change it');
  eq(view.previews.length, 15, 'five previews in each of three languages');
  ok(view.previews.every((p) => p.subject.length > 0 && p.body.length > 0 && p.body.includes('Sample Martial Arts')), 'previews are filled with the sample school');
  eq((await read('supportOp')).canChange, false, 'an HQ person holding ONBOARDING reads but cannot change');
  await refuse('42501', () => read('marketingOp'), 'HQ people without ONBOARDING cannot read');
  await refuse('42501', () => read('ownerA'), 'a school owner cannot read');
  await refuse('42501', () => setSwitch('supportOp', { enabled: true, expectedVersion: 1 }), 'only the HQ owner turns it on');
  await refuse('22023', () => setSwitch('hqOwner', { enabled: 'yes', expectedVersion: 1 }), 'enabled must be a boolean');
  await refuse('22023', () => setSwitch('hqOwner', { enabled: true, expectedVersion: 1, extra: 1 }), 'closed input');
  await refuse('40001', () => setSwitch('hqOwner', { enabled: true, expectedVersion: 7 }), 'stale version');

  // While off nothing is written.
  eq(await queue(), { queued: 0, skipped: 0, enabled: false }, 'the worker writes nothing while off');
  eq((await mine()).length, 0, 'no records while off');

  const key = K();
  const on = await setSwitch('hqOwner', { enabled: true, expectedVersion: 1 }, key);
  eq([on.settings.enabled, on.settings.version, on.replayed], [true, 2, false], 'the HQ owner turns it on');
  eq((await setSwitch('hqOwner', { enabled: true, expectedVersion: 1 }, key)).replayed, true, 'the same request replays');
  await refuse('23505', () => setSwitch('hqOwner', { enabled: false, expectedVersion: 1 }, key), 'a reused key with another request is refused');

  // ---------- 2. queue ----------
  // The trial, entitlement and subscription records are written straight into their tables inside one admin transaction
  // that is rolled back at the end; their foreign keys and guard triggers are lifted inside it only (the sign-up and billing
  // paths that write them are proven elsewhere). Every CHECK constraint still holds. The worker function runs on the same
  // connection (its EXECUTE posture is proven above).
  await admin.query('BEGIN');
  for (const t of ['hon_os_trial_enrollments', 'saas_subscriptions', 'organization_entitlements']) {
    for (const { conname } of (await admin.query("SELECT conname FROM pg_constraint WHERE conrelid=('hon.'||$1)::regclass AND contype='f'", [t])).rows)
      await admin.query(`ALTER TABLE hon.${t} DROP CONSTRAINT ${conname}`);
    await admin.query(`ALTER TABLE hon.${t} DISABLE TRIGGER USER`);
  }
  const ago = { A: '1 hour', B: '60 hours', C: '245 hours', D: '1 hour', E: '1 hour', F: '1 hour' };
  for (const k of KEYS) {
    await admin.query(`INSERT INTO hon.organization_entitlements(organization_id,tier,status,effective_from,effective_until,version)
      VALUES($1,'COMPLETE','ACTIVE',date_trunc('second',clock_timestamp())-$2::interval,date_trunc('second',clock_timestamp())-$2::interval+interval '14 days',$3)`,
      [orgs[k], ago[k], k === 'D' ? 3 : 2]);
    await admin.query(`INSERT INTO hon.hon_os_trial_enrollments(organization_id,school_id,registration_id,campaign_id,campaign_version_id,publication_id,
      policy_decision_id,capability_profile,duration_days,terms_reference,starts_at,ends_at,prior_entitlement,granted_entitlement_version,
      enrolled_by_principal_id,subject,idempotency_key,program_status,ai_budget)
      SELECT $1,$2,gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),'COMPLETE',14,'fixture',
        e.effective_from,e.effective_from+interval '14 days','{}'::jsonb,2,$3,$4,gen_random_uuid(),'OPEN','null'::jsonb
      FROM hon.organization_entitlements e WHERE e.organization_id=$1`, [orgs[k], sch[k], P('owner' + k), H('owner' + k)]);
  }
  await admin.query(`INSERT INTO hon.saas_subscriptions(organization_id,source,plan_code,entitlement_tier,billing_interval,entitlement_version_at_record,
    status,status_reason,version,created_by_principal_id,created_at,updated_at,service_started_at)
    VALUES($1,'LEGACY_ENTITLEMENT','COMPLETE','COMPLETE','NONE',2,'IN_SERVICE','SERVICE_STARTED',1,$2,now(),now(),now())`, [orgs.C, P('hqOwner')]);
  const queueTx = async (limit = 200) => (await one(admin, 'SELECT hon.queue_due_hq_trial_emails($1) d', [limit])).d;
  const refuseTx = async (code, sql, params, message) => {
    await admin.query('SAVEPOINT r');
    try { await refuse(code, () => admin.query(sql, params), message); } finally { await admin.query('ROLLBACK TO SAVEPOINT r'); }
  };
  await queueTx();
  const recs = await mine();
  const by = (k, step) => recs.find((r) => r.school_id === sch[k] && r.step === step);
  eq(recs.filter((r) => r.school_id === sch.A).map((r) => [r.step, r.status]), [['DAY0', 'QUEUED']], 'Alpha: only DAY0 is due');
  const a0 = by('A', 'DAY0');
  eq([a0.purpose, a0.channel, a0.trial_email_step, a0.language, a0.recipient_count, a0.created_by], ['ONBOARDING', 'EMAIL', 'DAY0', 'ko', 1, P('hqOwner')],
    'Alpha DAY0 is an ONBOARDING email in the founding owner\'s language, from the HQ owner who turned it on');
  eq(a0.subject, 'HON OS에 오신 것을 환영합니다, Alpha Dojo', 'Korean subject with the school name');
  ok(a0.content.includes('Alpha Dojo') && !a0.content.includes('Avery') && !a0.content.includes('@'), 'counts and the school name only, no person or address');
  eq(Object.keys(a0.facts).sort(), ['checkIns', 'classes', 'leads', 'messagesSent', 'newLeads', 'plans', 'programs', 'questions', 'students', 'trialClasses'], 'facts are counts');
  const deliveries = (await admin.query('SELECT recipient_principal_id, channel, status FROM hon.hq_message_deliveries WHERE message_id=$1', [a0.message_id])).rows;
  eq(deliveries, [{ recipient_principal_id: P('ownerA'), channel: 'EMAIL', status: 'PENDING' }], 'one delivery to the owner who has not opted out');
  eq(recs.filter((r) => r.school_id === sch.B).map((r) => [r.step, r.status, r.skip_reason]), [['DAY0', 'SKIPPED', 'LATE'], ['DAY2', 'QUEUED', null]],
    'Bravo: DAY0 more than 36 hours late is skipped, DAY2 is queued');
  eq(by('B', 'DAY2').subject, 'Bring your students over', 'English by default');
  ok(by('B', 'DAY2').content.includes('Bravo Martial Arts has no students in HON yet'), 'DAY2 shows the school\'s own student count');
  eq(recs.filter((r) => r.school_id === sch.C).map((r) => [r.step, r.skip_reason]), [['DAY0', 'LATE'], ['DAY2', 'LATE'], ['DAY5', 'LATE'], ['DAY10', 'PAID']],
    'Charlie: already subscribed, DAY10 is PAID');
  eq([by('D', 'DAY0').skip_reason, by('E', 'DAY0').skip_reason, by('F', 'DAY0').skip_reason], ['ENDED', 'NO_RECIPIENT', 'INACTIVE'],
    'ended trial, no reachable owner and suspended school are skipped');
  ok(recs.filter((r) => r.status === 'SKIPPED').every((r) => r.message_id === null && r.recipient_count === 0), 'a skip writes no message');

  // Once only.
  eq(await queueTx(), { queued: 0, skipped: 0, enabled: true }, 'running again writes nothing new');
  eq((await mine()).length, recs.length, 'each step is recorded once');

  // ---------- 3. the sender gets the subject and body ----------
  const sender = await one(admin, "SELECT id FROM hon.hq_communication_senders WHERE channel='EMAIL' AND status='ACTIVE'");
  if (!sender) await admin.query(`INSERT INTO hon.hq_communication_senders(channel,status,email_from,email_display_name,created_by,created_at)
    VALUES('EMAIL','ACTIVE','hq@example.test','HON OS',$1,clock_timestamp())`, [P('hqOwner')]);
  const claimed = (await admin.query("SELECT * FROM hon.claim_hq_message_deliveries(ARRAY['EMAIL'],100,60)")).rows
    .filter((c) => [a0.message_id, by('B', 'DAY2').message_id].includes(c.message_id));
  eq(claimed.length, 2, 'both trial emails are claimed');
  ok(claimed.every((c) => c.subject && c.content && c.purpose === 'ONBOARDING' && c.blast_id === null), 'the claim returns subject, body and purpose');

  // ---------- 4. evidence ----------
  await refuseTx('42501', "UPDATE hon.hq_trial_emails SET status='SKIPPED', skip_reason='LATE', message_id=NULL WHERE id=$1", [a0.id], 'records are append-only');
  await refuseTx('42501', 'DELETE FROM hon.hq_trial_emails WHERE id=$1', [a0.id], 'records are never deleted');
  await refuseTx('42501', 'DELETE FROM hon.hq_trial_email_settings', [], 'the switch is never deleted');
  await refuseTx('23514', `INSERT INTO hon.hq_messages(organization_id,school_id,purpose,channel,content,subject,trial_email_step,status,created_by,created_at,updated_at)
    VALUES($1,$2,'SUPPORT','EMAIL','x','y','DAY0','DRAFT',$3,now(),now())`, [orgs.A, sch.A, P('hqOwner')], 'a trial email is only ONBOARDING');
  view = (await one(admin, 'SELECT hon.read_hq_trial_emails($1) d', [H('supportOp')])).d;
  ok(view.recent.some((r) => r.schoolName === 'Alpha Dojo' && r.step === 'DAY0' && r.status === 'QUEUED'), 'HQ sees the recent records');
  await admin.query('ROLLBACK');

  // Off again: nothing more is queued.
  const off = await setSwitch('hqOwner', { enabled: false, expectedVersion: 2 });
  eq(off.settings.enabled, false, 'the HQ owner turns it off');
  eq((await queue()).enabled, false, 'the worker stops');

  await cleanup();
  console.log(`PASS HQ trial emails proof: ${passed} checks`);
} finally {
  await Promise.allSettled([admin.end(), runtime.end(), worker.end()]);
}
