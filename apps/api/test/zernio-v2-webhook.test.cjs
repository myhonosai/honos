const test = require('node:test');
const assert = require('node:assert/strict');
const { createHmac, randomBytes } = require('node:crypto');
const { ZernioLeadWebhookVerifier, ZernioWebhookError, zernioV2WebhookKey, zernioStoredId, zernioLeadIntakeReady, zernioInboxEventsReady, zernioSocialEventsReady } =
  require('../dist/communication/delivery/zernio-lead-webhook.js');

// ZERNIO_API_V2.md P4: v2 webhooks (Standard Webhooks signature, apiVersion 2 payloads) on the same endpoint, mapped to
// the same HON events as v1. Synthetic payloads only.
const KEY = randomBytes(32);
const V2_SECRET = 'whsec_' + KEY.toString('base64');
const V1_SECRET = 'v'.repeat(40);
const API = 'sk_' + 'c'.repeat(64);
const NOW = 1_765_000_000_000;
const all = { ZERNIO_WEBHOOK_V2_SECRET: V2_SECRET, ZERNIO_API_KEY: API, HON_ZERNIO_LEAD_INTAKE_APPROVED: 'true', HON_ZERNIO_PUBLISH_APPROVED: 'true', HON_ZERNIO_INBOX_APPROVED: 'true' };
const verifier = (env = all, now = NOW) => new ZernioLeadWebhookVerifier(() => env, () => now);
const raw = (o) => Buffer.from(JSON.stringify(o));
function headers(body, { id, timestamp = String(Math.floor(NOW / 1000)), key = KEY } = {}) {
  const eventId = id ?? JSON.parse(body.toString()).id;
  const sig = createHmac('sha256', key).update(`${eventId}.${timestamp}.`).update(body).digest('base64');
  return { id: eventId, timestamp, signature: `v1,${sig}` };
}
const deliver = (payload, env, h) => { const b = raw(payload); return verifier(env).receive(b, undefined, h ?? headers(b)); };
const reason = (fn) => { try { fn(); return 'none'; } catch (e) { return e instanceof ZernioWebhookError ? e.reason : String(e); } };
const envelope = (type, data, extra = {}) => ({ id: 'evt_' + type.replace('.', '_'), type, apiVersion: 2, createdAt: '2026-12-15T07:00:00Z', data, ...extra });

const message = (patch = {}) => envelope('message.received', { object: { id: 'm_abc', conversationId: '65f0aaaaaaaaaaaaaaaaaaaa', accountId: 'acc_fb1', platform: 'facebook',
  direction: 'incoming', message: 'Do you have kids classes?', senderName: 'Pat Parent', createdAt: '2026-12-15T06:59:00Z', sentVia: null, ...patch } });
const comment = (patch = {}, post = {}) => envelope('comment.received', { post: { id: null, platformPostId: '1789_2', content: null, imageUrl: null, permalink: null, ...post },
  object: { id: 'acc_ig9:1789_2:555', platformCommentId: '555', message: 'How much?', createdTime: '2026-12-15T06:58:00Z', from: { name: 'Sam', isOwner: false },
    platform: 'instagram', parentId: null, replies: [], ...patch } });
const lead = (patch = {}) => envelope('lead.received', { object: { id: 'zl_1', platform: 'meta', publisherPlatform: 'instagram', leadgenId: '900123', formId: '4455',
  accountId: 'acc_fb1', adId: 'ad_7', adsetId: null, campaignId: 'c_9', isOrganic: false, fields: { full_name: 'Pat Parent', email: 'pat@example.invalid', interests: ['Kids', 'Adults'] }, ...patch } });
const post = (type, legs, data = {}) => envelope(type, { object: { id: 'zpost_1', status: 'published', platforms: legs }, ...data });

test('v2 secret: whsec_ with 24 to 64 base64 bytes; either secret makes the endpoint ready; the v1 secret alone still works', () => {
  assert.equal(zernioV2WebhookKey({ ZERNIO_WEBHOOK_V2_SECRET: V2_SECRET }).equals(KEY), true);
  for (const bad of [undefined, '', KEY.toString('base64'), 'whsec_' + randomBytes(16).toString('base64'), 'whsec_' + randomBytes(80).toString('base64'), 'whsec_not base64!']) {
    assert.equal(zernioV2WebhookKey({ ZERNIO_WEBHOOK_V2_SECRET: bad }), null, String(bad));
  }
  const flags = { ZERNIO_API_KEY: API, HON_ZERNIO_LEAD_INTAKE_APPROVED: 'true', HON_ZERNIO_PUBLISH_APPROVED: 'true', HON_ZERNIO_INBOX_APPROVED: 'true' };
  for (const secrets of [{ ZERNIO_WEBHOOK_SECRET: V1_SECRET }, { ZERNIO_WEBHOOK_V2_SECRET: V2_SECRET }]) {
    const env = { ...flags, ...secrets };
    assert.deepEqual([zernioLeadIntakeReady(env), zernioSocialEventsReady(env), zernioInboxEventsReady(env)], [true, true, true]);
  }
  assert.deepEqual([zernioLeadIntakeReady(flags), zernioSocialEventsReady(flags), zernioInboxEventsReady(flags)], [false, false, false]);
});

