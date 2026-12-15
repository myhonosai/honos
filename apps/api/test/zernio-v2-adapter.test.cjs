const test = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const {
  ZernioHttpSocialAdapter, ZernioV2HttpSocialAdapter, FakeZernioSocialAdapter, SocialProviderError, zernioUsesApiV1, zernioSocialAdapterFactory,
  hqZernioAdapterFactory,
} = require('../dist/marketing/social/zernio-social-adapter.js');

// P1 of ZERNIO_API_V2.md: profiles, connecting, account list and removal, and publishing go to https://api.zernio.com/v2.
// Stub fetch only; no test reaches Zernio.
const KEY = 'sk_' + 'b'.repeat(64);
const V2 = 'https://api.zernio.com/v2';
const RETURN = 'https://hon.example.invalid/staff/marketing/social/return';
const reply = (status, body, type = 'application/json') => new Response(body === undefined ? null : JSON.stringify(body), { status, headers: { 'content-type': type } });
const page = (data, nextCursor = null) => ({ data, pagination: { nextCursor, hasMore: nextCursor !== null } });
const failure = (kind) => (e) => e instanceof SocialProviderError && e.failure === kind;
function harness(env) {
  const calls = [], routes = [];
  const send = async (url, init) => { calls.push({ url, init }); const r = routes.shift(); if (!r) throw new Error('unexpected call ' + url); return typeof r === 'function' ? r(url, init) : r; };
  return { calls, routes, adapter: new ZernioV2HttpSocialAdapter(() => env, send) };
}
const connectEnv = { ZERNIO_API_KEY: KEY, HON_ZERNIO_CONNECT_APPROVED: 'true' };
const publishEnv = { ZERNIO_API_KEY: KEY, HON_ZERNIO_PUBLISH_APPROVED: 'true' };

test('v2 profile: found by exact name on /v2/profiles; created once with a key derived from the name; two matches are unknown', async () => {
  const { calls, routes, adapter } = harness(connectEnv);
  routes.push(reply(200, page([{ id: 'prof_other', name: 'hon-school-x' }, { id: 'prof_1', name: 'hon-school-y' }])));
  assert.equal(await adapter.findOrCreateProfile('hon-school-y'), 'prof_1');
  const u = new URL(calls[0].url);
  assert.equal(u.origin + u.pathname, V2 + '/profiles'); assert.equal(u.searchParams.get('name'), 'hon-school-y'); assert.equal(u.searchParams.get('limit'), '100'); assert.equal(u.searchParams.get('includeOverLimit'), 'true');
  assert.equal(calls[0].init.method, 'GET'); assert.equal(calls[0].init.redirect, 'error'); assert.equal(calls[0].init.credentials, 'omit');
  assert.equal(calls[0].init.headers.Authorization, 'Bearer ' + KEY); assert.equal(calls[0].init.headers['Idempotency-Key'], undefined);

  routes.push(reply(200, page([{ id: 'prof_x', name: 'hon-school-yy' }])), reply(201, { id: 'prof_new', name: 'hon-school-y' }));
  assert.equal(await adapter.findOrCreateProfile('hon-school-y'), 'prof_new');
  const create = calls.at(-1);
  assert.equal(create.url, V2 + '/profiles'); assert.equal(create.init.method, 'POST');
  assert.deepEqual(JSON.parse(create.init.body), { name: 'hon-school-y', description: 'HON OS school profile' });
  assert.equal(create.init.headers['Idempotency-Key'], 'hon-profile-' + createHash('sha256').update('hon-school-y').digest('hex'));

  routes.push(reply(200, page([{ id: 'p1', name: 'hon-school-y' }, { id: 'p2', name: 'hon-school-y' }])));
  await assert.rejects(adapter.findOrCreateProfile('hon-school-y'), failure('UNKNOWN'));
  routes.push(reply(200, { profiles: [{ _id: 'p1', name: 'hon-school-y' }] })); // a v1-shaped answer is not trusted
  await assert.rejects(adapter.findOrCreateProfile('hon-school-y'), failure('UNKNOWN'));
  routes.push(reply(200, page([])), reply(201, { id: 'bad id!' }));
  await assert.rejects(adapter.findOrCreateProfile('hon-school-y'), failure('UNKNOWN'));
});

