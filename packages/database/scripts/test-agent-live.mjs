/**
 * Gemini Live voice calls (0742) through the restricted runtime role and the S4 spend controls on a fresh disposable AI-0
 * fixture. No provider is called: this proves the database half (who may call, the limits, the reservation, the settlement,
 * the HQ queue and usage) that the API will put in front of the Google token. fetch is refused. Synthetic names only.
 */
import assert from 'node:assert/strict';
import { randomUUID as K } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import pg from 'pg';
import { AI0_OWNER_ROLE as ownerRole, AI0_RUNTIME_ROLE as runtimeRole, assertDisposableTarget, assertNoLibpqOverrides } from './ai-spend-baseline-target.mjs';

assertNoLibpqOverrides(process.env);
const ownerUrl = assertDisposableTarget(process.env.DATABASE_URL, ownerRole);
const runtimeUrl = assertDisposableTarget(process.env.HON_RUNTIME_DATABASE_URL, runtimeRole);
const forbidden = Object.keys(process.env).filter((k) => /^(?:OPENAI|ANTHROPIC|OPENROUTER|GEMINI|GOOGLE|STRIPE|TWILIO|SUPABASE|AWS|SHOPIFY|HON_(?:PROVIDER|AI|ACTION|EXTERNAL|PAYMENT|WORKER|SHOPIFY|AGENT|LIVE))(?:_|$)/i.test(k));
if (forbidden.length) throw new Error(`Refusing provider or execution variables (${forbidden.join(', ')}).`);
let networkCalls = 0;
globalThis.fetch = async () => { networkCalls += 1; throw new Error('EXTERNAL_NETWORK_FORBIDDEN'); };

const admin = new pg.Client({ connectionString: ownerUrl, ssl: false });
const runtime = new pg.Client({ connectionString: runtimeUrl, ssl: false });
const row = async (sql, args = []) => (await admin.query(sql, args)).rows[0];
const settle = (p) => p.then((value) => ({ value }), (error) => ({ error }));
let groups = 0; const pass = (name) => console.log(`PASS AL1 ${++groups} ${name}`);
const MODEL = 'gemini-3.1-flash-live-preview';

/** One committed runtime transaction with the API's request settings for this person, as the API will run it. */
async function run(p, sql, args) {
  await runtime.query('BEGIN');
  try {
    await runtime.query(`SELECT set_config('app.hon_organization_id',$1,true),set_config('app.hon_school_id',$2,true),set_config('app.hon_principal_id',$3,true),
      set_config('app.hon_principal_type','HUMAN_USER',true),set_config('app.hon_request_id',$4,true),set_config('app.hon_source','HUMAN_UI',true),
      set_config('app.hon_external_subject',$5,true),set_config('app.hon_action_request_id','',true),set_config('app.hon_delegated_by_principal_id','',true)`, [p.id, p.school, p.principal, K(), p.subject]);
    const r = (await runtime.query(sql, args)).rows[0]?.d;
    await runtime.query('COMMIT');
    return r;
  } catch (error) { await runtime.query('ROLLBACK'); throw error; }
}
const status = (p, agent, ready = true) => run(p, 'SELECT hon.read_agent_live_status($1,$2,$3) d', [p.subject, agent, ready]);
const begin = (p, agent, key = K(), ready = true) => run(p, 'SELECT hon.begin_agent_live_session($1,$2,$3,$4) d', [p.subject, agent, key, ready]);
const end = (p, id, seconds) => run(p, 'SELECT hon.end_agent_live_session($1,$2,$3) d', [p.subject, id, seconds]);
const fail = (p, id, outcome, reason) => run(p, 'SELECT hon.fail_agent_live_session($1,$2,$3,$4) d', [p.subject, id, outcome, reason]);
const addon = async (hq, o, plan, expectedVersion, key = K()) => (await runtime.query('SELECT hon.command_school_live_voice_addon($1,$2::jsonb,$3) d',
  [hq.subject, JSON.stringify({ schoolId: o.school, plan, reason: 'Synthetic add-on for the AL1 proof.', expectedVersion }), key])).rows[0].d;
