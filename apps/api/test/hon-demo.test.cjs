const { test } = require('node:test');
const assert = require('node:assert/strict');
require('reflect-metadata');
const { HonDemoService, PublicHonDemoController, honWebsiteOrigin } = require('../dist/hq-prospects/hon-demo.controller.js');
const contracts = require('@hon/contracts');

const input = { fullName: 'Synthetic Owner', schoolName: 'Synthetic Dojo', email: 'owner@example.test', phone: '+16265550100', studentsBand: 'UNDER_50',
  currentSoftware: null, note: null, language: 'en', emailOptIn: true, textOptIn: true, disclosureVersion: contracts.HON_DEMO_DISCLOSURE_VERSION };
const KEY = 'a'.repeat(32);
const fakeDb = (answer, spots = { capacity: 50, remaining: 41 }) => {
  const calls = [];
  return { calls, submitHonDemoRequest: async (...a) => { calls.push(a); if (answer instanceof Error) throw answer; return answer; },
    readHonFounderSpots: async () => { if (spots instanceof Error) throw spots; return spots; } };
};
const fakeRes = () => { const r = { headers: {}, code: 0, body: null };
  r.setHeader = (k, v) => { r.headers[k.toLowerCase()] = v; }; r.status = (c) => { r.code = c; return r; }; r.json = (b) => { r.body = b; return r; }; return r; };
const headers = { 'x-forwarded-for': '203.0.113.7', 'user-agent': 'Synthetic Browser' };

test('contracts: exact request keys, texts only with a phone, US numbers become +1, spots and HQ list refuse drift', () => {
  assert.equal(contracts.validateHonDemoRequestInput(input), input);
  for (const bad of [{ ...input, extra: 1 }, { ...input, phone: null }, { ...input, email: 'OWNER@example.test' }, { ...input, studentsBand: 'LOTS' },
    { ...input, fullName: ' padded' }, { ...input, note: '<b>' }, { ...input, disclosureVersion: 'old' }, (({ note, ...rest }) => rest)(input)])
    assert.throws(() => contracts.validateHonDemoRequestInput(bad), JSON.stringify(bad));
  assert.equal(contracts.honDemoPhone('(626) 555-0100'), '+16265550100');
  assert.equal(contracts.honDemoPhone('1 626 555 0100'), '+16265550100');
  assert.equal(contracts.honDemoPhone('555-0100'), null);
  assert.deepEqual(contracts.validateHonFounderSpots({ capacity: 50, remaining: 0 }), { capacity: 50, remaining: 0 });
  for (const bad of [{ capacity: 50, remaining: 51 }, { capacity: 50, remaining: -1 }, { capacity: 50, remaining: 1, names: [] }, { capacity: 0, remaining: 0 }])
    assert.throws(() => contracts.validateHonFounderSpots(bad));
  assert.throws(() => contracts.validateHqProspectDemoRequests({ requests: [], asOf: 'now' }));
});

test('service: refuses a bad key or body before the database, maps answers, hides database errors', async () => {
  let db = fakeDb('accepted'); let s = new HonDemoService(db);
  assert.equal(await s.submit(input, KEY, { ip: '203.0.113.7', userAgent: 'x' }), 'accepted');
  assert.deepEqual(db.calls[0], [input, KEY, { ip: '203.0.113.7', userAgent: 'x' }]);
  for (const key of [undefined, 'short', 'b'.repeat(101), 'has space here ok!']) assert.equal(await s.submit(input, key, { ip: null, userAgent: null }), 'invalid');
  assert.equal(await s.submit({ ...input, x: 1 }, KEY, { ip: null, userAgent: null }), 'invalid');
  assert.equal(db.calls.length, 1);
  for (const [answer, out] of [['invalid', 'invalid'], ['rate-limited', 'rate-limited'], ['weird', 'unavailable'], [new Error('pg detail owner@example.test'), 'unavailable']]) {
    s = new HonDemoService(fakeDb(answer));
    assert.equal(await s.submit(input, KEY, { ip: null, userAgent: null }), out);
  }
});

test('controller: 202/400/429/503 with no-store, Retry-After on 429, and no detail in the body', async () => {
  for (const [answer, code] of [['accepted', 202], ['invalid', 400], ['rate-limited', 429], [new Error('boom'), 503]]) {
    const c = new PublicHonDemoController(new HonDemoService(fakeDb(answer))), res = fakeRes();
    await c.submit(input, KEY, { headers }, res);
    assert.equal(res.code, code); assert.equal(res.headers['cache-control'], 'no-store');
    assert.equal(res.headers['retry-after'], code === 429 ? '3600' : undefined);
    assert.deepEqual(Object.keys(res.body), ['result']);
    assert.doesNotMatch(JSON.stringify(res.body), /boom|example\.test/);
  }
});

test('controller: founder spots readable by the website origin only, cached a minute, 503 on drift or failure', async () => {
  const prior = process.env.HON_WEBSITE_ORIGIN;
  try {
    delete process.env.HON_WEBSITE_ORIGIN;
    let res = fakeRes();
    await new PublicHonDemoController(new HonDemoService(fakeDb('accepted'))).spots(res);
    assert.equal(res.code, 200); assert.deepEqual(res.body, { data: { capacity: 50, remaining: 41 } });
    assert.equal(res.headers['access-control-allow-origin'], 'https://myhonos.com');
    assert.equal(res.headers['cache-control'], 'public, max-age=60');
    assert.equal(res.headers['access-control-allow-credentials'], undefined);
    for (const spots of [new Error('down'), { capacity: 50, remaining: 41, who: ['x'] }]) {
      res = fakeRes();
      await new PublicHonDemoController(new HonDemoService(fakeDb('accepted', spots))).spots(res);
      assert.equal(res.code, 503); assert.equal(res.headers['cache-control'], 'no-store');
    }
  } finally { if (prior === undefined) delete process.env.HON_WEBSITE_ORIGIN; else process.env.HON_WEBSITE_ORIGIN = prior; }
  assert.equal(honWebsiteOrigin({ HON_WEBSITE_ORIGIN: 'https://www.example.test' }), 'https://www.example.test');
  for (const bad of ['http://evil.test', 'https://example.test/path', '*', 'https://a.test, https://b.test', ''])
    assert.equal(honWebsiteOrigin({ HON_WEBSITE_ORIGIN: bad }), 'https://myhonos.com', bad);
});