test('v2 connect: POST /v2/connections with hosted selection; HON state rides on the return address; consent host still checked', async () => {
  const { calls, routes, adapter } = harness(connectEnv);
  routes.push(reply(201, { id: 'conn_1', status: 'awaiting_authorization', authUrl: 'https://www.facebook.com/dialog/oauth?client_id=1' }));
  assert.equal(await adapter.connectUrl({ profileId: 'prof_1', platform: 'FACEBOOK', redirectUrl: RETURN, state: 'st-1' }), 'https://www.facebook.com/dialog/oauth?client_id=1');
  const call = calls.at(-1);
  assert.equal(call.url, V2 + '/connections'); assert.equal(call.init.method, 'POST');
  assert.deepEqual(JSON.parse(call.init.body), { platform: 'facebook', profileId: 'prof_1', redirectUrl: RETURN + '?state=st-1', hostedSelection: true });
  for (const [platform, name] of [['INSTAGRAM', 'instagram'], ['GOOGLE_BUSINESS', 'googlebusiness']]) {
    routes.push(reply(201, { authUrl: 'https://accounts.google.com/o/oauth2/v2/auth?x=1' }));
    await adapter.connectUrl({ profileId: 'prof_1', platform, redirectUrl: RETURN, state: 'a b&c' });
    const body = JSON.parse(calls.at(-1).init.body);
    assert.equal(body.platform, name); assert.equal(new URL(body.redirectUrl).searchParams.get('state'), 'a b&c');
  }
  routes.push(reply(201, { authUrl: 'https://evil.test/x' }));
  await assert.rejects(adapter.connectUrl({ profileId: 'prof_1', platform: 'FACEBOOK', redirectUrl: RETURN, state: 's' }), failure('UNKNOWN'));
  routes.push(reply(201, { id: 'conn_2', status: 'connected' }));
  await assert.rejects(adapter.connectUrl({ profileId: 'prof_1', platform: 'FACEBOOK', redirectUrl: RETURN, state: 's' }), failure('UNKNOWN'));
  // Google Ads connects with a different v2 shape; it stays on v1 until the ads piece (P5).
  routes.push(reply(200, { authUrl: 'https://accounts.google.com/o/oauth2/v2/auth?y=1' }));
  await adapter.connectUrl({ profileId: 'prof_1', platform: 'GOOGLE_ADS', redirectUrl: RETURN, state: 's' });
  assert.match(calls.at(-1).url, /^https:\/\/zernio\.com\/api\/v1\/connect\/googleads\?/);
});

test('v2 accounts: one page of 100 connected accounts for the profile; only accounts naming exactly this profile; disconnected or parked never recorded; no owner at all is unknown', async () => {
  const { calls, routes, adapter } = harness(connectEnv);
  routes.push(reply(200, page([
    { id: 'fb1', platform: 'facebook', displayName: 'Dojo\u0007 Page', username: 'dojo', profileId: 'prof_1', status: 'connected' },
    { id: 'fb2', platform: 'facebook', displayName: 'Other school', username: 'o', profileId: 'prof_OTHER' },
    { id: 'tt1', platform: 'tiktok', displayName: 'nope', username: 'n', profileId: 'prof_1' },
    { id: 'bad id!', platform: 'instagram', displayName: 'x', username: 'x', profileId: 'prof_1' },
    { id: 'ig1', platform: 'instagram', displayName: null, username: 'dojo.ig', profileId: 'prof_1', status: 'connected' },
    { id: 'gbp1', platform: 'googlebusiness', displayName: 'Synthetic Dojo', username: 'g', profileId: 'prof_1', status: 'connected' },
    { id: 'fbGone', platform: 'facebook', displayName: 'Removed Page', username: 'r', profileId: 'prof_1', status: 'disconnected' },
    { id: 'fbPark', platform: 'facebook', displayName: 'Parked Page', username: 'p', profileId: 'prof_1', status: 'parked' },
    { id: 'fbNoStatus', platform: 'facebook', displayName: 'No status', username: 'n', profileId: 'prof_1' },
    { id: 'gads1', platform: 'googleads', displayName: 'Ads', username: 'a', profileId: 'prof_1', status: 'connected' },
  ], 'next')));
  assert.deepEqual(await adapter.listAccounts('prof_1'), [
    { providerAccountId: 'fb1', platform: 'FACEBOOK', displayName: 'Dojo Page' }, { providerAccountId: 'ig1', platform: 'INSTAGRAM', displayName: 'dojo.ig' },
    { providerAccountId: 'gbp1', platform: 'GOOGLE_BUSINESS', displayName: 'Synthetic Dojo' }, { providerAccountId: 'gads1', platform: 'GOOGLE_ADS', displayName: 'Ads' }]);
  const u = new URL(calls[0].url);
  assert.equal(u.origin + u.pathname, V2 + '/accounts'); assert.equal(u.searchParams.get('profileId'), 'prof_1'); assert.equal(u.searchParams.get('limit'), '100'); assert.equal(u.searchParams.get('status'), 'connected');
  assert.equal(calls.length, 1); // like v1, the first 100 only
  routes.push(reply(200, page([{ id: 'a', platform: 'facebook', displayName: 'A' }, { id: 'b', platform: 'facebook', displayName: 'B' }])));
  await assert.rejects(adapter.listAccounts('prof_1'), failure('UNKNOWN'));
  routes.push(reply(200, { accounts: [] }));
  await assert.rejects(adapter.listAccounts('prof_1'), failure('UNKNOWN'));
  routes.push(reply(200, page([])));
  assert.deepEqual(await adapter.listAccounts('prof_1'), []);
});

