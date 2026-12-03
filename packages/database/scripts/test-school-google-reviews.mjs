/**
 * Google reviews (0734) through the real API service, the restricted runtime role and the S4 spend controls on a fresh
 * disposable AI-0 fixture. Zernio is the deterministic in-process fake adapter and the AI provider a counted in-process
 * fake: nothing leaves the machine, and fetch is refused. Synthetic names and review words only.
 */
import assert from 'node:assert/strict';
import { randomUUID as K } from 'node:crypto';
import pg from 'pg';
import { AI0_DATABASE as database, AI0_OWNER_ROLE as ownerRole, AI0_RUNTIME_ROLE as runtimeRole, assertDisposableTarget, assertNoLibpqOverrides } from './ai-spend-baseline-target.mjs';

assertNoLibpqOverrides(process.env);
const ownerUrl = assertDisposableTarget(process.env.DATABASE_URL, ownerRole);
process.env.HON_RUNTIME_DATABASE_URL = assertDisposableTarget(process.env.HON_RUNTIME_DATABASE_URL, runtimeRole);
const forbidden = Object.keys(process.env).filter((k) => /^(?:OPENAI|ANTHROPIC|OPENROUTER|STRIPE|TWILIO|SUPABASE|AWS|SHOPIFY|ZERNIO|HON_(?:PROVIDER|AI|ACTION|EXTERNAL|PAYMENT|WORKER|SHOPIFY|ZERNIO))(?:_|$)/i.test(k));
if (forbidden.length) throw new Error(`Refusing provider or execution variables (${forbidden.join(', ')}).`);
let networkCalls = 0;
globalThis.fetch = async () => { networkCalls += 1; throw new Error('EXTERNAL_NETWORK_FORBIDDEN'); };

const { RuntimeDatabaseService } = await import('../../../apps/api/dist/foundation/runtime-database.service.js');
const { AiInvocationPlanService } = await import('../../../apps/api/dist/ai/ai-invocation-plan.service.js');
const { SchoolReviewsService } = await import('../../../apps/api/dist/marketing/social/school-reviews.service.js');
const { SOCIAL_HUMAN_SETTINGS } = await import('../../../apps/api/dist/marketing/social/school-social.service.js');
const { FakeZernioSocialAdapter } = await import('../../../apps/api/dist/marketing/social/zernio-social-adapter.js');
const { MerchProviderRuntimeError, REVIEW_REPLY_SYSTEM_PROMPT } = await import('../../../apps/api/dist/commerce/shopify/merch-provider-runtime.js');

const admin = new pg.Client({ connectionString: ownerUrl, ssl: false });
const row = async (sql, args = []) => (await admin.query(sql, args)).rows[0];
const rows = async (sql, args = []) => (await admin.query(sql, args)).rows;
const settle = (p) => p.then((value) => ({ value }), (error) => ({ error }));
const code = (r) => r.error?.getResponse?.().code;
const httpStatus = (r) => r.error?.getStatus?.();
let groups = 0; const pass = (name) => console.log(`PASS GR1 ${++groups} ${name}`);

const ai = { calls: 0, inputs: [], mode: 'OK', answer: { reply: 'Thank you, Sam! We are glad the kids love class. See you on the mat. Synthetic Dojo' }, ready: true };
const provider = {
  readiness: () => (ai.ready ? 'READY' : 'CONFIGURATION_REQUIRED'),
  generate: async (input) => {
    ai.calls += 1; ai.inputs.push(input);
    if (ai.mode === 'UNKNOWN') throw new MerchProviderRuntimeError('UNKNOWN', 'PROVIDER_UNKNOWN');
    return { proposal: ai.answer, inputTokens: 400, outputTokens: 90, providerCostMicrounits: 150 };
  },
};
const fakeEnv = { HON_ZERNIO_FAKE_PROVIDER: '1', HON_DEPLOYMENT_ENVIRONMENT: 'development' };
const zernio = new FakeZernioSocialAdapter(() => fakeEnv);
let listCalls = 0; const listReviews = zernio.listReviews.bind(zernio); zernio.listReviews = async (id) => { listCalls += 1; return listReviews(id); };
const db = new RuntimeDatabaseService(), plans = new AiInvocationPlanService(db), reviews = new SchoolReviewsService(db, zernio, plans, provider);
// Replies switched off on this server: only the reply switch differs.
const repliesOff = new SchoolReviewsService(db, { ...zernio, reviewsReady: () => true, reviewReplyReady: () => false, listReviews: zernio.listReviews,
  replyToReview: async () => { throw new Error('must not send'); } }, plans, provider);
