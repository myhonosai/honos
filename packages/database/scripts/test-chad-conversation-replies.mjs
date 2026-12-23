/**
 * CR1 (0814): Chad answers incoming texts and website chat. Worker entry points are called as the trusted owner (the
 * disposable AI-0 fixture has no worker role); staff entry points through the restricted runtime role. No provider is
 * called: the proof plays the worker and records synthetic answers. Synthetic names only.
 */
import assert from 'node:assert/strict';
import { randomUUID as K, randomBytes } from 'node:crypto';
import pg from 'pg';
import { AI0_DATABASE as database, AI0_OWNER_ROLE as ownerRole, AI0_RUNTIME_ROLE as runtimeRole, assertDisposableTarget, assertNoLibpqOverrides } from './ai-spend-baseline-target.mjs';

assertNoLibpqOverrides(process.env);
const ownerUrl = assertDisposableTarget(process.env.DATABASE_URL, ownerRole);
const runtimeUrl = assertDisposableTarget(process.env.HON_RUNTIME_DATABASE_URL, runtimeRole);
globalThis.fetch = async () => { throw new Error('EXTERNAL_NETWORK_FORBIDDEN'); };

const admin = new pg.Client({ connectionString: ownerUrl, ssl: false });
const runtime = new pg.Client({ connectionString: runtimeUrl, ssl: false });
const row = async (sql, args = []) => (await admin.query(sql, args)).rows[0];
const rows = async (sql, args = []) => (await admin.query(sql, args)).rows;
let groups = 0; const pass = (name) => console.log(`PASS CR1 ${++groups} ${name}`);
const CHAD = '00000000-0000-4000-8000-000000000814';
const catalog = K();
const usage = { inputTokens: 900, outputTokens: 60, providerCostMicrounits: 400 };
const good = { reply: 'Yes, the first class is free. Would you like to come this week?', needsStaff: false };
const hex = () => randomBytes(16).toString('hex');
let phoneSeq = 5550100;

async function makeOrg(label) {
  const o = { label, id: K(), school: K(), user: K(), principal: K(), role: K(), subject: `cr1-${label}-${K()}`, policy: K() };
  await admin.query('BEGIN');
  await admin.query("INSERT INTO hon.organizations(id,legal_name,display_name) VALUES($1,'CR1 synthetic organization','CR1 synthetic organization')", [o.id]);
  await admin.query("INSERT INTO hon.schools(id,organization_id,name,slug,timezone) VALUES($1::uuid,$2,'CR1 Synthetic Dojo',$1::uuid::text,'UTC')", [o.school, o.id]);
  await admin.query("INSERT INTO hon.organization_entitlements(organization_id,tier,status,effective_from) VALUES($1,'COMPLETE','ACTIVE',clock_timestamp()-interval '1 day')", [o.id]);
  await admin.query("INSERT INTO hon.users(id,external_subject,email,display_name) VALUES($1::uuid,$2,$1::uuid::text||'@example.test','CR1 synthetic owner')", [o.user, o.subject]);
  await admin.query("INSERT INTO hon.principals(id,principal_type,user_id,display_name) VALUES($1,'HUMAN_USER',$2,'CR1 synthetic owner')", [o.principal, o.user]);
  await admin.query("INSERT INTO hon.roles(id,organization_id,code,name,is_system_role) VALUES($1,$2,'OWNER','CR1 synthetic owner',true)", [o.role, o.id]);
  await admin.query('INSERT INTO hon.role_permissions(role_id,organization_id,permission_code) SELECT $1,$2,code FROM hon.permissions', [o.role, o.id]);
  await admin.query("INSERT INTO hon.principal_role_grants(organization_id,school_id,principal_id,role_id,granted_by_principal_id,effective_from) VALUES($1,$2,$3,$4,$3,clock_timestamp()-interval '1 day')", [o.id, o.school, o.principal, o.role]);
  await admin.query("INSERT INTO hon.hq_ai_routing_policies(policy_id,organization_id,school_id,capability,active,minimum_tier,max_cost_micros,effective_from) VALUES($1,$2,$3,'TEXT',true,'COMPLETE',150000,'2020-01-01')", [o.policy, o.id, o.school]);
  await admin.query('INSERT INTO hon.hq_ai_routing_candidates(policy_id,ordinal,catalog_id) VALUES($1,0,$2)', [o.policy, catalog]);
  await admin.query(`INSERT INTO hon.school_conversation_ai_settings(school_id,organization_id,enabled,sms_mode,web_chat_mode,enabled_by_principal_id,enabled_at,updated_by_principal_id)
    VALUES($1,$2,true,'AUTOMATIC','AUTOMATIC',$3,clock_timestamp(),$3)`, [o.school, o.id, o.principal]);
  await admin.query("INSERT INTO hon.school_ai_auto_send(school_id,organization_id,enabled,version,changed_by) VALUES($1,$2,true,1,$3)", [o.school, o.id, o.principal]);
  await admin.query("INSERT INTO hon.school_text_senders(organization_id,school_id,phone_e164,messaging_service_sid,status,mms_converter_confirmed,set_by_principal_id) VALUES($1,$2,$3,$4,'ACTIVE',true,$5)",
    [o.id, o.school, `+1512${phoneSeq++}`, `MG${hex()}`, o.principal]);
  await admin.query('COMMIT');
  return o;
}
const setMode = (o, mode) => admin.query('UPDATE hon.school_conversation_ai_settings SET sms_mode=$2,version=version+1 WHERE school_id=$1', [o.school, mode]);
const setAuto = (o, on) => admin.query('UPDATE hon.school_ai_auto_send SET enabled=$2,version=version+1 WHERE school_id=$1', [o.school, on]);
const setProgram = (status) => admin.query('UPDATE hon.conversation_ai_program SET status=$1,version=version+1 WHERE program_id=1 AND status<>$1', [status]);