const refused = async (promise, pattern, label) => { const r = await settle(promise); assert.ok(r.error, `${label}: expected ${pattern}`); assert.match(r.error.message, pattern, label); };
const call = (id) => row('SELECT * FROM hon.agent_live_sessions WHERE id=$1', [id]);
const count = async (p) => Number((await row('SELECT count(*) n FROM hon.agent_live_sessions WHERE requested_by=$1', [p.principal])).n);
/** Proof-only time travel: the immutable hold origin moved back, so a call looks as old as a real one would be. */
async function age(id, seconds) {
  await admin.query('ALTER TABLE hon.agent_live_sessions DISABLE TRIGGER zz_ai_hold_origin');
  try { await admin.query('UPDATE hon.agent_live_sessions SET held_at=held_at-make_interval(secs=>$2) WHERE id=$1', [id, seconds]); }
  finally { await admin.query('ALTER TABLE hon.agent_live_sessions ENABLE TRIGGER zz_ai_hold_origin'); }
}

async function makeOrg(label, tier = 'COMPLETE') {
  const o = { label, id: K(), school: K(), user: K(), principal: K(), role: K(), subject: `al1-${label}-${K()}` };
  await admin.query('BEGIN');
  await admin.query("INSERT INTO hon.organizations(id,legal_name,display_name) VALUES($1,'AL1 synthetic organization','AL1 synthetic organization')", [o.id]);
  await admin.query("INSERT INTO hon.schools(id,organization_id,name,slug,timezone) VALUES($1::uuid,$2,'Synthetic Dojo',$1::uuid::text,'UTC')", [o.school, o.id]);
  await admin.query("INSERT INTO hon.organization_entitlements(organization_id,tier,status,effective_from) VALUES($1,$2,'ACTIVE',clock_timestamp()-interval '1 day')", [o.id, tier]);
  await admin.query("INSERT INTO hon.users(id,external_subject,email,display_name) VALUES($1::uuid,$2,$1::uuid::text||'@example.test','Avery Synthowner')", [o.user, o.subject]);
  await admin.query("INSERT INTO hon.principals(id,principal_type,user_id,display_name) VALUES($1,'HUMAN_USER',$2,'Avery Synthowner')", [o.principal, o.user]);
  await admin.query("INSERT INTO hon.roles(id,organization_id,code,name,is_system_role) VALUES($1,$2,'OWNER','AL1 synthetic owner',true)", [o.role, o.id]);
  await admin.query('INSERT INTO hon.role_permissions(role_id,organization_id,permission_code) SELECT $1,$2,code FROM hon.permissions', [o.role, o.id]);
  await admin.query("INSERT INTO hon.principal_role_grants(organization_id,school_id,principal_id,role_id,granted_by_principal_id,effective_from) VALUES($1,$2,$3,$4,$3,clock_timestamp()-interval '3 days')", [o.id, o.school, o.principal, o.role]);
  await admin.query('COMMIT');
  return o;
}
async function addStaff(o, label, permissions) {
  const st = { ...o, label, user: K(), principal: K(), role: K(), subject: `al1-${label}-${K()}` };
  await admin.query('BEGIN');
  await admin.query("INSERT INTO hon.users(id,external_subject,email,display_name) VALUES($1::uuid,$2,$1::uuid::text||'@example.test','AL1 synthetic staff')", [st.user, st.subject]);
  await admin.query("INSERT INTO hon.principals(id,principal_type,user_id,display_name) VALUES($1,'HUMAN_USER',$2,'AL1 synthetic staff')", [st.principal, st.user]);
  await admin.query("INSERT INTO hon.roles(id,organization_id,code,name,is_system_role) VALUES($1,$2,$3,'AL1 synthetic staff',false)", [st.role, o.id, 'AL1_' + label.toUpperCase()]);
  await admin.query('INSERT INTO hon.role_permissions(role_id,organization_id,permission_code) SELECT $1,$2,code FROM hon.permissions WHERE code=ANY($3::text[])', [st.role, o.id, permissions]);
  await admin.query("INSERT INTO hon.principal_role_grants(organization_id,school_id,principal_id,role_id,granted_by_principal_id,effective_from) VALUES($1,$2,$3,$4,$5,clock_timestamp()-interval '2 days')", [o.id, o.school, st.principal, st.role, o.principal]);
  await admin.query('COMMIT');
  return st;
}
async function hqOperator() {
  const h = { user: K(), principal: K(), subject: `al1-hq-${K()}` };
  await admin.query("INSERT INTO hon.users(id,external_subject,email,display_name) VALUES($1::uuid,$2,$1::uuid::text||'@example.test','AL1 synthetic HQ')", [h.user, h.subject]);
  await admin.query("INSERT INTO hon.principals(id,principal_type,user_id,display_name) VALUES($1,'HUMAN_USER',$2,'AL1 synthetic HQ')", [h.principal, h.user]);
  await admin.query("INSERT INTO hon.hq_operator_grants(principal_id,hq_role,permission_codes) VALUES($1,'HON_HQ_OWNER',ARRAY['hq.dashboard.view']::text[])", [h.principal]);
  return h;
}

