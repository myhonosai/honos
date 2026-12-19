// Instant staff alerts (0780), TEST MODE, disposable database only (the 0243 communication delivery fixture).
// It proves: the runtime only reads and sets its own two switches, the worker only claims and records, nobody has table
// access; a lead from an outside source (website form, Meta, Google, kiosk, family app) queues one NEW_LEAD row per staff
// member who can read people and has the switch on (an OWNER is on by default, others off), while staff-made, imported,
// demo and conversation leads queue nothing; an inbound text or website chat message queues NEW_MESSAGE rows (email and
// outbound messages never do), only for the assignee of an assigned conversation, at most once per conversation and person
// in 15 minutes; at most 60 rows per kind per school per hour; a broken queue never blocks the insert; the claim re-checks the
// switch (OFF), access (NO_ACCESS), the assignee (REASSIGNED), unread (ALREADY_SEEN), the record (GONE), age (LATE) and the
// address (NO_EMAIL) and builds the subject and text; only the live lease settles (SENT, retries then FAILED, UNKNOWN); the
// own-switch command is closed, idempotent, audited and refuses turning on without the permission; other schools see
// nothing; settled rows never change and nothing is deleted; the canonical 011 block passes and refuses an extra grant.
import pg from 'pg';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';

const { Client } = pg;
for (const key of ['DATABASE_URL', 'HON_RUNTIME_DATABASE_URL', 'HON_COMMUNICATION_WORKER_DATABASE_URL']) {
  if (!process.env[key]) throw new Error(`${key} is required for staff alert tests.`);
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
// ownerA: OWNER (people + conversations, on by default); coachA: people.read only; deskA: conversation.read only;
// noMailA: OWNER without a usable address; ownerB: the other school's owner.
const humans = Object.fromEntries(['ownerA', 'coachA', 'deskA', 'noMailA', 'ownerB']
  .map((k) => [k, { id: randomUUID(), user: randomUUID(), subject: `alerts-${k}-${randomUUID()}`,
    email: k === 'noMailA' ? 'not an address' : `${k}-${randomUUID().slice(0, 8)}@example.test` }]));
const P = (k) => humans[k].id;

await Promise.all([admin.connect(), runtime.connect(), worker.connect()]);
try {
  // ---------- 0. posture ----------
  const has = async (client, sig) => (await one(client, "SELECT has_function_privilege(current_user,$1,'EXECUTE') a", ['hon.' + sig])).a;
  const workerFns = ['claim_staff_alert_emails(integer,integer)', 'record_staff_alert_email_result(uuid,uuid,text,text)'];
  const runtimeFns = ['read_my_staff_alerts(text)', 'set_my_staff_alerts(text,jsonb,text,uuid,uuid)'];
  for (const sig of workerFns) { eq(await has(worker, sig), true, `worker runs ${sig}`); eq(await has(runtime, sig), false, `runtime cannot run ${sig}`); }
  for (const sig of runtimeFns) { eq(await has(runtime, sig), true, `runtime runs ${sig}`); eq(await has(worker, sig), false, `worker cannot run ${sig}`); }
  const internal = ['guard_staff_alert_preference()', 'staff_alert_permission(text)', 'staff_alert_wants(uuid,uuid,uuid,text)', 'require_staff_alert_actor(text)',
    'staff_alert_view(uuid)', 'guard_staff_alert_email()', 'staff_alert_queue(uuid,uuid,text,uuid,uuid,uuid,uuid)', 'staff_alert_on_lead()',
    'staff_alert_on_message()', 'staff_alert_source_label(text)'];
  for (const sig of internal) {
    eq(await has(runtime, sig), false, `runtime cannot run internal ${sig}`);
    eq(await has(worker, sig), false, `worker cannot run internal ${sig}`);
  }
  for (const sig of [...workerFns, ...runtimeFns, ...internal])
    eq((await one(admin, "SELECT has_function_privilege('public',$1,'EXECUTE') a", ['hon.' + sig])).a, false, `PUBLIC cannot run ${sig}`);
  for (const table of ['hon.staff_alert_preferences', 'hon.staff_alert_emails']) {
    for (const priv of ['SELECT', 'INSERT', 'UPDATE', 'DELETE']) {
      eq((await one(runtime, 'SELECT has_table_privilege(current_user,$1,$2) a', [table, priv])).a, false, `runtime ${table} ${priv}`);
      eq((await one(worker, 'SELECT has_table_privilege(current_user,$1,$2) a', [table, priv])).a, false, `worker ${table} ${priv}`);
    }
    eq(await one(admin, 'SELECT relrowsecurity r, relforcerowsecurity f FROM pg_class WHERE oid=$1::regclass', [table]), { r: true, f: true }, `${table} forced RLS`);
  }
  const canonical = await readFile(new URL('../../../infra/postgres/011_verify_supabase_hon_runtime.sql', import.meta.url), 'utf8');
  const block = canonical.split('-- Staff alerts exact verification (0780)')[1]?.split('-- End staff alerts exact verification.')[0]?.replace(/^[^\n]*\n/, '');
  if (!block) throw new Error('Missing canonical 0780 verification.');
  const runtimeRole = (await one(runtime, 'SELECT current_user r')).r, workerRole = (await one(worker, 'SELECT current_user r')).r;
  const fixtureBlock = block.replaceAll("'hon_runtime'", `'${runtimeRole}'`).replaceAll("'hon_communication_worker'", `'${workerRole}'`);
  await admin.query(fixtureBlock); eq(true, true, 'canonical 011 block passes');
  for (const bad of [`GRANT EXECUTE ON FUNCTION hon.claim_staff_alert_emails(integer,integer) TO ${runtimeRole}`,
    `GRANT SELECT ON hon.staff_alert_emails TO ${workerRole}`, `GRANT EXECUTE ON FUNCTION hon.staff_alert_queue(uuid,uuid,text,uuid,uuid,uuid,uuid) TO ${workerRole}`]) {
    await admin.query('BEGIN');
    try { await admin.query(bad); await assert.rejects(admin.query(fixtureBlock), /[Ss]taff alert/); eq(true, true, `canonical block refuses: ${bad.split(' TO ')[0]}`); }
    finally { await admin.query('ROLLBACK'); }
  }
  eq((await worker.query('SELECT * FROM hon.claim_staff_alert_emails(5,60)')).rowCount, 0, 'the worker entry point runs (nothing due)');

  // ---------- fixture (one admin transaction, rolled back at the end) ----------
  // Fixture rows are written straight into their tables. Foreign keys of the fixture-only tables are lifted and their own
  // guard triggers disabled by name inside this transaction only; the 0780 staff_alert triggers stay on.
  await admin.query('BEGIN');
  for (const t of ['organization_entitlements', 'crm_leads', 'school_conversations', 'school_conversation_messages', 'people', 'school_web_chat_sessions']) {
    for (const { conname } of (await admin.query("SELECT conname FROM pg_constraint WHERE conrelid=('hon.'||$1)::regclass AND contype='f'", [t])).rows)
      await admin.query(`ALTER TABLE hon.${t} DROP CONSTRAINT ${conname}`);
    for (const { tgname } of (await admin.query("SELECT tgname FROM pg_trigger WHERE tgrelid=('hon.'||$1)::regclass AND NOT tgisinternal AND tgname<>'staff_alert'", [t])).rows)
      await admin.query(`ALTER TABLE hon.${t} DISABLE TRIGGER ${tgname}`);
  }
  for (const [k, h] of Object.entries(humans)) {
    await admin.query('INSERT INTO hon.users(id,external_subject,email,display_name) VALUES($1,$2,$3,$4)', [h.user, h.subject, h.email, 'Fixture person']);
    await admin.query("INSERT INTO hon.principals(id,user_id,principal_type,display_name,is_active) VALUES($1,$2,'HUMAN_USER',$3,true)", [h.id, h.user, k]);
  }
  for (const k of KEYS) {
    const name = { A: 'Alpha Dojo', B: 'Bravo Karate' }[k];
    await admin.query(`INSERT INTO hon.organizations(id,legal_name,display_name,status,created_at) VALUES($1,$2,$2,'ACTIVE',clock_timestamp())`, [orgs[k], `${name} LLC`]);
    await admin.query(`INSERT INTO hon.schools(id,organization_id,name,slug,timezone,status,created_at) VALUES($1::uuid,$2,$3,$1::text,'America/Los_Angeles','ACTIVE',clock_timestamp())`,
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
  for (const [who, k, role] of [['ownerA', 'A', ownerRole.A], ['coachA', 'A', coachRole], ['deskA', 'A', deskRole], ['noMailA', 'A', ownerRole.A], ['ownerB', 'B', ownerRole.B]]) {
    await admin.query(`INSERT INTO hon.principal_role_grants(organization_id,school_id,principal_id,role_id,granted_by_principal_id,effective_from)
      VALUES($1,$2,$3,$4,$3,clock_timestamp()-interval '1 hour')`, [orgs[k], sch[k], P(who), role]);
  }
  const pipeline = randomUUID(), stage = randomUUID();
  const person = async (k, given, family) => {
    const id = randomUUID();
    await admin.query('INSERT INTO hon.people(id,organization_id,school_id,given_name,family_name) VALUES($1,$2,$3,$4,$5)', [id, orgs[k], sch[k], given, family]);
    return id;
  };
  const lead = async (k, source, given = 'Jane', family = 'Doe') => {
    const id = randomUUID(), pid = await person(k, given, family);
    await admin.query('INSERT INTO hon.crm_leads(id,organization_id,school_id,primary_person_id,pipeline_id,pipeline_stage_id,source_code) VALUES($1,$2,$3,$4,$5,$6,$7)',
      [id, orgs[k], sch[k], pid, pipeline, stage, source]);
    return { id, pid };
  };
  let phone = 5550100;
  const conversation = async (k, channel, assignee = null, personId = null) => {
    const id = randomUUID();
    const address = channel === 'SMS' ? `+1310${phone++}` : channel === 'EMAIL' ? `x${phone++}@example.test` : `chat-${phone++}`;
    await admin.query(`INSERT INTO hon.school_conversations(id,organization_id,school_id,channel,contact_address,person_id,assigned_principal_id,unread,last_message_at)
      VALUES($1,$2,$3,$4,$5,$6,$7,1,date_trunc('milliseconds',clock_timestamp()))`, [id, orgs[k], sch[k], channel, address, personId, assignee]);
    return id;
  };
  const inbound = async (k, conv, body, media = 0) => {
    const id = randomUUID();
    await admin.query(`INSERT INTO hon.school_conversation_messages(id,conversation_id,organization_id,school_id,direction,author_kind,body,media_count,provider_message_id,occurred_at)
      VALUES($1,$2,$3,$4,'INBOUND','CONTACT',$5,$6,$7,clock_timestamp())`, [id, conv, orgs[k], sch[k], body, media, `SM${randomUUID().replaceAll('-', '')}`]);
    return id;
  };
  const rows = async (filter = '', params = []) => (await admin.query(`SELECT e.*, (SELECT p.display_name FROM hon.principals p WHERE p.id=e.recipient_principal_id) who
    FROM hon.staff_alert_emails e WHERE e.organization_id = ANY($1::uuid[]) ${filter} ORDER BY e.created_at, who`, [Object.values(orgs), ...params])).rows;
  const whoFor = async (filter, params) => (await rows(filter, params)).map((r) => r.who).sort();

  // ---------- 1. new leads ----------
  const web = await lead('A', 'PUBLIC_API');
  eq(await whoFor('AND e.lead_id=$2', [web.id]), ['noMailA', 'ownerA'], 'a website lead queues the owners (on by default), not staff who are off');
  for (const source of ['ZERNIO_META', 'GOOGLE_ADS', 'WALK_IN_KIOSK', 'FAMILY_APP']) {
    const l = await lead('A', source);
    eq((await rows('AND e.lead_id=$2', [l.id])).length, 2, `${source} lead is alerted`);
  }
  for (const source of [null, 'IMPORT', 'WEBSITE', 'WALK_IN', 'CONVERSATION_SMS', 'WEBSITE_CHAT', 'REFERRAL']) {
    const l = await lead('A', source);
    eq((await rows('AND e.lead_id=$2', [l.id])).length, 0, `${source ?? 'staff-made'} lead queues nothing`);
  }
  const imported = randomUUID(), importedPerson = await person('A', 'Imported', 'Row');
  await admin.query(`INSERT INTO hon.crm_leads(id,organization_id,school_id,primary_person_id,pipeline_id,pipeline_stage_id,source_code,attribution)
    VALUES($1,$2,$3,$4,$5,$6,'GOOGLE_ADS',$7)`, [imported, orgs.A, sch.A, importedPerson, pipeline, stage, { migration: { batchId: randomUUID(), rowIndex: 1 } }]);
  eq((await rows('AND e.lead_id=$2', [imported])).length, 0, 'an imported row queues nothing, even with an outside source typed in the file');
  const bLead = await lead('B', 'PUBLIC_API');
  eq(await whoFor('AND e.lead_id=$2', [bLead.id]), ['ownerB'], 'the other school alerts only its own owner');
  eq((await rows("AND e.kind='NEW_LEAD'")).every((r) => r.status === 'QUEUED' && r.conversation_id === null && r.message_id === null), true, 'lead rows are queued with a lead only');

  // ---------- 2. own switches ----------
  const ctx = async (who, k) => admin.query(`SELECT set_config('app.hon_organization_id',$1,true),set_config('app.hon_school_id',$2,true),set_config('app.hon_principal_id',$3,true),
    set_config('app.hon_principal_type','HUMAN_USER',true),set_config('app.hon_request_id',$4,true),set_config('app.hon_source','HUMAN_UI',true),
    set_config('app.hon_external_subject',$5,true),set_config('app.hon_action_request_id','',true),set_config('app.hon_delegated_by_principal_id','',true)`,
    [orgs[k], sch[k], P(who), randomUUID(), humans[who].subject]);
  // 0795 added four more switches; this proof checks the 0780 two (test-staff-alert-events.mjs covers the rest).
  const legacy = (v) => (v && typeof v === 'object' && 'newLeads' in v ? Object.fromEntries(['newLeads', 'newMessages', 'canLeads', 'canMessages', 'version'].map((x) => [x, v[x]])) : v);
  const readMine = async (who, k) => { await ctx(who, k); return legacy((await one(admin, 'SELECT hon.read_my_staff_alerts($1) d', [humans[who].subject])).d); };
  const setMine = async (who, k, input, key = randomUUID()) => {
    await ctx(who, k);
    const request = (await one(admin, "SELECT current_setting('app.hon_request_id') r")).r;
    const d = (await one(admin, 'SELECT hon.set_my_staff_alerts($1,$2::jsonb,$3,$4,$4) d', [humans[who].subject, JSON.stringify(input), key, request])).d;
    return { ...d, record: legacy(d.record) };
  };
  eq(await readMine('ownerA', 'A'), { newLeads: true, newMessages: true, canLeads: true, canMessages: true, version: 0 }, 'owner reads defaults (on)');
  eq(await readMine('coachA', 'A'), { newLeads: false, newMessages: false, canLeads: true, canMessages: false, version: 0 }, 'coach reads defaults (off)');
  await refuse('42501', () => setMine('coachA', 'A', { newLeads: true, newMessages: true }), 'coach cannot turn on message alerts without conversation.read');
  const coachOn = await setMine('coachA', 'A', { newLeads: true, newMessages: false }, 'coach-key');
  eq(coachOn, { record: { newLeads: true, newMessages: false, canLeads: true, canMessages: false, version: 1 }, replayed: false }, 'coach turns lead alerts on');
  eq((await setMine('coachA', 'A', { newLeads: true, newMessages: false }, 'coach-key')).replayed, true, 'exact replay');
  await refuse('23505', () => setMine('coachA', 'A', { newLeads: false, newMessages: false }, 'coach-key'), 'key reuse with other input');
  for (const bad of [{ newLeads: true }, { newLeads: true, newMessages: false, extra: 1 }, { newLeads: 'yes', newMessages: false }, []])
    await refuse('22023', () => setMine('coachA', 'A', bad), `closed input ${JSON.stringify(bad)}`);
  await refuse('42501', () => setMine('ownerB', 'A', { newLeads: false, newMessages: false }), 'another school\'s owner is refused here');
  const audit = await one(admin, "SELECT count(*)::int n, max(next_state::text) s FROM hon.audit_events WHERE action_code='staff.alerts.set' AND actor_principal_id=$1", [P('coachA')]);
  eq(audit.n, 1, 'one audit row for one change');
  ok(audit.s.includes('"newLeads": true'), 'audit keeps the values');
  eq((await one(admin, "SELECT payload->>'internalOnly' i FROM hon.outbox_events WHERE event_type='staff.alerts.set' AND aggregate_id=$1", [P('coachA')])).i, 'true', 'outbox event is internal only');
  await setMine('noMailA', 'A', { newLeads: true, newMessages: false });
  const second = await lead('A', 'PUBLIC_API', 'Sam', 'Lee');
  eq(await whoFor('AND e.lead_id=$2', [second.id]), ['coachA', 'noMailA', 'ownerA'], 'switches decide the recipients of the next lead');

  // ---------- 3. new messages ----------
  const sms = await conversation('A', 'SMS');
  const m1 = await inbound('A', sms, 'Hi, do you have kids classes on Saturday?');
  eq(await whoFor('AND e.message_id=$2', [m1]), ['ownerA'], 'an inbound text alerts the owner with message alerts on (noMailA turned them off, coach cannot see)');
  await setMine('deskA', 'A', { newLeads: false, newMessages: true });
  const m2 = await inbound('A', sms, 'Also, what does it cost?');
  eq(await whoFor('AND e.message_id=$2', [m2]), ['deskA'], 'within 15 minutes the owner is not alerted again for the same conversation; desk is (first time)');
  const chat = await conversation('A', 'WEB_CHAT');
  await admin.query('INSERT INTO hon.school_web_chat_sessions(id,organization_id,school_id,website_id,conversation_id,token_hash,visitor_name,visitor_email,last_visitor_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,clock_timestamp())',
    [randomUUID(), orgs.A, sch.A, randomUUID(), chat, Buffer.alloc(32, 7), 'Mia Visitor', 'mia@example.test']);
  const m3 = await inbound('A', chat, 'Hello from your website');
  eq(await whoFor('AND e.message_id=$2', [m3]), ['deskA', 'ownerA'], 'a website chat alerts everyone with message alerts on');
  const assigned = await conversation('A', 'SMS', P('deskA'));
  const m4 = await inbound('A', assigned, 'Question for my coach');
  eq(await whoFor('AND e.message_id=$2', [m4]), ['deskA'], 'an assigned conversation alerts only its assignee');
  const email = await conversation('A', 'EMAIL');
  const m5 = await inbound('A', email, 'An email reply');
  eq((await rows('AND e.message_id=$2', [m5])).length, 0, 'email conversations are not alerted');

  // ---------- 4. the claim ----------
  const claim = async (limit = 100) => (await admin.query('SELECT * FROM hon.claim_staff_alert_emails($1,60)', [limit])).rows;
  await setMine('coachA', 'A', { newLeads: false, newMessages: false });                     // coach turns lead alerts off again: OFF
  await admin.query('UPDATE hon.school_conversations SET unread=0 WHERE id=$1', [chat]);     // staff read the chat already: ALREADY_SEEN
  await admin.query('UPDATE hon.school_conversations SET assigned_principal_id=$2 WHERE id=$1', [sms, P('ownerA')]); // desk alert: REASSIGNED
  const claimed = await claim();
  const byId = new Map((await rows()).map((r) => [r.id, r]));
  const settled = [...byId.values()];
  const skip = (filter) => settled.filter((r) => r.status === 'SKIPPED' && filter(r)).map((r) => `${r.who}:${r.skip_reason}`).sort();
  eq(skip((r) => r.lead_id === second.id), ['coachA:OFF', 'noMailA:NO_EMAIL'], 'claim re-checks the switch and the address');
  eq(skip((r) => r.message_id === m3), ['deskA:ALREADY_SEEN', 'ownerA:ALREADY_SEEN'], 'a chat already read is not emailed');
  eq(skip((r) => r.message_id === m2), ['deskA:REASSIGNED'], 'a conversation assigned to someone else is not emailed to others');
  eq(claimed.every((c) => byId.get(c.email_id).status === 'SENDING'), true, 'claimed rows are leased');
  ok(claimed.length > 0 && claimed.every((c) => /@example\.test$/.test(c.recipient_address)), 'the address is read at claim time');
  const webClaim = claimed.find((c) => byId.get(c.email_id).lead_id === web.id && byId.get(c.email_id).who === 'ownerA');
  eq({ subject: webClaim.subject, kind: webClaim.kind, name: webClaim.contact_name, label: webClaim.source_label, path: webClaim.open_path, preview: webClaim.preview },
    { subject: 'New lead: Jane Doe', kind: 'NEW_LEAD', name: 'Jane Doe', label: 'Website form', path: `/staff/people?person=${web.pid}`, preview: null }, 'lead email fields');
  ok(webClaim.body.includes('Alpha Dojo') && webClaim.body.includes('From: Website form'), 'lead email text');
  const smsClaim = claimed.find((c) => byId.get(c.email_id).message_id === m1);
  eq({ subject: smsClaim.subject, label: smsClaim.source_label, preview: smsClaim.preview, path: smsClaim.open_path },
    { subject: `New text from ${(await one(admin, 'SELECT contact_address a FROM hon.school_conversations WHERE id=$1', [sms])).a}`, label: 'Text message',
      preview: 'Hi, do you have kids classes on Saturday?', path: `/staff/texts?conversation=${sms}` }, 'text email fields (number when no person is linked)');
  eq((await rows("AND e.organization_id=$2 AND e.status='SENDING'", [orgs.B])).length, 1, 'the other school\'s alert is claimed separately (own owner only)');

  // ---------- 5. settle ----------
  const record = (c, outcome, id = null) => one(admin, 'SELECT * FROM hon.record_staff_alert_email_result($1,$2,$3,$4)', [c.email_id, c.lease_token, outcome, id]);
  eq(await record(webClaim, 'ACCEPTED', 'sg-1'), { status: 'SENT', accepted: true }, 'accepted -> SENT');
  eq(await record(webClaim, 'ACCEPTED', 'sg-1'), { status: 'SENT', accepted: false }, 'a second answer is not recorded');
  eq(await record(smsClaim, 'RETRYABLE'), { status: 'QUEUED', accepted: true }, 'retryable -> QUEUED with backoff');
  await refuse('22023', () => record(smsClaim, 'ACCEPTED'), 'accepted needs a provider id');
  await refuse('42501', () => admin.query("UPDATE hon.staff_alert_emails SET status='QUEUED' WHERE id=$1", [webClaim.email_id]), 'settled rows never change');
  await refuse('42501', () => admin.query('DELETE FROM hon.staff_alert_emails WHERE id=$1', [webClaim.email_id]), 'rows are never deleted');
  await refuse('42501', () => admin.query('DELETE FROM hon.staff_alert_preferences WHERE principal_id=$1', [P('coachA')]), 'preferences are never deleted');
  const other = claimed.find((c) => c !== webClaim && c !== smsClaim);
  await admin.query('ALTER TABLE hon.staff_alert_emails DISABLE TRIGGER guarded');
  await admin.query("UPDATE hon.staff_alert_emails SET lease_expires_at=now()-interval '1 second' WHERE id=$1", [other.email_id]);
  await admin.query('ALTER TABLE hon.staff_alert_emails ENABLE TRIGGER guarded');
  eq(await record(other, 'ACCEPTED', 'sg-late'), { status: 'UNKNOWN', accepted: false }, 'an expired lease is UNKNOWN, never resent');

  // ---------- 6. limits and resilience ----------
  const before = (await one(admin, 'SELECT count(*)::int n FROM hon.staff_alert_emails WHERE school_id=$1', [sch.B])).n;
  for (let i = 0; i < 70; i += 1) await lead('B', 'PUBLIC_API', `Burst${i}`, 'Lead');
  eq((await one(admin, "SELECT count(*)::int n FROM hon.staff_alert_emails WHERE school_id=$1 AND kind='NEW_LEAD'", [sch.B])).n, 60, `at most 60 lead alerts per school per hour (had ${before})`);
  const afterBurst = await inbound('B', await conversation('B', 'SMS'), 'Still reaching you?');
  eq((await rows('AND e.message_id=$2', [afterBurst])).length, 1, 'a burst of lead alerts never crowds out message alerts (a budget per kind)');
  eq((await one(admin, 'SELECT count(*)::int n FROM hon.crm_leads WHERE school_id=$1', [sch.B])).n, 71, 'every lead past the limit is still created');
  await admin.query("SAVEPOINT broken; ALTER TABLE hon.staff_alert_emails ADD CONSTRAINT fixture_broken CHECK (kind='NONE') NOT VALID");
  const survived = await lead('A', 'PUBLIC_API', 'Still', 'Here');
  eq((await one(admin, 'SELECT count(*)::int n FROM hon.crm_leads WHERE id=$1', [survived.id])).n, 1, 'a failing alert queue never blocks the lead');
  await admin.query('ROLLBACK TO SAVEPOINT broken');
  await admin.query("DELETE FROM hon.crm_leads WHERE id=$1", [second.id]);
  const gone = await one(admin, 'SELECT count(*)::int n FROM hon.staff_alert_emails WHERE lead_id=$1', [second.id]);
  eq(gone.n, 3, 'removing a lead keeps its alert rows (no foreign key)');

  await admin.query('ROLLBACK');
  console.log(`PASS: staff alerts (0780) - ${passed} assertions`);
} finally {
  await Promise.allSettled([admin.end(), runtime.end(), worker.end()]);
}