test('v2 signature: Standard Webhooks HMAC of id.timestamp.body; wrong key, body, id, stale time or v1-only secret are refused', () => {
  const b = raw(message());
  assert.equal(verifier().receive(b, undefined, headers(b)).kind, 'INBOX');
  const h = headers(b);
  assert.equal(verifier().receive(b, undefined, { ...h, signature: 'v1,' + 'A'.repeat(43) + '= ' + h.signature }).kind, 'INBOX', 'any listed signature may match');
  assert.equal(reason(() => verifier().receive(b, undefined, headers(b, { key: randomBytes(32) }))), 'SIGNATURE_INVALID');
  assert.equal(reason(() => verifier().receive(raw({ ...message(), extra: 1 }), undefined, h)), 'SIGNATURE_INVALID');
  assert.equal(reason(() => verifier().receive(b, undefined, { ...h, signature: h.signature.replace('v1,', 'v2,') })), 'SIGNATURE_INVALID');
  assert.equal(reason(() => verifier().receive(b, undefined, headers(b, { timestamp: String(Math.floor(NOW / 1000) - 301) }))), 'SIGNATURE_INVALID');
  assert.equal(reason(() => verifier().receive(b, undefined, headers(b, { timestamp: String(Math.floor(NOW / 1000) + 301) }))), 'SIGNATURE_INVALID');
  assert.equal(reason(() => verifier().receive(b, undefined, { ...h, timestamp: undefined })), 'SIGNATURE_INVALID');
  assert.equal(reason(() => verifier().receive(b, undefined, headers(b, { id: 'evt_other' }))), 'MALFORMED', 'the body id must be the signed id');
  const v1Body = raw({ ...message(), apiVersion: 1 });
  assert.equal(reason(() => verifier().receive(v1Body, undefined, headers(v1Body))), 'MALFORMED');
  // A v2 delivery needs the v2 secret; a v1 delivery (X-Zernio-Signature, no webhook-* headers) needs the v1 secret.
  const v1Only = { ...all, ZERNIO_WEBHOOK_V2_SECRET: undefined, ZERNIO_WEBHOOK_SECRET: V1_SECRET };
  assert.equal(reason(() => verifier(v1Only).receive(b, undefined, headers(b))), 'NOT_CONFIGURED');
  assert.equal(reason(() => verifier().receive(b, createHmac('sha256', V1_SECRET).update(b).digest('hex'), {})), 'NOT_CONFIGURED');
  assert.equal(reason(() => verifier().receive(b, undefined, undefined)), 'NOT_CONFIGURED');
});

test('v2 message.received maps to the v1 inbox event; echoes, empty text, other platforms and truncated payloads are skipped', () => {
  assert.deepEqual(deliver(message()), { kind: 'INBOX', event: { eventId: 'evt_message_received', eventType: 'message.received', platform: 'FACEBOOK',
    providerAccountId: 'acc_fb1', providerConversationId: '65f0aaaaaaaaaaaaaaaaaaaa', providerMessageId: 'm_abc', providerPostId: null,
    participantName: 'Pat Parent', text: 'Do you have kids classes?', occurredAt: '2026-12-15T06:59:00.000Z' } });
  const longId = 'aWdfZAG1faXRlbToxOklHTWVzc2FnZAUlEOjE3ODQxNDAxOTY0NjE0MjAzOjM0MDI4MjM2Njg0MTcxMDMwMTI0NDI1OTk0NTQwNjkxNjY1NDQ4MzozMTYyNjM5NjI5NDY1NTkwNDYyMzQyMjk2NTk4NTIzOTQ4OAZDZD';
  const ig = deliver(message({ id: longId, platform: 'instagram', senderName: null })).event;
  assert.equal(ig.providerMessageId, zernioStoredId(longId)); assert.match(ig.providerMessageId, /^h_[0-9a-f]{64}$/); assert.equal(ig.participantName, 'Instagram user');
  for (const patch of [{ direction: 'outgoing' }, { message: null }, { message: '   ' }, { platform: 'whatsapp' }]) assert.equal(deliver(message(patch)), null, JSON.stringify(patch));
  assert.equal(deliver({ ...message(), dataTruncated: true }), null);
  for (const patch of [{ accountId: 'bad id!' }, { conversationId: 'x'.repeat(129) }, { id: '' }]) assert.equal(reason(() => deliver(message(patch))), 'MALFORMED', JSON.stringify(patch));
  assert.equal(deliver(message(), { ...all, HON_ZERNIO_INBOX_APPROVED: 'false' }), null, 'inbox off: acknowledged, not stored');
});

