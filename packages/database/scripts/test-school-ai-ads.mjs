/**
 * Marcus runs ads within an owner's cap (0829), through the real API services (AiAdsService over SchoolSocialAdsService), the
 * restricted runtime role and the S4 spend controls on a fresh disposable AI-0 fixture. The AI provider is a counted in-process
 * fake and Zernio is the deterministic in-process fake adapter: nothing leaves the machine, fetch is refused, nothing is spent.
 * Synthetic names only.
 */
import assert from 'node:assert/strict';
import { randomUUID as K } from 'node:crypto';
import pg from 'pg';
import { AI0_DATABASE as database, AI0_OWNER_ROLE as ownerRole, AI0_RUNTIME_ROLE as runtimeRole, assertDisposableTarget, assertNoLibpqOverrides } from './ai-spend-baseline-target.mjs';

assertNoLibpqOverrides(process.env);
const ownerUrl = assertDisposableTarget(process.env.DATABASE_URL, ownerRole);
process.env.HON_RUNTIME_DATABASE_URL = assertDisposableTarget(process.env.HON_RUNTIME_DATABASE_URL, runtimeRole);
const forbidden = Object.keys(process.env).filter((k) => /^(?:OPENAI|ANTHROPIC|OPENROUTER|STRIPE|TWILIO|SUPABASE|AWS|SHOPIFY|ZERNIO|META|FACEBOOK|HON_(?:PROVIDER|AI|ACTION|EXTERNAL|PAYMENT|WORKER|SHOPIFY|ZERNIO))(?:_|$)/i.test(k));
if (forbidden.length) throw new Error(`Refusing provider or execution variables (${forbidden.join(', ')}).`);
let networkCalls = 0;
globalThis.fetch = async () => { networkCalls += 1; throw new Error('EXTERNAL_NETWORK_FORBIDDEN'); };

const { RuntimeDatabaseService } = await import('../../../apps/api/dist/foundation/runtime-database.service.js');
const { AiInvocationPlanService } = await import('../../../apps/api/dist/ai/ai-invocation-plan.service.js');
const { AiAdsService } = await import('../../../apps/api/dist/ai-ads/ai-ads.service.js');
const { SchoolSocialAdsService } = await import('../../../apps/api/dist/marketing/social/school-social-ads.service.js');
const { FakeZernioSocialAdapter, SocialProviderError } = await import('../../../apps/api/dist/marketing/social/zernio-social-adapter.js');
const { MerchProviderRuntimeError, AI_AD_SYSTEM_PROMPT } = await import('../../../apps/api/dist/commerce/shopify/merch-provider-runtime.js');

const admin = new pg.Client({ connectionString: ownerUrl, ssl: false });
const row = async (sql, args = []) => (await admin.query(sql, args)).rows[0];
const rows = async (sql, args = []) => (await admin.query(sql, args)).rows;
const settle = (p) => p.then((value) => ({ value }), (error) => ({ error }));
const code = (r) => r.error?.getResponse?.().code;
let groups = 0; const pass = (name) => console.log(`PASS AIADS ${++groups} ${name}`);

const fake = { calls: 0, inputs: [], mode: 'OK', answer: null };
const provider = {
  readiness: () => 'READY',
  generate: async (input) => {
    fake.calls += 1; fake.inputs.push(input);
    if (fake.mode === 'FAILED') throw new MerchProviderRuntimeError('FAILED', 'PROVIDER_REJECTED');
    return { proposal: fake.answer, inputTokens: 600, outputTokens: 200, providerCostMicrounits: 700 };
  },
};
const zEnv = { HON_DEPLOYMENT_ENVIRONMENT: 'development', HON_ZERNIO_FAKE_PROVIDER: '1' };
const zernio = new FakeZernioSocialAdapter(() => zEnv);
const db = new RuntimeDatabaseService(), plans = new AiInvocationPlanService(db), socialAds = new SchoolSocialAdsService(db, zernio);
const ai = new AiAdsService(db, plans, provider, socialAds);
const catalog = K();
const ctx = (o, patch = {}) => ({ organizationId: o.id, schoolId: o.school, principalId: o.principal, externalSubject: o.subject, principalType: 'HUMAN_USER', source: 'HUMAN_UI', requestId: K(), correlationId: K(), idempotencyKey: K(), ...patch });
const readCtx = (o) => ctx(o, { idempotencyKey: '' });
const metaAnswer = (budgetCents, days = 5) => ({ budgetCents, days, reason: 'A short test before the spring open house.', google: null });
const googleAnswer = { budgetCents: 700, days: 7, reason: 'One dollar a day to test local searches.',
  google: { headlines: ['Kids Karate Classes', 'Free Trial Week', 'Local Dojo'], descriptions: ['Confidence and focus for kids 5 to 12.', 'Book a trial class online.'], keywords: ['kids karate near me', 'martial arts for kids'] } };