test('v2 account removal: DELETE with a fresh key per attempt; the 202 job counts as removed; a bad id never calls', async () => {
  const { calls, routes, adapter } = harness(connectEnv);
  routes.push(reply(202, { id: 'job_1', status: 'queued', type: 'account_disconnect', result: null, errors: [], progress: { done: 0, total: 1 } }));
  await adapter.removeAccount('fb1');
  assert.equal(calls[0].url, V2 + '/accounts/fb1'); assert.equal(calls[0].init.method, 'DELETE');
  assert.match(calls[0].init.headers['Idempotency-Key'], /^hon-account-remove-[0-9a-f-]{36}$/); assert.equal(calls[0].init.body, undefined);
  routes.push(reply(202, { id: 'job_2', status: 'queued' }));
  await adapter.removeAccount('fb1'); // remove, reconnect, remove again: a new key, so an old 202 is never replayed
  assert.notEqual(calls[1].init.headers['Idempotency-Key'], calls[0].init.headers['Idempotency-Key']);
  await assert.rejects(adapter.removeAccount('../x'), failure('UNKNOWN'));
  assert.equal(calls.length, 2);
  routes.push(reply(404, { error: { code: 'account_not_found' } }));
  await assert.rejects(adapter.removeAccount('fb1'), failure('UNKNOWN')); // as v1: a refused removal is unknown, never "removed"
});

test('v2 publish: Facebook text with the link appended; Google Business link as its Learn more button in platformOptions; HON target id is the key', async () => {
  const { calls, routes, adapter } = harness(publishEnv);
  const input = { profileId: 'prof_1', providerAccountId: 'fb1', platform: 'FACEBOOK', text: 'Open mat Saturday', linkUrl: 'https://dojo.example.test/t', idempotencyKey: 'target-1' };
  routes.push(reply(201, { id: 'post_1', status: 'published', platforms: [] }));
  assert.deepEqual(await adapter.publishPost(input), { providerPostId: 'post_1' });
  let call = calls.at(-1);
  assert.equal(call.url, V2 + '/posts'); assert.equal(call.init.method, 'POST'); assert.equal(call.init.headers['Idempotency-Key'], 'target-1');
  assert.deepEqual(JSON.parse(call.init.body), { content: 'Open mat Saturday\n\nhttps://dojo.example.test/t', publishNow: true, platforms: [{ platform: 'facebook', accountId: 'fb1' }] });
  routes.push(reply(202, { id: 'post_2', status: 'publishing' }));
  assert.deepEqual(await adapter.publishPost({ ...input, providerAccountId: 'gbp1', platform: 'GOOGLE_BUSINESS', idempotencyKey: 'target-2' }), { providerPostId: 'post_2' });
  call = calls.at(-1);
  assert.deepEqual(JSON.parse(call.init.body), { content: 'Open mat Saturday', publishNow: true, platforms: [{ platform: 'googlebusiness', accountId: 'gbp1',
    platformOptions: { callToAction: { type: 'LEARN_MORE', url: 'https://dojo.example.test/t' } } }] });
  routes.push(reply(201, { id: 'post_3' }));
  await adapter.publishPost({ ...input, providerAccountId: 'gbp1', platform: 'GOOGLE_BUSINESS', linkUrl: null, idempotencyKey: 'target-3' });
  assert.deepEqual(JSON.parse(calls.at(-1).init.body).platforms, [{ platform: 'googlebusiness', accountId: 'gbp1' }]);
  const before = calls.length;
  await assert.rejects(adapter.publishPost({ ...input, platform: 'GOOGLE_BUSINESS', text: 'x'.repeat(1501) }), failure('REJECTED'));
  await assert.rejects(adapter.publishPost({ ...input, platform: 'INSTAGRAM' }), failure('REJECTED'));
  assert.equal(calls.length, before);
  routes.push(reply(201, { post: { _id: 'v1shape' } }));
  await assert.rejects(adapter.publishPost(input), failure('UNKNOWN'));
});

