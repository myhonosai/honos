/**
 * 0813: the owner's switch for automatic AI sending, and Chad follow-ups and Maya check-ins asked with "send automatically", through
 * the real API services and the restricted runtime role on a fresh disposable AI-0 fixture. The provider is a counted in-process
 * fake and fetch is refused: nothing leaves the machine. Synthetic data only.
 */
import assert from 'node:assert/strict';
import { randomUUID as K } from 'node:crypto';
import pg from 'pg';
import { AI0_DATABASE as database, AI0_OWNER_ROLE as ownerRole, AI0_RUNTIME_ROLE as runtimeRole, assertDisposableTarget, assertNoLibpqOverrides } from './ai-spend-baseline-target.mjs';

assertNoLibpqOverrides(process.env);
const ownerUrl = assertDisposableTarget(process.env.DATABASE_URL, ownerRole);
process.env.HON_RUNTIME_DATABASE_URL = assertDisposableTarget(process.env.HON_RUNTIME_DATABASE_URL, runtimeRole);
const forbidden = Object.keys(process.env).filter((k) => /^(?:OPENAI|ANTHROPIC|OPENROUTER|STRIPE|TWILIO|SENDGRID|SUPABASE|AWS|SHOPIFY|HON_(?:PROVIDER|AI|ACTION|EXTERNAL|PAYMENT|WORKER|SHOPIFY))(?:_|$)/i.test(k));
if (forbidden.length) throw new Error(`Refusing provider or execution variables (${forbidden.join(', ')}).`);
let networkCalls = 0;
globalThis.fetch = async () => { networkCalls += 1; throw new Error('EXTERNAL_NETWORK_FORBIDDEN'); };

const { RuntimeDatabaseService } = await import('../../../apps/api/dist/foundation/runtime-database.service.js');
const { AiInvocationPlanService } = await import('../../../apps/api/dist/ai/ai-invocation-plan.service.js');
const { ActionEngineService } = await import('../../../apps/api/dist/action/action-engine.service.js');
const { ChadFollowUpAssistantService } = await import('../../../apps/api/dist/chad-follow-up-assistant/chad-follow-up-assistant.service.js');
const { MayaCheckInService } = await import('../../../apps/api/dist/maya-check-in/maya-check-in.service.js');
const { AiAutoSendService } = await import('../../../apps/api/dist/ai-auto-send/ai-auto-send.service.js');

const admin = new pg.Client({ connectionString: ownerUrl, ssl: false });
const row = async (sql, args = []) => (await admin.query(sql, args)).rows[0];
const rows = async (sql, args = []) => (await admin.query(sql, args)).rows;
const settle = (p) => p.then((value) => ({ value }), (error) => ({ error }));
const code = (r) => r.error?.getResponse?.().code;
const status = (r) => r.error?.getStatus?.();
let groups = 0; const pass = (name) => console.log(`PASS AAS1 ${++groups} ${name}`);

const fake = { calls: 0, onCall: null, maya: null };
const chadDraft = { subject: 'A friendly check-in', content: 'AAS1_DRAFT_TEXT Hi, we would love to see you at a trial class this week.' };
const chadProvider = { readiness: () => 'READY', generate: async () => { fake.calls += 1; await fake.onCall?.(); return { draft: chadDraft, inputTokens: 200, outputTokens: 100, providerCostMicrounits: 600 }; } };
const mayaProvider = { readiness: () => 'READY', generate: async () => { fake.calls += 1; await fake.onCall?.(); return { proposal: fake.maya, inputTokens: 900, outputTokens: 300, providerCostMicrounits: 800 }; } };
const db = new RuntimeDatabaseService(), plans = new AiInvocationPlanService(db), actions = new ActionEngineService(db);
const chad = new ChadFollowUpAssistantService(db, plans, actions, chadProvider);
const maya = new MayaCheckInService(db, plans, mayaProvider);
const sw = new AiAutoSendService(db);
const catalog = K();
const ctx = (o, patch = {}) => ({ organizationId: o.id, schoolId: o.school, principalId: o.principal, externalSubject: o.subject, principalType: 'HUMAN_USER', source: 'HUMAN_UI', requestId: K(), correlationId: K(), idempotencyKey: K(), ...patch });
const smsAnswer = (patch = {}) => ({ summary: 'Blake has not trained for five weeks.', message: 'Hi [First name], we miss you on the mat! Is there a class time that works better?', subject: '', ...patch });