test('v2 comment.received: conversation = top-level platform comment id, post = platform post id; the school\'s own comments are skipped', () => {
  assert.deepEqual(deliver(comment()).event, { eventId: 'evt_comment_received', eventType: 'comment.received', platform: 'INSTAGRAM', providerAccountId: 'acc_ig9',
    providerConversationId: '555', providerMessageId: '555', providerPostId: '1789_2', participantName: 'Sam', text: 'How much?', occurredAt: '2026-12-15T06:58:00.000Z' });
  const replyEvent = deliver(comment({ id: 'acc_ig9:1789_2:777', platformCommentId: '777', parentId: 'acc_ig9:1789_2:555' })).event;
  assert.deepEqual([replyEvent.providerConversationId, replyEvent.providerMessageId], ['555', '777']);
  const encoded = deliver(comment({ id: 'acc_fb1:' + encodeURIComponent('12_34') + ':' + encodeURIComponent('34_56'), platformCommentId: undefined, platform: 'facebook' }, { platformPostId: '12_34' })).event;
  assert.deepEqual([encoded.providerAccountId, encoded.providerConversationId, encoded.platform], ['acc_fb1', '34_56', 'FACEBOOK']);
  assert.equal(deliver(comment({}, { id: 'zpost_9' })).event.providerPostId, '1789_2', 'a post published through Zernio still stores the platform post id');
  for (const patch of [{ from: { name: 'School', isOwner: true } }, { message: '' }, { platform: 'tiktok' }]) assert.equal(deliver(comment(patch)), null, JSON.stringify(patch));
  assert.equal(deliver(comment({ id: '120_330' })), null, 'an ad comment with no account to act as is acknowledged and skipped');
  for (const [patch, postPatch] of [[{ parentId: 'bad' }, {}], [{}, { platformPostId: null }], [{ id: 'bad id!:1:2' }, {}]]) {
    assert.equal(reason(() => deliver(comment(patch, postPatch))), 'MALFORMED', JSON.stringify([patch, postPatch]));
  }
});

test('v2 lead.received: a Meta lead becomes the same lead event as v1; other platforms are acknowledged; lead intake off is NOT_CONFIGURED', () => {
  assert.deepEqual(deliver(lead()), { kind: 'LEAD', lead: { eventId: 'evt_lead_received', leadgenId: '900123', accountId: 'acc_fb1', formId: '4455',
    fields: { full_name: 'Pat Parent', email: 'pat@example.invalid', interests: 'Kids, Adults' }, ad: { adId: 'ad_7', campaignId: 'c_9', isOrganic: false } } });
  assert.equal(deliver(lead({ platform: 'google' })), null);
  for (const patch of [{ leadgenId: null }, { formId: null }, { fields: null }, { accountId: 'bad id!' }]) assert.equal(reason(() => deliver(lead(patch))), 'MALFORMED', JSON.stringify(patch));
  assert.equal(reason(() => deliver({ ...lead(), dataTruncated: true })), 'MALFORMED');
  assert.equal(reason(() => deliver(lead(), { ...all, HON_ZERNIO_LEAD_INTAKE_APPROVED: undefined })), 'NOT_CONFIGURED');
});

test('v2 post and account receipts: the leg names account and platform; unknown platforms and other events are acknowledged', () => {
  assert.deepEqual(deliver(post('post.published', [{ id: 'leg_1', platform: 'facebook', accountId: 'acc_fb1', status: 'published' }])),
    { kind: 'SOCIAL', event: { eventId: 'evt_post_published', eventType: 'post.published', platform: 'FACEBOOK', providerAccountId: 'acc_fb1', providerPostId: 'zpost_1' } });
  const two = [{ id: 'leg_1', platform: 'facebook', accountId: 'acc_fb1' }, { id: 'leg_2', platform: 'googlebusiness', accountId: 'acc_gb1' }];
  assert.deepEqual(deliver(post('post.failed', two, { legId: 'leg_2' })).event, { eventId: 'evt_post_failed', eventType: 'post.failed', platform: 'GOOGLE_BUSINESS', providerAccountId: 'acc_gb1', providerPostId: 'zpost_1' });
  assert.equal(reason(() => deliver(post('post.failed', two))), 'MALFORMED', 'two legs and no legId');
  assert.equal(deliver(post('post.published', [{ id: 'leg_1', platform: 'twitter', accountId: 'acc_x' }])), null);
  assert.deepEqual(deliver(envelope('account.disconnected', { reason: { type: 'unintentional', message: 'token' }, object: { id: 'acc_fb1', platform: 'facebook' } })).event,
    { eventId: 'evt_account_disconnected', eventType: 'account.disconnected', platform: 'FACEBOOK', providerAccountId: 'acc_fb1', providerPostId: null });
  assert.equal(deliver(envelope('account.connected', { object: { id: 'acc_fb1', platform: 'facebook' } })), null);
  assert.equal(deliver(envelope('webhook.test', {})), null);
  assert.equal(deliver(post('post.published', [{ id: 'leg_1', platform: 'facebook', accountId: 'acc_fb1' }]), { ...all, HON_ZERNIO_PUBLISH_APPROVED: 'false' }), null);
});
