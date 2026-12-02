const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createServer } = require('node:http');
const { randomUUID } = require('node:crypto');
const { creativeJobKind, chooseCreativeModel, creativeModelsOff, CREATIVE_MODEL_COST_CEILING_MICROS, CREATIVE_MODEL_PREFERENCE } = require('../dist/creative-studio/creative-model-choice.js');
const { OpenRouterVideoCreativeRuntime, OPENROUTER_GENERAL_VIDEO_MODELS } = require('../dist/creative-studio/providers/openrouter-video-runtime.js');
const { OPENROUTER_VIDEO_API } = require('../dist/creative-studio/providers/openrouter-heygen-runtime.js');
const { HiggsfieldCreativeRuntime, HIGGSFIELD_API } = require('../dist/creative-studio/providers/higgsfield-runtime.js');
const { CreativeProviderRouter, createCreativeProviderRuntime } = require('../dist/creative-studio/providers/creative-provider-router.js');
const { CreativeProviderRuntimeError } = require('../dist/creative-studio/creative-provider-runtime.js');

const HOSTS = ['cdn.example.test'];
const OR_KEY = 'sk-or-v1-test0000000000000001';
const ORV_ENV = { OPENROUTER_API_KEY: OR_KEY, OPENROUTER_PAID_CALL_APPROVED: 'true', HON_CREATIVE_OPENROUTER_VIDEO_APPROVED: 'true' };
const HF_ENV = { HIGGSFIELD_API_KEY_ID: 'hf_key_id_0001', HIGGSFIELD_API_SECRET: 'hf_secret_value_0001', HON_CREATIVE_HIGGSFIELD_APPROVED: 'true' };
const JOB = 'gen-vid-1794940883-Ab3dEf9hIjKlMnOpQrSt';
const VEO_LITE = 'openrouter:google/veo-3.1-lite:720p', VEO_LITE_AUDIO = 'openrouter:google/veo-3.1-lite:720p-audio', VEO_FAST = 'openrouter:google/veo-3.1-fast:720p-audio';
const GROK = 'openrouter:x-ai/grok-imagine-video-1.5-lite:720p', WAN = 'openrouter:alibaba/wan-3.0:720p', KLING = 'hf-video-kling-1';
const rejects = (p, outcome, reason) => assert.rejects(p, e => e instanceof CreativeProviderRuntimeError && e.outcome === outcome && (!reason || e.reason === reason));
const orv = (fake, env = ORV_ENV, extra = {}) => new OpenRouterVideoCreativeRuntime(() => env, { baseUrl: fake?.baseUrl, downloadHosts: HOSTS, ...extra });
const hf = (env = HF_ENV) => new HiggsfieldCreativeRuntime(() => env, { downloadHosts: HOSTS });
const hint = (prompt, format = 'LANDSCAPE', units = 6) => ({ prompt, format, units });

