const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { request: httpRequest } = require('node:http');
require('reflect-metadata');
const { Test } = require('@nestjs/testing');
const { json } = require('express');
const { HqCreativeController } = require('../dist/hq-creative/hq-creative.controller.js');
const { HqCreativeService } = require('../dist/hq-creative/hq-creative.service.js');
const { HqCreativeMediaService } = require('../dist/hq-creative/hq-creative-media.service.js');
const { CREATIVE_MEDIA_STORE } = require('../dist/creative-studio/media/creative-media-store.js');
const { SaasBillingService } = require('../dist/saas-billing/saas-billing.service.js');
const { SaasCommandGuard, SaasReadGuard } = require('../dist/saas-billing/saas-billing.guards.js');
const { HonIdentityGuard } = require('../dist/foundation/hon-identity.guard.js');
const { RuntimeDatabaseService } = require('../dist/foundation/runtime-database.service.js');
const { CREATIVE_PROVIDER_RUNTIME, SyntheticAsyncCreativeProviderRuntime, UnconfiguredCreativeProviderRuntime } = require('../dist/creative-studio/creative-provider-runtime.js');
const contracts = require('@hon/contracts');

// 0723 HQ avatars: closed inputs and views; routes forward only the verified subject and the validated body; no provider =
// 503 before the database is asked; one reservation then one provider submit carrying the avatar's look (and its approved
// stored picture for a talking video); a replay never submits again.
// Fresh timestamps: a replay of a request open for more than 120 seconds is held as interrupted (0253), so 'now' keeps it in flight.
const U = () => randomUUID(), T = new Date().toISOString(), T2 = new Date(Date.now() + 60_000).toISOString(), MONTH = `${T.slice(0, 7)}-01`;
const me = { principalId: U(), displayName: 'HQ Marketer' };
const gen = (patch = {}) => ({ generationId: U(), periodStart: MONTH, campaign: null, operationCode: 'avatar.create', mediaKind: 'IMAGE', units: 1,
  format: 'PORTRAIT', prompt: 'Friendly coach in a navy polo.', status: 'GENERATING', failureReason: null, reservedCredits: 10, chargedCredits: null, requestedBy: me,
  version: 1, createdAt: T, completedAt: null, assets: [], ...patch });
const picture = (patch = {}) => ({ assetId: U(), ordinal: 1, mediaType: 'image/png', width: 768, height: 1024, durationSeconds: null, origin: 'PROVIDER', stored: true, review: 'APPROVED', ...patch });
const avatar = (patch = {}, g = {}) => ({ avatarId: U(), name: 'Coach Kai', style: 'REALISTIC', description: 'Friendly coach in a navy polo.', status: 'CREATING',
  createdBy: me, createdAt: T, generation: gen(g), ...patch });
const ready = (pic = picture()) => avatar({ status: 'READY' }, { status: 'SUCCEEDED', chargedCredits: 10, completedAt: T2, assets: [pic] });
const video = (avatarId, patch = {}, g = {}) => ({ videoId: U(), avatarId, script: 'Welcome to HON OS.', seconds: 10, format: 'PORTRAIT', status: 'CREATING', createdBy: me,
  createdAt: T, generation: gen({ operationCode: 'avatar.video', mediaKind: 'VIDEO', units: 10, reservedCredits: 150, prompt: 'Welcome to HON OS.', ...g }), ...patch });
const look = (patch = {}) => ({ name: 'Coach Kai', style: 'REALISTIC', description: 'Friendly coach in a navy polo.', ...patch });
const clip = (avatarId, patch = {}) => ({ avatarId, script: 'Welcome to HON OS.', seconds: 10, format: 'PORTRAIT', ...patch });

