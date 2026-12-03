const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { request: httpRequest } = require('node:http');
require('reflect-metadata');
const { Test } = require('@nestjs/testing');
const { HqCreativeController } = require('../dist/hq-creative/hq-creative.controller.js');
const { HqCreativeService } = require('../dist/hq-creative/hq-creative.service.js');
const { HqCreativeMediaService } = require('../dist/hq-creative/hq-creative-media.service.js');
const { CREATIVE_MEDIA_STORE } = require('../dist/creative-studio/media/creative-media-store.js');
const { SaasBillingService } = require('../dist/saas-billing/saas-billing.service.js');
const { SaasCommandGuard, SaasReadGuard } = require('../dist/saas-billing/saas-billing.guards.js');
const { HonIdentityGuard } = require('../dist/foundation/hon-identity.guard.js');
const { RuntimeDatabaseService } = require('../dist/foundation/runtime-database.service.js');
const { generalJsonTransport } = require('../dist/foundation/general-json-transport.js');
const { CREATIVE_PROVIDER_RUNTIME, UnconfiguredCreativeProviderRuntime } = require('../dist/creative-studio/creative-provider-runtime.js');
const contracts = require('@hon/contracts');

// 0724 HQ digital twins piece 1: the signed own-likeness + own-voice consent is closed; the photo's metadata is stripped and
// the voice must be WAV before the database is asked; routes forward only the verified subject; no provider is involved; a
// full-size save fits the API's general 2 MB JSON limit.
const U = () => randomUUID(), T = '2026-12-02T12:00:00.000Z';
const chunk = (type, data) => { const d = Buffer.from(data); const h = Buffer.alloc(8); h.writeUInt32BE(d.length, 0); h.write(type, 4, 'latin1'); return Buffer.concat([h, d, Buffer.alloc(4, 9)]); };
const png = (pad = 0) => Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', Buffer.alloc(13, 1)), chunk('tEXt', 'Comment\0GPS-SECRET'),
  chunk('IDAT', Buffer.alloc(64 + pad, 7)), chunk('IEND', '')]);
const wav = (n = 20000) => { const b = Buffer.alloc(n); b.write('RIFF', 0, 'latin1'); b.writeUInt32LE(n - 8, 4); b.write('WAVE', 8, 'latin1'); return b; };
const input = (patch = {}) => ({ consentVersion: 'HON-LIKENESS-VOICE-2026-12', ownLikeness: true, ownVoice: true, adult: true, marketingUse: true,
  signatureName: 'David Owner', name: 'David twin', photoContentType: 'image/png', voiceTranscript: 'Hi, I am David. Welcome to HON.',
  photo: png().toString('base64'), voice: wav().toString('base64'), ...patch });
const me = { principalId: U(), displayName: 'HQ Marketer' };
const view = (patch = {}) => ({ twinId: U(), name: 'David twin', mine: true, person: me, signatureName: 'David Owner', consentVersion: 'HON-LIKENESS-VOICE-2026-12',
  photoContentType: 'image/png', photoByteSize: 120, voiceByteSize: 20000, voiceTranscript: 'Hi, I am David. Welcome to HON.', status: 'ACTIVE',
  withdrawnReason: null, withdrawnAt: null, createdAt: T, ...patch });