test('v2 failures map as v1 did and never leak provider bodies; switches are honored before any call', async () => {
  const { calls, routes, adapter } = harness(publishEnv);
  const input = { profileId: null, providerAccountId: 'fb1', platform: 'FACEBOOK', text: 'x', linkUrl: null, idempotencyKey: 't' };
  for (const [status, kind] of [[401, 'REJECTED'], [403, 'REJECTED'], [429, 'RATE_LIMITED'], [400, 'REJECTED'], [422, 'REJECTED'], [409, 'UNKNOWN'], [500, 'UNKNOWN'], [503, 'UNKNOWN']]) {
    routes.push(reply(status, { error: { code: 'x', message: 'secret provider text ' + KEY } }));
    await assert.rejects(adapter.publishPost(input), (e) => e instanceof SocialProviderError && e.failure === kind && !e.message.includes('secret'));
  }
  routes.push(reply(201, 'not json', 'text/html'));
  await assert.rejects(adapter.publishPost(input), failure('UNKNOWN'));
  routes.push(() => { throw new Error('network ' + KEY); });
  await assert.rejects(adapter.publishPost(input), (e) => e instanceof SocialProviderError && e.failure === 'UNKNOWN' && !e.message.includes(KEY));
  // Connect calls need the connect switch: a publish-only adapter refuses before calling.
  const n = calls.length;
  await assert.rejects(adapter.listAccounts('prof_1'), failure('NOT_ENABLED'));
  await assert.rejects(adapter.findOrCreateProfile('hon-school-y'), failure('NOT_ENABLED'));
  assert.equal(calls.length, n);
  const lister = harness(connectEnv); lister.routes.push(reply(503, {}));
  await assert.rejects(lister.adapter.listAccounts('prof_1'), failure('UNAVAILABLE'));
});

test('factory: v2 by default; HON_ZERNIO_API_V1=true puts every call back on v1 for schools and HQ; the fake is unchanged', () => {
  assert.equal(zernioUsesApiV1({}), false);
  assert.equal(zernioUsesApiV1({ HON_ZERNIO_API_V1: 'true' }), true);
  assert.equal(zernioUsesApiV1({ HON_ZERNIO_API_V1: 'TRUE' }), false);
  const v2 = zernioSocialAdapterFactory({ ZERNIO_API_KEY: KEY, HON_ZERNIO_PUBLISH_APPROVED: 'true' });
  assert.ok(v2 instanceof ZernioV2HttpSocialAdapter);
  const v1 = zernioSocialAdapterFactory({ ZERNIO_API_KEY: KEY, HON_ZERNIO_PUBLISH_APPROVED: 'true', HON_ZERNIO_API_V1: 'true' });
  assert.ok(v1 instanceof ZernioHttpSocialAdapter && !(v1 instanceof ZernioV2HttpSocialAdapter));
  // Pause-only (key, every switch off) follows the same choice.
  assert.ok(zernioSocialAdapterFactory({ ZERNIO_API_KEY: KEY }) instanceof ZernioV2HttpSocialAdapter);
  assert.ok(!(zernioSocialAdapterFactory({ ZERNIO_API_KEY: KEY, HON_ZERNIO_API_V1: 'true' }) instanceof ZernioV2HttpSocialAdapter));
  assert.ok(zernioSocialAdapterFactory({ HON_ZERNIO_FAKE_PROVIDER: '1', HON_DEPLOYMENT_ENVIRONMENT: 'development' }) instanceof FakeZernioSocialAdapter);
  assert.equal(hqZernioAdapterFactory({ ZERNIO_API_KEY: KEY, HON_HQ_ZERNIO_CONNECT_APPROVED: 'true' }).kind, 'ZERNIO');
});