// A texting contact: a person with SMS consent and a conversation on their number.
async function contact(o, { consent = 'OPTED_IN', minor = false } = {}) {
  const person = K(), conv = K(), phone = `+1737${phoneSeq++}`;
  await admin.query('BEGIN');
  await admin.query("INSERT INTO hon.people(id,organization_id,school_id,given_name,family_name,phone_e164) VALUES($1,$2,$3,'Sam','Synthparent',$4)", [person, o.id, o.school, phone]);
  if (minor) {
    await admin.query('ALTER TABLE hon.student_profiles DISABLE TRIGGER USER');
    await admin.query("INSERT INTO hon.student_profiles(organization_id,school_id,person_id,birth_date) VALUES($1,$2,$3,current_date-interval '12 years')", [o.id, o.school, person]);
    await admin.query('ALTER TABLE hon.student_profiles ENABLE TRIGGER USER');
  }
  if (consent) await admin.query("INSERT INTO hon.communication_consents(organization_id,school_id,person_id,channel,status,source,captured_at,updated_by_principal_id) VALUES($1,$2,$3,'SMS',$4,'STAFF',now(),$5)", [o.id, o.school, person, consent, o.principal]);
  await admin.query("INSERT INTO hon.school_conversations(id,organization_id,school_id,channel,contact_address,person_id,last_message_at) VALUES($1,$2,$3,'SMS',$4,$5,date_trunc('milliseconds',clock_timestamp()))", [conv, o.id, o.school, phone, person]);
  await admin.query('COMMIT');
  return { o, conv, person };
}
const inbound = async (c, body) => (await row(`INSERT INTO hon.school_conversation_messages(conversation_id,organization_id,school_id,direction,author_kind,body,provider_message_id,occurred_at)
  VALUES($1,$2,$3,'INBOUND','CONTACT',$4,$5,clock_timestamp()) RETURNING id`, [c.conv, c.o.id, c.o.school, body, `SM${hex()}`])).id;
async function staffReply(c, body) {
  const cm = (await row("INSERT INTO hon.communication_messages(organization_id,school_id,recipient_person_id,channel,content,lifecycle,created_by_principal_id,queued_by_principal_id) VALUES($1,$2,$3,'SMS',$4,'QUEUED',$5,$5) RETURNING id",
    [c.o.id, c.o.school, c.person, body, c.o.principal])).id;
  await admin.query("INSERT INTO hon.school_conversation_messages(conversation_id,organization_id,school_id,direction,author_kind,body,communication_message_id,author_principal_id,occurred_at) VALUES($1,$2,$3,'OUTBOUND','STAFF',$4,$5,$6,clock_timestamp())",
    [c.conv, c.o.id, c.o.school, body, cm, c.o.principal]);
}
const claim = async (limit = 10) => (await row('SELECT hon.claim_chad_replies($1) d', [limit])).d;
const record = async (turn, answer = good) => (await row('SELECT hon.record_chad_reply($1,$2::jsonb) s', [turn, JSON.stringify({ usage, answer })])).s;
const turnFor = (message) => row('SELECT * FROM hon.chad_reply_turns WHERE inbound_message_id=$1', [message]);
const stateOf = (c) => row('SELECT * FROM hon.chad_reply_state WHERE conversation_id=$1', [c.conv]);
// One full turn: a text arrives, the worker claims it and records the answer. Returns the turn row.
async function turn(c, body, answer = good) {
  const m = await inbound(c, body);
  const got = await claim();
  const t0 = await turnFor(m);
  if (t0?.status === 'WORKING') { assert.ok(got.some((x) => x.turnId === t0.id)); await record(t0.id, answer); }
  return turnFor(m);
}
async function staff(o, sql, args, rid = K()) {
  await runtime.query('BEGIN');
  try {
    await runtime.query(`SELECT set_config('app.hon_organization_id',$1,true),set_config('app.hon_school_id',$2,true),set_config('app.hon_principal_id',$3,true),
      set_config('app.hon_principal_type','HUMAN_USER',true),set_config('app.hon_source','HUMAN_UI',true),set_config('app.hon_external_subject',$4,true),
      set_config('app.hon_request_id',$5,true),set_config('app.hon_action_request_id','',true),set_config('app.hon_delegated_by_principal_id','',true)`,
    [o.id, o.school, o.principal, o.subject, rid]);
    const r = (await runtime.query(sql, args)).rows[0];
    await runtime.query('COMMIT');
    return r;
  } catch (e) { await runtime.query('ROLLBACK'); throw e; }
}
const view = async (c) => (await staff(c.o, 'SELECT hon.read_chad_replies($1,$2) d', [c.o.subject, c.conv])).d;
const command = async (c, body, rid = K()) => (await staff(c.o, 'SELECT hon.set_chad_reply_state($1,$2::jsonb,$3,$4,$5) d', [c.o.subject, JSON.stringify({ conversationId: c.conv, ...body }), K(), rid, K()], rid)).d;

