const { test } = require('node:test');
const assert = require('node:assert/strict');
const contracts = require('@hon/contracts');
const { CreativeDesignsService } = require('../dist/creative-studio/creative-designs.service.js');
const { publicDesignTvTransport } = require('../dist/creative-studio/design-tv-transport.js');

// 0779 slide show S2 lobby TV link: closed inputs and answers, error mapping, public read and transport. Authority, tokens,
// revocation and the public read rules are proven against PostgreSQL by packages/database/scripts/test-design-tv-links.mjs.
const A = '11111111-1111-4111-8111-111111111111', B = '22222222-2222-4222-8222-222222222222', P = '33333333-3333-4333-8333-333333333333';
const D = '44444444-4444-4444-8444-444444444444', L = '55555555-5555-4555-8555-555555555555', PH = '66666666-6666-4666-8666-666666666666';
const TOKEN = 'T'.repeat(43), T = '2026-12-10T05:00:00.000Z';
const staff = { organizationId: A, schoolId: B, principalId: P, principalType: 'HUMAN_USER', source: 'HUMAN_UI', externalSubject: 'subject', requestId: A, correlationId: A, idempotencyKey: 'key-1' };
const link = (o = {}) => ({ linkId: L, token: TOKEN, secondsPerSlide: 10, createdAt: T, ...o });
const slide = { background: '#101820', elements: [{ id: 'title', kind: 'text', x: 100, y: 100, w: 1200, h: 200, rotation: 0, opacity: 1, locked: false,
  text: 'Welcome to open house', font: 'DISPLAY', size: 96, bold: true, italic: false, color: '#FFFFFF', align: 'center', lineHeight: 1.1 }] };
const photoSlide = { background: '#FFFFFF', elements: [{ id: 'pic', kind: 'image', x: 0, y: 0, w: 960, h: 540, rotation: 0, opacity: 1, locked: false, imageId: PH, fit: 'cover' }] };
const show = (o = {}) => ({ schoolName: 'Ideal Martial Arts', name: 'Lobby loop', version: 3, secondsPerSlide: 8, document: { v: 1, pages: [slide, photoSlide] }, ...o });

function service(answers = []) {
  const calls = [];
  const client = { query: async (sql, values) => {
    calls.push([sql, values]);
    if (!sql.startsWith('SELECT hon.')) return { rows: [] };
    const answer = answers.shift();
    if (answer instanceof Error) throw answer;
    return { rows: [{ data: answer }] };
  } };
  const database = {
    withTenantTransaction: async (_c, fn) => fn(client), withTenantReadOnlyTransaction: async (_c, fn) => fn(client),
    runPublicEventCall: async (sql, values) => { calls.push([sql, values]); const a = answers.shift(); if (a instanceof Error) throw a; return a; },
  };
  return { svc: new CreativeDesignsService(database), calls };
}
const dbError = (message, code) => Object.assign(new Error(message), { code });
const status = (value, code) => (error) => { assert.equal(error.getStatus(), value, error.message); if (code) assert.equal(error.getResponse().code ?? error.getResponse().result, code); return true; };

test('the TV command input is closed: NEW and SECONDS carry 5-60 seconds, OFF carries null', () => {
  assert.equal(contracts.DESIGN_TV_COMMAND, 'creative.design.tv');
  assert.deepEqual(contracts.validateSetDesignTvInput({ designId: D, action: 'NEW', secondsPerSlide: 5 }), { designId: D, action: 'NEW', secondsPerSlide: 5 });
  assert.deepEqual(contracts.validateSetDesignTvInput({ designId: D, action: 'OFF', secondsPerSlide: null }), { designId: D, action: 'OFF', secondsPerSlide: null });
  for (const bad of [{ designId: D, action: 'NEW', secondsPerSlide: 4 }, { designId: D, action: 'NEW', secondsPerSlide: 61 }, { designId: D, action: 'SECONDS', secondsPerSlide: 7.5 },
    { designId: D, action: 'SECONDS', secondsPerSlide: '10' }, { designId: D, action: 'OFF', secondsPerSlide: 10 }, { designId: D, action: 'NEW' },
    { designId: D, action: 'DELETE', secondsPerSlide: null }, { designId: 'x', action: 'OFF', secondsPerSlide: null }, { designId: D, action: 'OFF', secondsPerSlide: null, token: TOKEN }]) {
    assert.throws(() => contracts.validateSetDesignTvInput(bad), /Invalid design TV data/, JSON.stringify(bad));
  }
});