test('HQ connector on v2: uses the v2 profile and account routes, and a v1 rollback reaches v1', async () => {
  const calls = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => { calls.push({ url: String(url), init }); return reply(200, page([])); };
  try {
    await hqZernioAdapterFactory({ ZERNIO_API_KEY: KEY, HON_HQ_ZERNIO_CONNECT_APPROVED: 'true' }).listAccounts('prof_hq');
    assert.match(calls.at(-1).url, /^https:\/\/api\.zernio\.com\/v2\/accounts\?/);
    globalThis.fetch = async (url, init) => { calls.push({ url: String(url), init }); return reply(200, { accounts: [] }); };
    await hqZernioAdapterFactory({ ZERNIO_API_KEY: KEY, HON_HQ_ZERNIO_CONNECT_APPROVED: 'true', HON_ZERNIO_API_V1: 'true' }).listAccounts('prof_hq');
    assert.match(calls.at(-1).url, /^https:\/\/zernio\.com\/api\/v1\/accounts\?/);
  } finally { globalThis.fetch = realFetch; }
});

// P2: Google reviews on v2.
const reviewEnv = { ZERNIO_API_KEY: KEY, HON_ZERNIO_CONNECT_APPROVED: 'true' };
const replyEnv = { ZERNIO_API_KEY: KEY, HON_ZERNIO_REVIEW_REPLY_APPROVED: 'true' };
const v2Review = (n, patch = {}) => ({ id: `gbp_1:r${n}`, name: `accounts/9/locations/8/reviews/r${n}`, accountId: 'gbp_1', platform: 'googlebusiness', locationId: 'locations/8',
  rating: 5, recommendation: null, text: `Great class ${n}`, createdAt: '2026-12-01T10:00:00.000Z', updatedAt: null,
  reviewer: { name: 'Pat', profileImage: null, isAnonymous: false }, hasReply: false, reply: null, replies: [], photos: [], syncedAt: null, ...patch });

test('v2 reviews: GET /v2/reviews for one Google account by cursor, at most 4 pages; HON keeps the v1 id (v2 name)', async () => {
  const { calls, routes, adapter } = harness(reviewEnv);
  routes.push(reply(200, page([v2Review(1, { reply: { text: 'Thanks!', updatedAt: '2026-12-02T10:00:00.000Z' }, hasReply: true }),
    v2Review(2, { rating: null }), v2Review(3, { accountId: 'gbp_OTHER' }), v2Review(4, { platform: 'facebook' }), v2Review(5, { reviewer: { name: null } })], 'c2')),
    reply(200, page([v2Review(1), v2Review(6, { text: null })])));
  assert.deepEqual(await adapter.listReviews('gbp_1'), [
    { providerReviewId: 'accounts/9/locations/8/reviews/r1', rating: 5, reviewerName: 'Pat', body: 'Great class 1', reviewedAt: '2026-12-01T10:00:00.000Z', replyText: 'Thanks!', replyAt: '2026-12-02T10:00:00.000Z' },
    { providerReviewId: 'accounts/9/locations/8/reviews/r5', rating: 5, reviewerName: 'Google user', body: 'Great class 5', reviewedAt: '2026-12-01T10:00:00.000Z', replyText: null, replyAt: null },
    { providerReviewId: 'accounts/9/locations/8/reviews/r6', rating: 5, reviewerName: 'Pat', body: null, reviewedAt: '2026-12-01T10:00:00.000Z', replyText: null, replyAt: null }]);
  assert.equal(calls[0].url, V2 + '/reviews?accountId=gbp_1&platform=googlebusiness&limit=50');
  assert.equal(calls[1].url, V2 + '/reviews?accountId=gbp_1&platform=googlebusiness&limit=50&cursor=c2');
  let pages = 0;
  const endless = new ZernioV2HttpSocialAdapter(() => reviewEnv, async () => { pages += 1; return reply(200, page(Array.from({ length: 50 }, (_, i) => v2Review(pages * 100 + i)), 'c' + pages)); });
  assert.equal((await endless.listReviews('gbp_1')).length, 200); assert.equal(pages, 4);
  routes.push(reply(200, { reviews: [] }));
  await assert.rejects(adapter.listReviews('gbp_1'), failure('UNKNOWN'));
  routes.push(reply(503, {}));
  await assert.rejects(adapter.listReviews('gbp_1'), failure('UNAVAILABLE'));
  await assert.rejects(adapter.listReviews('bad id'), failure('REJECTED'));
  await assert.rejects(harness(replyEnv).adapter.listReviews('gbp_1'), failure('NOT_ENABLED'));
});