test('contracts: HQ avatar commands, closed inputs and consistent views', () => {
  assert.equal(contracts.SAAS_COMMANDS.createHqCreativeAvatar, 'hq-creative-avatar-create');
  assert.equal(contracts.SAAS_COMMANDS.createHqCreativeAvatarVideo, 'hq-creative-avatar-video-create');
  assert.deepEqual(contracts.validateHqCreativeAvatarInput(look()), look());
  for (const bad of [look({ style: 'ANIME' }), look({ name: '' }), { ...look(), providerId: 'X' }, look({ description: ' padded' })])
    assert.throws(() => contracts.validateHqCreativeAvatarInput(bad), JSON.stringify(bad));
  const id = U();
  assert.deepEqual(contracts.validateHqCreativeAvatarVideoInput(clip(id)), clip(id));
  for (const bad of [clip(id, { seconds: 4 }), clip(id, { seconds: 61 }), clip(id, { format: 'WIDE' }), clip('x'), { ...clip(id), units: 10 }])
    assert.throws(() => contracts.validateHqCreativeAvatarVideoInput(bad), JSON.stringify(bad));
  const a = ready();
  assert.equal(contracts.validateHqCreativeAvatar(a).status, 'READY');
  assert.equal(contracts.validateHqCreativeAvatar(avatar({ status: 'READY' }, { status: 'RESOLVED_CHARGED', chargedCredits: 10, completedAt: T2 })).status, 'READY');
  for (const bad of [avatar({ status: 'READY' }), avatar({}, { operationCode: 'image.generate' }), avatar({}, { units: 2, reservedCredits: 20 }),
    avatar({ description: 'Other' }), avatar({ createdBy: { principalId: U(), displayName: 'Someone else' } }), { ...avatar(), schoolId: U() }])
    assert.throws(() => contracts.validateHqCreativeAvatar(bad), JSON.stringify(bad));
  const v = video(a.avatarId);
  assert.equal(contracts.validateHqCreativeAvatarVideo(v).seconds, 10);
  for (const bad of [video(a.avatarId, { seconds: 12 }), video(a.avatarId, {}, { operationCode: 'video.generate' }), video(a.avatarId, { script: 'Other' })])
    assert.throws(() => contracts.validateHqCreativeAvatarVideo(bad));
  assert.equal(contracts.validateHqCreativeAvatarRecords({ avatars: [a], videos: [v], limit: 50 }).avatars.length, 1);
  assert.throws(() => contracts.validateHqCreativeAvatarRecords({ avatars: [a, a], videos: [], limit: 50 }));
  assert.throws(() => contracts.validateHqCreativeAvatarRecords({ avatars: [], videos: [], limit: 10 }));
});

const send = (url, { method = 'GET', headers = {}, body } = {}) => new Promise((resolve, reject) => {
  const req = httpRequest(url, { method, headers }, res => { const chunks = []; res.on('data', c => chunks.push(c)); res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString() })); });
  req.on('error', reject); req.end(body);
});
async function appWith(callSaasBilling, runtime, store = { readiness: () => 'CONFIGURATION_REQUIRED' }) {
  const module = await Test.createTestingModule({ controllers: [HqCreativeController],
    providers: [HqCreativeService, HqCreativeMediaService, SaasBillingService, SaasReadGuard, SaasCommandGuard, { provide: RuntimeDatabaseService, useValue: { callSaasBilling } },
      { provide: CREATIVE_PROVIDER_RUNTIME, useValue: runtime }, { provide: CREATIVE_MEDIA_STORE, useValue: store }] })
    .overrideGuard(HonIdentityGuard).useValue({ canActivate(context) { context.switchToHttp().getRequest().honIdentity = { externalSubject: 'verified-human' }; return true; } }).compile();
  const app = module.createNestApplication({ bodyParser: false });
  app.use(json({ strict: true })); app.setGlobalPrefix('v1'); await app.listen(0, '127.0.0.1');
  return { app, base: `http://127.0.0.1:${app.getHttpServer().address().port}/v1` };
}
const command = (marker, key = U()) => ({ origin: 'https://hon.example', 'x-hon-human-command': marker, 'sec-fetch-site': 'same-origin', 'sec-fetch-mode': 'same-origin',
  'sec-fetch-dest': 'empty', 'content-type': 'application/json', 'idempotency-key': key });
async function withOrigin(work) {
  const prior = process.env.HON_PUBLIC_ORIGIN; process.env.HON_PUBLIC_ORIGIN = 'https://hon.example';
  try { await work(); } finally { if (prior === undefined) delete process.env.HON_PUBLIC_ORIGIN; else process.env.HON_PUBLIC_ORIGIN = prior; }
}

test('HTTP: no provider: the list says NOT_CONNECTED and a create never reaches the database', () => withOrigin(async () => {
  const calls = [];
  const { app, base } = await appWith(async (op, params) => { calls.push([op, params]); return { avatars: [], videos: [], limit: 50 }; }, new UnconfiguredCreativeProviderRuntime());
  try {
    const list = await send(`${base}/hq/marketing/creative/avatars`);
    assert.equal(list.status, 200, list.body); assert.equal(JSON.parse(list.body).data.provider, 'NOT_CONNECTED');
    assert.deepEqual(calls, [['readHqCreativeAvatars', ['verified-human']]]);
    for (const [path, marker, body] of [['avatars', 'hq-creative-avatar-create', look()], ['avatar-videos', 'hq-creative-avatar-video-create', clip(U())]]) {
      const r = await send(`${base}/hq/marketing/creative/${path}`, { method: 'POST', headers: command(marker), body: JSON.stringify(body) });
      assert.deepEqual([r.status, JSON.parse(r.body).code], [503, 'CREATIVE_PROVIDER_NOT_CONNECTED']);
    }
    assert.equal(calls.length, 1, 'nothing reserved');
    const wrong = await send(`${base}/hq/marketing/creative/avatars`, { method: 'POST', headers: command('hq-creative-generation-create'), body: JSON.stringify(look()) });
    assert.equal(wrong.status, 403, 'the command marker must name this command');
  } finally { await app.close(); }
}));