async function makeOrg(label) {
  const o = { label, id: K(), school: K(), user: K(), principal: K(), role: K(), subject: `aas1-${label}-owner-${K()}`, policy: K() };
  await admin.query('BEGIN');
  await admin.query("INSERT INTO hon.organizations(id,legal_name,display_name) VALUES($1,'AAS1 synthetic organization','AAS1 synthetic organization')", [o.id]);
  await admin.query("INSERT INTO hon.schools(id,organization_id,name,slug,timezone) VALUES($1::uuid,$2,'Synthetic Dojo',$1::uuid::text,'UTC')", [o.school, o.id]);
  await admin.query("INSERT INTO hon.organization_entitlements(organization_id,tier,status,effective_from) VALUES($1,'COMPLETE','ACTIVE',clock_timestamp()-interval '1 day')", [o.id]);
  await admin.query("INSERT INTO hon.users(id,external_subject,email,display_name) VALUES($1::uuid,$2,$1::uuid::text||'@example.test','Avery Synthowner')", [o.user, o.subject]);
  await admin.query("INSERT INTO hon.principals(id,principal_type,user_id,display_name) VALUES($1,'HUMAN_USER',$2,'Avery Synthowner')", [o.principal, o.user]);
  await admin.query("INSERT INTO hon.roles(id,organization_id,code,name,is_system_role) VALUES($1,$2,'OWNER','AAS1 synthetic owner',true)", [o.role, o.id]);
  await admin.query('INSERT INTO hon.role_permissions(role_id,organization_id,permission_code) SELECT $1,$2,code FROM hon.permissions', [o.role, o.id]);
  await admin.query("INSERT INTO hon.principal_role_grants(organization_id,school_id,principal_id,role_id,granted_by_principal_id,effective_from) VALUES($1,$2,$3,$4,$3,clock_timestamp()-interval '3 days')", [o.id, o.school, o.principal, o.role]);
  await admin.query("INSERT INTO hon.hq_ai_routing_policies(policy_id,organization_id,school_id,capability,active,minimum_tier,max_cost_micros,effective_from) VALUES($1,$2,$3,'TEXT',true,'COMPLETE',150000,'2020-01-01')", [o.policy, o.id, o.school]);
  await admin.query('INSERT INTO hon.hq_ai_routing_candidates(policy_id,ordinal,catalog_id) VALUES($1,0,$2)', [o.policy, catalog]);
  await admin.query("INSERT INTO hon.action_policies(organization_id,school_id,action_code,authority_mode,policy_version,effective_from) VALUES($1,$2,'crm.follow_up_draft.propose','CONFIRM',1,clock_timestamp()-interval '1 day')", [o.id, o.school]);
  await admin.query('COMMIT');
  return o;
}
async function addStaff(o, label, permissions) {
  const st = { ...o, user: K(), principal: K(), role: K(), subject: `aas1-${label}-${K()}` };
  await admin.query('BEGIN');
  await admin.query("INSERT INTO hon.users(id,external_subject,email,display_name) VALUES($1::uuid,$2,$1::uuid::text||'@example.test','Sam Synthstaff')", [st.user, st.subject]);
  await admin.query("INSERT INTO hon.principals(id,principal_type,user_id,display_name) VALUES($1,'HUMAN_USER',$2,'Sam Synthstaff')", [st.principal, st.user]);
  await admin.query("INSERT INTO hon.roles(id,organization_id,code,name,is_system_role) VALUES($1,$2,$3,'AAS1 synthetic staff',false)", [st.role, o.id, 'AAS1_' + label.toUpperCase()]);
  await admin.query('INSERT INTO hon.role_permissions(role_id,organization_id,permission_code) SELECT $1,$2,unnest($3::text[])', [st.role, o.id, permissions]);
  await admin.query("INSERT INTO hon.principal_role_grants(organization_id,school_id,principal_id,role_id,granted_by_principal_id,effective_from) VALUES($1,$2,$3,$4,$5,clock_timestamp()-interval '2 days')", [o.id, o.school, st.principal, st.role, o.principal]);
  await admin.query('COMMIT');
  return st;
}
async function addLead(o) {
  const l = { person: K(), lead: K(), pipeline: K(), stage: K() };
  await admin.query('BEGIN');
  await admin.query("INSERT INTO hon.people(id,organization_id,school_id,given_name,family_name,email,phone_e164) VALUES($1,$2,$3,'Robin','Synthlead','lead@example.test',NULL)", [l.person, o.id, o.school]);
  await admin.query("INSERT INTO hon.crm_pipelines(id,organization_id,school_id,name) VALUES($1,$2,$3,'AAS1 pipeline')", [l.pipeline, o.id, o.school]);
  await admin.query("INSERT INTO hon.crm_pipeline_stages(id,organization_id,school_id,pipeline_id,name,position) VALUES($1,$2,$3,$4,'New',1)", [l.stage, o.id, o.school, l.pipeline]);
  await admin.query("INSERT INTO hon.crm_leads(id,organization_id,school_id,primary_person_id,pipeline_id,pipeline_stage_id,status,source_code) VALUES($1,$2,$3,$4,$5,$6,'OPEN','AAS1_SOURCE')", [l.lead, o.id, o.school, l.person, l.pipeline, l.stage]);
  await admin.query('COMMIT');
  return l;
}
const SEEDED = ['people', 'student_profiles', 'billing_accounts', 'memberships', 'programs', 'class_sessions', 'attendance_records'];
const at = (days) => `clock_timestamp()+make_interval(mins=>${Math.round(days * 1440)})`;
async function seedStudent(o, name, phone, attended) {
  const p = K(), account = K(), sp = K(), id = K(), program = K();
  await admin.query('BEGIN');
  for (const t of SEEDED) await admin.query(`ALTER TABLE hon.${t} DISABLE TRIGGER USER`);
  await admin.query("INSERT INTO hon.programs(id,organization_id,school_id,name) VALUES($1,$2,$3,'Synthetic program '||$1::uuid::text)", [program, o.id, o.school]);
  await admin.query("INSERT INTO hon.people(id,organization_id,school_id,given_name,family_name,email,phone_e164) VALUES($1,$2,$3,$4,'Synthperson',$1::uuid::text||'@example.test',$5)", [p, o.id, o.school, name, phone]);
  await admin.query('INSERT INTO hon.student_profiles(id,organization_id,school_id,person_id) VALUES($1,$2,$3,$4)', [sp, o.id, o.school, p]);
  await admin.query('INSERT INTO hon.billing_accounts(id,organization_id,school_id,responsible_person_id) VALUES($1,$2,$3,$4)', [account, o.id, o.school, p]);
  await admin.query(`INSERT INTO hon.memberships(id,organization_id,school_id,billing_account_id,participant_person_id,plan_code,state,term_started_at,term_ends_at)
    VALUES($1,$2,$3,$4,$5,'SYNTH_PLAN_CODE','ACTIVE',${at(-300)},NULL)`, [id, o.id, o.school, account, p]);
  for (const d of attended) {
    const session = K();
    await admin.query(`INSERT INTO hon.class_sessions(id,organization_id,school_id,program_id,name,starts_at,ends_at,capacity,booking_policy) VALUES($1,$2,$3,$4,'Synthetic class',${at(-d)},${at(-d + 0.05)},20,'WALK_IN')`, [session, o.id, o.school, program]);
    await admin.query(`INSERT INTO hon.attendance_records(organization_id,school_id,class_session_id,student_profile_id,status,recorded_at,progression_enabled) VALUES($1,$2,$3,$4,'PRESENT',${at(-d)},false)`, [o.id, o.school, session, sp]);
  }
  await admin.query('SET CONSTRAINTS ALL IMMEDIATE');
  for (const t of SEEDED) await admin.query(`ALTER TABLE hon.${t} ENABLE TRIGGER USER`);
  await admin.query('COMMIT');
  return { membership: id, person: p };
}
async function consent(o, person, channel, value) {
  await admin.query(`INSERT INTO hon.communication_consents(organization_id,school_id,person_id,channel,status,source,captured_at,updated_by_principal_id) VALUES($1,$2,$3,$4,$5,'STAFF',now(),$6)
    ON CONFLICT (person_id,channel) DO UPDATE SET status=EXCLUDED.status,version=hon.communication_consents.version+1,updated_at=now()`, [o.id, o.school, person, channel, value, o.principal]);
}
const messagesFor = (id) => rows("SELECT * FROM hon.communication_messages WHERE origin_kind='AI_APPROVED_DRAFT' AND origin_id=$1", [id]);
const invocations = async (o) => Number((await row('SELECT count(*) n FROM hon.chad_follow_up_invocations WHERE organization_id=$1', [o.id])).n);
const flipOff = (o) => admin.query('UPDATE hon.school_ai_auto_send SET enabled=false, version=version+1 WHERE school_id=$1', [o.school]);
const CHAD = ['crm.lead.read', 'crm.assistant.follow_up_draft', 'ai.invocation.plan', 'ai.agent.chad.use'];