test('v2 review reply: finds the v2 id by the stored v1 id, then one POST /v2/reviews/{id}/replies; a missed lookup sends nothing', async () => {
  const { calls, routes, adapter } = harness(replyEnv);
  const input = { providerAccountId: 'gbp_1', providerReviewId: 'accounts/9/locations/8/reviews/r2', text: 'Thank you!', idempotencyKey: 'reply-1' };
  routes.push(reply(200, page([v2Review(1)], 'c2')), reply(200, page([v2Review(2)])), reply(200, v2Review(2, { hasReply: true })));
  await adapter.replyToReview(input);
  assert.equal(calls.length, 3);
  assert.equal(calls[2].url, V2 + '/reviews/' + encodeURIComponent('gbp_1:r2') + '/replies'); assert.equal(calls[2].init.method, 'POST');
  assert.deepEqual(JSON.parse(calls[2].init.body), { text: 'Thank you!' }); assert.equal(calls[2].init.headers['Idempotency-Key'], 'reply-1');
  // Only the reply switch is needed: the lookup does not ride on the connect switch.
  assert.equal(new URL(calls[0].url).searchParams.get('accountId'), 'gbp_1');
  // Not among the newest 200, another account's review with the same name, or a bad v2 id: REJECTED, no POST.
  routes.push(reply(200, page([v2Review(9), v2Review(2, { accountId: 'gbp_OTHER' }), v2Review(2, { id: '..' })])));
  const before = calls.length;
  await assert.rejects(adapter.replyToReview(input), failure('REJECTED'));
  assert.equal(calls.length, before + 1);
  // A lookup that fails sends nothing: REJECTED (FAILED in HON, can try again); a rate limit stays a rate limit.
  routes.push(reply(503, {}));
  await assert.rejects(adapter.replyToReview(input), failure('REJECTED'));
  routes.push(reply(429, {}));
  await assert.rejects(adapter.replyToReview(input), failure('RATE_LIMITED'));
  // Once the POST is made, an unclear answer is UNKNOWN (never resent).
  routes.push(reply(200, page([v2Review(2)])), reply(500, {}));
  await assert.rejects(adapter.replyToReview(input), failure('UNKNOWN'));
  routes.push(reply(200, page([v2Review(2)])), reply(400, { error: { code: 'invalid_field_value' } }));
  await assert.rejects(adapter.replyToReview(input), failure('REJECTED'));
  const n = calls.length;
  await assert.rejects(adapter.replyToReview({ ...input, text: 'x'.repeat(4001) }), failure('REJECTED'));
  await assert.rejects(harness(reviewEnv).adapter.replyToReview(input), failure('NOT_ENABLED'));
  assert.equal(calls.length, n);
});

// P3: inbox replies and comment hiding.
const inboxEnv = { ZERNIO_API_KEY: KEY, HON_ZERNIO_INBOX_APPROVED: 'true' };
const dm = { providerAccountId: 'acc_1', platform: 'FACEBOOK', kind: 'DM', providerConversationId: 'conv_1', text: 'Yes, Saturdays at 10.', idempotencyKey: 'msg-uuid-1' };