test('HTTP: create avatar with an async provider: one reservation, one submit with the look; a replay never submits again', () => withOrigin(async () => {
  const runtime = new SyntheticAsyncCreativeProviderRuntime();
  const made = avatar(); const g = made.generation;
  const job = (status) => ({ jobId: U(), generationId: g.generationId, status, submitted: status === 'SUBMITTED', deadlineAt: T2, replayed: false });
  let replayed = false; const calls = [];
  const { app, base } = await appWith(async (op, params) => {
    calls.push([op, params]);
    if (op === 'createHqCreativeAvatar') return { avatar: made, replayed };
    if (op === 'beginHqCreativeProviderSubmission') return job('PERMITTED');
    if (op === 'recordHqCreativeProviderSubmission') return job('SUBMITTED');
    throw new Error(op);
  }, runtime);
  try {
    const key = U();
    const r = await send(`${base}/hq/marketing/creative/avatars`, { method: 'POST', headers: command('hq-creative-avatar-create', key), body: JSON.stringify(look()) });
    assert.equal(r.status, 200, r.body);
    assert.equal(JSON.parse(r.body).data.avatar.avatarId, made.avatarId);
    assert.deepEqual(calls.map(c => c[0]), ['createHqCreativeAvatar', 'beginHqCreativeProviderSubmission', 'recordHqCreativeProviderSubmission']);
    assert.deepEqual(JSON.parse(calls[0][1][1]), look());
    assert.equal(Object.keys(JSON.parse(calls[0][1][2])).sort().join(), 'modelCode,providerId', 'the server chose the route');
    assert.equal(runtime.submits.length, 1);
    assert.deepEqual(runtime.submits[0].avatar, { name: 'Coach Kai', style: 'REALISTIC' });
    replayed = true; calls.length = 0;
    const again = await send(`${base}/hq/marketing/creative/avatars`, { method: 'POST', headers: command('hq-creative-avatar-create', key), body: JSON.stringify(look()) });
    assert.equal(again.status, 200, again.body); assert.equal(JSON.parse(again.body).data.replayed, true);
    assert.deepEqual(calls.map(c => c[0]), ['createHqCreativeAvatar']); assert.equal(runtime.submits.length, 1);
    const blocked = await send(`${base}/hq/marketing/creative/avatars`, { method: 'POST', headers: command('hq-creative-avatar-create'), body: JSON.stringify(look({ style: 'ANIME' })) });
    assert.equal(blocked.status, 400);
  } finally { await app.close(); }
}));

test('HTTP: talking video sends the approved stored picture as a short signed link; an unapproved or synthetic picture is never sent', () => withOrigin(async () => {
  for (const [pic, expectUrl] of [[picture(), true], [picture({ review: 'PENDING' }), false], [picture({ review: 'NOT_REQUIRED', origin: 'SYNTHETIC', stored: false }), false]]) {
    const runtime = new SyntheticAsyncCreativeProviderRuntime();
    const a = ready(pic); const v = video(a.avatarId); const g = v.generation; const jobId = U();
    const job = (status) => ({ jobId: U(), generationId: g.generationId, status, submitted: status === 'SUBMITTED', deadlineAt: T2, replayed: false });
    const signed = [];
    const store = { readiness: () => 'READY', async signedReadUrl(key, seconds) { signed.push([key, seconds]); return `https://storage.example/${key}?sig=1`; } };
    const calls = [];
    const { app, base } = await appWith(async (op, params) => {
      calls.push([op, params]);
      if (op === 'readHqCreativeAvatar') return a;
      if (op === 'createHqCreativeAvatarVideo') return { video: v, replayed: false };
      if (op === 'authorizeHqCreativeAssetRead') return { assetId: pic.assetId, storageKey: `hq-creative/${jobId}/1`, mediaType: 'image/png', byteSize: 2048 };
      if (op === 'beginHqCreativeProviderSubmission') return job('PERMITTED');
      if (op === 'recordHqCreativeProviderSubmission') return job('SUBMITTED');
      throw new Error(op);
    }, runtime, store);
    try {
      const r = await send(`${base}/hq/marketing/creative/avatar-videos`, { method: 'POST', headers: command('hq-creative-avatar-video-create'), body: JSON.stringify(clip(a.avatarId)) });
      assert.equal(r.status, 200, r.body);
      assert.equal(calls[0][0], 'readHqCreativeAvatar', 'the look is read before anything is reserved');
      assert.equal(runtime.submits.length, 1);
      const sent = runtime.submits[0].avatar;
      assert.deepEqual([sent.name, sent.style, sent.description], [a.name, a.style, a.description]);
      if (expectUrl) { assert.equal(sent.imageUrl, `https://storage.example/hq-creative/${jobId}/1?sig=1`); assert.equal(signed[0][1], 300); }
      else { assert.equal(sent.imageUrl, undefined); assert.equal(calls.some(c => c[0] === 'authorizeHqCreativeAssetRead'), false); }
    } finally { await app.close(); }
  }
}));