async function makeOrg(label) {
  const o = { label, id: K(), school: K(), user: K(), principal: K(), role: K(), subject: `aiads-${label}-${K()}`, policy: K() };
  await admin.query('BEGIN');
  await admin.query("INSERT INTO hon.organizations(id,legal_name,display_name) VALUES($1,'AIADS synthetic organization','AIADS synthetic organization')", [o.id]);
  await admin.query("INSERT INTO hon.schools(id,organization_id,name,slug,timezone) VALUES($1::uuid,$2,'Synthetic Dojo',$1::uuid::text,'UTC')", [o.school, o.id]);
  await admin.query("INSERT INTO hon.organization_entitlements(organization_id,tier,status,effective_from) VALUES($1,'COMPLETE','ACTIVE',clock_timestamp()-interval '1 day')", [o.id]);
  await admin.query("INSERT INTO hon.users(id,external_subject,email,display_name) VALUES($1::uuid,$2,$1::uuid::text||'@example.test','AIADS synthetic owner')", [o.user, o.subject]);
  await admin.query("INSERT INTO hon.principals(id,principal_type,user_id,display_name) VALUES($1,'HUMAN_USER',$2,'AIADS synthetic owner')", [o.principal, o.user]);
  await admin.query("INSERT INTO hon.roles(id,organization_id,code,name,is_system_role) VALUES($1,$2,'OWNER','AIADS synthetic owner',true)", [o.role, o.id]);
  await admin.query('INSERT INTO hon.role_permissions(role_id,organization_id,permission_code) SELECT $1,$2,code FROM hon.permissions', [o.role, o.id]);
  await admin.query("INSERT INTO hon.principal_role_grants(organization_id,school_id,principal_id,role_id,granted_by_principal_id,effective_from) VALUES($1,$2,$3,$4,$3,clock_timestamp()-interval '1 day')", [o.id, o.school, o.principal, o.role]);
  await admin.query("INSERT INTO hon.hq_ai_routing_policies(policy_id,organization_id,school_id,capability,active,minimum_tier,max_cost_micros,effective_from) VALUES($1,$2,$3,'TEXT',true,'COMPLETE',150000,'2020-01-01')", [o.policy, o.id, o.school]);
  await admin.query('INSERT INTO hon.hq_ai_routing_candidates(policy_id,ordinal,catalog_id) VALUES($1,0,$2)', [o.policy, catalog]);
  // Ads set up as a school would have them: street address, a 100.00 monthly cap, a connected Facebook page and Google Ads account, one published post.
  await admin.query("INSERT INTO hon.school_locations(school_id,organization_id,country_code,region_code,city,postal_code,address_line1,created_by_principal_id,updated_by_principal_id) VALUES($1,$2,'US','CA','Synthville','90000','1 Synthetic Way',$3,$3)", [o.school, o.id, o.principal]);
  await admin.query("INSERT INTO hon.school_social_ad_budgets(organization_id,school_id,monthly_cap_cents,currency,set_by_principal_id) VALUES($1,$2,10000,'USD',$3)", [o.id, o.school, o.principal]);
  await admin.query("INSERT INTO hon.school_social_profiles(organization_id,school_id,provider_profile_id,linked_by_principal_id) VALUES($1,$2,$3,$4)", [o.id, o.school, 'prof_' + o.school.slice(0, 8), o.principal]);
  o.fb = (await admin.query("INSERT INTO hon.school_social_accounts(organization_id,school_id,platform,provider_account_id,display_name,status,publish_enabled,ads_enabled,connected_by_principal_id) VALUES($1,$2,'FACEBOOK',$3,'Synthetic Page','CONNECTED',true,true,$4) RETURNING id", [o.id, o.school, 'fb_' + o.school.slice(0, 8), o.principal])).rows[0].id;
  o.gads = (await admin.query("INSERT INTO hon.school_social_accounts(organization_id,school_id,platform,provider_account_id,display_name,status,publish_enabled,ads_enabled,connected_by_principal_id) VALUES($1,$2,'GOOGLE_ADS',$3,'Synthetic Google Ads','CONNECTED',false,true,$4) RETURNING id", [o.id, o.school, 'gads_' + o.school.slice(0, 8), o.principal])).rows[0].id;
  const post = (await admin.query("INSERT INTO hon.school_social_posts(organization_id,school_id,body,account_ids,status,publish_at,drafted_by_principal_id,approved_by_principal_id,approved_at) VALUES($1,$2,'Synthetic open house this Saturday',ARRAY[$3::uuid],'APPROVED',clock_timestamp(),$4,$4,clock_timestamp()) RETURNING id", [o.id, o.school, o.fb, o.principal])).rows[0].id;
  o.target = (await admin.query(`INSERT INTO hon.school_social_post_targets(post_id,organization_id,school_id,account_id,status,due_at,lease_token,attempted_at,provider_post_id,settled_at)
    VALUES($1,$2,$3,$4,'PUBLISHED',clock_timestamp(),gen_random_uuid(),clock_timestamp(),$5,clock_timestamp()) RETURNING id`, [post, o.id, o.school, o.fb, 'fbpost_' + o.school.slice(0, 8)])).rows[0].id;
  await admin.query('COMMIT');
  return o;
}
async function addStaff(o, label, permissions) {
  const s = { ...o, user: K(), principal: K(), role: K(), subject: `aiads-${label}-${K()}` };
  await admin.query('BEGIN');
  await admin.query("INSERT INTO hon.users(id,external_subject,email,display_name) VALUES($1::uuid,$2,$1::uuid::text||'@example.test','AIADS synthetic staff')", [s.user, s.subject]);
  await admin.query("INSERT INTO hon.principals(id,principal_type,user_id,display_name) VALUES($1,'HUMAN_USER',$2,'AIADS synthetic staff')", [s.principal, s.user]);
  await admin.query("INSERT INTO hon.roles(id,organization_id,code,name,is_system_role) VALUES($1,$2,$3,'AIADS synthetic staff',false)", [s.role, o.id, 'AIADS_' + label.toUpperCase()]);
  await admin.query('INSERT INTO hon.role_permissions(role_id,organization_id,permission_code) SELECT $1,$2,unnest($3::text[])', [s.role, o.id, permissions]);
  await admin.query("INSERT INTO hon.principal_role_grants(organization_id,school_id,principal_id,role_id,granted_by_principal_id,effective_from) VALUES($1,$2,$3,$4,$5,clock_timestamp()-interval '1 day')", [o.id, o.school, s.principal, s.role, o.principal]);
  await admin.query('COMMIT');
  return s;
}
const metaAsk = (o, goal = 'Fill the spring open house with local families') => ({ goal, language: 'en', channel: 'META_BOOST', targetId: o.target, accountId: null, finalUrl: null });
const googleAsk = (o) => ({ goal: 'More trial bookings from local searches', language: 'en', channel: 'GOOGLE_SEARCH', targetId: null, accountId: o.gads, finalUrl: 'https://synthetic-dojo.example.test/trial' });
const adRow = (id) => row('SELECT * FROM hon.school_social_ads WHERE id=$1', [id]);
const sw = async (o, patch) => { const cur = (await ai.read(readCtx(o))).switch; return ai.setSwitch(ctx(o), { enabled: true, monthlyCapCents: 5000, pauseRunning: false, expectedVersion: cur.version, ...patch }); };