async function fakeProvider(handler) {
  const requests = [];
  const server = createServer((req, res) => {
    let raw = '';
    req.on('data', c => { raw += c; });
    req.on('end', () => {
      const entry = { method: req.method, url: req.url, headers: req.headers, body: raw ? JSON.parse(raw) : undefined };
      requests.push(entry);
      const answer = handler(entry);
      res.writeHead(answer.status ?? 200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(answer.body ?? {}));
    });
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  return { baseUrl: `http://127.0.0.1:${server.address().port}`, requests, close: () => new Promise(r => { server.closeAllConnections?.(); server.close(r); }) };
}

test('job kind from the prompt: cinematic, then sound, else general; pictures text, product, photo', () => {
  for (const p of ['Cinematic slow motion of a spinning kick at golden hour', 'Epic drone shot over the dojo', 'A short film trailer for our tournament', '영화 같은 발차기'])
    assert.equal(creativeJobKind('video.generate', p), 'CINEMATIC', p);
  for (const p of ['Kids shouting kiai in unison, with sound', 'Belt test with music and applause', 'Instructor speaking to the class'])
    assert.equal(creativeJobKind('video.generate', p), 'SOUND', p);
  for (const p of ['Kids practicing front kicks on pads', 'A friendly class warm-up'])
    assert.equal(creativeJobKind('video.generate', p), 'GENERAL', p);
  assert.equal(creativeJobKind('image.generate', 'A poster that says "Spring Camp"'), 'TEXT');
  assert.equal(creativeJobKind('image.generate', 'Our new black uniform on a white background'), 'PRODUCT');
  assert.equal(creativeJobKind('image.generate', 'Realistic photo of a dojo at night'), 'PHOTO');
  assert.equal(creativeJobKind('image.generate', 'A cartoon tiger doing a kata'), 'GENERAL');
  assert.equal(creativeJobKind('avatar.video', 'Cinematic hello'), 'GENERAL');
});

test('no model HON can pick costs more per unit than the approved credit price', () => {
  const offered = [
    ...Object.entries(OPENROUTER_GENERAL_VIDEO_MODELS).map(([code, m]) => ['video.generate', code, m.costMicrosPerSecond]),
    ...Object.entries(HIGGSFIELD_API.operations).map(([op, code]) => [op, code, HIGGSFIELD_API.costMicrosPerUnit[op]]),
    ...Object.entries(OPENROUTER_VIDEO_API.operations).map(([op, code]) => [op, code, OPENROUTER_VIDEO_API.costMicrosPerSecond[op]]),
  ];
  for (const [op, code, cost] of offered) {
    assert.ok(Number.isSafeInteger(cost) && cost > 0, code);
    assert.ok(cost <= CREATIVE_MODEL_COST_CEILING_MICROS[op], `${code} costs ${cost} > ${CREATIVE_MODEL_COST_CEILING_MICROS[op]} for ${op}`);
  }
  const known = new Set(offered.map(([, code]) => code));
  for (const [op, lists] of Object.entries(CREATIVE_MODEL_PREFERENCE)) for (const list of Object.values(lists)) for (const code of list)
    assert.ok(known.has(code), `${op} preference ${code} is a real model`);
  // A model above the ceiling is never chosen, even when it is the only one.
  const pricey = { providerId: 'OPENROUTER', modelCode: WAN, costMicrosPerUnit: 200_001, formats: ['LANDSCAPE'] };
  assert.equal(chooseCreativeModel('video.generate', hint('clip'), [pricey]), null);
});

test('choice: best on the kind list that fits the shape and length, then the general list; off models skipped', () => {
  const offers = [...orv(null).offers('video.generate'), ...hf().offers('video.generate')];
  const pick = (prompt, format, units, off) => chooseCreativeModel('video.generate', hint(prompt, format, units), offers, off)?.modelCode ?? null;
  assert.equal(pick('Kids practicing kicks', 'LANDSCAPE', 6), VEO_LITE);
  assert.equal(pick('Kids practicing kicks', 'SQUARE', 6), GROK, 'Veo has no square');
  assert.equal(pick('Kids practicing kicks', 'PORTRAIT', 5), GROK, 'Veo has 4, 6 or 8 seconds only');
  assert.equal(pick('Kids practicing kicks', 'PORTRAIT', 20), WAN, 'over 15 seconds');
  assert.equal(pick('Kids practicing kicks', 'PORTRAIT', 45), KLING, 'only Higgsfield is left');
  assert.equal(pick('Cinematic tracking shot of a kata', 'LANDSCAPE', 8), VEO_FAST);
  assert.equal(pick('Cinematic tracking shot of a kata', 'SQUARE', 8), WAN);
  assert.equal(pick('Class kiai with sound', 'PORTRAIT', 4), VEO_LITE_AUDIO);
  assert.equal(pick('Class kiai with sound', 'SQUARE', 4), WAN);
  assert.equal(pick('Kids practicing kicks', 'LANDSCAPE', 6, new Set([VEO_LITE])), GROK, 'owner turned Veo Lite off');
  assert.equal(chooseCreativeModel('audio.generate', hint('x'), offers), null, 'no list = fixed routes');
  assert.deepEqual([...creativeModelsOff({ HON_CREATIVE_MODELS_OFF: ` ${VEO_LITE}, bad code!,${WAN} ` })], [VEO_LITE, WAN]);
});

test('router: per-job choice across adapters, never another provider\'s offer, fixed routes without hints', () => {
  const router = new CreativeProviderRouter({ HIGGSFIELD: hf(), OPENROUTER: orv(null) });
  assert.deepEqual(router.route('video.generate', hint('Epic cinematic kata', 'LANDSCAPE', 8)), { providerId: 'OPENROUTER', modelCode: VEO_FAST });
  assert.deepEqual(router.route('video.generate'), { providerId: 'HIGGSFIELD', modelCode: KLING }, 'no hints = fixed route');
  assert.deepEqual(router.route('image.generate', hint('A poster', 'SQUARE', 2)), { providerId: 'HIGGSFIELD', modelCode: 'hf-image-soul-1' });
  const off = new CreativeProviderRouter({ HIGGSFIELD: hf(), OPENROUTER: orv(null, {}) });
  assert.deepEqual(off.route('video.generate', hint('Epic cinematic kata')), { providerId: 'HIGGSFIELD', modelCode: KLING }, 'OpenRouter video switched off');
  const liar = { ...orv(null), readiness: () => 'READY', route: () => null, offers: () => [{ providerId: 'HEYGEN', modelCode: VEO_LITE, costMicrosPerUnit: 1, formats: ['LANDSCAPE'] }] };
  assert.equal(new CreativeProviderRouter({ OPENROUTER: liar }).route('video.generate', hint('clip')), null);
  const killed = new CreativeProviderRouter({ HIGGSFIELD: hf() }, () => new Set([KLING]));
  assert.equal(killed.route('video.generate'), null, 'a turned-off model is skipped on the fixed route too');
  const wired = createCreativeProviderRuntime({ mediaStorageReady: true, environment: () => ({ ...ORV_ENV, ...HF_ENV, HON_CREATIVE_MODELS_OFF: VEO_LITE }) });
  assert.equal(wired.route('video.generate', hint('Kids practicing kicks')).modelCode, GROK);
});

test('OpenRouter video: switches, fixed body without identity, reported or estimated cost, signed link only', async () => {
  assert.equal(orv(null).readiness(), 'READY');
  for (const drop of Object.keys(ORV_ENV)) assert.equal(orv(null, { ...ORV_ENV, [drop]: undefined }).readiness(), 'CONFIGURATION_REQUIRED', drop);
  assert.equal(orv(null, { ...ORV_ENV, HON_CREATIVE_OPENROUTER_VIDEO_APPROVED: 'TRUE' }).readiness(), 'CONFIGURATION_REQUIRED');
  assert.deepEqual(orv(null, {}).offers('video.generate'), []);
  assert.deepEqual(orv(null).offers('image.generate'), []);
  assert.equal(orv(null).route('video.generate'), null);
  const script = [];
  const fake = await fakeProvider(() => script.shift());
  try {
    const r = orv(fake);
    const inv = { providerId: 'OPENROUTER', modelCode: VEO_LITE_AUDIO, providerRequestId: randomUUID(), operationCode: 'video.generate', mediaKind: 'VIDEO',
      units: 6, format: 'PORTRAIT', prompt: 'Kids kiai with sound' };
    script.push({ status: 202, body: { id: JOB, status: 'pending' } });
    assert.deepEqual(await r.submit(inv), { providerJobId: JOB });
    assert.equal(fake.requests[0].headers.authorization, `Bearer ${OR_KEY}`);
    assert.deepEqual(fake.requests[0].body, { model: 'google/veo-3.1-lite', prompt: inv.prompt, duration: 6, resolution: '720p', aspect_ratio: '9:16', generate_audio: true });
    assert.ok(!JSON.stringify(fake.requests[0].body).includes(inv.providerRequestId));
    const job = { providerId: 'OPENROUTER', modelCode: VEO_LITE_AUDIO, providerJobId: JOB, operationCode: 'video.generate', mediaKind: 'VIDEO', units: 6, format: 'PORTRAIT' };
    script.push({ body: { id: JOB, status: 'in_progress' } });
    assert.deepEqual(await r.poll(job), { state: 'PENDING' });
    script.push({ body: { id: JOB, status: 'completed', urls: ['https://cdn.example.test/v.mp4?sig=1'], usage: { cost: 0.3 } } });
    const done = await r.poll(job);
    assert.deepEqual(done.downloads, [{ url: 'https://cdn.example.test/v.mp4?sig=1', mediaType: 'video/mp4', allowedHosts: [...HOSTS, 'storage.googleapis.com'] }],
      'the signed OpenRouter link redirects to Google Cloud Storage (owner-approved test, 2026-11-29)');
    assert.deepEqual([done.result.finalUnits, done.result.providerCostMicrounits, done.result.providerCostBasis], [6, 300_000, 'PROVIDER_REPORTED']);
    script.push({ body: { id: JOB, status: 'completed', urls: ['https://cdn.example.test/v.mp4'] } });
    const est = await r.poll(job);
    assert.deepEqual([est.result.providerCostMicrounits, est.result.providerCostBasis], [6 * 50_000, 'HON_ESTIMATE']);
    script.push({ body: { id: JOB, status: 'failed' } }); await rejects(r.poll(job), 'FAILED', 'PROVIDER_REJECTED');
    script.push({ body: { id: JOB, status: 'completed', urls: ['https://evil.test/v.mp4'] } }); await rejects(r.poll(job), 'UNKNOWN');
    await assert.rejects(r.poll({ ...job, providerId: 'HEYGEN' }));
    await assert.rejects(r.poll({ ...job, modelCode: KLING }));
    const before = fake.requests.length;
    await rejects(r.submit({ ...inv, units: 5 }), 'PRE_SEND', 'INVALID_REQUEST');
    await rejects(r.submit({ ...inv, format: 'SQUARE' }), 'PRE_SEND', 'INVALID_REQUEST');
    await rejects(r.submit({ ...inv, providerId: 'HIGGSFIELD' }), 'PRE_SEND', 'INVALID_REQUEST');
    await rejects(r.submit({ ...inv, operationCode: 'image.generate' }), 'PRE_SEND', 'INVALID_REQUEST');
    await rejects(orv(fake, { ...ORV_ENV, OPENROUTER_PAID_CALL_APPROVED: 'false' }).submit(inv), 'PRE_SEND', 'CONFIGURATION_REQUIRED');
    assert.equal(fake.requests.length, before, 'nothing is sent for a request the model cannot make');
    script.push({ status: 402, body: {} }); await rejects(r.submit(inv), 'FAILED');
    script.push({ status: 500, body: {} }); await rejects(r.submit(inv), 'UNKNOWN');
  } finally { await fake.close(); }
});
