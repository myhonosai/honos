/**
 * Google review requests (0739, tightened by 0740) through the real API service and the restricted runtime role on a fresh disposable AI-0
 * fixture. Nothing leaves the machine: requests only become queued messages, and fetch is refused. Synthetic names only.
 */
import assert from 'node:assert/strict';
import { randomUUID as K } from 'node:crypto';
import pg from 'pg';
import { AI0_DATABASE as database, AI0_OWNER_ROLE as ownerRole, AI0_RUNTIME_ROLE as runtimeRole, assertDisposableTarget, assertNoLibpqOverrides } from './ai-spend-baseline-target.mjs';

assertNoLibpqOverrides(process.env);
const ownerUrl = assertDisposableTarget(process.env.DATABASE_URL, ownerRole);
process.env.HON_RUNTIME_DATABASE_URL = assertDisposableTarget(process.env.HON_RUNTIME_DATABASE_URL, runtimeRole);
const forbidden = Object.keys(process.env).filter((k) => /^(?:OPENAI|ANTHROPIC|OPENROUTER|STRIPE|TWILIO|SENDGRID|SUPABASE|AWS|SHOPIFY|ZERNIO|HON_(?:PROVIDER|AI|ACTION|EXTERNAL|PAYMENT|WORKER|SHOPIFY|ZERNIO|REVIEW))(?:_|$)/i.test(k));
if (forbidden.length) throw new Error(`Refusing provider or execution variables (${forbidden.join(', ')}).`);
let networkCalls = 0;
globalThis.fetch = async () => { networkCalls += 1; throw new Error('EXTERNAL_NETWORK_FORBIDDEN'); };

const { RuntimeDatabaseService } = await import('../../../apps/api/dist/foundation/runtime-database.service.js');
const { SchoolReviewRequestsService } = await import('../../../apps/api/dist/marketing/social/school-review-requests.service.js');
const { SOCIAL_HUMAN_SETTINGS } = await import('../../../apps/api/dist/marketing/social/school-social.service.js');

const admin = new pg.Client({ connectionString: ownerUrl, ssl: false });
const row = async (sql, args = []) => (await admin.query(sql, args)).rows[0];
const rows = async (sql, args = []) => (await admin.query(sql, args)).rows;
const settle = (p) => p.then((value) => ({ value }), (error) => ({ error }));
const code = (r) => r.error?.getResponse?.().code;
const httpStatus = (r) => r.error?.getStatus?.();
let groups = 0; const pass = (name) => console.log(`PASS RR1 ${++groups} ${name}`);

const db = new RuntimeDatabaseService(), service = new SchoolReviewRequestsService(db);
const sendSwitch = (on) => { if (on) process.env.HON_REVIEW_REQUEST_SEND_APPROVED = 'true'; else delete process.env.HON_REVIEW_REQUEST_SEND_APPROVED; };
const ctx = (o, patch = {}) => ({ organizationId: o.id, schoolId: o.school, principalId: o.principal, externalSubject: o.subject, principalType: 'HUMAN_USER', source: 'HUMAN_UI', requestId: K(), correlationId: K(), idempotencyKey: K(), ...patch });
const readCtx = (o) => ctx(o, { idempotencyKey: '' });
const LINK = 'https://g.page/r/SyntheticDojoReview/review';