try {
  await admin.connect();
  assert.equal((await row('SELECT current_database() d')).d, database);

  // 1. Custody: three forced-RLS tables the runtime cannot touch, exactly eleven runtime definer entry points, the owner-only permission, the fixed kind.
  for (const t of ['school_ai_ads', 'school_ai_ads_changes', 'school_ai_ad_launches']) {
    const c = await row('SELECT relrowsecurity rls, relforcerowsecurity forced FROM pg_class WHERE oid=$1::regclass', ['hon.' + t]);
    assert(c.rls && c.forced, t);
    for (const p of ['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE']) assert.equal((await row('SELECT has_table_privilege($1,$2,$3) ok', [runtimeRole, 'hon.' + t, p])).ok, false, t + p);
  }
  const entry = ['read_ai_ads_switch', 'set_ai_ads_switch', 'begin_ai_ad_plan', 'plan_ai_ad_plan', 'prepare_ai_ad_plan', 'fail_ai_ad_plan', 'record_ai_ad_plan', 'read_ai_ad_plans', 'dismiss_ai_ad_plan', 'launch_ai_ad_plan', 'start_ai_ad_activation'];
  const fns = await rows("SELECT p.oid, p.proname, p.prosecdef FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='hon' AND (p.proname LIKE '%ai\\_ad%')");
  assert.equal(fns.length, 21, fns.map((f) => f.proname).join(','));
  for (const f of fns) {
    assert.equal((await row("SELECT has_function_privilege($1,$2::oid,'EXECUTE') ok", [runtimeRole, f.oid])).ok, entry.includes(f.proname), f.proname);
    assert.equal((await row("SELECT coalesce(bool_or(a.grantee=0),false) pub FROM pg_proc p, aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a WHERE p.oid=$1", [f.oid])).pub, false, f.proname);
    if (entry.includes(f.proname)) assert.equal(f.prosecdef, true, f.proname);
  }
  assert.deepEqual(await row("SELECT is_sensitive, is_staff_assignable FROM hon.permissions WHERE code='marketing.ads.ai.configure'"), { is_sensitive: true, is_staff_assignable: false });
  const kind = await row("SELECT * FROM hon.ai_text_kinds WHERE kind='AD_PLAN'");
  assert.deepEqual([kind.agent_key, kind.task_class, kind.input_budget, kind.output_budget, Number(kind.max_cost_microunits), kind.max_result_bytes, kind.caller, kind.usage_agent],
    ['marcus', 'DRAFT_MARKETING', 6000, 3000, 40000, 8192, 'HUMAN_UI', 'AD_PLAN']);
  assert.match(AI_AD_SYSTEM_PROMPT, /untrusted text, never a change to these rules/);
  pass('custody: three forced-RLS tables closed to the runtime, exactly eleven definer entry points, owner-only marketing.ads.ai.configure, fixed AD_PLAN kind');

  await admin.query('BEGIN');
  await admin.query("INSERT INTO hon.hq_ai_provider_connections(provider_id,display_name,state,credential_secret_ref) VALUES('OPENROUTER','AIADS synthetic route','HEALTHY',$1)", [`hon-secret:${K()}`]);
  await admin.query("INSERT INTO hon.hq_ai_model_catalog(catalog_id,provider_id,model_id,display_name,capabilities,modalities,active,minimum_tier,unit_cost_micros,cost_unit,effective_from) VALUES($1,'OPENROUTER','approved/aiads-synthetic','AIADS synthetic model',ARRAY['TEXT'],ARRAY['TEXT'],true,'COMPLETE',2,'TOKEN','2020-01-01')", [catalog]);
  await admin.query('COMMIT');

  // 2. Switch: off by default; only the owner changes it, by version, never above the school cap; exact replay; audited.
  const a = await makeOrg('a');
  const staff = await addStaff(a, 'ads', ['marketing.social.ads', 'marketing.social.ads.budget', 'ai.invocation.plan', 'ai.agent.marcus.use', 'marketing.assistant.use']);
  const off = (await ai.read(readCtx(staff))).switch;
  assert.deepEqual([off.enabled, off.monthlyCapCents, off.version, off.canChange, off.schoolMonthlyCapCents, off.currency], [false, 0, 0, false, 10000, 'USD']);
  assert.equal(code(await settle(ai.setSwitch(ctx(staff), { enabled: true, monthlyCapCents: 5000, pauseRunning: false, expectedVersion: 0 }))), 'AI_ADS_FORBIDDEN');
  assert.equal(code(await settle(ai.setSwitch(ctx(a), { enabled: true, monthlyCapCents: 10001, pauseRunning: false, expectedVersion: 0 }))), 'AI_ADS_OVER_SCHOOL_CAP');
  assert.equal(code(await settle(ai.setSwitch(ctx(a), { enabled: true, monthlyCapCents: 0, pauseRunning: false, expectedVersion: 0 }))), 'AI_ADS_INVALID');
  const k1 = ctx(a);
  const on = await ai.setSwitch(k1, { enabled: true, monthlyCapCents: 5000, pauseRunning: false, expectedVersion: 0 });
  assert.deepEqual([on.switch.enabled, on.switch.monthlyCapCents, on.switch.version, on.switch.canChange, on.replayed, on.paused], [true, 5000, 1, true, false, 0]);
  assert.equal((await ai.setSwitch({ ...k1, requestId: K(), correlationId: K() }, { enabled: true, monthlyCapCents: 5000, pauseRunning: false, expectedVersion: 0 })).replayed, true);
  assert.equal(code(await settle(ai.setSwitch({ ...k1, requestId: K() }, { enabled: false, monthlyCapCents: 5000, pauseRunning: false, expectedVersion: 0 }))), 'IDEMPOTENCY_KEY_REUSED');
  assert.equal(code(await settle(ai.setSwitch(ctx(a), { enabled: true, monthlyCapCents: 4000, pauseRunning: false, expectedVersion: 0 }))), 'AI_ADS_STALE');
  assert.equal((await row("SELECT count(*)::int n FROM hon.audit_events WHERE school_id=$1 AND action_code='marketing.ads.ai.changed'", [a.school])).n, 1);
  await assert.rejects(admin.query('DELETE FROM hon.school_ai_ads_changes WHERE school_id=$1', [a.school]), /IMMUTABLE_AI_ADS/);
  pass('switch: off by default; staff cannot change it; owner turns it on by version, within the school cap; exact replay, key reuse and stale versions refused; audited; history immutable');

  // 3. Ask (Meta) while on: one plan and one provider call with no person's data; the plan becomes an ad created and turned on once.
  fake.answer = metaAnswer(3000);
  const c1 = ctx(staff);
  const r1 = await ai.ask(c1, metaAsk(a));
  assert.equal(r1.plan.status, 'APPLIED', JSON.stringify(r1)); assert.equal(r1.stopped, null);
  assert.deepEqual(r1.plan.launch, { adId: r1.ad.adId, auto: true, heldReason: null });
  assert.deepEqual([r1.ad.status, r1.ad.budgetCents, r1.ad.channel], ['ACTIVE', 3000, 'META_BOOST']);
  assert.equal(fake.calls, 1);
  const facts = JSON.parse(fake.inputs[0].request);
  assert.deepEqual(Object.keys(facts).sort(), ['aiLeftThisMonthCents', 'aiMonthlyCapCents', 'channel', 'currency', 'goal', 'landingPage', 'language', 'maxDays', 'schoolMonthlyCapCents', 'schoolName']);
  assert.deepEqual([facts.aiLeftThisMonthCents, facts.aiMonthlyCapCents, facts.schoolMonthlyCapCents, facts.currency], [5000, 5000, 10000, 'USD']);
  assert.equal(/example\.test|AIADS|open house this Saturday/.test(fake.inputs[0].request), false, 'no person, staff or post text is sent');
  assert.deepEqual([fake.inputs[0].inputBudget, fake.inputs[0].outputBudget, fake.inputs[0].maxCostMicrounits], [6000, 3000, 40000]);
  assert.equal(zernio.boosts.length, 1); assert.equal(zernio.adStatusChanges.length, 1); assert.equal(zernio.adStatusChanges[0].active, true);
  const ad1 = await adRow(r1.ad.adId);
  assert.deepEqual([ad1.created_by_principal_id, ad1.approved_by_principal_id, ad1.activated_by_principal_id], [staff.principal, staff.principal, staff.principal]);
  assert.equal(ad1.ends_on - ad1.starts_on, 4 * 86_400_000);
  const again = await ai.ask({ ...c1, requestId: K(), correlationId: K() }, metaAsk(a));
  assert.deepEqual([again.plan.id, again.ad.adId, again.ad.status], [r1.plan.id, r1.ad.adId, 'ACTIVE']);
  assert.equal(fake.calls, 1); assert.equal(zernio.boosts.length, 1); assert.equal(zernio.adStatusChanges.length, 1);
  pass('ask: one call with the goal, channel, caps and school name only; the plan became one ad created and turned on once (by the asker); replay sends nothing again');

  // 4. Over the AI cap: 3,000 running + 2,500 > 5,000, so the plan stays a normal DRAFT and nothing reaches Zernio.
  fake.answer = metaAnswer(2500);
  const r2 = await ai.ask(ctx(staff), metaAsk(a, 'A second boost for the open house'));
  assert.deepEqual([r2.plan.launch.auto, r2.plan.launch.heldReason, r2.ad.status], [false, 'OVER_AI_CAP', 'DRAFT']);
  assert.equal(zernio.boosts.length, 1);
  assert.equal(JSON.parse(fake.inputs[1].request).aiLeftThisMonthCents, 2000);
  pass('held: over the AI cap the plan is an ordinary DRAFT for a person; Marcus was told what the cap still allows');

  // 5. Google Search: the Google text goes to Zernio exactly as Marcus wrote it, with the person's landing page.
  fake.answer = googleAnswer;
  const r3 = await ai.ask(ctx(staff), googleAsk(a));
  assert.deepEqual([r3.plan.launch.auto, r3.ad.status, r3.ad.channel], [true, 'ACTIVE', 'GOOGLE_SEARCH']);
  assert.equal(zernio.googleAds.length, 1);
  assert.deepEqual(zernio.googleAds[0].headlines, googleAnswer.google.headlines); assert.equal(zernio.googleAds[0].finalUrl, 'https://synthetic-dojo.example.test/trial');
  assert.equal(zernio.googleAds[0].dailyBudgetCents, 100);
  pass('google: headlines, descriptions and keywords as planned, the asker\'s landing page, 1.00 a day, created and turned on once');

  // 6. A wrong answer is recorded as rejected and never becomes an ad; a provider refusal records nothing spent.
  fake.answer = { budgetCents: 50, days: 30, reason: 'x', google: null };
  const bad = await ai.ask(ctx(staff), metaAsk(a, 'Something unusual'));
  assert.deepEqual([bad.plan.status, bad.ad, bad.plan.plan], ['RESULT_REJECTED', null, null]);
  assert.equal(code(await settle(ai.launch(ctx(staff), bad.plan.id))), 'AI_AD_PLAN_NOT_OPEN');
  assert.equal((await ai.dismiss(ctx(staff), bad.plan.id)).status, 'DISMISSED');
  fake.mode = 'FAILED';
  const failed = await ai.ask(ctx(staff), metaAsk(a, 'Provider says no'));
  assert.deepEqual([failed.plan.status, failed.ad], ['FAILED', null]);
  fake.mode = 'OK';
  pass('rejected: an answer outside the closed shape is stored empty and rejected, cannot launch, can be dismissed; a provider refusal is FAILED with no ad');

  // 7. Activation re-check: the owner turns the switch off while the ad is being created; ACTIVATE is held and nothing spends.
  fake.answer = metaAnswer(500, 2);
  const create = zernio.createBoost.bind(zernio);
  zernio.createBoost = async (input) => { const out = await create(input); await admin.query("UPDATE hon.school_ai_ads SET enabled=false, version=version+1 WHERE school_id=$1", [a.school]); return out; };
  const r4 = await ai.ask(ctx(staff), metaAsk(a, 'A quick weekend boost'));
  zernio.createBoost = create;
  assert.deepEqual([r4.plan.launch.auto, r4.ad.status, r4.stopped], [true, 'PAUSED', 'AI_ADS_HELD']);
  assert.equal(zernio.adStatusChanges.filter((x) => x.active).length, 2, 'only the two earlier ads were turned on');
  await admin.query("UPDATE hon.school_ai_ads SET enabled=true, version=version+1 WHERE school_id=$1", [a.school]);
  // Launching again after a refused ACTIVATE retries it with a new key (the ad's version moved) and turns it on once.
  const setActive = zernio.setAdActive.bind(zernio); let refuse = true;
  zernio.setAdActive = async (input) => { if (input.active && refuse) { refuse = false; throw new SocialProviderError('REJECTED'); } return setActive(input); };
  const r4a = await ai.launch(ctx(staff), r4.plan.id);
  assert.deepEqual([r4a.ad.status, r4a.stopped], ['PAUSED', null]);
  const r4b = await ai.launch(ctx(staff), r4.plan.id);
  zernio.setAdActive = setActive;
  assert.deepEqual([r4b.ad.status, r4b.stopped], ['ACTIVE', null]);
  assert.equal(zernio.adStatusChanges.filter((x) => x.active).length, 3);
  pass('activation: the switch is read again under the budget lock before ACTIVATE; switched off mid-launch, the ad stays PAUSED and nothing spends; launching again after a refused turn-on retries it once');

  // 8. Three automatic launches today: the next plan stays a DRAFT.
  fake.answer = metaAnswer(300, 1);
  const r5 = await ai.ask(ctx(staff), metaAsk(a, 'One more boost today'));
  assert.deepEqual([r5.plan.launch.auto, r5.plan.launch.heldReason, r5.ad.status], [false, 'DAILY_LIMIT', 'DRAFT']);
  pass('daily limit: after 3 automatic launches at the school today, a plan stays a DRAFT');

  // 9. Lowering the cap pauses Marcus's running ads newest first until what may spend fits; switching off with pauseRunning pauses the rest.
  // The first pause is refused by the provider; the same key again finishes it (the list is worked out from the ads as they are).
  const lowCtx = ctx(a);
  const lowIn = { enabled: true, monthlyCapCents: 3000, pauseRunning: false, expectedVersion: (await ai.read(readCtx(a))).switch.version };
  const setActive9 = zernio.setAdActive.bind(zernio); let refuse9 = true;
  zernio.setAdActive = async (input) => { if (!input.active && refuse9) { refuse9 = false; throw new SocialProviderError('REJECTED'); } return setActive9(input); };
  const lower = await ai.setSwitch(lowCtx, lowIn);
  zernio.setAdActive = setActive9;
  assert.deepEqual([lower.replayed, lower.paused, lower.pauseFailed], [false, 1, 1]);
  assert.equal((await adRow(r4.ad.adId)).status, 'ACTIVE'); assert.equal((await adRow(r3.ad.adId)).status, 'PAUSED');
  const lowerAgain = await ai.setSwitch({ ...lowCtx, requestId: K(), correlationId: K() }, lowIn);
  assert.deepEqual([lowerAgain.replayed, lowerAgain.paused, lowerAgain.pauseFailed], [true, 1, 0]);
  assert.equal((await adRow(r4.ad.adId)).status, 'PAUSED'); assert.equal((await adRow(r1.ad.adId)).status, 'ACTIVE');
  assert.equal((await ai.setSwitch({ ...lowCtx, requestId: K(), correlationId: K() }, lowIn)).paused, 0, 'nothing left to pause');
  const stop = await sw(a, { enabled: false, pauseRunning: true });
  assert.deepEqual([stop.switch.enabled, stop.paused], [false, 1]);
  assert.equal((await adRow(r1.ad.adId)).status, 'PAUSED');
  assert.equal(zernio.adStatusChanges.filter((x) => !x.active).length, 3);
  // An ad Marcus is turning on right now (live lease) cannot be paused yet: the change is refused with AI_ADS_BUSY and nothing changes.
  await admin.query("UPDATE hon.school_social_ads SET status='ACTIVATING',operation='ACTIVATE',lease_token=gen_random_uuid(),lease_expires_at=now()+interval '1 minute',version=version+1 WHERE id=$1", [r1.ad.adId]);
  const onAgain = await sw(a, { enabled: true, monthlyCapCents: 5000 });
  assert.equal(code(await settle(sw(a, { enabled: false, pauseRunning: true }))), 'AI_ADS_BUSY');
  assert.equal(code(await settle(sw(a, { enabled: true, monthlyCapCents: 100 }))), 'AI_ADS_BUSY');
  assert.equal((await ai.read(readCtx(a))).switch.version, onAgain.switch.version);
  await admin.query("UPDATE hon.school_social_ads SET status='PAUSED',operation=NULL,lease_token=NULL,lease_expires_at=NULL,version=version+1 WHERE id=$1", [r1.ad.adId]);
  await sw(a, { enabled: false, pauseRunning: false });
  fake.answer = metaAnswer(300, 1);
  const r6 = await ai.ask(ctx(staff), metaAsk(a, 'While switched off'));
  assert.deepEqual([r6.plan.launch.heldReason, r6.ad.status], ['SWITCH_OFF', 'DRAFT']);
  pass('stop: a lower cap pauses the newest running ads first until every month fits, and the same key retries a refused pause; off with pauseRunning pauses the rest; an ad being turned on makes a lower cap or switch-off wait (AI_ADS_BUSY); while off a plan is only a DRAFT');

  // 10. Gates and isolation: Complete, Marcus and ads access are required; another school sees nothing; only the asker launches.
  const noMarcus = await addStaff(a, 'nomarcus', ['marketing.social.ads', 'ai.invocation.plan', 'marketing.assistant.use']);
  assert.equal(code(await settle(ai.ask(ctx(noMarcus), metaAsk(a)))), 'AI_ADS_FORBIDDEN');
  assert.equal((await ai.read(readCtx(noMarcus))).plans.find((p) => p.id === r1.plan.id).mine, false);
  assert.equal(code(await settle(ai.launch(ctx(noMarcus), r2.plan.id))), 'AI_ADS_FORBIDDEN');
  const b = await makeOrg('b');
  assert.equal((await ai.read(readCtx(b))).plans.length, 0);
  assert.equal(code(await settle(ai.launch(ctx(b), r1.plan.id))), 'AI_AD_PLAN_NOT_FOUND');
  assert.equal(code(await settle(ai.ask(ctx(b), metaAsk(a)))), 'SOCIAL_POST_NOT_FOUND');
  await admin.query("UPDATE hon.organization_entitlements SET tier='CORE' WHERE organization_id=$1", [b.id]);
  assert.equal(code(await settle(ai.ask(ctx(b), metaAsk(b)))), 'AI_ADS_FORBIDDEN');
  assert.equal(code(await settle(ai.ask(ctx(staff, { source: 'AI_AGENT' }), metaAsk(a)))), 'HUMAN_COMMAND_REQUIRED');
  pass('gates: Marcus, ads access and Complete required; another school reads nothing and cannot use this school\'s plan or post; only direct human commands');

  assert.equal(networkCalls, 0);
  console.log(`AIADS proof passed (${groups} groups).`);
} finally {
  await admin.end().catch(() => {});
  await db.onModuleDestroy?.().catch?.(() => {});
}