test('v2 DM reply: POST /v2/messages on the stored conversation with the HON message id as key; the platform message id comes back', async () => {
  const { calls, routes, adapter } = harness(inboxEnv);
  routes.push(reply(200, { conversationId: 'conv_1', messageId: 'm_abc-123' }));
  assert.deepEqual(await adapter.sendReply({ ...dm, providerPostId: null }), { providerMessageId: 'm_abc-123' });
  assert.equal(calls[0].url, V2 + '/messages'); assert.equal(calls[0].init.method, 'POST');
  assert.deepEqual(JSON.parse(calls[0].init.body), { conversationId: 'conv_1', message: 'Yes, Saturdays at 10.' });
  assert.equal(calls[0].init.headers['Idempotency-Key'], 'msg-uuid-1');
  routes.push(reply(200, { conversationId: 'conv_1', messageIds: ['m_first', 'm_second'] }));
  assert.deepEqual(await adapter.sendReply(dm), { providerMessageId: 'm_first' });
  routes.push(reply(200, { conversationId: 'conv_1' }));
  await assert.rejects(adapter.sendReply(dm), failure('UNKNOWN'), 'sent with no id is unknown, never failed');
  routes.push(reply(400, { error: { code: 'outside_window' } }));
  await assert.rejects(adapter.sendReply(dm), failure('REJECTED'));
  routes.push(reply(503, {}));
  await assert.rejects(adapter.sendReply(dm), failure('UNKNOWN'));
  await assert.rejects(adapter.sendReply({ ...dm, providerConversationId: '../accounts' }), failure('REJECTED'));
  assert.equal(calls.length, 5);
  const off = harness({ ZERNIO_API_KEY: KEY });
  await assert.rejects(off.adapter.sendReply(dm), failure('NOT_ENABLED')); assert.equal(off.calls.length, 0);
});

test('v2 comment reply: the platform post id is read once, then POST /v2/comments/{account:post:comment}/replies', async () => {
  const { calls, routes, adapter } = harness(inboxEnv);
  const comment = { ...dm, kind: 'COMMENT', providerConversationId: '111_222', providerPostId: '65f0c0ffee0000000000abcd' };
  routes.push(reply(200, { data: [], pagination: { nextCursor: null, hasMore: false }, meta: { platform: 'facebook', postId: '999_111' } }),
    reply(201, { id: 'acc_1:999_111:333', platformCommentId: '333', platform: 'facebook', isReply: true }));
  assert.deepEqual(await adapter.sendReply(comment), { providerMessageId: '333' });
  const u = new URL(calls[0].url);
  assert.equal(u.origin + u.pathname, V2 + '/comments'); assert.equal(calls[0].init.method, 'GET');
  assert.deepEqual(Object.fromEntries(u.searchParams), { accountId: 'acc_1', postId: '65f0c0ffee0000000000abcd', limit: '1' });
  assert.equal(calls[1].url, V2 + '/comments/' + encodeURIComponent('acc_1:999_111:111_222') + '/replies');
  assert.deepEqual(JSON.parse(calls[1].init.body), { text: 'Yes, Saturdays at 10.' });
  assert.equal(calls[1].init.headers['Idempotency-Key'], 'msg-uuid-1');
  // A lookup that fails sends nothing and is a definite refusal, except a rate limit.
  for (const [answer, kind] of [[reply(404, {}), 'REJECTED'], [reply(503, {}), 'REJECTED'], [reply(200, { data: [], meta: {} }), 'REJECTED'],
    [reply(200, { data: [], meta: { postId: 'bad id!' } }), 'REJECTED'], [reply(429, {}), 'RATE_LIMITED']]) {
    const h = harness(inboxEnv); h.routes.push(answer);
    await assert.rejects(h.adapter.sendReply(comment), failure(kind)); assert.equal(h.calls.length, 1);
  }
});

test('v2 comment hide: PATCH /v2/comments/{id} {hidden}; a comment with no stored post id stays on v1', async () => {
  const { calls, routes, adapter } = harness(inboxEnv);
  routes.push(reply(200, { data: [], meta: { postId: '17890' } }), reply(200, { id: 'acc_1:17890:555', isHidden: true }));
  await adapter.setCommentHidden({ providerAccountId: 'acc_1', providerCommentId: '555', hidden: true, idempotencyKey: 'act-1', providerPostId: '17890' });
  assert.equal(calls[1].url, V2 + '/comments/' + encodeURIComponent('acc_1:17890:555')); assert.equal(calls[1].init.method, 'PATCH');
  assert.deepEqual(JSON.parse(calls[1].init.body), { hidden: true });
  routes.push(reply(200, {}));
  await adapter.setCommentHidden({ providerAccountId: 'acc_1', providerCommentId: '555', hidden: false, idempotencyKey: 'act-2' });
  assert.equal(calls[2].url, 'https://zernio.com/api/v1/inbox/comments/555/unhide');
  routes.push(reply(200, { message: { id: 'c_v1' } }));
  assert.deepEqual(await adapter.sendReply({ ...dm, kind: 'COMMENT', providerConversationId: '555', providerPostId: null }), { providerMessageId: 'c_v1' });
  assert.equal(calls[3].url, 'https://zernio.com/api/v1/inbox/comments/555/reply');
});