async function makeOrg(label) {
  const o = { label, id: K(), school: K(), user: K(), principal: K(), role: K(), subject: `rr1-${label}-${K()}` };
  await admin.query('BEGIN');
  await admin.query("INSERT INTO hon.organizations(id,legal_name,display_name) VALUES($1,'RR1 synthetic organization','RR1 synthetic organization')", [o.id]);
  await admin.query("INSERT INTO hon.schools(id,organization_id,name,slug,timezone) VALUES($1::uuid,$2,'Synthetic Dojo',$1::uuid::text,'UTC')", [o.school, o.id]);
  await admin.query("INSERT INTO hon.organization_entitlements(organization_id,tier,status,effective_from) VALUES($1,'COMPLETE','ACTIVE',clock_timestamp()-interval '1 day')", [o.id]);
  await admin.query("INSERT INTO hon.users(id,external_subject,email,display_name) VALUES($1::uuid,$2,$1::uuid::text||'@example.test','RR1 synthetic owner')", [o.user, o.subject]);
  await admin.query("INSERT INTO hon.principals(id,principal_type,user_id,display_name) VALUES($1,'HUMAN_USER',$2,'RR1 synthetic owner')", [o.principal, o.user]);
  await admin.query("INSERT INTO hon.roles(id,organization_id,code,name,is_system_role) VALUES($1,$2,'OWNER','RR1 synthetic owner',true)", [o.role, o.id]);
  await admin.query('INSERT INTO hon.role_permissions(role_id,organization_id,permission_code) SELECT $1,$2,code FROM hon.permissions', [o.role, o.id]);
  await admin.query("INSERT INTO hon.principal_role_grants(organization_id,school_id,principal_id,role_id,granted_by_principal_id,effective_from) VALUES($1,$2,$3,$4,$3,clock_timestamp()-interval '1 day')", [o.id, o.school, o.principal, o.role]);
  const program = K(), curriculum = K();
  await admin.query("INSERT INTO hon.programs(id,organization_id,school_id,name) VALUES($1,$2,$3,'Synthetic program')", [program, o.id, o.school]);
  await admin.query("INSERT INTO hon.curricula(id,organization_id,school_id,name,lifecycle,model_code) VALUES($1,$2,$3,'Synthetic curriculum','PUBLISHED','LINEAR')", [curriculum, o.id, o.school]);
  await admin.query('COMMIT');
  return { ...o, program, curriculum, rank: 0 };
}
async function addStaff(o, label, permissions) {
  const s = { ...o, user: K(), principal: K(), role: K(), subject: `rr1-${label}-${K()}` };
  await admin.query('BEGIN');
  await admin.query("INSERT INTO hon.users(id,external_subject,email,display_name) VALUES($1::uuid,$2,$1::uuid::text||'@example.test','RR1 synthetic staff')", [s.user, s.subject]);
  await admin.query("INSERT INTO hon.principals(id,principal_type,user_id,display_name) VALUES($1,'HUMAN_USER',$2,'RR1 synthetic staff')", [s.principal, s.user]);
  await admin.query("INSERT INTO hon.roles(id,organization_id,code,name,is_system_role) VALUES($1,$2,$3,'RR1 synthetic staff',false)", [s.role, o.id, 'RR1_' + label.toUpperCase()]);
  await admin.query('INSERT INTO hon.role_permissions(role_id,organization_id,permission_code) SELECT $1,$2,unnest($3::text[])', [s.role, o.id, permissions]);
  await admin.query("INSERT INTO hon.principal_role_grants(organization_id,school_id,principal_id,role_id,granted_by_principal_id,effective_from) VALUES($1,$2,$3,$4,$5,clock_timestamp()-interval '1 day')", [o.id, o.school, s.principal, s.role, o.principal]);
  await admin.query('COMMIT');
  return s;
}
// A synthetic student with an active membership. `parent` makes a child whose billing contact is the parent. `promoted`
// and `classes` are days ago. Written by the migration owner with user triggers paused (disposable fixture only).
const SEEDED = ['people', 'student_profiles', 'billing_accounts', 'memberships', 'class_sessions', 'attendance_records'];
async function student(o, name, { parent = null, phone = '+15550100000', promoted = [], classes = [] } = {}) {
  const p = K(), sp = K(), account = K(), parentId = parent ? K() : null;
  await admin.query('BEGIN');
  for (const t of SEEDED) await admin.query(`ALTER TABLE hon.${t} DISABLE TRIGGER USER`);
  await admin.query("INSERT INTO hon.people(id,organization_id,school_id,given_name,family_name,email,phone_e164) VALUES($1,$2,$3,$4,'Synthperson',$1::uuid::text||'@example.test',$5)", [p, o.id, o.school, name, parent ? null : phone]);
  if (parent) await admin.query("INSERT INTO hon.people(id,organization_id,school_id,given_name,family_name,email,phone_e164) VALUES($1,$2,$3,$4,'Synthparent',$1::uuid::text||'@example.test',$5)", [parentId, o.id, o.school, parent, phone]);
  await admin.query('INSERT INTO hon.student_profiles(id,organization_id,school_id,person_id) VALUES($1,$2,$3,$4)', [sp, o.id, o.school, p]);
  await admin.query('INSERT INTO hon.billing_accounts(id,organization_id,school_id,responsible_person_id) VALUES($1,$2,$3,$4)', [account, o.id, o.school, parentId ?? p]);
  await admin.query(`INSERT INTO hon.memberships(id,organization_id,school_id,billing_account_id,participant_person_id,plan_code,state,term_started_at,term_ends_at)
    VALUES($1,$2,$3,$4,$5,'SYNTH_PLAN_CODE','ACTIVE',clock_timestamp()-interval '300 days',NULL)`, [K(), o.id, o.school, account, p]);
  for (const d of classes) {
    const session = K();
    await admin.query(`INSERT INTO hon.class_sessions(id,organization_id,school_id,program_id,name,starts_at,ends_at,capacity,booking_policy) VALUES($1,$2,$3,$4,'Synthetic class',clock_timestamp()-make_interval(hours=>$5),clock_timestamp()-make_interval(hours=>$5)+interval '1 hour',20,'WALK_IN')`, [session, o.id, o.school, o.program, Math.round(d * 24)]);
    await admin.query(`INSERT INTO hon.attendance_records(organization_id,school_id,class_session_id,student_profile_id,status,recorded_at,progression_enabled) VALUES($1,$2,$3,$4,'PRESENT',clock_timestamp()-make_interval(hours=>$5),false)`, [o.id, o.school, session, sp, Math.round(d * 24)]);
  }
  await admin.query('SET CONSTRAINTS ALL IMMEDIATE');
  for (const t of SEEDED) await admin.query(`ALTER TABLE hon.${t} ENABLE TRIGGER USER`);
  await admin.query('COMMIT');
  for (const d of promoted) {
    const enrollment = K(), rank = K(), event = K(), candidate = K();
    await admin.query("INSERT INTO hon.student_curriculum_enrollments(id,organization_id,school_id,student_profile_id,curriculum_id,enrolled_at) VALUES($1,$2,$3,$4,$5,clock_timestamp()-interval '200 days')", [enrollment, o.id, o.school, sp, o.curriculum]);
    await admin.query("INSERT INTO hon.curriculum_ranks(id,organization_id,school_id,curriculum_id,name,progression_order) VALUES($1,$2,$3,$4,'Synthetic belt '||$5::int,$5)", [rank, o.id, o.school, o.curriculum, ++o.rank]);
    await admin.query("INSERT INTO hon.testing_events(id,organization_id,school_id,curriculum_id,name,starts_at) VALUES($1,$2,$3,$4,'Synthetic belt test',clock_timestamp()-make_interval(hours=>$5))", [event, o.id, o.school, o.curriculum, Math.round(d * 24)]);
    await admin.query('INSERT INTO hon.testing_candidates(id,organization_id,school_id,testing_event_id,student_curriculum_enrollment_id,target_rank_id) VALUES($1,$2,$3,$4,$5,$6)', [candidate, o.id, o.school, event, enrollment, rank]);
    await admin.query("INSERT INTO hon.promotion_decisions(organization_id,school_id,testing_candidate_id,student_curriculum_enrollment_id,target_rank_id,status,instructor_principal_id,decided_at) VALUES($1,$2,$3,$4,$5,'PROMOTED',$7,clock_timestamp()-make_interval(hours=>$6))",
      [o.id, o.school, candidate, enrollment, rank, Math.round(d * 24), o.principal]);
  }
  return { id: sp, person: p, parent: parentId, name };
}
async function consent(o, person, channel, { serviceOnly = false } = {}) {
  const k = await row(`INSERT INTO hon.communication_consents(organization_id,school_id,person_id,channel,status,source,captured_at,updated_by_principal_id) VALUES($1,$2,$3,$4,'OPTED_IN','STAFF',now(),$5)
    ON CONFLICT (person_id,channel) DO UPDATE SET status=EXCLUDED.status,version=hon.communication_consents.version+1,updated_at=now() RETURNING id`, [o.id, o.school, person, channel, o.principal]);
  if (serviceOnly) {
    await admin.query(`INSERT INTO hon.communication_consent_captures(organization_id,school_id,consent_id,channel,status,consent_version,method,evidence,actor_principal_id,text_marketing)
      VALUES($1,$2,$3,'SMS','OPTED_IN',1,'LEAD_FORM','{}'::jsonb,$4,false)`, [o.id, o.school, k.id, o.principal]);
  }
}
const settingsInput = (patch = {}) => ({ reviewLink: LINK, smsText: 'Hi [First name], congrats on the new belt! A review helps: [Review link]',
  emailSubject: 'A quick favor, [First name]?', emailBody: 'Hi [First name],\n\nWould you share a Google review?\n[Review link]\n\nThank you!',
  afterPromotion: true, afterClasses: null, channel: 'SMS_THEN_EMAIL', expectedVersion: 0, ...patch });