test('the staff read and command answers are verified exactly', async () => {
  let { svc, calls } = service([{ designId: D, link: link() }]);
  assert.deepEqual(await svc.tv({ ...staff, idempotencyKey: '' }, D), { designId: D, link: link() });
  assert.equal(calls[calls.length - 1][0], "SELECT hon.read_school_design_tv_link($1,($2::jsonb->>'designId')::uuid) AS data");
  assert.deepEqual(JSON.parse(calls[calls.length - 1][1][1]), { designId: D });
  ({ svc } = service([{ designId: A, link: null }]));
  await assert.rejects(svc.tv({ ...staff, idempotencyKey: '' }, D), status(503));
  ({ svc } = service([{ designId: D, link: link({ token: 'short' }) }]));
  await assert.rejects(svc.tv({ ...staff, idempotencyKey: '' }, D), status(503));

  ({ svc, calls } = service([{ result: { designId: D, link: link({ secondsPerSlide: 15 }) }, replayed: false }]));
  const made = await svc.setTv(staff, { designId: D, action: 'NEW', secondsPerSlide: 15 });
  assert.equal(made.state.link.token, TOKEN);
  assert.equal(made.replayed, false);
  assert.deepEqual(calls[calls.length - 1][1].slice(2), ['key-1', A, A]);
  // An answer that does not match the command is never success.
  ({ svc } = service([{ result: { designId: D, link: link({ secondsPerSlide: 10 }) }, replayed: false }]));
  await assert.rejects(svc.setTv(staff, { designId: D, action: 'SECONDS', secondsPerSlide: 20 }), status(503));
  ({ svc } = service([{ result: { designId: D, link: link() }, replayed: false }]));
  await assert.rejects(svc.setTv(staff, { designId: D, action: 'OFF', secondsPerSlide: null }), status(503));
  ({ svc } = service([{ result: { designId: D, link: null }, replayed: true }]));
  assert.deepEqual(await svc.setTv(staff, { designId: D, action: 'OFF', secondsPerSlide: null }), { state: { designId: D, link: null }, replayed: true });
});

test('TV commands refuse bad input, missing keys and non-human callers before any database call', async () => {
  const { svc, calls } = service();
  await assert.rejects(svc.setTv(staff, { designId: D, action: 'NEW', secondsPerSlide: 2 }), status(400, 'VALIDATION_FAILED'));
  await assert.rejects(svc.setTv({ ...staff, idempotencyKey: '' }, { designId: D, action: 'OFF', secondsPerSlide: null }), status(409, 'IDEMPOTENCY_KEY_REQUIRED'));
  await assert.rejects(svc.setTv({ ...staff, source: 'AI_ACTION' }, { designId: D, action: 'OFF', secondsPerSlide: null }), status(403, 'HUMAN_COMMAND_REQUIRED'));
  await assert.rejects(svc.tv({ ...staff, idempotencyKey: '' }, 'not-a-uuid'), status(400));
  assert.equal(calls.length, 0);
});

test('TV database errors map to their own codes', async () => {
  for (const [message, code, http] of [['DESIGN_TV_NOT_A_DECK', '55000', 409], ['DESIGN_TV_LINK_NOT_FOUND', 'P0002', 404], ['CREATIVE_DESIGN_NOT_FOUND', 'P0002', 404],
    ['CREATIVE_DESIGN_FORBIDDEN', '42501', 403], ['IDEMPOTENCY_KEY_REUSED', '23505', 409]]) {
    const { svc } = service([dbError(message, code)]);
    await assert.rejects(svc.setTv(staff, { designId: D, action: 'SECONDS', secondsPerSlide: 10 }), status(http, message));
  }
  const { svc } = service([dbError('something else', 'XX000')]);
  await assert.rejects(svc.setTv(staff, { designId: D, action: 'NEW', secondsPerSlide: 10 }), status(503, 'CREATIVE_DESIGN_UNAVAILABLE'));
});