test('contracts: twin commands, closed consent and consistent views', () => {
  assert.equal(contracts.SAAS_COMMANDS.saveHqCreativeTwin, 'hq-creative-twin-save');
  assert.equal(contracts.SAAS_COMMANDS.deleteHqCreativeTwin, 'hq-creative-twin-delete');
  assert.deepEqual(contracts.validateHqCreativeTwinInput(input()), input());
  for (const bad of [input({ ownVoice: false }), input({ ownLikeness: false }), input({ adult: false }), input({ marketingUse: false }),
    input({ consentVersion: 'HON-LIKENESS-2026-11-12' }), input({ signatureName: 'x' }), input({ name: '' }), input({ voiceTranscript: '' }),
    input({ photoContentType: 'image/gif' }), input({ voice: wav(1000).toString('base64') }), input({ voice: wav(921_604).toString('base64') }),
    input({ photo: Buffer.alloc(524_289).toString('base64') }), { ...input(), subjectPrincipalId: U() }])
    assert.throws(() => contracts.validateHqCreativeTwinInput(bad), JSON.stringify(Object.keys(bad)));
  assert.equal(contracts.isHqCreativeTwinWav(wav()), true);
  assert.equal(contracts.isHqCreativeTwinWav(Buffer.alloc(20000, 1)), false);
  assert.equal(contracts.validateHqCreativeTwin(view()).status, 'ACTIVE');
  assert.equal(contracts.validateHqCreativeTwin(view({ status: 'WITHDRAWN', withdrawnReason: 'DELETED_BY_HQ', withdrawnAt: T })).withdrawnReason, 'DELETED_BY_HQ');
  for (const bad of [view({ withdrawnReason: 'REPLACED', withdrawnAt: T }), view({ status: 'WITHDRAWN', withdrawnReason: 'DELETED_BY_OWNER', withdrawnAt: T }),
    view({ voiceByteSize: 3_000_000 }), { ...view(), photo: 'AAAA' }, view({ consentVersion: 'X' })])
    assert.throws(() => contracts.validateHqCreativeTwin(bad), JSON.stringify(bad));
  assert.throws(() => contracts.validateHqCreativeTwinReceipt({ twin: view({ mine: false }), replayed: false }), 'a save is always the signer\'s own');
  assert.throws(() => contracts.validateHqCreativeTwinDeleted({ twin: view() }), 'a delete answers WITHDRAWN');
  assert.throws(() => contracts.validateHqCreativeTwinMedia({ twinId: U(), kind: 'VOICE', contentType: 'audio/mpeg', data: wav().toString('base64') }));
});

const send = (url, { method = 'GET', headers = {}, body } = {}) => new Promise((resolve, reject) => {
  const req = httpRequest(url, { method, headers }, res => { const chunks = []; res.on('data', c => chunks.push(c)); res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString() })); });
  req.on('error', reject); req.end(body);
});
async function appWith(callSaasBilling) {
  const module = await Test.createTestingModule({ controllers: [HqCreativeController],
    providers: [HqCreativeService, HqCreativeMediaService, SaasBillingService, SaasReadGuard, SaasCommandGuard, { provide: RuntimeDatabaseService, useValue: { callSaasBilling } },
      { provide: CREATIVE_PROVIDER_RUNTIME, useValue: new UnconfiguredCreativeProviderRuntime() }, { provide: CREATIVE_MEDIA_STORE, useValue: { readiness: () => 'CONFIGURATION_REQUIRED' } }] })
    .overrideGuard(HonIdentityGuard).useValue({ canActivate(context) { context.switchToHttp().getRequest().honIdentity = { externalSubject: 'verified-human' }; return true; } }).compile();
  const app = module.createNestApplication({ bodyParser: false });
  app.use(generalJsonTransport()); app.setGlobalPrefix('v1'); await app.listen(0, '127.0.0.1');
  return { app, base: `http://127.0.0.1:${app.getHttpServer().address().port}/v1` };
}
const command = (marker, key = U()) => ({ origin: 'https://hon.example', 'x-hon-human-command': marker, 'sec-fetch-site': 'same-origin', 'sec-fetch-mode': 'same-origin',
  'sec-fetch-dest': 'empty', 'content-type': 'application/json', 'idempotency-key': key });
async function withOrigin(work) {
  const prior = process.env.HON_PUBLIC_ORIGIN; process.env.HON_PUBLIC_ORIGIN = 'https://hon.example';
  try { await work(); } finally { if (prior === undefined) delete process.env.HON_PUBLIC_ORIGIN; else process.env.HON_PUBLIC_ORIGIN = prior; }
}