// Straight to the runtime entry point, past the API's own checks, to prove the database refuses on its own.
const direct = (o, fn, input) => db.withTenantTransaction(ctx(o), async (c) => {
  await c.query(SOCIAL_HUMAN_SETTINGS, [o.subject]);
  const requestId = (await c.query("SELECT current_setting('app.hon_request_id',true) r")).rows[0].r;
  return (await c.query(`SELECT hon.${fn}($1,$2::jsonb,$3,$4::uuid,$4::uuid) data`, [o.subject, JSON.stringify(input), K(), requestId])).rows[0].data;
});
const counts = async (o) => row(`SELECT (SELECT count(*)::int FROM hon.school_review_requests WHERE school_id=$1) r,
  (SELECT count(*)::int FROM hon.school_review_request_settings WHERE school_id=$1) s,
  (SELECT count(*)::int FROM hon.communication_messages WHERE school_id=$1 AND origin_kind='REVIEW_REQUEST') m`, [o.school]);

try {
  await admin.connect();
  assert.equal((await row('SELECT current_database() d')).d, database);

  // 1. Custody: four definer entry points for the runtime, every helper closed, nothing to PUBLIC, no table privilege, forced RLS.
  const entry = ['read_school_review_requests', 'save_school_review_request_settings', 'send_school_review_requests', 'skip_school_review_request'];
  const fns = await rows("SELECT p.oid,p.proname,p.prosecdef FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='hon' AND (p.proname ~ 'review_request')");
  assert.equal(fns.length, 12, fns.map((f) => f.proname).join(','));
  for (const f of fns) {
    assert.equal((await row("SELECT has_function_privilege($1,$2::oid,'EXECUTE') ok", [runtimeRole, f.oid])).ok, entry.includes(f.proname), f.proname);
    assert.equal((await row("SELECT coalesce(bool_or(a.grantee=0),false) pub FROM pg_proc p, aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a WHERE p.oid=$1", [f.oid])).pub, false, f.proname);
    if (entry.includes(f.proname)) assert.equal(f.prosecdef, true, f.proname);
  }
  for (const t of ['school_review_request_settings', 'school_review_requests']) {
    const r = await row("SELECT c.relrowsecurity rls,c.relforcerowsecurity f FROM pg_class c WHERE c.oid=('hon.'||$1)::regclass", [t]);
    assert.deepEqual([r.rls, r.f], [true, true], t);
    for (const p of ['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE']) assert.equal((await row('SELECT has_table_privilege($1,$2,$3) ok', [runtimeRole, 'hon.' + t, p])).ok, false, t + ' ' + p);
  }
  assert.match((await row("SELECT pg_get_constraintdef(oid) d FROM pg_constraint WHERE conname='communication_messages_origin_kind_check'")).d, /REVIEW_REQUEST/);
  pass('custody: four definer runtime entry points, eight helpers closed, nothing to PUBLIC, no table privilege, forced RLS; messages accept origin REVIEW_REQUEST');

  // 2. Settings: defaults until saved; manage permission; strict shape; version check; replay.
  const a = await makeOrg('a'), b = await makeOrg('b');
  const inboxOnly = await addStaff(a, 'inbox', ['marketing.social.inbox']);
  const inboxQueue = await addStaff(a, 'queue', ['marketing.social.inbox', 'communication.message.queue']);
  const view0 = await service.read(readCtx(a));
  assert.equal(view0.settings.version, 0); assert.equal(view0.settings.reviewLink, null); assert.equal(view0.settings.afterPromotion, true);
  assert.equal(view0.settings.channel, 'SMS_THEN_EMAIL'); assert.equal(view0.sendEnabled, false); assert.deepEqual([view0.ready, view0.recent], [[], []]);
  for (const bad of [settingsInput({ reviewLink: 'https://evil.example/r' }), settingsInput({ reviewLink: 'http://g.page/r/x' }), settingsInput({ smsText: 'No link here [First name]' }),
    settingsInput({ smsText: 'Hi [Name] [Review link]' }), settingsInput({ smsText: 'x'.repeat(310) + ' [Review link]' }), settingsInput({ emailSubject: 'Review [Review link]' }),
    settingsInput({ afterClasses: 15 }), settingsInput({ channel: 'PUSH' }), { ...settingsInput(), extra: 1 },
    // 0740: no more than three of each placeholder; only Google review or Maps links (never the google.com/url redirector).
    settingsInput({ smsText: '[Review link] [Review link] [Review link] [Review link]' }), settingsInput({ emailBody: '[First name] '.repeat(4) + '[Review link]' }),
    settingsInput({ reviewLink: 'https://www.google.com/url?q=https://evil.example/' }), settingsInput({ reviewLink: 'https://www.google.com/search?q=dojo' })]) {
    const r = await settle(service.saveSettings(ctx(a), bad));
    assert.deepEqual([httpStatus(r), code(r)], [400, 'REVIEW_REQUEST_INVALID'], JSON.stringify(bad).slice(0, 80));
  }
  for (const bad of [settingsInput({ reviewLink: 'https://evil.example/r' }), settingsInput({ smsText: 'Hi [Name] [Review link]' }), settingsInput({ emailBody: 'No link' }),
    settingsInput({ afterClasses: 15 }), { ...settingsInput(), extra: 1 },
    settingsInput({ smsText: '[Review link] [Review link] [Review link] [Review link]' }), settingsInput({ emailBody: '[First name] '.repeat(4) + '[Review link]' }),
    settingsInput({ reviewLink: 'https://www.google.com/url?q=https://evil.example/' }), settingsInput({ reviewLink: 'https://google.com/url?q=x' }),
    settingsInput({ reviewLink: 'https://www.google.com/maps/../url?q=https://evil.example/' }), settingsInput({ reviewLink: 'https://google.com/maps/%2E%2e/url?q=x' })]) await assert.rejects(direct(a, 'save_school_review_request_settings', bad), /REVIEW_REQUEST_INVALID/);
  // 0740: the longest template the database takes, filled with the longest link and name, still fits the queue's 4000 characters.
  { const longest = (await row("SELECT hon.review_request_text_ok($1,2000) ok", ['[First name][Review link]'.repeat(3) + 'x'.repeat(2000 - 75)])).ok;
    assert.equal(longest, true);
    assert.equal((await row("SELECT hon.review_request_text_ok($1,2000) ok", ['[Review link]'.repeat(4)])).ok, false);
    assert.ok(2000 + 3 * (300 - 13) + 3 * (60 - 12) <= 4000);
    for (const ok of ['https://maps.app.goo.gl/Abc', 'https://www.google.com/maps/place/Dojo', 'https://google.com/maps?cid=1', 'https://search.google.com/local/writereview?placeid=x', LINK]) {
      assert.equal((await row('SELECT hon.review_request_link_ok($1) ok', [ok])).ok, true, ok); } }
  for (const bad of [{ studentIds: [] }, { studentIds: ['A'.repeat(36)] }, { studentIds: [K(), 1] }]) await assert.rejects(direct(a, 'send_school_review_requests', bad), /REVIEW_REQUEST_INVALID/);
  await assert.rejects(direct(a, 'skip_school_review_request', { studentId: K(), more: 1 }), /REVIEW_REQUEST_INVALID/);
  const denied = await settle(service.saveSettings(ctx(inboxOnly), settingsInput()));
  assert.deepEqual([httpStatus(denied), code(denied)], [403, 'SOCIAL_FORBIDDEN']);
  assert.equal((await counts(a)).s, 0);
  const key = K();
  const saved = await service.saveSettings(ctx(a, { idempotencyKey: key }), settingsInput({ reviewLink: null }));
  assert.deepEqual([saved.replayed, saved.result.version, saved.result.reviewLink], [false, 1, null]);
  const replay = await service.saveSettings(ctx(a, { idempotencyKey: key }), settingsInput({ reviewLink: null }));
  assert.deepEqual([replay.replayed, replay.result.version], [true, 1]);
  const swap = await settle(service.saveSettings(ctx(a, { idempotencyKey: key }), settingsInput({ reviewLink: LINK })));
  assert.deepEqual([httpStatus(swap), code(swap)], [409, 'IDEMPOTENCY_KEY_REUSED']);
  const stale = await settle(service.saveSettings(ctx(a), settingsInput({ expectedVersion: 0 })));
  assert.deepEqual([httpStatus(stale), code(stale)], [409, 'REVIEW_REQUEST_VERSION_CONFLICT']);
  await assert.rejects(admin.query('DELETE FROM hon.school_review_request_settings WHERE school_id=$1', [a.school]), /REVIEW_REQUEST_RECORD_IMMUTABLE/);
  await assert.rejects(admin.query('UPDATE hon.school_review_request_settings SET sms_text=sms_text WHERE school_id=$1', [a.school]), /REVIEW_REQUEST_RECORD_IMMUTABLE/);
  pass('settings: defaults (version 0, after promotion, text then email) until saved; thirteen bad shapes (the 0740 placeholder and link rules among them) refused by the API and eleven by the database itself (dot segments among them); inbox-only staff refused with nothing written; version check; same key replays, a different body is refused; rows never deleted');

  // 3. Ready to ask: promoted in the last 14 days, or crossed the class count in the last 14 days; the billing contact gets it.
  const kid = await student(a, 'Kidsynth', { parent: 'Parentsynth', promoted: [3] });
  await consent(a, kid.parent, 'SMS');
  const adult = await student(a, 'Adultsynth', { promoted: [5] });
  await consent(a, adult.person, 'EMAIL');
  const oldPromo = await student(a, 'Oldsynth', { promoted: [20] });
  await consent(a, oldPromo.person, 'SMS');
  const serviceOnly = await student(a, 'Leadsynth', { promoted: [2] });
  await consent(a, serviceOnly.person, 'SMS', { serviceOnly: true });
  const tenth = await student(a, 'Tenthsynth', { classes: [...Array.from({ length: 9 }, (_, i) => 40 + i), 4] });
  await consent(a, tenth.person, 'SMS');
  const longAgo = await student(a, 'Longsynth', { classes: Array.from({ length: 12 }, (_, i) => 30 + i) });
  await consent(a, longAgo.person, 'SMS');
  const other = await student(b, 'Othersynth', { promoted: [1] });
  await consent(b, other.person, 'SMS');
  let view = await service.read(readCtx(a));
  const byId = (v) => Object.fromEntries(v.ready.map((r) => [r.studentId, r]));
  let ready = byId(view);
  assert.deepEqual(Object.keys(ready).sort(), [kid.id, adult.id, serviceOnly.id].sort());
  assert.deepEqual([ready[kid.id].reason, ready[kid.id].recipientName, ready[kid.id].recipientIsStudent, ready[kid.id].channel], ['PROMOTION', 'Parentsynth Synthparent', false, 'SMS']);
  assert.deepEqual([ready[adult.id].recipientIsStudent, ready[adult.id].channel], [true, 'EMAIL']);
  assert.equal(ready[serviceOnly.id].channel, null);
  await service.saveSettings(ctx(a), settingsInput({ expectedVersion: 1, afterClasses: 10 }));
  view = await service.read(readCtx(a)); ready = byId(view);
  assert.deepEqual(Object.keys(ready).sort(), [kid.id, adult.id, serviceOnly.id, tenth.id].sort());
  assert.deepEqual([ready[tenth.id].reason, ready[tenth.id].channel], ['CLASSES', 'SMS']);
  pass('ready: promoted 3 and 5 days ago listed (a child goes to the parent by text, an adult by email); promoted 20 days ago not; 10th class 4 days ago listed once the school picks 10 classes, 12 classes long ago not; a service-only lead-form text consent cannot carry it; the other school never shows');

  // 4. Sending: off by default with nothing recorded; needs the queue permission; then one queued message per reachable ready student.
  sendSwitch(false);
  const before = await counts(a);
  const off = await settle(service.send(ctx(a), { studentIds: [kid.id] }));
  assert.deepEqual([httpStatus(off), code(off)], [503, 'REVIEW_REQUEST_SEND_NOT_ENABLED']);
  assert.deepEqual(await counts(a), before);
  sendSwitch(true);
  const noQueue = await settle(service.send(ctx(inboxOnly), { studentIds: [kid.id] }));
  assert.deepEqual([httpStatus(noQueue), code(noQueue)], [403, 'SOCIAL_FORBIDDEN']);
  for (const bad of [{ studentIds: [] }, { studentIds: [kid.id, kid.id] }, { studentIds: ['nope'] }, { studentIds: Array.from({ length: 51 }, K) }, { ids: [kid.id] }]) {
    const r = await settle(service.send(ctx(a), bad));
    assert.deepEqual([httpStatus(r), code(r)], [400, 'REVIEW_REQUEST_INVALID']);
  }
  // No link yet on school b: refused, nothing written.
  const bOwner = b; await service.saveSettings(ctx(bOwner), settingsInput({ reviewLink: null }));
  const noLink = await settle(service.send(ctx(bOwner), { studentIds: [other.id] }));
  assert.deepEqual([httpStatus(noLink), code(noLink)], [409, 'REVIEW_REQUEST_NO_LINK']);
  assert.deepEqual([(await counts(b)).r, (await counts(b)).m], [0, 0]);
  assert.deepEqual(await counts(a), before);
  const sendKey = K();
  const sent = await service.send(ctx(inboxQueue, { idempotencyKey: sendKey }), { studentIds: [kid.id, adult.id, serviceOnly.id, oldPromo.id, other.id] });
  assert.equal(sent.replayed, false);
  assert.deepEqual(sent.result.results.map((r) => [r.outcome, r.channel]), [['QUEUED', 'SMS'], ['QUEUED', 'EMAIL'], ['NOT_REACHABLE', null], ['NOT_READY', null], ['NOT_READY', null]]);
  const msgs = await rows("SELECT m.*, r.id rid, r.student_profile_id sp FROM hon.communication_messages m JOIN hon.school_review_requests r ON r.message_id=m.id WHERE m.school_id=$1 AND m.origin_kind='REVIEW_REQUEST' ORDER BY m.channel", [a.school]);
  assert.equal(msgs.length, 2);
  const sms = msgs.find((m) => m.channel === 'SMS'), email = msgs.find((m) => m.channel === 'EMAIL');
  assert.deepEqual([sms.recipient_person_id, sms.sp, sms.lifecycle, sms.email_subject, sms.origin_id], [kid.parent, kid.id, 'QUEUED', null, sms.rid]);
  assert.equal(sms.content, `Hi Parentsynth, congrats on the new belt! A review helps: ${LINK}`);
  assert.deepEqual([email.recipient_person_id, email.email_subject], [adult.person, 'A quick favor, Adultsynth?']);
  assert.equal(email.content, `Hi Adultsynth,\n\nWould you share a Google review?\n${LINK}\n\nThank you!`);
  assert.equal(sms.created_by_principal_id, inboxQueue.principal);
  const again = await service.send(ctx(inboxQueue, { idempotencyKey: sendKey }), { studentIds: [kid.id, adult.id, serviceOnly.id, oldPromo.id, other.id] });
  assert.deepEqual([again.replayed, JSON.stringify(again.result)], [true, JSON.stringify(sent.result)]);
  const twice = await service.send(ctx(a), { studentIds: [kid.id] });
  assert.deepEqual(twice.result.results.map((r) => r.outcome), ['NOT_READY']);
  assert.equal((await counts(a)).m, 2);
  view = await service.read(readCtx(a)); ready = byId(view);
  assert.deepEqual(Object.keys(ready).sort(), [serviceOnly.id, tenth.id].sort());
  assert.deepEqual(view.recent.map((r) => [r.studentId, r.outcome]).sort(), [[kid.id, 'QUEUED'], [adult.id, 'QUEUED']].sort());
  pass('send: refused with nothing recorded while the switch is off, without the queue permission, with bad ids or without a review link; then a text to the parent and an email to the adult, placeholders filled, origin REVIEW_REQUEST; unreachable, not-ready and other-school students reported and skipped; same key replays; asking again inside 180 days is NOT_READY');

  // 5. Skip ("don't ask"): the student leaves the list for good; skipping again keeps the same record; unknown and other-school ids refused.
  const skip1 = await service.skip(ctx(a), { studentId: serviceOnly.id });
  assert.deepEqual([skip1.result.outcome, skip1.replayed], ['SKIPPED', false]);
  const skip2 = await service.skip(ctx(a), { studentId: serviceOnly.id });
  assert.equal(skip2.result.requestId, skip1.result.requestId);
  for (const id of [K(), other.id]) {
    const r = await settle(service.skip(ctx(a), { studentId: id }));
    assert.deepEqual([httpStatus(r), code(r)], [404, 'REVIEW_REQUEST_NOT_FOUND']);
  }
  view = await service.read(readCtx(a)); ready = byId(view);
  assert.deepEqual(Object.keys(ready), [tenth.id]);
  assert.equal(view.recent.filter((r) => r.outcome === 'SKIPPED').length, 1);
  await assert.rejects(admin.query("UPDATE hon.school_review_requests SET outcome='SKIPPED' WHERE school_id=$1", [a.school]), /REVIEW_REQUEST_RECORD_IMMUTABLE/);
  await assert.rejects(admin.query('DELETE FROM hon.school_review_requests WHERE school_id=$1', [a.school]), /REVIEW_REQUEST_RECORD_IMMUTABLE/);
  pass('skip: the student leaves the ready list and stays skipped (one record), unknown and other-school students are not found, request rows never change or go away');

  // 6. Who may call: delegated and non-human contexts refused before the database; read needs the inbox permission.
  const plain = await addStaff(a, 'plain', ['communication.message.queue']);
  const noRead = await settle(service.read(readCtx(plain)));
  assert.deepEqual([httpStatus(noRead), code(noRead)], [403, 'SOCIAL_FORBIDDEN']);
  for (const patch of [{ principalType: 'AGENT' }, { source: 'AGENT' }, { delegatedByPrincipalId: K() }]) {
    const r = await settle(service.skip(ctx(a, patch), { studentId: tenth.id }));
    assert.deepEqual([httpStatus(r), code(r)], [403, 'SOCIAL_FORBIDDEN']);
  }
  pass('callers: staff without the inbox permission cannot read; agent, non-UI and delegated callers refused');

  // 7. Evidence is identifiers and counts only: no names, addresses, link or message text in audit or outbox.
  const evidence = await rows("SELECT a.next_state::text s FROM hon.audit_events a WHERE a.organization_id=$1 AND a.action_code LIKE 'marketing.reviews.requests.%' UNION ALL SELECT o.payload::text FROM hon.outbox_events o WHERE o.organization_id=$1 AND o.event_type LIKE 'marketing.reviews.requests.%'", [a.id]);
  assert.ok(evidence.length >= 4);
  for (const e of evidence) for (const secret of ['synth', 'g.page', 'review helps', 'example.test', '+1555']) assert.ok(!e.s.toLowerCase().includes(secret.toLowerCase()), e.s);
  const actions = (await rows("SELECT DISTINCT action_code c FROM hon.audit_events WHERE organization_id=$1 AND action_code LIKE 'marketing.reviews.requests.%' ORDER BY 1", [a.id])).map((r) => r.c);
  assert.deepEqual(actions, ['marketing.reviews.requests.sent', 'marketing.reviews.requests.settings_saved', 'marketing.reviews.requests.skipped']);
  assert.equal(networkCalls, 0);
  pass(`evidence: ${evidence.length} audit and outbox rows carry identifiers and counts only; no network call was made`);

  // 8. The 0739 section of 011 and the whole canonical 011 pass on this database.
  { const verify = await (await import('node:fs/promises')).readFile(new URL('../../../infra/postgres/011_verify_supabase_hon_runtime.sql', import.meta.url), 'utf8');
    const section = verify.split('-- Google review requests exact verification (0739)')[1]?.split('-- End Google review requests exact verification.')[0];
    assert.ok(section, '0739 verify section present');
    await admin.query(section.slice(section.indexOf('\nDO $$')).replaceAll('hon_runtime', runtimeRole));
    await admin.query(verify.replaceAll('hon_runtime', runtimeRole)); }
  pass('011: the 0739 exact verification (bodies, definer, ACLs, guard triggers, origin and operations) and the whole canonical 011 pass');
} finally {
  sendSwitch(false);
  await admin.end().catch(() => {});
  await db.onModuleDestroy?.().catch?.(() => {});
}
console.log(`School review requests proof passed (${groups} groups).`);