test('the public TV read is named by the token alone and its answer is checked', async () => {
  let { svc, calls } = service([show()]);
  assert.deepEqual(await svc.publicTv(TOKEN), show());
  assert.deepEqual(calls, [['SELECT hon.resolve_design_tv($1) AS data', [TOKEN]]]);
  ({ svc, calls } = service([null]));
  assert.equal(await svc.publicTv(TOKEN), null);
  ({ svc, calls } = service());
  assert.equal(await svc.publicTv('short'), null);
  assert.equal(await svc.publicTv(`${TOKEN}x`), null);
  assert.equal(calls.length, 0);
  for (const bad of [show({ extra: 1 }), show({ secondsPerSlide: 3 }), show({ document: { v: 1, pages: [] } }), show({ schoolName: '' }),
    show({ document: { v: 1, pages: Array.from({ length: 21 }, () => slide) } })]) {
    ({ svc } = service([bad]));
    await assert.rejects(svc.publicTv(TOKEN), status(503, 'UNAVAILABLE'));
  }
  ({ svc } = service([new Error('down')]));
  await assert.rejects(svc.publicTv(TOKEN), status(503, 'UNAVAILABLE'));
});

test('a public TV photo is one placed photo, checked as a photo', async () => {
  let { svc, calls } = service([{ mediaType: 'image/png', data: 'iVBORw0KGgo=' }]);
  assert.deepEqual(await svc.publicTvPhoto(TOKEN, PH), { mediaType: 'image/png', data: 'iVBORw0KGgo=' });
  assert.deepEqual(calls, [['SELECT hon.resolve_design_tv_photo($1,$2::uuid) AS data', [TOKEN, PH]]]);
  ({ svc, calls } = service());
  assert.equal(await svc.publicTvPhoto(TOKEN, 'nope'), null);
  assert.equal(await svc.publicTvPhoto('short', PH), null);
  assert.equal(calls.length, 0);
  ({ svc } = service([{ mediaType: 'image/gif', data: 'R0lGOD==' }]));
  await assert.rejects(svc.publicTvPhoto(TOKEN, PH), status(503));
});

test('the public TV transport admits only the two GET paths', () => {
  const run = (path, method = 'GET', url = path) => {
    let code = 0, nextCalled = false;
    const headers = {};
    const res = { setHeader(k, v) { headers[k] = v; }, status(c) { code = c; return this; }, json() { return this; } };
    publicDesignTvTransport({ admit: () => 0 })({ path, method, originalUrl: url, headers: {} }, res, () => { nextCalled = true; });
    return nextCalled ? (headers['Cache-Control'] === 'no-store' && headers['Referrer-Policy'] === 'no-referrer' ? 'next' : 'headers') : code;
  };
  assert.equal(run(`/v1/public/design-tv/${TOKEN}`), 'next');
  assert.equal(run(`/v1/public/design-tv/${TOKEN}/photos/${PH}`), 'next');
  assert.equal(run(`/v1/public/design-tv/${TOKEN}/photos/nope`), 400);
  assert.equal(run(`/v1/public/design-tv/${TOKEN}`, 'POST'), 400);
  assert.equal(run(`/v1/public/design-tv/${TOKEN}`, 'GET', `/v1/public/design-tv/${TOKEN}?x=1`), 400);
  assert.equal(run('/v1/public/design-tv/short'), 400);
  let limited = 0;
  publicDesignTvTransport({ admit: () => 30 })({ path: `/v1/public/design-tv/${TOKEN}`, method: 'GET', originalUrl: `/v1/public/design-tv/${TOKEN}`, headers: {} },
    { setHeader() {}, status(c) { limited = c; return this; }, json() { return this; } }, () => {});
  assert.equal(limited, 429);
  let passed = false;
  publicDesignTvTransport({ admit: () => 0 })({ path: '/v1/other', method: 'POST', originalUrl: '/v1/other', headers: {} }, {}, () => { passed = true; });
  assert.equal(passed, true);
});