try {
  await admin.connect(); await runtime.connect();
  assert.equal((await row('SELECT current_database() d')).d, database);

  // 1. Custody.
  const fns = await rows("SELECT p.oid, p.proname FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='hon' AND p.proname LIKE '%chad_repl%'");
  // 18 from 0814, 7 from 0819 (who is texting).
  assert.equal(fns.length, 25, fns.map((f) => f.proname).join(','));
  for (const f of fns) {
    assert.equal((await row("SELECT has_function_privilege($1,$2::oid,'EXECUTE') ok", [runtimeRole, f.oid])).ok,
      ['read_chad_replies', 'set_chad_reply_state', 'read_chad_reply_audiences', 'set_chad_reply_audiences'].includes(f.proname), f.proname);
    assert.equal((await row("SELECT coalesce(bool_or(a.grantee=0),false) pub FROM pg_proc p, aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a WHERE p.oid=$1", [f.oid])).pub, false, f.proname);
  }
  for (const t of ['chad_reply_state', 'chad_reply_turns', 'chad_reply_audiences']) {
    const r = await row("SELECT c.relrowsecurity r, c.relforcerowsecurity f FROM pg_class c WHERE c.oid=('hon.'||$1)::regclass", [t]);
    assert.deepEqual([r.r, r.f], [true, true], t);
    for (const p of ['SELECT', 'INSERT', 'UPDATE', 'DELETE']) assert.equal((await row('SELECT has_table_privilege($1,$2,$3) ok', [runtimeRole, `hon.${t}`, p])).ok, false);
  }
  const kind = await row("SELECT * FROM hon.ai_text_kinds WHERE kind='CONVERSATION_REPLY'");
  assert.deepEqual([kind.agent_key, kind.task_class, kind.input_budget, kind.output_budget, Number(kind.max_cost_microunits), kind.caller], ['chad', 'DRAFT_FOLLOW_UP', 12000, 600, 20000, 'WORKER']);
  const chad = await row('SELECT principal_type, user_id, display_name, (SELECT count(*)::int FROM hon.principal_role_grants g WHERE g.principal_id=p.id) grants FROM hon.principals p WHERE id=$1', [CHAD]);
  assert.deepEqual(chad, { principal_type: 'AI_EMPLOYEE', user_id: null, display_name: 'Chad (AI)', grants: 0 });
  pass('custody: 25 chad reply functions, runtime runs only the four read and set entry points, nothing to PUBLIC, forced RLS, WORKER kind, Chad (AI) has no grants');

  await admin.query("INSERT INTO hon.hq_ai_provider_connections(provider_id,display_name,state,credential_secret_ref) VALUES('OPENROUTER','CR1 synthetic route','HEALTHY',$1) ON CONFLICT (provider_id) DO NOTHING", [`hon-secret:${K()}`]);
  await admin.query("INSERT INTO hon.hq_ai_model_catalog(catalog_id,provider_id,model_id,display_name,capabilities,modalities,active,minimum_tier,unit_cost_micros,cost_unit,effective_from) VALUES($1,'OPENROUTER','approved/cr1-synthetic','CR1 synthetic model',ARRAY['TEXT'],ARRAY['TEXT'],true,'COMPLETE',1,'TOKEN','2020-01-01')", [catalog]);

  // 2. Program OFF: nothing starts. LIVE: one turn per text, planned as SYSTEM by Chad (AI), with school facts only.
  const a = await makeOrg('a');
  await setProgram('OFF');
  const c1 = await contact(a);
  const m1 = await inbound(c1, 'Do you have a free trial class?');
  assert.deepEqual(await claim(), []);
  assert.equal(await turnFor(m1), undefined);
  await setProgram('LIVE');
  const got = await claim();
  assert.equal(got.length, 1);
  const t1 = await turnFor(m1);
  assert.deepEqual([t1.status, t1.mode, t1.channel], ['WORKING', 'AUTOMATIC', 'SMS']);
  assert.equal(got[0].turnId, t1.id);
  const req = JSON.parse(got[0].request);
  assert.deepEqual(Object.keys(req).sort(), ['contact', 'question', 'recent', 'school']);
  assert.deepEqual([req.contact, req.recent], [{ type: 'LEAD', instructions: null }, []], '0819: a linked person with no membership is a lead');
  assert.equal(t1.audience, 'LEAD');
  assert.equal(req.question, 'Do you have a free trial class?');
  assert.equal(req.school.school, 'CR1 Synthetic Dojo');
  assert.ok(!JSON.stringify(req).includes('Synthparent'), 'no person data reaches the provider');
  assert.deepEqual([got[0].inputBudget, got[0].outputBudget, got[0].modelId], [12000, 600, 'approved/cr1-synthetic']);
  const p1 = await row('SELECT * FROM hon.ai_text_proposals WHERE id=$1', [t1.proposal_id]);
  assert.deepEqual([p1.status, p1.requested_by, p1.kind], ['SENDING', null, 'CONVERSATION_REPLY']);
  const audit = await row("SELECT actor_principal_id, source FROM hon.audit_events WHERE entity_id=$1 AND action_code='ai.invocation.plan'", [p1.plan_id]);
  assert.deepEqual(audit, { actor_principal_id: CHAD, source: 'SYSTEM' });
  assert.deepEqual(await claim(), [], 'one turn per message');
  pass('program OFF starts nothing; LIVE starts one turn per text, planned as SYSTEM by Chad (AI), question, contact type and school facts only');

  // 3. Sent: queued as Chad, shown in the thread as AI, paid once, proposal applied.
  assert.equal(await record(t1.id), 'SENT');
  const t1b = await turnFor(m1);
  const out = await row('SELECT * FROM hon.school_conversation_messages WHERE id=$1', [t1b.outbound_message_id]);
  assert.deepEqual([out.author_kind, out.author_principal_id, out.body], ['AI', CHAD, good.reply]);
  const cm = await row('SELECT * FROM hon.communication_messages WHERE id=$1', [out.communication_message_id]);
  assert.deepEqual([cm.origin_kind, cm.origin_id, cm.lifecycle, cm.channel, cm.queued_by_principal_id, cm.recipient_person_id], ['CONVERSATION_AI', t1.id, 'QUEUED', 'SMS', CHAD, c1.person]);
  assert.equal((await row('SELECT status FROM hon.ai_text_proposals WHERE id=$1', [t1.proposal_id])).status, 'APPLIED');
  assert.equal((await rows('SELECT 1 FROM hon.ai_usage_ledger WHERE source_invocation_id=$1', [t1.proposal_id])).length, 1);
  assert.equal(await record(t1.id), 'SENT', 'a replayed record changes nothing');
  assert.equal((await rows("SELECT 1 FROM hon.communication_messages WHERE origin_kind='CONVERSATION_AI' AND origin_id=$1", [t1.id])).length, 1);
  pass('a passing answer is queued as Chad (AI), shown as AI in the thread, recorded once, and a replay sends nothing more');

  // 4. Suggested replies instead of sending.
  await setAuto(a, false);
  assert.deepEqual([(await turn(await contact(a), 'What time is class?')).status, (await turn(c1, 'Thanks!')).reason], ['DRAFT', 'AUTO_SEND_OFF']);
  await setAuto(a, true);
  await setMode(a, 'ASSIST');
  assert.equal((await turn(await contact(a), 'Hello?')).reason, 'NOT_AUTOMATIC');
  await setMode(a, 'AUTOMATIC');
  const cases = [
    ['I want to talk to the manager', good, 'HANDOFF_WORD'],
    ['Is it good for kids?', { reply: 'A team member will call you.', needsStaff: true }, 'NEEDS_STAFF'],
    ['Where can I read more?', { reply: 'See www.example.test for details.', needsStaff: false }, 'GUARD_LINK'],
    ['How much is it?', { reply: 'It is $79 a month.', needsStaff: false }, 'GUARD_MONEY'],
    ['Who do I call?', { reply: 'Call 512 555 0199 any time.', needsStaff: false }, 'GUARD_PHONE'],
    ['Tell me everything', { reply: 'x'.repeat(600), needsStaff: false }, 'TOO_LONG'],
  ];
  for (const [body, answer, reason] of cases) {
    const c = await contact(a);
    const t = await turn(c, body, answer);
    assert.deepEqual([t.status, t.reason], ['DRAFT', reason], body);
    assert.equal((await stateOf(c))?.needs_staff ?? false, ['HANDOFF_WORD', 'NEEDS_STAFF', 'GUARD_LINK', 'GUARD_MONEY', 'GUARD_PHONE'].includes(reason), body);
  }
  // Money: whole amounts equal to a plan price or a number the school wrote; never digits inside another number.
  const guard = async (reply, facts) => (await row('SELECT hon.chad_reply_guard($1,$2) g', [reply, JSON.stringify(facts)])).g;
  assert.equal(await guard('It is $79 a month.', { plans: [{ price: 7900 }] }), null);
  assert.equal(await guard('It is $79.00 a month.', { plans: [{ price: 7900 }] }), null);
  assert.equal(await guard('It is $7 a month.', { plans: [{ price: 7900 }] }), 'MONEY');
  assert.equal(await guard('Only $45!', { plans: [{ price: 7900 }], bookingTypes: [{ minutes: 45 }], replyMaxChars: 450 }), 'MONEY');
  assert.equal(await guard('Siblings save 10%.', { rules: ['Siblings get 10% off.'] }), null);
  assert.equal(await guard('The trial is $1,250.', { answers: [{ q: 'cost', a: 'Black belt program is $1,250.' }] }), null);
  assert.equal((await turn(await contact(a, { minor: true }), 'hi')).reason, 'MINOR');
  assert.equal((await turn(await contact(a, { consent: 'OPTED_OUT' }), 'hi')).reason, 'NO_CONSENT');
  pass('switch off, ASSIST mode, hand-off words, needsStaff, links, money, phone numbers, length, a minor and no consent all leave a suggested reply; hand-offs and guards mark needs staff');

  // 5. Takeover, staff commands and the view.
  const c2 = await contact(a);
  await staffReply(c2, 'Hi, this is the front desk.');
  const t2 = await turn(c2, 'Great, can I come Monday?');
  assert.deepEqual([t2.status, t2.reason], ['DRAFT', 'STAFF_TAKEOVER']);
  let v = await view(c2);
  assert.deepEqual([v.mode, v.needsStaff, v.draft.turnId, v.draft.reply], ['STAFF', false, t2.id, good.reply]);
  v = (await command(c2, { action: 'DISMISS_DRAFT', turnId: t2.id })).receipt;
  assert.equal(v.draft, null);
  assert.equal((await turnFor(t2.inbound_message_id)).status, 'DISMISSED');
  assert.equal((await command(c2, { action: 'HAND_BACK' })).receipt.mode, 'AI');
  assert.equal((await turn(c2, 'Monday at 5?')).status, 'SENT', 'handed back: Chad answers again');
  assert.equal((await command(c2, { action: 'TAKE_OVER' })).receipt.mode, 'STAFF');
  assert.equal((await turn(c2, 'Ok see you')).reason, 'STAFF_TAKEOVER');
  const c3 = await contact(a);
  await turn(c3, 'Can I speak to a human', good);
  assert.equal((await turn(c3, 'hello?')).reason, 'NEEDS_STAFF', 'needs staff: no new turn');
  assert.equal((await turnFor((await rows('SELECT inbound_message_id FROM hon.chad_reply_turns WHERE conversation_id=$1 ORDER BY created_at DESC LIMIT 1', [c3.conv]))[0].inbound_message_id)).proposal_id, null);
  await command(c3, { action: 'HAND_BACK' });
  assert.equal((await stateOf(c3)).needs_staff, false);
  await assert.rejects(command(c2, { action: 'DISMISS_DRAFT', turnId: K() }), /CHAD_REPLY_NOT_FOUND/);
  await assert.rejects(command(c2, { action: 'PANIC' }), /VALIDATION_FAILED/);
  pass('a staff message takes over, a suggested reply can be dismissed, hand back lets Chad answer, take over stops him, needs staff starts no turn');

  // 6. Keywords, newer texts, the AI streak and the conversation limit.
  const c4 = await contact(a);
  const k = await turn(c4, 'STOP');
  assert.deepEqual([k.status, k.reason, k.proposal_id], ['SKIPPED', 'KEYWORD', null]);
  const old = await inbound(c4, 'first'); const newer = await inbound(c4, 'second');
  await claim();
  assert.deepEqual([(await turnFor(old)).reason, (await turnFor(newer)).status], ['SUPERSEDED', 'WORKING']);
  const working = await turnFor(newer);
  await inbound(c4, 'third');
  assert.equal(await record(working.id), 'SKIPPED');
  assert.equal((await turnFor(newer)).reason, 'SUPERSEDED', 'a text that arrives during the call supersedes it');
  await claim().then((g) => Promise.all(g.map((x) => record(x.turnId))));
  const c5 = await contact(a);
  for (let i = 0; i < 4; i += 1) assert.equal((await turn(c5, `question ${i}`)).status, 'SENT');
  assert.equal((await turn(c5, 'question 4')).status, 'SENT');
  const s5 = await turn(c5, 'question 5');
  assert.deepEqual([s5.status, s5.reason], ['DRAFT', 'STREAK']);
  assert.equal((await stateOf(c5)).needs_staff, true);
  // Hand back restarts Chad: the streak counts from the hand-back, so the next text is answered again.
  assert.equal((await command(c5, { action: 'HAND_BACK' })).receipt.needsStaff, false);
  const s6 = await turn(c5, 'question 6');
  assert.deepEqual([s6.status, s6.reason], ['SENT', null]);
  const c6 = await contact(a);
  await setAuto(a, false);
  for (let i = 0; i < 10; i += 1) assert.equal((await turn(c6, `ask ${i}`)).status, 'DRAFT');
  const lim = await turn(c6, 'ask 10');
  assert.deepEqual([lim.status, lim.reason, lim.proposal_id], ['SKIPPED', 'CONVERSATION_LIMIT', null]);
  assert.equal((await stateOf(c6)).needs_staff, true);
  await setAuto(a, true);
  pass('carrier keywords get no turn, a newer text supersedes (at claim and during the call), 5 AI replies in a row hand off, 10 turns an hour hand off');

  // 7. Failures: a provider failure ends the turn; a lost answer becomes UNKNOWN later and is never resent.
  const c7 = await contact(a);
  const m7 = await inbound(c7, 'Are you open today?');
  await claim();
  const t7 = await turnFor(m7);
  await admin.query("SELECT hon.fail_chad_reply($1,'FAILED','PROVIDER_REJECTED')", [t7.id]);
  assert.deepEqual([(await turnFor(m7)).status, (await row('SELECT status FROM hon.ai_text_proposals WHERE id=$1', [t7.proposal_id])).status], ['FAILED', 'FAILED']);
  const m8 = await inbound(c7, 'Hello again');
  await claim();
  const t8 = await turnFor(m8);
  await admin.query("ALTER TABLE hon.chad_reply_turns DISABLE TRIGGER chad_reply_turns_guard");
  await admin.query("UPDATE hon.chad_reply_turns SET updated_at=clock_timestamp()-interval '5 minutes' WHERE id=$1", [t8.id]);
  await admin.query("ALTER TABLE hon.chad_reply_turns ENABLE TRIGGER chad_reply_turns_guard");
  await admin.query("ALTER TABLE hon.ai_text_proposals DISABLE TRIGGER USER");
  await admin.query("UPDATE hon.ai_text_proposals SET updated_at=clock_timestamp()-interval '5 minutes' WHERE id=$1", [t8.proposal_id]);
  await admin.query("ALTER TABLE hon.ai_text_proposals ENABLE TRIGGER USER");
  await claim();
  const p8 = await row('SELECT status, reserved_credits FROM hon.ai_text_proposals WHERE id=$1', [t8.proposal_id]);
  assert.deepEqual([(await turnFor(m8)).status, p8.status], ['FAILED', 'UNKNOWN']);
  assert.ok(p8.reserved_credits > 0, 'an unknown outcome keeps its hold for HQ');
  await assert.rejects(admin.query('DELETE FROM hon.chad_reply_turns WHERE id=$1', [t8.id]), /CHAD_REPLY_HISTORY_IMMUTABLE/);
  pass('a provider failure ends the turn; a lost answer turns UNKNOWN with its hold kept and is never resent; turns are never deleted');

  // 8. Web chat without a live chat keeps a suggested reply; another school cannot read or change this one.
  const w = { o: a, conv: K() };
  await admin.query("INSERT INTO hon.school_conversations(id,organization_id,school_id,channel,contact_address,last_message_at) VALUES($1,$2,$3,'WEB_CHAT',$4,date_trunc('milliseconds',clock_timestamp()))", [w.conv, a.id, a.school, `web:${K()}`]);
  const wm = (await row("INSERT INTO hon.school_conversation_messages(conversation_id,organization_id,school_id,direction,author_kind,body,provider_message_id,occurred_at) VALUES($1,$2,$3,'INBOUND','CONTACT','Hi from the website',$4,clock_timestamp()) RETURNING id",
    [w.conv, a.id, a.school, `WC${hex()}`])).id;
  const wg = await claim();
  const wt = await turnFor(wm);
  assert.equal(wt.channel, 'WEB_CHAT'); assert.ok(wg.some((x) => x.turnId === wt.id));
  assert.equal(await record(wt.id), 'DRAFT');
  assert.equal((await turnFor(wm)).reason, 'CHAT_OFF');
  const b = await makeOrg('b');
  const cb = await contact(b);
  await assert.rejects(staff(b, 'SELECT hon.read_chad_replies($1,$2) d', [b.subject, c2.conv]), /CONVERSATION_NOT_FOUND/);
  const rb = K();
  await assert.rejects(staff(b, 'SELECT hon.set_chad_reply_state($1,$2::jsonb,$3,$4,$5) d', [b.subject, JSON.stringify({ conversationId: c2.conv, action: 'HAND_BACK' }), K(), rb, K()], rb), /CONVERSATION_NOT_FOUND/);
  assert.equal((await turn(cb, 'hello')).status, 'SENT');
  pass('web chat without a live chat keeps a suggested reply; another school cannot read or change this school, and runs on its own');
  // 9-12 (0819): who is texting.
  const readAud = async (o) => (await staff(o, 'SELECT hon.read_chad_reply_audiences($1) d', [o.subject])).d;
  const setAud = async (o, body, key = K(), rid = K()) => (await staff(o, 'SELECT hon.set_chad_reply_audiences($1,$2::jsonb,$3,$4,$5) d', [o.subject, JSON.stringify(body), key, rid, K()], rid)).d;
  assert.deepEqual(await readAud(a), { leads: { mode: 'FOLLOW', instructions: null }, members: { mode: 'FOLLOW', instructions: null }, updatedAt: null, version: 0 });
  const audBody = { expectedVersion: 0, leads: { mode: 'FOLLOW', instructions: 'Invite them to a free trial class.' }, members: { mode: 'ASSIST', instructions: 'Billing questions go to staff.' } };
  const audKey = K();
  const saved = await setAud(a, audBody, audKey);
  assert.deepEqual([saved.replayed, saved.receipt.audiences.version, saved.receipt.audiences.members.mode], [false, 1, 'ASSIST']);
  assert.equal((await setAud(a, audBody, audKey)).replayed, true, 'exact replay');
  await assert.rejects(setAud(a, audBody), /CONVERSATION_VERSION_CONFLICT/);
  await assert.rejects(setAud(a, { ...audBody, expectedVersion: 1, members: { mode: 'AUTOMATIC', instructions: null } }), /VALIDATION_FAILED/, 'a group cannot raise the channel mode');
  await assert.rejects(setAud(a, { ...audBody, expectedVersion: 1, leads: { mode: 'FOLLOW', instructions: 'x'.repeat(601) } }), /VALIDATION_FAILED/);
  await assert.rejects(setAud(a, { ...audBody, expectedVersion: 1, extra: true }), /VALIDATION_FAILED/);
  assert.equal((await readAud(b)).version, 0, 'another school sees only its own (empty) settings');
  assert.equal((await row("SELECT count(*)::int n FROM hon.audit_events WHERE school_id=$1 AND action_code='conversation.ai.audiences.update'", [a.school])).n, 1);
  for (const p of ['SELECT', 'INSERT', 'UPDATE', 'DELETE']) assert.equal((await row('SELECT has_table_privilege($1,$2,$3) ok', [runtimeRole, 'hon.chad_reply_audiences', p])).ok, false);
  pass('0819 settings: defaults FOLLOW, owner saves both groups (version, exact replay, conflict, closed modes, 600-character instructions), audited, school isolation');

  // Members: the participant or the paying family of a live membership. Past members and unknown numbers count as leads.
  async function membership(c, state, payer = c.person) {
    const participant = payer === c.person ? c.person : K();
    await admin.query('BEGIN');
    if (participant !== c.person) await admin.query("INSERT INTO hon.people(id,organization_id,school_id,given_name,family_name) VALUES($1,$2,$3,'Kit','Synthchild')", [participant, c.o.id, c.o.school]);
    const ba = (await row('INSERT INTO hon.billing_accounts(organization_id,school_id,responsible_person_id) VALUES($1,$2,$3) RETURNING id', [c.o.id, c.o.school, c.person])).id;
    await admin.query('ALTER TABLE hon.memberships DISABLE TRIGGER USER');
    await admin.query("INSERT INTO hon.memberships(organization_id,school_id,billing_account_id,participant_person_id,plan_code,state) VALUES($1,$2,$3,$4,'CR1-PLAN',$5)", [c.o.id, c.o.school, ba, participant, state]);
    await admin.query('ALTER TABLE hon.memberships ENABLE TRIGGER USER');
    await admin.query('COMMIT');
  }
  async function claimOne(c, body) {
    const m = await inbound(c, body);
    const g = await claim();
    const t = await turnFor(m);
    return { t, req: g.find((x) => x.turnId === t.id) ? JSON.parse(g.find((x) => x.turnId === t.id).request) : null };
  }
  const cm1 = await contact(a); await membership(cm1, 'ACTIVE');
  let x = await claimOne(cm1, 'What time is class on Saturday?');
  assert.deepEqual([x.t.audience, x.t.mode, x.req.contact], ['MEMBER', 'ASSIST', { type: 'MEMBER', instructions: 'Billing questions go to staff.' }]);
  assert.ok(!JSON.stringify(x.req).includes('CR1-PLAN') && !JSON.stringify(x.req).includes('Synthparent'), 'no plan or name reaches the provider');
  assert.deepEqual([await record(x.t.id), (await turnFor(x.t.inbound_message_id)).reason], ['DRAFT', 'AUDIENCE_LIMITED']);
  const cm2 = await contact(a); await membership(cm2, 'FROZEN', K());
  x = await claimOne(cm2, 'Is my son still on pause?');
  assert.equal(x.t.audience, 'MEMBER', 'the paying parent of a frozen membership is a member');
  await record(x.t.id);
  // 0824: a second parent (a GUARDIAN of the family) is a member even when the other parent pays and the child is the participant.
  async function guardianOf(c, state) {
    const fam = K(), child = K(), payer = K();
    await admin.query('BEGIN');
    await admin.query("INSERT INTO hon.people(id,organization_id,school_id,given_name,family_name) VALUES($1,$2,$3,'Kit','Synthchild'),($4,$2,$3,'Pat','Synthpayer')", [child, c.o.id, c.o.school, payer]);
    for (const t of ['families', 'family_members', 'memberships']) await admin.query(`ALTER TABLE hon.${t} DISABLE TRIGGER USER`);
    await admin.query("INSERT INTO hon.families(id,organization_id,school_id,display_name) VALUES($1,$2,$3,'CR1 family')", [fam, c.o.id, c.o.school]);
    await admin.query("INSERT INTO hon.family_members(organization_id,school_id,family_id,person_id,member_role) VALUES($1,$2,$3,$4,'GUARDIAN'),($1,$2,$3,$5,'STUDENT')", [c.o.id, c.o.school, fam, c.person, child]);
    if (state) {
      const ba = (await row('INSERT INTO hon.billing_accounts(organization_id,school_id,responsible_person_id) VALUES($1,$2,$3) RETURNING id', [c.o.id, c.o.school, payer])).id;
      await admin.query("INSERT INTO hon.memberships(organization_id,school_id,billing_account_id,participant_person_id,plan_code,state) VALUES($1,$2,$3,$4,'CR1-PLAN',$5)", [c.o.id, c.o.school, ba, child, state]);
    }
    for (const t of ['families', 'family_members', 'memberships']) await admin.query(`ALTER TABLE hon.${t} ENABLE TRIGGER USER`);
    await admin.query('COMMIT');
  }
  const cg = await contact(a); await guardianOf(cg, 'ACTIVE');
  x = await claimOne(cg, 'Can my daughter switch to the Tuesday class?');
  assert.equal(x.t.audience, 'MEMBER', 'a guardian of an active member is a member though someone else pays');
  await record(x.t.id);
  const cgp = await contact(a); await guardianOf(cgp, 'EXPIRED');
  x = await claimOne(cgp, 'Are you still open on Fridays?');
  assert.equal(x.t.audience, 'PAST_MEMBER', 'a guardian of a past member is a past member');
  await record(x.t.id);
  const cgl = await contact(a); await guardianOf(cgl, null);
  x = await claimOne(cgl, 'How much are classes for kids?');
  assert.equal(x.t.audience, 'LEAD', 'a family with no membership stays a lead');
  await record(x.t.id);
  const cp = await contact(a); await membership(cp, 'CANCELLED');
  x = await claimOne(cp, 'Can I come back?');
  assert.deepEqual([x.t.audience, x.t.mode, x.req.contact.instructions], ['PAST_MEMBER', 'AUTOMATIC', 'Invite them to a free trial class.']);
  assert.equal(await record(x.t.id), 'SENT', 'past members follow the leads group');
  const un = { o: a, conv: K() };
  await admin.query("INSERT INTO hon.school_conversations(id,organization_id,school_id,channel,contact_address,last_message_at) VALUES($1,$2,$3,'SMS','+17375550999',date_trunc('milliseconds',clock_timestamp()))", [un.conv, a.id, a.school]);
  x = await claimOne(un, 'Hi, how old do kids need to be?');
  assert.equal(x.req.contact.type, 'NEW');
  assert.deepEqual([await record(x.t.id), (await turnFor(x.t.inbound_message_id)).reason], ['DRAFT', 'NOT_LINKED']);
  pass('0819 who is texting: a live membership (participant, paying parent or 0824 guardian of the family) is MEMBER and gets the members setting and note; cancelled is PAST_MEMBER and unknown numbers NEW, both with the leads setting; no name or plan is sent');

  // Recent messages of the same thread help Chad read "yes"; long ones are cut; the request stays within 10,000 bytes.
  const cr = await contact(a);
  assert.equal((await turn(cr, 'Do you have Saturday classes for kids?')).status, 'SENT');
  x = await claimOne(cr, 'sounds good, this week');
  assert.deepEqual(x.req.recent, [{ from: 'contact', text: 'Do you have Saturday classes for kids?' }, { from: 'school', text: good.reply }]);
  await record(x.t.id);
  const other = await contact(a);
  for (let i = 0; i < 8; i += 1) await inbound(other, `${i} ${'long text '.repeat(150)}`);
  await claim().then((g) => Promise.all(g.map((y) => record(y.turnId))));
  await admin.query('UPDATE hon.chad_reply_audiences SET leads_instructions=$2,version=version+1 WHERE school_id=$1', [a.school, '가'.repeat(600)]);
  x = await claimOne(other, '다음 수업은 언제예요?'.repeat(20));
  assert.equal(x.req.recent.length <= 6 && x.req.recent.every((r) => r.text.length <= 200), true);
  const size = Buffer.byteLength(JSON.stringify(x.req), 'utf8');
  assert.ok(size <= 10000, `request is ${size} bytes`);
  await record(x.t.id);
  // Members OFF: no turn and no spend for members; leads still answered.
  await admin.query("UPDATE hon.chad_reply_audiences SET members_mode='OFF',version=version+1 WHERE school_id=$1", [a.school]);
  const off = await turn(cm1, 'Hello?');
  assert.deepEqual([off.status, off.reason, off.proposal_id], ['SKIPPED', 'AUDIENCE_OFF', null]);
  assert.equal((await turn(await contact(a), 'Do you have adult classes?')).status, 'SENT');
  pass('0819 context: up to 6 earlier messages of the same thread, oldest first, cut to 200 characters; request within 10,000 bytes; members OFF starts no turn while leads are still answered');

  // 13. The canonical 011 section for 0814 passes on this database.
  { const verify = await (await import('node:fs/promises')).readFile(new URL('../../../infra/postgres/011_verify_supabase_hon_runtime.sql', import.meta.url), 'utf8');
    const section = verify.split('-- Chad conversation replies exact verification (0814)')[1]?.split('-- End Chad conversation replies exact verification.')[0];
    assert.ok(section, '0814 verify section present');
    await admin.query(section.slice(section.indexOf('\nDO $$')).replaceAll('hon_runtime', runtimeRole)); }
  pass('011: the 0814 exact verification passes (tables, function posture, kind, Chad (AI), planner body pins)');
  { const verify = await (await import('node:fs/promises')).readFile(new URL('../../../infra/postgres/011_verify_supabase_hon_runtime.sql', import.meta.url), 'utf8');
    const section = verify.split('-- Chad reply audiences exact verification (0819)')[1]?.split('-- End Chad reply audiences exact verification.')[0];
    assert.ok(section, '0819 verify section present');
    await admin.query(section.slice(section.indexOf('\nDO $$')).replaceAll('hon_runtime', runtimeRole)); }
  pass('011: the 0819 exact verification passes (settings table, function posture, turn audience column)');
  console.log(`CR1 passed ${groups} groups.`);
} finally {
  await admin.end().catch(() => {}); await runtime.end().catch(() => {});
}