await admin.connect(); await runtime.connect();
try {
  const A = await makeOrg('a'), CORE = await makeOrg('core', 'CORE'), B = await makeOrg('b');
  const honStaff = await addStaff(A, 'honstaff', ['ai.invocation.plan', 'ai.agent.hon.use']);
  const kaiOnly = await addStaff(A, 'kaionly', ['teaching.assistant.use', 'ai.agent.kai.use']);
  const switchOnly = await addStaff(A, 'switchonly', ['ai.agent.hon.use']);
  const HQ = await hqOperator();

  // 0. The paid add-on: none, no live call; an HQ owner sets it per school (versioned, idempotent); OFF ends it.
  assert.deepEqual(await status(A, 'hon'), { live: false, reason: 'ADDON_REQUIRED', callSeconds: 0 });
  await refused(begin(A, 'hon'), /AGENT_LIVE_ADDON_REQUIRED/, 'no add-on');
  assert.equal(await count(A), 0);
  await refused(addon(A, A, 'LIVE_100', 0), /SAAS_FORBIDDEN|SAAS_UNAVAILABLE|42501/, 'a school owner cannot set it');
  const k1 = K();
  assert.deepEqual(await addon(HQ, A, 'LIVE_20', 0, k1), { schoolId: A.school, organizationId: A.id, plan: 'LIVE_20', version: 1, replayed: false });
  assert.equal((await addon(HQ, A, 'LIVE_20', 0, k1)).replayed, true);
  await refused(addon(HQ, A, 'LIVE_50', 0, k1), /SAAS_KEY_REUSED/, 'key reused');
  await refused(addon(HQ, A, 'LIVE_50', 0), /SAAS_VERSION_CONFLICT/, 'stale version');
  await refused(addon(HQ, A, 'LIVE_20', 1), /LIVE_VOICE_ADDON_UNCHANGED/, 'same plan');
  await refused(addon(HQ, A, 'LIVE_500', 1), /INVALID_SAAS_INPUT/, 'unknown plan');
  assert.equal((await addon(HQ, A, 'OFF', 1)).version, 2);
  assert.deepEqual(await status(A, 'hon'), { live: false, reason: 'ADDON_REQUIRED', callSeconds: 0 });
  assert.equal((await addon(HQ, A, 'LIVE_100', 2)).plan, 'LIVE_100');
  for (const o of [B]) await addon(HQ, o, 'PAY_AS_YOU_GO', 0);
  await addon(HQ, CORE, 'LIVE_20', 0);
  const log = await row('SELECT count(*) n FROM hon.school_live_voice_addon_commands WHERE school_id=$1', [A.school]);
  assert.equal(Number(log.n), 3);
  await refused(admin.query("UPDATE hon.school_live_voice_addon_commands SET reason='changed history' WHERE school_id=$1", [A.school]), /LIVE_VOICE_ADDON_COMMAND_IMMUTABLE/, 'log is append-only');
  await refused(admin.query('DELETE FROM hon.school_live_voice_addons WHERE school_id=$1', [A.school]), /LIVE_VOICE_ADDON_IMMUTABLE/, 'no delete');
  const hqRead = (await runtime.query('SELECT hon.read_school_live_voice_addons_from_hq($1) d', [HQ.subject])).rows[0].d;
  const aRow = hqRead.schools.find((x) => x.schoolId === A.school);
  assert.equal(aRow.plan, 'LIVE_100'); assert.equal(aRow.monthlyMinutes, 1000); assert.equal(aRow.usedSeconds, 0); assert.equal(aRow.version, 3);
  assert.deepEqual(hqRead.plans, { LIVE_20: 200, LIVE_50: 500, LIVE_100: 1000, PAY_AS_YOU_GO: 1000 });
  assert.deepEqual(hqRead.pricesUsdCents, { LIVE_20: 2000, LIVE_50: 5000, LIVE_100: 10000 }); assert.equal(hqRead.payAsYouGoUsdCentsPerMinute, 10);
  pass('add-on: none means no live call; HQ owners only set it (versioned, idempotent, append-only log); HQ read with minutes used');

  // 1. Status: a live call only with both agent keys, Complete, the server ready and no pause; HON and four analysts only.
  assert.deepEqual(await status(A, 'hon'), { live: true, reason: null, callSeconds: 600 });
  assert.deepEqual(await status(A, 'claire'), { live: true, reason: null, callSeconds: 600 });
  assert.deepEqual(await status(honStaff, 'hon'), { live: true, reason: null, callSeconds: 600 });
  for (const [p, agent] of [[kaiOnly, 'hon'], [switchOnly, 'hon'], [CORE, 'hon'], [honStaff, 'claire']]) {
    assert.deepEqual(await status(p, agent), { live: false, reason: 'NOT_INCLUDED', callSeconds: 0 }, `${p.label}/${agent}`);
  }
  assert.deepEqual(await status(A, 'hon', false), { live: false, reason: 'NOT_CONFIGURED', callSeconds: 0 });
  for (const agent of ['maya', 'chad', 'kai', 'marcus', 'eian', 'HON', null]) await refused(status(A, agent), /VALIDATION_FAILED/, `status ${agent}`);
  pass('status: live only with both agent keys and Complete, server ready; HON and the four analysts only');

  // 2. Begin: the whole call reserved before any token, the fixed voice, the facts read with the written answers' readers.
  const honKey = K();
  const h = await begin(A, 'hon', honKey);
  assert.equal(h.replayed, false); assert.equal(h.status, 'SENDING'); assert.equal(h.maxSeconds, 600); assert.equal(h.grantedSeconds, 60); assert.ok(h.windowEndsAt); assert.equal(h.voice, 'Kore');
  assert.equal(h.providerId, 'GOOGLE_GEMINI'); assert.equal(h.modelId, MODEL); assert.match(h.providerRequestId, /^[0-9a-f-]{36}$/);
  assert.equal(typeof h.facts, 'string'); assert.notEqual(JSON.parse(h.facts).availability, 'NOT_AUTHORIZED');
  let c = await call(h.sessionId);
  assert.equal(c.status, 'SENDING'); assert.equal(c.reserved_credits, 10); assert.ok(c.held_at); assert.equal(c.agent_key, 'hon'); assert.equal(c.requested_by, A.principal);
  const again = await begin(A, 'hon', honKey);
  assert.deepEqual(again, { sessionId: h.sessionId, status: 'SENDING', replayed: true });
  await refused(begin(A, 'claire', honKey), /IDEMPOTENCY_KEY_REUSED/, 'key reused for another agent');
  assert.equal(await count(A), 1);
  const staffCall = await begin(honStaff, 'hon');
  assert.deepEqual(JSON.parse(staffCall.facts), { availability: 'NOT_AUTHORIZED' }, 'no reporting.view: no school figures');
  await end(honStaff, staffCall.sessionId, 0);
  const cl = await begin(A, 'claire');
  assert.equal(cl.voice, 'Despina'); assert.equal(cl.maxSeconds, 600);
  for (const [p, agent] of [[kaiOnly, 'hon'], [switchOnly, 'hon'], [CORE, 'hon'], [honStaff, 'claire']]) {
    const n = await count(p); await refused(begin(p, agent), /AGENT_LIVE_FORBIDDEN/, `${p.label}/${agent}`); assert.equal(await count(p), n);
  }
  await refused(begin(honStaff, 'hon', K(), false), /AGENT_LIVE_NOT_CONFIGURED/, 'not configured');
  for (const [agent, key] of [['maya', K()], ['hon', ''], ['hon', ' x'], ['hon', 'x'.repeat(201)], ['hon', 'a\u0007b']]) {
    await refused(begin(honStaff, agent, key), /VALIDATION_FAILED/, `begin ${agent}/${JSON.stringify(key).slice(0, 12)}`);
  }
  assert.equal(await count(honStaff), 1);
  pass('begin: whole call reserved (1 unit a minute, never customer credits), fixed voices, facts by permission, replay, refusals write nothing');

  // 3. End: settled to the started minutes used, never more than the call or the time since it began; ending twice is one row.
  await age(h.sessionId, 100);
  const e1 = await end(A, h.sessionId, 61);
  assert.deepEqual(e1, { sessionId: h.sessionId, status: 'COMPLETED', usedSeconds: 61, credits: 2 });
  c = await call(h.sessionId);
  assert.equal(c.status, 'COMPLETED'); assert.equal(c.reserved_credits, 0); assert.equal(c.used_seconds, 61); assert.equal(c.reason, 'ENDED'); assert.ok(c.ended_at);
  const u = await row('SELECT * FROM hon.ai_usage_ledger WHERE id=$1', [c.usage_id]);
  assert.equal(u.modality, 'VOICE_OUTPUT'); assert.equal(u.spend_class, 'AGENT_INFERENCE'); assert.equal(Number(u.customer_credits), 2);
  assert.equal(Number(u.input_units), 61); assert.equal(Number(u.output_units), 0); assert.equal(Number(u.provider_cost_microunits), 120000);
  assert.equal(u.provider_code, 'GOOGLE_GEMINI'); assert.equal(u.model_code, MODEL); assert.equal(u.source_invocation_id, h.sessionId);
  assert.equal(u.occurred_at.getTime(), c.held_at.getTime(), 'the ledger row sits in the hold window');
  assert.deepEqual(await end(A, h.sessionId, 500), e1, 'ending twice returns the first result');
  assert.equal(Number((await row('SELECT count(*) n FROM hon.ai_usage_ledger WHERE source_invocation_id=$1', [h.sessionId])).n), 1);
  const e2 = await end(A, cl.sessionId, 86400);
  assert.equal(e2.usedSeconds, 60, 'the clock caps the report at ~31 s, the issued 60-second window is the floor'); assert.equal(e2.credits, 1);
  await refused(end(B, cl.sessionId, 10), /AGENT_LIVE_NOT_FOUND/, 'another school cannot end it');
  await refused(end(honStaff, cl.sessionId, 10), /AGENT_LIVE_NOT_FOUND/, 'another person cannot end it');
  for (const s of [-1, 86401, null]) await refused(end(A, cl.sessionId, s), /VALIDATION_FAILED/, `end ${s}`);
  pass('end: per started minute, capped by the call and the clock, one ledger row, idempotent, own call only');

  // 4. Failures, two calls at once per school, calls never ended, and a call cut to what is left of the day.
  const f1 = await begin(A, 'hon');
  await fail(A, f1.sessionId, 'PRE_SEND', 'CONFIGURATION_REQUIRED');
  c = await call(f1.sessionId); assert.equal(c.status, 'FAILED'); assert.equal(c.reserved_credits, 0); assert.equal(c.usage_id, null);
  await refused(fail(A, f1.sessionId, 'FAILED', 'PROVIDER_REJECTED'), /AGENT_LIVE_OUTCOME_REPLAY/, 'fail twice');
  assert.deepEqual(await end(A, f1.sessionId, 30), { sessionId: f1.sessionId, status: 'FAILED', usedSeconds: 0, credits: 0 });
  const f2 = await begin(A, 'hon');
  for (const [o, r] of [['LOST', 'PROVIDER_UNKNOWN'], ['FAILED', 'SOMETHING'], ['UNKNOWN', 'PROVIDER_UNAVAILABLE']]) {
    await refused(fail(A, f2.sessionId, o, r), /INVALID_AGENT_LIVE_OUTCOME/, `${o}/${r}`);
  }
  await fail(A, f2.sessionId, 'UNKNOWN', 'PROVIDER_UNKNOWN');
  c = await call(f2.sessionId); assert.equal(c.status, 'SENDING'); assert.equal(c.reserved_credits, 10, 'UNKNOWN keeps the hold');
  const f3 = await begin(A, 'claire');
  await refused(begin(A, 'hon'), /AGENT_LIVE_BUSY/, 'third call at once');
  const committed = Number((await row('SELECT hon.ai_org_committed_credits($1,clock_timestamp()) c', [A.id])).c);
  const ledger = Number((await row("SELECT coalesce(sum(customer_credits),0)::int c FROM hon.ai_usage_ledger WHERE organization_id=$1 AND spend_class='AGENT_INFERENCE'", [A.id])).c);
  assert.equal(committed, ledger + 20, 'the two open calls count against the budget');
  await age(f2.sessionId, 600 + 125); await age(f3.sessionId, 600 + 125);
  const dayUsed = 61 + e2.usedSeconds + 60 + 60;
  const next = await begin(A, 'hon');
  for (const id of [f2.sessionId, f3.sessionId]) {
    c = await call(id); assert.equal(c.status, 'COMPLETED'); assert.equal(c.reason, 'NOT_ENDED'); assert.equal(c.used_seconds, 60, 'settled at the token time issued'); assert.equal(c.reserved_credits, 0);
  }
  const left = 1800 - dayUsed;
  assert.equal(next.maxSeconds, Math.min(600, left - (left % 60)), 'cut to what is left of the day');
  assert.equal((await call(next.sessionId)).reserved_credits, (next.maxSeconds / 60) * 1);
  await end(A, next.sessionId, 0);
  pass('failures release or keep the hold; two calls at once; never-ended calls settle at the token time issued');

  // 5b. Token windows (review P2): hanging up at once still pays the issued window; one more window only near its end,
  // never after it closed or past the call; the person and the add-on are checked again.
  const extend = (p, id) => run(p, 'SELECT hon.extend_agent_live_session($1,$2) d', [p.subject, id]);
  const w = await begin(A, 'claire');
  await refused(extend(A, w.sessionId), /AGENT_LIVE_TOO_EARLY/, 'too early');
  await age(w.sessionId, 40);
  const w2 = await extend(A, w.sessionId);
  assert.equal(w2.grantedSeconds, 120); assert.equal(w2.maxSeconds, w.maxSeconds);
  await refused(extend(honStaff, w.sessionId), /AGENT_LIVE_NOT_FOUND/, 'not your call');
  await refused(extend(A, w.sessionId), /AGENT_LIVE_TOO_EARLY/, 'next window not due');
  const quick = await end(A, w.sessionId, 0);
  assert.equal(quick.usedSeconds, 120, 'ending at 0 still settles the 120 s of token time issued'); assert.equal(quick.credits, 2);
  await refused(extend(A, w.sessionId), /AGENT_LIVE_CALL_OVER/, 'ended');
  const w3 = await begin(A, 'claire');
  await age(w3.sessionId, 61);
  await refused(extend(A, w3.sessionId), /AGENT_LIVE_CALL_OVER/, 'window closed');
  await end(A, w3.sessionId, 61);
  const S = await makeOrg('window'); await addon(HQ, S, 'LIVE_20', 0);
  const w4 = await begin(S, 'hon');
  await age(w4.sessionId, 45);
  await addon(HQ, S, 'OFF', 1);
  await refused(extend(S, w4.sessionId), /AGENT_LIVE_FORBIDDEN/, 'add-on turned off');
  await addon(HQ, S, 'LIVE_20', 2);
  await admin.query("INSERT INTO hon.ai_school_cost_limits(school_id,organization_id,ceiling_micros,paused,reason,version,updated_by_principal_id) VALUES($1,$2,1000000000,true,'AL1 synthetic HQ pause.',1,$3)", [S.school, S.id, S.principal]);
  await refused(extend(S, w4.sessionId), /AGENT_LIVE_UNAVAILABLE/, 'HQ pause stops new windows');
  await admin.query("UPDATE hon.ai_school_cost_limits SET paused=false, version=2 WHERE school_id=$1", [S.school]);
  for (let g = 60; g < w4.maxSeconds; g += 60) { assert.equal((await extend(S, w4.sessionId)).grantedSeconds, Math.min(w4.maxSeconds, g + 60)); await age(w4.sessionId, 60); }
  await refused(extend(S, w4.sessionId), /AGENT_LIVE_CALL_LIMIT|AGENT_LIVE_CALL_OVER/, 'never past the call');
  pass('token windows: early hang-up pays the issued window; renew only near the end, never after or past the call; add-on and HQ pause re-checked');

  // 5. HQ: an open call is in the queue as AGENT_LIVE, usage is attributed, HQ resolves it per started minute.
  const lost = await begin(B, 'hon');
  await fail(B, lost.sessionId, 'UNKNOWN', 'PROVIDER_UNKNOWN');
  await age(lost.sessionId, 2 * 3600);
  const queue = (await runtime.query('SELECT hon.read_ai_unknown_invocations_from_hq($1) d', [HQ.subject])).rows[0].d;
  assert.ok(queue.open.some((o) => o.agent === 'AGENT_LIVE' && o.invocationId === lost.sessionId && o.reservedCredits === 10), JSON.stringify(queue.open.slice(0, 3)));
  const usage = (await runtime.query("SELECT hon.read_ai_school_usage_from_hq($1,clock_timestamp()-interval '1 day',clock_timestamp()+interval '1 hour') d", [HQ.subject])).rows[0].d;
  const school = usage.schools.find((s) => s.schoolId === A.school);
  assert.ok(school.byClass.AGENT_INFERENCE.byAgent.AGENT_LIVE.entries >= 5, JSON.stringify(school.byClass.AGENT_INFERENCE.byAgent));
  const resolve = (id, input) => runtime.query('SELECT hon.resolve_ai_unknown_invocation($1,$2,$3,$4::jsonb,$5,$6,$7) d', [HQ.subject, 'AGENT_LIVE', id, JSON.stringify(input), K(), K(), K()]);
  await resolve(lost.sessionId, { decision: 'RECORD_PROVIDER_COST', reason: 'Minutes read from the Google usage page.', evidence: { providerGenerationId: 'live-session-1', inputTokens: 125, outputTokens: 0, providerCostMicrounits: 5000 } });
  c = await call(lost.sessionId);
  const rl = await row('SELECT * FROM hon.ai_usage_ledger WHERE id=$1', [c.usage_id]);
  assert.equal(c.reserved_credits, 0); assert.equal(rl.modality, 'VOICE_OUTPUT'); assert.equal(rl.model_code, MODEL); assert.equal(Number(rl.customer_credits), 3);
  assert.equal(Number(rl.provider_cost_microunits), 5000);
  const lost2 = await begin(B, 'claire');
  await fail(B, lost2.sessionId, 'UNKNOWN', 'PROVIDER_UNKNOWN');
  await age(lost2.sessionId, 2 * 3600);
  await resolve(lost2.sessionId, { decision: 'RECORD_PROVIDER_COST', reason: 'Minutes read from the Google usage page.', evidence: { providerGenerationId: 'live-session-2', inputTokens: 86400, outputTokens: 0, providerCostMicrounits: 5000 } });
  assert.equal(Number((await row('SELECT customer_credits c FROM hon.ai_usage_ledger WHERE id=(SELECT usage_id FROM hon.agent_live_sessions WHERE id=$1)', [lost2.sessionId])).c), 10, 'never more than reserved');
  assert.match((await settle(resolve(h.sessionId, { decision: 'NO_PROVIDER_CHARGE', reason: 'Checked the provider log, no charge.', evidence: { providerLookupReference: 'lookup-1' } }))).error.message, /AI_UNKNOWN_NOT_RESOLVABLE/);
  pass('HQ: queue and usage under AGENT_LIVE, resolution per started minute capped at the hold; a finished call is not resolvable');

  // 6. Limits: 30 minutes a person a UTC day; 600 minutes a school a UTC month; the organization budget.
  const midnight = Number((await row("SELECT extract(epoch FROM clock_timestamp() - (date_trunc('day',clock_timestamp() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC')) s")).s);
  const D = await makeOrg('daily'); await addon(HQ, D, 'LIVE_100', 0);
  if (midnight > 15 * 60) {
    for (let i = 0; i < 3; i += 1) { const x = await begin(D, 'hon'); await age(x.sessionId, 700); assert.equal((await end(D, x.sessionId, 600)).usedSeconds, 600); }
    assert.deepEqual(await status(D, 'hon'), { live: false, reason: 'DAILY_LIMIT', callSeconds: 0 });
    await refused(begin(D, 'hon'), /AGENT_LIVE_DAILY_LIMIT/, 'daily limit');
  } else console.log('AL1 note: within 15 minutes of UTC midnight, the daily-limit sub-check is skipped');
  const M = await makeOrg('monthly'); await addon(HQ, M, 'LIVE_20', 0);
  const filler = await addStaff(M, 'filler', ['ai.invocation.plan', 'ai.agent.hon.use']);
  await admin.query('ALTER TABLE hon.agent_live_sessions DISABLE TRIGGER USER');
  await admin.query(`INSERT INTO hon.agent_live_sessions(organization_id,school_id,agent_key,requested_by,idempotency_key,status,max_seconds,granted_seconds,reserved_credits)
    SELECT $1,$2,'hon',$3,'old-'||g,'UNKNOWN',600,60,0 FROM generate_series(1,20) g`, [M.id, M.school, filler.principal]);
  await admin.query('ALTER TABLE hon.agent_live_sessions ENABLE TRIGGER USER');
  assert.deepEqual(await status(M, 'hon'), { live: false, reason: 'MONTHLY_LIMIT', callSeconds: 0 });
  await refused(begin(M, 'hon'), /AGENT_LIVE_MONTHLY_LIMIT/, 'monthly limit');
  const G = await makeOrg('budget'); await addon(HQ, G, 'LIVE_100', 0);
  const ceiling = Number((await row('SELECT hon.ai_org_ceiling($1,clock_timestamp()) c', [G.id])).c);
  await admin.query("INSERT INTO hon.ai_usage_ledger(organization_id,school_id,initiator_principal_id,provider_code,model_code,modality,input_units,output_units,provider_cost_microunits,customer_credits,spend_class,correlation_id) VALUES($1,$2,$3,'OPENROUTER','approved/fixture','TEXT',1,1,0,$4,'AGENT_INFERENCE',gen_random_uuid())",
    [G.id, G.school, G.principal, ceiling - 5]);
  await refused(begin(G, 'hon'), /AGENT_LIVE_BUDGET_REACHED/, 'organization budget');
  assert.equal(await count(G), 0);
  pass('limits: 30 minutes a person a day, the add-on minutes a school a month (LIVE_20 = 200), the organization budget; refusals write nothing');

  // 7. Database posture: no table or helper access for the runtime, four entry points only.
  for (const sql of ['SELECT 1 FROM hon.agent_live_sessions', "UPDATE hon.agent_live_sessions SET status='COMPLETED'", 'DELETE FROM hon.agent_live_sessions']) {
    assert.match((await settle(runtime.query(sql))).error.message, /permission denied/);
  }
  for (const f of ['hon.agent_live_limits()', "hon.agent_live_actor('x','hon')", 'hon.agent_live_max_cost(60)', `hon.agent_live_record('${h.sessionId}',1,'X')`,
    `hon.agent_live_settle_expired('${A.id}')`, "hon.agent_live_counted_seconds('SENDING',1,60)"]) {
    assert.match((await settle(runtime.query(`SELECT ${f}`))).error.message, /permission denied/, f);
  }
  const cols = (await admin.query("SELECT attname FROM pg_attribute WHERE attrelid='hon.agent_live_sessions'::regclass AND attnum>0 AND NOT attisdropped")).rows.map((x) => x.attname);
  assert.ok(!cols.some((x) => /text|words|audio|sound|transcript|token/.test(x)), cols.join(','));
  pass('posture: no table or helper access, no words, sound or token stored');

  // 8. The 0742 exact 011 section and the whole canonical 011.
  { const verify = await readFile(new URL('../../../infra/postgres/011_verify_supabase_hon_runtime.sql', import.meta.url), 'utf8');
    const section = verify.split('-- Gemini Live calls exact verification (0742)')[1]?.split('-- End Gemini Live calls exact verification.')[0];
    assert.ok(section, '0742 verify section present');
    await admin.query(section.slice(section.indexOf('\nDO $$')).replaceAll('hon_runtime', runtimeRole));
    await admin.query(verify.replaceAll('hon_runtime', runtimeRole)); }
  pass('011: the 0742 exact verification and the whole canonical 011 pass');
  assert.equal(networkCalls, 0);
  console.log(`AL1 Gemini Live calls: ${groups} groups passed, 0 provider calls, 0 network calls`);
} finally {
  await admin.end().catch(() => {}); await runtime.end().catch(() => {});
}