const catalog = K();
const ctx = (o, patch = {}) => ({ organizationId: o.id, schoolId: o.school, principalId: o.principal, externalSubject: o.subject, principalType: 'HUMAN_USER', source: 'HUMAN_UI', requestId: K(), correlationId: K(), idempotencyKey: K(), ...patch });
const readCtx = (o) => ctx(o, { idempotencyKey: '' });
const now0 = Date.now() - 60_000;
const at = (daysAgo) => new Date(now0 - daysAgo * 86_400_000).toISOString();
const g = (id, rating, daysAgo, patch = {}) => ({ providerReviewId: id, rating, reviewerName: 'Sam Lee', body: `Synthetic review ${id}`, reviewedAt: at(daysAgo), replyText: null, replyAt: null, ...patch });

async function makeOrg(label) {
  const o = { label, id: K(), school: K(), user: K(), principal: K(), role: K(), subject: `gr1-${label}-${K()}`, policy: K() };
  await admin.query('BEGIN');
  await admin.query("INSERT INTO hon.organizations(id,legal_name,display_name) VALUES($1,'GR1 synthetic organization','GR1 synthetic organization')", [o.id]);
  await admin.query("INSERT INTO hon.schools(id,organization_id,name,slug,timezone) VALUES($1::uuid,$2,'Synthetic Dojo',$1::uuid::text,'UTC')", [o.school, o.id]);
  await admin.query("INSERT INTO hon.organization_entitlements(organization_id,tier,status,effective_from) VALUES($1,'COMPLETE','ACTIVE',clock_timestamp()-interval '1 day')", [o.id]);
  await admin.query("INSERT INTO hon.users(id,external_subject,email,display_name) VALUES($1::uuid,$2,$1::uuid::text||'@example.test','GR1 synthetic owner')", [o.user, o.subject]);
  await admin.query("INSERT INTO hon.principals(id,principal_type,user_id,display_name) VALUES($1,'HUMAN_USER',$2,'GR1 synthetic owner')", [o.principal, o.user]);
  await admin.query("INSERT INTO hon.roles(id,organization_id,code,name,is_system_role) VALUES($1,$2,'OWNER','GR1 synthetic owner',true)", [o.role, o.id]);
  await admin.query('INSERT INTO hon.role_permissions(role_id,organization_id,permission_code) SELECT $1,$2,code FROM hon.permissions', [o.role, o.id]);
  await admin.query("INSERT INTO hon.principal_role_grants(organization_id,school_id,principal_id,role_id,granted_by_principal_id,effective_from) VALUES($1,$2,$3,$4,$3,clock_timestamp()-interval '1 day')", [o.id, o.school, o.principal, o.role]);
  await admin.query("INSERT INTO hon.hq_ai_routing_policies(policy_id,organization_id,school_id,capability,active,minimum_tier,max_cost_micros,effective_from) VALUES($1,$2,$3,'TEXT',true,'COMPLETE',150000,'2020-01-01')", [o.policy, o.id, o.school]);
  await admin.query('INSERT INTO hon.hq_ai_routing_candidates(policy_id,ordinal,catalog_id) VALUES($1,0,$2)', [o.policy, catalog]);
  await admin.query("INSERT INTO hon.school_social_profiles(organization_id,school_id,provider_profile_id,linked_by_principal_id) VALUES($1,$2,$3,$4)", [o.id, o.school, 'prof_' + o.school.slice(0, 8), o.principal]);
  await admin.query('COMMIT');
  return o;
}
async function addStaff(o, label, permissions) {
  const s = { ...o, user: K(), principal: K(), role: K(), subject: `gr1-${label}-${K()}` };
  await admin.query('BEGIN');
  await admin.query("INSERT INTO hon.users(id,external_subject,email,display_name) VALUES($1::uuid,$2,$1::uuid::text||'@example.test','GR1 synthetic staff')", [s.user, s.subject]);
  await admin.query("INSERT INTO hon.principals(id,principal_type,user_id,display_name) VALUES($1,'HUMAN_USER',$2,'GR1 synthetic staff')", [s.principal, s.user]);
  await admin.query("INSERT INTO hon.roles(id,organization_id,code,name,is_system_role) VALUES($1,$2,$3,'GR1 synthetic staff',false)", [s.role, o.id, 'GR1_' + label.toUpperCase()]);
  await admin.query('INSERT INTO hon.role_permissions(role_id,organization_id,permission_code) SELECT $1,$2,unnest($3::text[])', [s.role, o.id, permissions]);
  await admin.query("INSERT INTO hon.principal_role_grants(organization_id,school_id,principal_id,role_id,granted_by_principal_id,effective_from) VALUES($1,$2,$3,$4,$5,clock_timestamp()-interval '1 day')", [o.id, o.school, s.principal, s.role, o.principal]);
  await admin.query('COMMIT');
  return s;
}
const account = (o, name, platform, flags = {}) => row(`INSERT INTO hon.school_social_accounts(organization_id,school_id,platform,provider_account_id,display_name,status,publish_enabled,inbox_enabled,connected_by_principal_id)
  VALUES($1,$2,$3,$4,$5,'CONNECTED',$6,$7,$8) RETURNING id,provider_account_id,version`, [o.id, o.school, platform, name + '_' + o.school.slice(0, 8), 'Synthetic ' + name, flags.publish ?? false, flags.reviews ?? false, o.principal]);