try {
  await admin.connect();
  assert.equal((await row('SELECT current_database() d')).d, database);

  // 1. Custody.
  for (const t of ['school_ai_auto_send', 'school_ai_auto_send_changes', 'ai_auto_send_requests']) {
    const c = await row("SELECT relrowsecurity r, relforcerowsecurity f FROM pg_class WHERE oid=('hon.'||$1)::regclass", [t]);
    assert.deepEqual([c.r, c.f], [true, true], t);
    for (const priv of ['SELECT', 'INSERT', 'UPDATE', 'DELETE']) assert.equal((await row('SELECT has_table_privilege($1,$2,$3) ok', [runtimeRole, `hon.${t}`, priv])).ok, false, `${t} ${priv}`);
  }
  const entry = { 'hon.read_school_ai_auto_send(text)': true, 'hon.set_school_ai_auto_send(text,jsonb,text)': true, 'hon.request_chad_auto_send(text,uuid,jsonb)': true,
    'hon.auto_send_chad_follow_up(text,uuid)': true, 'hon.request_maya_auto_send(text,uuid,jsonb)': true, 'hon.auto_send_maya_draft(text,uuid)': true,
    'hon.guard_ai_auto_send_rows()': false, 'hon.ai_auto_send_on()': false, 'hon.ai_auto_send_actor(text,text[])': false, 'hon.ai_auto_send_view(uuid)': false,
    'hon.ai_auto_send_time(jsonb)': false, 'hon.ai_auto_send_skipped(uuid,text,uuid,text)': false };
  for (const [f, ok] of Object.entries(entry)) {
    assert.equal((await row("SELECT has_function_privilege($1,$2::regprocedure,'EXECUTE') ok", [runtimeRole, f])).ok, ok, f);
    assert.equal((await row("SELECT coalesce(bool_or(a.grantee=0),false) pub FROM pg_proc p, aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a WHERE p.oid=$1::regprocedure", [f])).pub, false, f);
  }
  assert.deepEqual(await row("SELECT is_sensitive, is_staff_assignable FROM hon.permissions WHERE code='ai.auto_send.configure'"), { is_sensitive: true, is_staff_assignable: false });
  for (const c of ['ai_draft_sends_approval_method_check', 'maya_check_in_sends_approval_method_check']) assert.match((await row('SELECT pg_get_constraintdef(oid) d FROM pg_constraint WHERE conname=$1', [c])).d, /AUTOMATIC/);
  pass('custody: three forced-RLS tables with no runtime access; runtime executes exactly six definer entry points; the switch permission is owner-only (not staff-assignable); both send records accept AUTOMATIC');

  await admin.query("INSERT INTO hon.hq_ai_provider_connections(provider_id,display_name,state,credential_secret_ref) VALUES('OPENROUTER','AAS1 synthetic route','HEALTHY',$1) ON CONFLICT (provider_id) DO NOTHING", [`hon-secret:${K()}`]);
  await admin.query("INSERT INTO hon.hq_ai_model_catalog(catalog_id,provider_id,model_id,display_name,capabilities,modalities,active,minimum_tier,unit_cost_micros,cost_unit,effective_from) VALUES($1,'OPENROUTER','approved/aas1-synthetic','AAS1 synthetic model',ARRAY['TEXT'],ARRAY['TEXT'],true,'COMPLETE',2,'TOKEN','2020-01-01')", [catalog]);
  const a = await makeOrg('a'), b = await makeOrg('b');
  const staff = await addStaff(a, 'requester', [...CHAD, 'retention.review.read', 'communication.message.queue', 'ai.agent.maya.use']);
  const lead = await addLead(a);
  await consent(a, lead.person, 'EMAIL', 'OPTED_IN');

  // 2. The switch: OFF by default; staff read it, only the owner changes it, with version and key.
  assert.deepEqual(await sw.read(ctx(staff, { idempotencyKey: '' })), { enabled: false, version: 0, changedAt: null, changedBy: null, canChange: false });
  assert.equal(status(await settle(sw.set(ctx(staff), { enabled: true, expectedVersion: 0 }))), 403, 'staff cannot turn it on');
  assert.equal(status(await settle(sw.set(ctx(a), { enabled: true, expectedVersion: 5 }))), 409, 'stale version');
  assert.equal(status(await settle(sw.set(ctx(a), { enabled: 'yes', expectedVersion: 0 }))), 400);
  assert.equal(status(await settle(sw.set(ctx(a, { source: 'AI_AGENT' }), { enabled: true, expectedVersion: 0 }))), 403);
  const key = K();
  const on = await sw.set(ctx(a, { idempotencyKey: key }), { enabled: true, expectedVersion: 0 });
  assert.equal(on.replayed, false); assert.equal(on.settings.enabled, true); assert.equal(on.settings.version, 1); assert.equal(on.settings.changedBy, 'Avery Synthowner'); assert.equal(on.settings.canChange, true);
  assert.equal((await sw.set(ctx(a, { idempotencyKey: key }), { enabled: true, expectedVersion: 0 })).replayed, true);
  assert.equal(code(await settle(sw.set(ctx(a, { idempotencyKey: key }), { enabled: false, expectedVersion: 0 }))), 'IDEMPOTENCY_KEY_REUSED');
  assert.equal((await sw.read(ctx(b, { idempotencyKey: '' }))).enabled, false, 'another school is unaffected');
  assert.equal((await rows("SELECT 1 FROM hon.audit_events WHERE entity_id=$1 AND action_code='ai.auto_send.changed'", [a.school])).length, 1);
  assert.equal((await rows('SELECT 1 FROM hon.school_ai_auto_send_changes WHERE school_id=$1', [a.school])).length, 1);
  await assert.rejects(admin.query('DELETE FROM hon.school_ai_auto_send_changes WHERE school_id=$1', [a.school]), /IMMUTABLE_AI_AUTO_SEND/);
  await assert.rejects(admin.query('UPDATE hon.school_ai_auto_send SET enabled=false WHERE school_id=$1', [a.school]), /IMMUTABLE_AI_AUTO_SEND/);
  pass('switch: off by default; staff read it but cannot change it; owner turns it on with the version and a key (exact replay, reused key refused, stale version 409); history and audit kept; other schools unaffected; rows guarded');

  // 3. Chad, ON, asked with "send automatically": queued now, unedited, no approval request.
  const before = fake.calls;
  const auto = await chad.submit(ctx(staff), { leadId: lead.lead, expectedLeadVersion: 1, purpose: 'CHECK_IN', autoSend: { channel: 'EMAIL', sendAt: null } });
  assert.equal(auto.status, 'APPROVED', JSON.stringify(auto)); assert.equal(auto.actionRequestId, null); assert.equal(fake.calls, before + 1);
  const [m1] = await messagesFor(auto.id);
  assert.equal(m1.lifecycle, 'QUEUED'); assert.equal(m1.channel, 'EMAIL'); assert.equal(m1.recipient_person_id, lead.person); assert.equal(m1.content, chadDraft.content); assert.equal(m1.email_subject, chadDraft.subject);
  const s1 = await row('SELECT * FROM hon.ai_draft_sends WHERE source_id=$1', [auto.id]);
  assert.deepEqual([s1.approval_method, s1.approved_by, s1.outcome, s1.voice_turn_id], ['AUTOMATIC', staff.principal, 'QUEUED', null]);
  assert.equal((await chad.readSend(ctx(staff), auto.id)).send.approvalMethod, 'AUTOMATIC');
  assert.equal((await chad.generate(ctx(staff), auto.id)).status, 'APPROVED', 'a retry after the automatic send changes nothing');
  assert.equal((await messagesFor(auto.id)).length, 1);
  pass('Chad on: asked with send automatically, the draft queues once as written (email to the lead), approved by AUTOMATIC as the requester, no Action Engine request');

  // 4. Chad refusals at ask time leave nothing behind.
  const count = await invocations(a);
  assert.equal(code(await settle(chad.submit(ctx(staff), { leadId: lead.lead, expectedLeadVersion: 1, purpose: 'INTRODUCTION', autoSend: { channel: 'SMS', sendAt: null } }))), 'AI_AUTO_SEND_NO_CONSENT');
  assert.equal(status(await settle(chad.submit(ctx(staff), { leadId: lead.lead, expectedLeadVersion: 1, purpose: 'INTRODUCTION', autoSend: { channel: 'FAX', sendAt: null } }))), 400);
  assert.equal(await invocations(a), count, 'a refused auto-send asks nothing');
  // Without autoSend while ON: the normal approval path.
  const plain = await chad.submit(ctx(staff), { leadId: lead.lead, expectedLeadVersion: 1, purpose: 'REENGAGEMENT' });
  assert.equal(plain.status, 'AWAITING_APPROVAL'); assert.deepEqual(await messagesFor(plain.id), []);
  pass('Chad refusals: no consent or a bad channel asks nothing; without "send automatically" the draft waits for approval as before');

  // 5. Switch turned OFF while Chad is writing: nothing is sent; it goes to approval.
  fake.onCall = () => flipOff(a);
  const late = await chad.submit(ctx(staff), { leadId: lead.lead, expectedLeadVersion: 1, purpose: 'TRIAL_REMINDER', autoSend: { channel: 'EMAIL', sendAt: null } });
  fake.onCall = null;
  assert.equal(late.status, 'AWAITING_APPROVAL'); assert.deepEqual(await messagesFor(late.id), []);
  assert.equal((await row("SELECT next_state->>'reason' r FROM hon.audit_events WHERE entity_id=$1 AND action_code='ai.auto_send.skipped'", [late.id])).r, 'OFF');
  assert.deepEqual(Object.values(await row('SELECT version, channel, send_at FROM hon.ai_draft_send_plans WHERE source_id=$1', [late.id])), [1, 'EMAIL', null], 'the choice stays as send plan v1 for the approver');
  assert.equal(code(await settle(chad.submit(ctx(staff), { leadId: lead.lead, expectedLeadVersion: 1, purpose: 'CHECK_IN', autoSend: { channel: 'EMAIL', sendAt: null } }))), 'AI_AUTO_SEND_OFF');
  pass('Chad off: turning the switch off while the draft is written sends nothing (audited OFF) and leaves it for approval; asking while off is refused');

  // 6. Maya, ON: the unedited check-in queues to the student with the first name filled in.
  const cur = await sw.read(ctx(a, { idempotencyKey: '' }));
  await sw.set(ctx(a), { enabled: true, expectedVersion: cur.version });
  const blake = await seedStudent(a, 'Blake', '+15555550101', [35, 38, 41, 44, 50]);
  const quinn = await seedStudent(a, 'Quinn', '+15555550103', [36, 40, 47]);
  await consent(a, blake.person, 'SMS', 'OPTED_IN'); await consent(a, quinn.person, 'SMS', 'OPTED_IN');
  assert.equal(code(await settle(maya.request(ctx(staff), { membershipId: blake.membership, channel: 'SMS', note: '', autoSend: { recipient: 'BILLING_CONTACT', sendAt: null } }))), 'AI_AUTO_SEND_INVALID', 'no separate billing contact');
  fake.maya = smsAnswer();
  const mv = await maya.request(ctx(staff), { membershipId: blake.membership, channel: 'SMS', note: '', autoSend: { recipient: 'STUDENT', sendAt: null } });
  assert.equal(mv.status, 'APPLIED', JSON.stringify(mv)); assert.equal(mv.send.approvalMethod, 'AUTOMATIC'); assert.equal(mv.send.edited, false);
  const [m2] = await messagesFor(mv.id);
  assert.equal(m2.content, 'Hi Blake, we miss you on the mat! Is there a class time that works better?'); assert.equal(m2.recipient_person_id, blake.person);
  pass('Maya on: asked with send automatically, the unedited check-in queues to the student with the first name filled in, recorded AUTOMATIC and not edited');

  // 7. Maya answer with a problem (a discount) is never sent on its own.
  fake.maya = smsAnswer({ message: 'Hi [First name], come back and get a free month on us!' });
  const mp = await maya.request(ctx(staff), { membershipId: quinn.membership, channel: 'SMS', note: '', autoSend: { recipient: 'STUDENT', sendAt: null } });
  assert.equal(mp.status, 'RESULT_REJECTED'); assert.equal(mp.send, null); assert.deepEqual(await messagesFor(mp.id), []);
  pass('Maya problems: a draft that promises money is rejected as before and is never sent automatically');

  // 7b. The shared daily cap: a person who already got 3 AI messages today gets nothing automatically; the draft waits for approval.
  for (let n = 0; n < 2; n++) await admin.query(`INSERT INTO hon.communication_messages(organization_id,school_id,recipient_person_id,channel,content,lifecycle,scheduled_at,created_by_principal_id,
      queued_by_principal_id,origin_kind,origin_id,email_subject) SELECT organization_id,school_id,recipient_person_id,channel,content,lifecycle,scheduled_at,created_by_principal_id,
      queued_by_principal_id,origin_kind,gen_random_uuid(),email_subject FROM hon.communication_messages WHERE id=$1`, [m1.id]);
  const capped = await chad.submit(ctx(staff), { leadId: lead.lead, expectedLeadVersion: 1, purpose: 'INTRODUCTION', autoSend: { channel: 'EMAIL', sendAt: null } });
  assert.equal(capped.status, 'AWAITING_APPROVAL', JSON.stringify(capped)); assert.deepEqual(await messagesFor(capped.id), []);
  assert.equal((await row("SELECT next_state->>'reason' r FROM hon.audit_events WHERE entity_id=$1 AND action_code='ai.auto_send.skipped'", [capped.id])).r, 'DAILY_CAP');
  // A fallback whose approval request fails once (not an access lapse) is retried: same reason, still one plan, then approval.
  const propose = chad.actions.proposeInTransaction;
  chad.actions.proposeInTransaction = async () => { chad.actions.proposeInTransaction = propose; throw new Error('transient'); };
  await assert.rejects(chad.submit(ctx(staff), { leadId: lead.lead, expectedLeadVersion: 1, purpose: 'CHECK_IN', autoSend: { channel: 'EMAIL', sendAt: null } }), /transient/);
  const stuck = await row("SELECT id, status FROM hon.chad_follow_up_invocations WHERE requested_by=$1 ORDER BY created_at DESC LIMIT 1", [staff.principal]);
  assert.equal(stuck.status, 'RESULT_RECORDED');
  assert.equal((await chad.generate(ctx(staff), stuck.id)).status, 'AWAITING_APPROVAL', 'the retry reaches approval');
  assert.equal((await rows('SELECT 1 FROM hon.ai_draft_send_plans WHERE source_id=$1', [stuck.id])).length, 1);
  assert.deepEqual((await rows("SELECT next_state->>'reason' r FROM hon.audit_events WHERE entity_id=$1 AND action_code='ai.auto_send.skipped'", [stuck.id])).map((x) => x.r), ['DAILY_CAP', 'DAILY_CAP']);
  pass('cap: a person who already got 3 AI messages in 24 hours gets nothing automatically; the draft waits for approval (audited DAILY_CAP), and a retried fallback keeps one plan');

  // 8. Isolation and the worker: another school cannot read the switch of this one; the worker still checks STOP at send time.
  assert.equal(status(await settle(sw.read(ctx({ ...b, subject: staff.subject, principal: staff.principal }, { idempotencyKey: '' })))), 403);
  assert.equal(networkCalls, 0);
  pass('isolation: staff of one school cannot read another school\'s switch; no network calls');

  { const verify = await (await import('node:fs/promises')).readFile(new URL('../../../infra/postgres/011_verify_supabase_hon_runtime.sql', import.meta.url), 'utf8');
    const section = verify.split('-- Automatic AI sending exact verification (0813)')[1]?.split('-- End automatic AI sending exact verification.')[0];
    assert.ok(section, '0813 verify section present');
    await admin.query(section.slice(section.indexOf('\nDO $$')).replaceAll('hon_runtime', runtimeRole)); }
  pass('011: the 0813 exact verification passes');
  console.log(`AAS1 automatic AI sending: ${groups} groups passed, ${fake.calls} fake provider calls, 0 network calls`);
} finally {
  await admin.end().catch(() => {});
  await db.onModuleDestroy?.().catch?.(() => {});
}