test('HTTP: save strips photo metadata, checks the WAV, sends consent apart from the bytes; works with no provider; full size fits 2 MB', () => withOrigin(async () => {
  const calls = [];
  const { app, base } = await appWith(async (op, params) => { calls.push([op, params]); return { twin: view(), replayed: false }; });
  try {
    const key = U();
    const r = await send(`${base}/hq/marketing/creative/twins`, { method: 'POST', headers: command('hq-creative-twin-save', key), body: JSON.stringify(input()) });
    assert.equal(r.status, 200, r.body);
    assert.equal(calls.length, 1); const [op, [sub, consent, photo, voice, k]] = calls[0];
    assert.deepEqual([op, sub, k], ['saveHqCreativeTwin', 'verified-human', key]);
    const { photo: _p, voice: _v, ...signed } = input();
    assert.deepEqual(JSON.parse(consent), signed, 'consent travels without the bytes');
    assert.ok(!Buffer.from(photo, 'base64').toString('latin1').includes('GPS-SECRET'), 'photo metadata stripped');
    assert.equal(voice, wav().toString('base64'));
    const fake = await send(`${base}/hq/marketing/creative/twins`, { method: 'POST', headers: command('hq-creative-twin-save'), body: JSON.stringify(input({ voice: Buffer.alloc(20000, 1).toString('base64') })) });
    assert.deepEqual([fake.status, JSON.parse(fake.body).code], [400, 'CREATIVE_TWIN_VOICE_INVALID']);
    const unsigned = await send(`${base}/hq/marketing/creative/twins`, { method: 'POST', headers: command('hq-creative-twin-save'), body: JSON.stringify(input({ ownVoice: false })) });
    assert.equal(unsigned.status, 400);
    const wrong = await send(`${base}/hq/marketing/creative/twins`, { method: 'POST', headers: command('hq-creative-avatar-create'), body: JSON.stringify(input()) });
    assert.equal(wrong.status, 403, 'the command marker must name this command');
    assert.equal(calls.length, 1, 'refused saves never reach the database');
    const big = input({ photo: png(500_000).toString('base64'), voice: wav(921_600).toString('base64') });
    const full = await send(`${base}/hq/marketing/creative/twins`, { method: 'POST', headers: command('hq-creative-twin-save'), body: JSON.stringify(big) });
    assert.equal(full.status, 200, `largest allowed save fits the JSON limit: ${full.body.slice(0, 200)}`);
  } finally { await app.close(); }
}));

test('HTTP: list, own media back (no-store) and delete forward only the verified subject and ids', () => withOrigin(async () => {
  const t = view(); const calls = [];
  const { app, base } = await appWith(async (op, params) => {
    calls.push([op, params]);
    if (op === 'readHqCreativeTwins') return { twins: [t], canManage: true, limit: 50 };
    if (op === 'readHqCreativeTwinMedia') return { twinId: t.twinId, kind: params[2], contentType: params[2] === 'VOICE' ? 'audio/wav' : 'image/png',
      data: (params[2] === 'VOICE' ? wav() : png()).toString('base64') };
    if (op === 'deleteHqCreativeTwin') return { twin: { ...t, status: 'WITHDRAWN', withdrawnReason: 'DELETED_BY_SUBJECT', withdrawnAt: T } };
    throw new Error(op);
  });
  try {
    const list = await send(`${base}/hq/marketing/creative/twins`);
    assert.equal(list.status, 200, list.body); assert.equal(JSON.parse(list.body).data.twins[0].twinId, t.twinId);
    const voice = await send(`${base}/hq/marketing/creative/twins/${t.twinId}/media/VOICE`);
    assert.equal(voice.status, 200, voice.body); assert.equal(voice.headers['cache-control'], 'private, no-store');
    assert.equal(JSON.parse(voice.body).data.contentType, 'audio/wav');
    assert.equal((await send(`${base}/hq/marketing/creative/twins/${t.twinId}/media/VIDEO`)).status, 400);
    assert.equal((await send(`${base}/hq/marketing/creative/twins/not-a-uuid/media/PHOTO`)).status, 400);
    const del = await send(`${base}/hq/marketing/creative/twins/${t.twinId}/delete`, { method: 'POST', headers: command('hq-creative-twin-delete'), body: '{}' });
    assert.equal(del.status, 200, del.body); assert.equal(JSON.parse(del.body).data.twin.status, 'WITHDRAWN');
    const extra = await send(`${base}/hq/marketing/creative/twins/${t.twinId}/delete`, { method: 'POST', headers: command('hq-creative-twin-delete'), body: '{"reason":"x"}' });
    assert.equal(extra.status, 400);
    assert.deepEqual(calls.map(c => c[0]), ['readHqCreativeTwins', 'readHqCreativeTwinMedia', 'deleteHqCreativeTwin']);
    assert.deepEqual(calls[1][1], ['verified-human', t.twinId, 'VOICE']);
    assert.deepEqual(calls[2][1], ['verified-human', t.twinId]);
  } finally { await app.close(); }
}));