const asPerson = (o, sql, args) => db.withTenantTransaction(ctx(o, { idempotencyKey: '' }), async (c) => {
  await c.query(SOCIAL_HUMAN_SETTINGS, [o.subject]);
  const requestId = (await c.query("SELECT current_setting('app.hon_request_id',true) r")).rows[0].r;
  return (await c.query(sql, args.map((v) => (v === '$request' ? requestId : v)))).rows[0].data;
});
// The owner moves time for leases and the rate limit only; the guard is off for that one update, inside its transaction.
const backdate = async (sql, args) => {
  const table = sql.match(/UPDATE (hon\.[a-z_]+)/)[1];
  await admin.query('BEGIN'); await admin.query(`ALTER TABLE ${table} DISABLE TRIGGER guarded`);
  await admin.query(sql, args); await admin.query(`ALTER TABLE ${table} ENABLE TRIGGER guarded`); await admin.query('COMMIT');
};
const replies = (o) => rows('SELECT * FROM hon.school_google_review_replies WHERE school_id=$1 ORDER BY created_at', [o.school]);
const reviewRow = (o, provider) => row('SELECT r.* FROM hon.school_google_reviews r WHERE r.school_id=$1 AND r.provider_review_id=$2', [o.school, provider]);

try {
  await admin.connect();
  assert.equal((await row('SELECT current_database() d')).d, database);

  // 1. Custody: thirteen definer entry points for the runtime, every helper closed, nothing to PUBLIC, no table
  //    privilege, forced RLS, the REVIEW_REPLY kind fixed.
  const entry = ['read_school_google_reviews', 'start_school_google_review_sync', 'record_school_google_reviews', 'start_school_google_review_reply',
    'record_school_google_review_reply_result', 'resolve_school_google_review_reply', 'begin_review_reply_draft', 'plan_review_reply_draft', 'prepare_review_reply_draft',
    'fail_review_reply_draft', 'record_review_reply_draft', 'read_review_reply_draft', 'close_review_reply_draft'];
  const fns = await rows("SELECT p.oid,p.proname,p.prosecdef FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='hon' AND (p.proname ~ 'google_review' OR p.proname ~ 'review_reply')");
  assert.equal(fns.length, 22, fns.map((f) => f.proname).join(','));
  for (const f of fns) {
    assert.equal((await row("SELECT has_function_privilege($1,$2::oid,'EXECUTE') ok", [runtimeRole, f.oid])).ok, entry.includes(f.proname), f.proname);
    assert.equal((await row("SELECT coalesce(bool_or(a.grantee=0),false) pub FROM pg_proc p, aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a WHERE p.oid=$1", [f.oid])).pub, false, f.proname);
    if (entry.includes(f.proname)) assert.equal(f.prosecdef, true, f.proname);
  }
  for (const t of ['school_google_reviews', 'school_google_review_replies', 'school_google_review_syncs']) {
    const r = await row("SELECT c.relrowsecurity rls,c.relforcerowsecurity f FROM pg_class c WHERE c.oid=('hon.'||$1)::regclass", [t]);
    assert.deepEqual([r.rls, r.f], [true, true], t);
    for (const p of ['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE']) assert.equal((await row('SELECT has_table_privilege($1,$2,$3) ok', [runtimeRole, 'hon.' + t, p])).ok, false, t + ' ' + p);
  }
  const kind = await row("SELECT * FROM hon.ai_text_kinds WHERE kind='REVIEW_REPLY'");
  assert.deepEqual([kind.agent_key, kind.task_class, kind.input_budget, kind.output_budget, Number(kind.max_cost_microunits), kind.max_result_bytes, kind.caller, kind.subject_type, kind.usage_agent],
    ['marcus', 'DRAFT_MARKETING', 6000, 1500, 30000, 4096, 'HUMAN_UI', 'SCHOOL', 'MARKETING']);
  await assert.rejects(admin.query("UPDATE hon.ai_text_kinds SET output_budget=9000 WHERE kind='REVIEW_REPLY'"));
  pass('custody: thirteen definer runtime entry points, nine helpers closed, nothing to PUBLIC, no table privilege, forced RLS; REVIEW_REPLY kind fixed (marcus, DRAFT_MARKETING, 6,000/1,500, 30,000 micro-USD, MARKETING)');

  await admin.query('BEGIN');
  await admin.query("INSERT INTO hon.hq_ai_provider_connections(provider_id,display_name,state,credential_secret_ref) VALUES('OPENROUTER','GR1 synthetic route','HEALTHY',$1) ON CONFLICT DO NOTHING", [`hon-secret:${K()}`]);
  await admin.query("INSERT INTO hon.hq_ai_model_catalog(catalog_id,provider_id,model_id,display_name,capabilities,modalities,active,minimum_tier,unit_cost_micros,cost_unit,effective_from) VALUES($1,'OPENROUTER','approved/gr1-synthetic','GR1 synthetic model',ARRAY['TEXT'],ARRAY['TEXT'],true,'COMPLETE',2,'TOKEN','2020-01-01')", [catalog]);
  await admin.query('COMMIT');

  // 2. The Reviews switch: a Google Business Profile may have its inbox switch (Reviews) on, never ads.
  const a = await makeOrg('a'), b = await makeOrg('b');
  const gbp = await account(a, 'gbp', 'GOOGLE_BUSINESS');
  const fb = await account(a, 'fb', 'FACEBOOK', { publish: true });
  await assert.rejects(admin.query("UPDATE hon.school_social_accounts SET ads_enabled=true,version=version+1 WHERE id=$1", [gbp.id]), /google_business_no_ads/);
  const change = (o, id, input) => asPerson(o, 'SELECT hon.change_school_social_account($1,$2::uuid,$3::jsonb,$4,$5::uuid,$5::uuid) data', [o.subject, id, JSON.stringify(input), K(), '$request']);
  await assert.rejects(change(a, gbp.id, { expectedVersion: 1, publishEnabled: false, inboxEnabled: true, adsEnabled: true }), /SOCIAL_INVALID/);
  const on = (await change(a, gbp.id, { expectedVersion: 1, publishEnabled: false, inboxEnabled: true, adsEnabled: false })).record;
  assert.deepEqual([on.platform, on.inboxEnabled, on.adsEnabled], ['GOOGLE_BUSINESS', true, false]);
  const gbpB = await account(b, 'gbpB', 'GOOGLE_BUSINESS', { reviews: true });
  pass('Reviews switch: a Google Business Profile turns Reviews (its inbox switch) on through the change command; ads stay refused by table check and command');

  // 3. Sync: CONNECTED profiles with Reviews on only; insert, then a rate-limited repeat that calls nothing, then an
  //    update of Google's copy; a Zernio failure is FAILED and deletes nothing; another school's account is never read.
  zernio.reviews.set(gbp.provider_account_id, [g('rev_1', 5, 1), g('rev_2', 2, 2, { body: null }), g('rev_3', 4, 3, { replyText: 'Thanks from the dojo', replyAt: at(2) })]);
  zernio.reviews.set(gbpB.provider_account_id, [g('rev_b', 1, 1)]);
  const first = await reviews.sync(ctx(a));
  assert.deepEqual(first, { recent: false, accounts: 1, added: 3, changed: 0, failed: 0 });
  assert.equal(listCalls, 1);
  const again = await reviews.sync(ctx(a));
  assert.deepEqual(again, { recent: true, accounts: 0, added: 0, changed: 0, failed: 0 }); assert.equal(listCalls, 1, 'a repeat inside the minute calls nothing');
  await backdate("UPDATE hon.school_google_review_syncs SET created_at=created_at-interval '2 minutes' WHERE school_id=$1", [a.school]);
  zernio.reviews.set(gbp.provider_account_id, [g('rev_0', 3, 0), g('rev_1', 4, 1, { body: 'Synthetic review rev_1, edited' }), g('rev_2', 2, 2, { body: null })]);
  const second = await reviews.sync(ctx(a));
  assert.deepEqual(second, { recent: false, accounts: 1, added: 1, changed: 1, failed: 0 });
  assert.equal((await reviewRow(a, 'rev_1')).rating, 4); assert.equal((await reviewRow(a, 'rev_1')).version, 2);
  assert.ok(await reviewRow(a, 'rev_3'), 'a review Google no longer lists stays');
  await backdate("UPDATE hon.school_google_review_syncs SET created_at=created_at-interval '2 minutes' WHERE school_id=$1", [a.school]);
  zernio.failNext.listReviews = 'UNAVAILABLE';
  assert.deepEqual(await reviews.sync(ctx(a)), { recent: false, accounts: 1, added: 0, changed: 0, failed: 1 });
  assert.equal((await row('SELECT count(*)::int n FROM hon.school_google_reviews WHERE school_id=$1', [a.school])).n, 4, 'a failed read deletes nothing');
  const syncs = await rows('SELECT account_ids,recorded_account_ids,failed_account_ids FROM hon.school_google_review_syncs WHERE school_id=$1 ORDER BY created_at', [a.school]);
  assert.deepEqual(syncs.map((s) => [s.recorded_account_ids.length, s.failed_account_ids.length]), [[1, 0], [1, 0], [0, 1]]);
  assert.ok(syncs.every((s) => s.account_ids.length === 1 && s.account_ids[0] === gbp.id), 'only the school\'s own Google profile with Reviews on is read; never Facebook, never another school');
  assert.equal((await row('SELECT count(*)::int n FROM hon.school_google_reviews WHERE account_id=$1', [gbpB.id])).n, 0);
  // Recording straight through the runtime: another school's account, a second record of the same account and a bad review are refused.
  await backdate("UPDATE hon.school_google_review_syncs SET created_at=created_at-interval '2 minutes' WHERE school_id=$1", [a.school]);
  const started = await asPerson(a, 'SELECT hon.start_school_google_review_sync($1,$2::uuid,$2::uuid) data', [a.subject, '$request']);
  const record = (id, list) => asPerson(a, 'SELECT hon.record_school_google_reviews($1,$2::uuid,$3::uuid,$4::jsonb,$5::uuid,$5::uuid) data', [a.subject, started.syncId, id, list === null ? null : JSON.stringify(list), '$request']);
  await assert.rejects(record(gbpB.id, []), /REVIEW_SYNC_NOT_FOUND/);
  await assert.rejects(record(gbp.id, [{ ...g('rev_x', 6, 1) }]), /REVIEW_INVALID/);
  await assert.rejects(record(gbp.id, [{ ...g('rev_x', 5, 1), googleUserId: 'g1' }]), /REVIEW_INVALID/);
  assert.equal((await record(gbp.id, [])).outcome, 'RECORDED');
  await assert.rejects(record(gbp.id, []), /REVIEW_SYNC_STATE/);
  pass('sync: Reviews-on Google profiles only, insert then update by Google\'s copy, nothing deleted, once a minute (the repeat calls nothing), a Zernio failure recorded as FAILED, another school\'s account and malformed reviews refused, each account recorded once');

  // 4. List: filters and summary, newest first; schools never see each other's reviews.
  const all = await reviews.list(readCtx(a), {});
  assert.deepEqual(all.reviews.map((r) => r.rating), [3, 4, 2, 4]);
  assert.deepEqual(all.summary, { count: 4, average: 3.3, needsReply: 3, stars: [0, 1, 1, 2, 0] });
  assert.deepEqual([all.profiles, all.profilesWithReviewsOn, all.replyEnabled, all.syncEnabled, all.aiAvailable], [1, 1, true, true, true]);
  assert.ok(all.lastCheckedAt);
  assert.deepEqual((await reviews.list(readCtx(a), { filter: 'NEEDS_REPLY' })).reviews.map((r) => r.rating), [3, 4, 2]);
  assert.deepEqual((await reviews.list(readCtx(a), { filter: 'LOW' })).reviews.map((r) => r.rating), [3, 2]);
  assert.deepEqual((await reviews.list(readCtx(a), { before: all.reviews[1].reviewedAt })).reviews.length, 2);
  assert.equal((await reviews.list(readCtx(b), {})).summary.count, 0);
  pass('list: newest first with ALL / NEEDS_REPLY / LOW and paging, summary (count, average, needs reply, stars) and the server switches; another school sees none');

  // 5. Reply: refused with nothing recorded while replies are off; sent once through the fake under a lease; a replay
  //    never sends; a second reply waits for the first; Google shows the newest one.
  const rev1 = all.reviews.find((r) => r.rating === 4 && r.googleReply === null);
  assert.equal(code(await settle(repliesOff.reply(ctx(a), rev1.reviewId, { text: 'Thank you!' }))), 'REVIEW_REPLY_NOT_ENABLED');
  assert.equal((await replies(a)).length, 0);
  const key = K();
  const sent = await reviews.reply(ctx(a, { idempotencyKey: key }), rev1.reviewId, { text: 'Thank you, Sam! See you on the mat.' });
  assert.deepEqual([sent.replayed, sent.result.reply.status, sent.result.review.googleReply], [false, 'SENT', 'Thank you, Sam! See you on the mat.']);
  assert.equal(zernio.reviewReplies.length, 1);
  assert.deepEqual(zernio.reviewReplies[0], { providerAccountId: gbp.provider_account_id, providerReviewId: 'rev_1', text: 'Thank you, Sam! See you on the mat.', idempotencyKey: sent.result.reply.replyId });
  const replay = await reviews.reply(ctx(a, { idempotencyKey: key }), rev1.reviewId, { text: 'Thank you, Sam! See you on the mat.' });
  assert.equal(replay.replayed, true); assert.equal(zernio.reviewReplies.length, 1, 'a replay never sends');
  assert.equal(code(await settle(reviews.reply(ctx(a, { idempotencyKey: key }), rev1.reviewId, { text: 'Different words' }))), 'IDEMPOTENCY_KEY_REUSED');
  // A reply left in flight blocks a second one until its lease runs out, which then reads as UNKNOWN.
  const inflight = await asPerson(a, 'SELECT hon.start_school_google_review_reply($1,$2::uuid,$3::jsonb,$4,$5::uuid,$5::uuid) data', [a.subject, rev1.reviewId, JSON.stringify({ text: 'Second try' }), K(), '$request']);
  assert.equal(code(await settle(reviews.reply(ctx(a), rev1.reviewId, { text: 'Third try' }))), 'REVIEW_BUSY');
  await backdate("UPDATE hon.school_google_review_replies SET lease_expires_at=clock_timestamp()-interval '1 second' WHERE id=$1", [inflight.send.replyId]);
  const late = await reviews.reply(ctx(a), rev1.reviewId, { text: 'Third try' });
  assert.equal(late.result.reply.status, 'SENT');
  assert.equal((await row('SELECT status FROM hon.school_google_review_replies WHERE id=$1', [inflight.send.replyId])).status, 'UNKNOWN');
  // An answer under a wrong lease changes nothing.
  const wrongLease = await asPerson(a, 'SELECT hon.record_school_google_review_reply_result($1,$2::uuid,$3::uuid,$4,$5::uuid,$5::uuid) data', [a.subject, inflight.send.replyId, K(), 'SENT', '$request']);
  assert.deepEqual([wrongLease.accepted, wrongLease.reply.status], [false, 'UNKNOWN']);
  pass('reply: refused with nothing recorded while replies are off; sent once with HON\'s reply id as the key and recorded SENT; a replay never sends and a changed body under the same key is refused; one reply in flight per review; an expired lease reads UNKNOWN; an answer under a wrong lease changes nothing');

  // 6. Unknown: a lost answer is UNKNOWN, never resent; a person settles it with the expected version.
  const rev2 = all.reviews.find((r) => r.rating === 2);
  zernio.failNext.replyToReview = 'UNKNOWN';
  const lost = await reviews.reply(ctx(a), rev2.reviewId, { text: 'We are sorry to hear this. Please come and talk with us. Synthetic Dojo' });
  assert.equal(lost.result.reply.status, 'UNKNOWN'); assert.equal(lost.result.review.googleReply, null);
  const sends = zernio.reviewReplies.length;
  assert.equal(code(await settle(reviews.resolve(ctx(a), lost.result.reply.replyId, { outcome: 'SENT', expectedVersion: lost.result.reply.version + 5 }))), 'REVIEW_VERSION_CONFLICT');
  const settled = await reviews.resolve(ctx(a), lost.result.reply.replyId, { outcome: 'SENT', expectedVersion: lost.result.reply.version });
  assert.deepEqual([settled.result.reply.status, settled.result.reply.resolvedByPerson, settled.result.review.googleReply],
    ['SENT', true, 'We are sorry to hear this. Please come and talk with us. Synthetic Dojo']);
  assert.equal(code(await settle(reviews.resolve(ctx(a), lost.result.reply.replyId, { outcome: 'NOT_SENT', expectedVersion: settled.result.reply.version }))), 'REVIEW_REPLY_STATE');
  zernio.failNext.replyToReview = 'REJECTED';
  const refused = await reviews.reply(ctx(a), rev2.reviewId, { text: 'Second answer' });
  assert.equal(refused.result.reply.status, 'FAILED');
  assert.equal(zernio.reviewReplies.length, sends, 'nothing was resent');
  pass('unknown: a lost answer is UNKNOWN and never resent; a person settles it once with the expected version (SENT makes it Google\'s reply); a definite refusal is FAILED');

  // 7. Reviews off or the account gone: no reply starts and no sync reads it.
  await change(a, gbp.id, { expectedVersion: on.version, publishEnabled: false, inboxEnabled: false, adsEnabled: false });
  const before = (await replies(a)).length;
  assert.equal(code(await settle(reviews.reply(ctx(a), rev1.reviewId, { text: 'Thanks again' }))), 'REVIEW_REPLIES_OFF');
  assert.equal((await replies(a)).length, before);
  await backdate("UPDATE hon.school_google_review_syncs SET created_at=created_at-interval '2 minutes' WHERE school_id=$1", [a.school]);
  const calls = listCalls;
  assert.deepEqual(await reviews.sync(ctx(a)), { recent: false, accounts: 0, added: 0, changed: 0, failed: 0 }); assert.equal(listCalls, calls);
  assert.equal((await reviews.list(readCtx(a), {})).reviews[0].replyOn, false);
  pass('Reviews off: no reply starts and nothing is recorded; a check reads no account; reviews stay readable and show replies off');

  // 8. Write with Marcus: one plan, one counted call with the stars, review words, first name, school name and note only;
  //    the draft fills nothing on Google; links and phone numbers are rejected.
  const c1 = ctx(a);
  const d1 = await reviews.draft(c1, rev2.reviewId, { note: 'Invite them to talk with Coach' });
  assert.equal(d1.status, 'RESULT_RECORDED', JSON.stringify(d1)); assert.equal(d1.draft.reply, ai.answer.reply); assert.equal(d1.reviewId, rev2.reviewId);
  assert.equal(ai.calls, 1);
  assert.deepEqual(JSON.parse(ai.inputs[0].request), { stars: 2, review: '', reviewerFirstName: 'Sam', schoolName: 'Synthetic Dojo', note: 'Invite them to talk with Coach' });
  assert.equal(/Lee|example\.test|GR1/.test(ai.inputs[0].request), false, 'no last name, email or staff detail is sent');
  assert.deepEqual([ai.inputs[0].inputBudget, ai.inputs[0].outputBudget, ai.inputs[0].maxCostMicrounits], [6000, 1500, 30000]);
  const p1 = await row('SELECT * FROM hon.ai_text_proposals WHERE id=$1', [d1.id]);
  assert.deepEqual([p1.kind, p1.school_id, p1.reserved_credits], ['REVIEW_REPLY', a.school, 0]);
  assert.equal((await rows('SELECT 1 FROM hon.ai_usage_ledger WHERE source_invocation_id=$1', [d1.id])).length, 1);
  assert.equal((await reviews.draft({ ...c1, requestId: K(), correlationId: K() }, rev2.reviewId, { note: 'Invite them to talk with Coach' })).id, d1.id); assert.equal(ai.calls, 1);
  assert.equal((await replies(a)).length, before, 'a draft never sends or records a reply');
  assert.equal((await reviews.closeDraft(ctx(a), d1.id, 'APPLIED')).status, 'APPLIED');
  for (const bad of [{ reply: 'Call us at 555 123 4567' }, { reply: 'See www.dojo.example' }, { reply: '<b>Thanks</b>' }, { reply: 'x'.repeat(1001) }, { words: 'Thanks' }, null]) {
    ai.answer = bad;
    const v = await reviews.draft(ctx(a), rev2.reviewId, {});
    assert.equal(v.status, 'RESULT_REJECTED', JSON.stringify(bad)); assert.equal(v.draft, null);
    if (bad && typeof bad === 'object') assert.equal((await row('SELECT hon.review_reply_draft_ok($1::jsonb) ok', [JSON.stringify(bad)])).ok, false);
  }
  ai.answer = { reply: 'Thank you!' };
  const fullName = await makeOrg('long');
  await admin.query('UPDATE hon.schools SET name=$2 WHERE id=$1', [fullName.school, '가'.repeat(100)]);
  const gbpL = await account(fullName, 'gbpL', 'GOOGLE_BUSINESS', { reviews: true });
  zernio.reviews.set(gbpL.provider_account_id, [g('rev_l', 5, 1, { body: '\u{1F94B}'.repeat(1024), reviewerName: '가'.repeat(120) })]);
  await reviews.sync(ctx(fullName));
  const longReview = (await reviews.list(readCtx(fullName), {})).reviews[0];
  const vl = await reviews.draft(ctx(fullName), longReview.reviewId, { note: '\u{1F94B}'.repeat(300) });
  assert.equal(vl.status, 'RESULT_RECORDED', JSON.stringify(vl));
  const req = ai.inputs.at(-1).request;
  assert.equal(req.includes('�'), false, 'nothing is cut inside a character');
  assert(Buffer.byteLength(REVIEW_REPLY_SYSTEM_PROMPT + req) + 128 <= 6000, String(Buffer.byteLength(REVIEW_REPLY_SYSTEM_PROMPT + req)));
  pass(`Marcus: one plan and one counted call with stars, review words, first name, school name and note only; one ledger row; a draft sends nothing; links, phones, markup and other shapes rejected (by the database too); the fullest request is ${Buffer.byteLength(req)} bytes and fits the budget with the prompt`);

  // 9. Gates and isolation.
  const n = ai.calls;
  const readOnly = await addStaff(a, 'readonly', ['marketing.social.read']);
  assert.equal(httpStatus(await settle(reviews.list(readCtx(readOnly), {}))), 403);
  assert.equal(httpStatus(await settle(reviews.sync(ctx(readOnly)))), 403);
  const inboxOnly = await addStaff(a, 'inbox', ['marketing.social.read', 'marketing.social.inbox']);
  assert.equal((await reviews.list(readCtx(inboxOnly), {})).summary.count, 4, 'staff with the inbox permission read reviews');
  assert.equal(code(await settle(reviews.draft(ctx(inboxOnly), rev2.reviewId, {}))), 'REVIEW_DRAFT_FORBIDDEN', 'Marcus needs AI planning and the Marcus switch');
  await admin.query("UPDATE hon.organization_entitlements SET tier='CORE' WHERE organization_id=$1", [a.id]);
  assert.equal(code(await settle(reviews.draft(ctx(a), rev2.reviewId, {}))), 'REVIEW_DRAFT_FORBIDDEN', 'Core plan');
  await admin.query("UPDATE hon.organization_entitlements SET tier='COMPLETE' WHERE organization_id=$1", [a.id]);
  assert.equal(ai.calls, n);
  assert.equal(httpStatus(await settle(reviews.reply(ctx(b), rev1.reviewId, { text: 'x' }))), 404);
  assert.equal(httpStatus(await settle(reviews.resolve(ctx(b), lost.result.reply.replyId, { outcome: 'SENT', expectedVersion: 1 }))), 404);
  assert.equal(httpStatus(await settle(reviews.draft(ctx(b), rev2.reviewId, {}))), 404);
  assert.equal(httpStatus(await settle(reviews.readDraft(readCtx(b), d1.id))), 404);
  assert.equal(httpStatus(await settle(reviews.list(ctx(a, { idempotencyKey: '', principalType: 'AI_EMPLOYEE' }), {}))), 403);
  assert.equal(httpStatus(await settle(reviews.reply(ctx(a, { actionRequestId: K() }), rev1.reviewId, { text: 'x' }))), 403);
  const hqPrincipal = K(), hqUser = K(), hqSubject = `gr1-hq-${K()}`;
  await admin.query("INSERT INTO hon.users(id,external_subject,email,display_name) VALUES($1::uuid,$2,$1::uuid::text||'@example.test','GR1 synthetic HQ')", [hqUser, hqSubject]);
  await admin.query("INSERT INTO hon.principals(id,user_id,principal_type,display_name,is_active) VALUES($1,$2,'HUMAN_USER','GR1 synthetic HQ',true)", [hqPrincipal, hqUser]);
  await admin.query("INSERT INTO hon.hq_operator_grants(principal_id,hq_role,permission_codes,effective_from) VALUES($1,'HON_HQ_OWNER','{}',clock_timestamp()-interval '2 days')", [hqPrincipal]);
  await admin.query("INSERT INTO hon.principal_role_grants(organization_id,school_id,principal_id,role_id,granted_by_principal_id,effective_from) VALUES($1,$2,$3,$4,$5,clock_timestamp()-interval '1 day')", [a.id, a.school, hqPrincipal, a.role, a.principal]);
  assert.equal(httpStatus(await settle(reviews.list(readCtx({ ...a, principal: hqPrincipal, subject: hqSubject }), {}))), 403, 'HQ operators never act as school staff here');
  pass('gates: the inbox permission reads and replies, read-only staff cannot; Marcus needs AI planning, the Marcus switch and a Complete plan; non-human, delegated and HQ callers refused; another school gets not found for every id');

  // 10. Evidence is identifiers only: no review words, reviewer name or reply text in audit or outbox.
  const evidence = await rows("SELECT a.next_state::text s FROM hon.audit_events a WHERE a.organization_id=$1 AND a.action_code LIKE 'marketing.reviews.%' UNION ALL SELECT o.payload::text FROM hon.outbox_events o WHERE o.organization_id=$1 AND o.event_type LIKE 'marketing.reviews.%'", [a.id]);
  assert.ok(evidence.length >= 10, String(evidence.length));
  for (const e of evidence) assert.equal(/Synthetic review|Sam|Thank you|sorry|Second try|Third try/.test(e.s), false, e.s);
  const actions = (await rows("SELECT DISTINCT action_code c FROM hon.audit_events WHERE organization_id=$1 AND action_code LIKE 'marketing.reviews.%' ORDER BY 1", [a.id])).map((r) => r.c);
  assert.ok(actions.includes('marketing.reviews.sync_started') && actions.includes('marketing.reviews.reply_started') && actions.includes('marketing.reviews.reply_resolved'), actions.join());
  pass(`evidence: ${evidence.length} audit and outbox rows carry identifiers and states only, never review words, names or reply text`);

  { const verify = await (await import('node:fs/promises')).readFile(new URL('../../../infra/postgres/011_verify_supabase_hon_runtime.sql', import.meta.url), 'utf8');
    const section = verify.split('-- Google reviews exact verification (0734)')[1]?.split('-- End Google reviews exact verification.')[0];
    assert.ok(section, '0734 verify section present');
    await admin.query(section.slice(section.indexOf('\nDO $$')).replaceAll('hon_runtime', runtimeRole));
    await admin.query(verify.replaceAll('hon_runtime', runtimeRole)); }
  assert.equal(networkCalls, 0);
  pass('011: the 0734 exact verification (bodies, definer, ACLs, kind row, tables) and the whole canonical 011 pass');
  console.log(`GR1 Google reviews: ${groups} groups passed, ${zernio.reviewReplies.length} fake Zernio replies, ${ai.calls} fake provider calls, 0 network calls`);
} finally {
  await admin.end().catch(() => {});
  await db.onModuleDestroy?.().catch?.(() => {});
}
