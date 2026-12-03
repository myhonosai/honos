const { test } = require('node:test');
const assert = require('node:assert/strict');
const { request: httpRequest } = require('node:http');
require('reflect-metadata');
const { Test } = require('@nestjs/testing');
const { json } = require('express');
const { HqCaSalesTaxController } = require('../dist/school-billing/saas-school-billing.controller.js');
const { SaasSchoolBillingService } = require('../dist/school-billing/saas-school-billing.service.js');
const { SaasBillingService } = require('../dist/saas-billing/saas-billing.service.js');
const { SaasCommandGuard, SaasReadGuard } = require('../dist/saas-billing/saas-billing.guards.js');
const { HonIdentityGuard } = require('../dist/foundation/hon-identity.guard.js');
const { RuntimeDatabaseService } = require('../dist/foundation/runtime-database.service.js');
const contracts = require('@hon/contracts');

// 0725 HQ California sales tax: a closed report whose lines carry tax only for California addresses, and an HQ-owner rate
// add that forwards only the verified subject, the checked input and the idempotency key.
const T = '2027-02-10T18:00:00.000Z', ID = '11111111-2222-4333-8444-555555555555';
const rate = (patch = {}) => ({ id: ID, matchKind: 'STATEWIDE', matchValue: 'CA', label: 'California statewide base rate', ratePpm: 72500,
  effectiveFrom: '2027-01-01', sourceNote: 'law', seeded: true, recordedAt: T, ...patch });
const line = (patch = {}) => ({ kind: 'PAYMENT', at: T, month: '2027-02', schoolId: ID, schoolName: 'Dojo', locationStatus: 'CA', country: 'US', state: 'CA',
  city: 'San Jose', postalCode: '95112', billingInterval: 'MONTHLY', coveredFrom: T, coveredTo: T, amountMinor: 24900, taxableMinor: 24900,
  ratePpm: 93750, rateSource: 'CITY', rateLabel: 'San Jose', taxOnTopMinor: 2334, taxIncludedMinor: 2134, providerMode: 'TEST', flags: [], ...patch });
const totals = { caGrossMinor: 24900, caRefundsMinor: 0, caTaxableMinor: 24900, taxOnTopMinor: 2334, taxIncludedMinor: 2134, caLineCount: 1 };
const month = (m, patch = {}) => ({ month: m, ...totals, locationMissingNetMinor: 0, monthToDate: false, ...patch });
const report = (patch = {}) => ({
  range: { from: '2027-01', months: 3, startsAt: '2027-01-01T08:00:00.000Z', endsAt: '2027-04-01T07:00:00.000Z', timeZone: 'America/Los_Angeles' },
  taxableFrom: '2027-01-01T08:00:00.000Z', currency: 'USD', chargesEnabled: false,
  months: [month('2027-01'), month('2027-02'), month('2027-03')], quarters: [{ quarter: '2027-Q1', complete: true, ...totals }],
  byPlace: [{ place: 'CA', schools: 1, grossMinor: 24900, refundsMinor: 0 }], lines: [line()], lineCount: 1, linesTruncated: false,
  missingLocations: [{ schoolId: ID, schoolName: 'Dojo N' }], rates: [rate()], legacyPaymentsNotIncluded: 0, disputesInRange: 0, asOf: T, ...patch });

test('contracts: only California lines carry tax, refunds are negative, nothing is collected money', () => {
  assert.equal(contracts.validateHqCaSalesTaxReport(report()).lines.length, 1);
  assert.equal(contracts.validateHqCaSalesTaxReport(report({ lines: [line({ locationStatus: 'MISSING', country: null, state: null, city: null,
    postalCode: null, taxableMinor: 0, ratePpm: null, rateSource: null, rateLabel: null, taxOnTopMinor: 0, taxIncludedMinor: 0, flags: ['LOCATION_MISSING'] })] })).lines[0].flags[0], 'LOCATION_MISSING');
  assert.equal(contracts.validateHqCaSalesTaxReport(report({ lines: [line({ kind: 'REFUND', amountMinor: -24900, taxableMinor: -24900, taxOnTopMinor: -2334, taxIncludedMinor: -2134 })] })).lines[0].kind, 'REFUND');
  for (const bad of [
    report({ chargesEnabled: true }), report({ currency: 'EUR' }), report({ taxableFrom: '2026-01-01T08:00:00.000Z' }), report({ asOf: 'now' }), report({ extra: 1 }),
    report({ months: [month('2027-01'), month('2027-02')] }), report({ months: [month('2027-02'), month('2027-01'), month('2027-03')] }),
    report({ months: [month('2027-01', { caRefundsMinor: 5 }), month('2027-02'), month('2027-03')] }),
    report({ lines: [line({ locationStatus: 'OTHER_US_STATE', state: 'TX' })] }),
    report({ lines: [line({ taxableMinor: 30000 })] }), report({ lines: [line({ kind: 'REFUND' })] }), report({ lines: [line({ flags: ['ODD'] })] }),
    report({ lines: [line({ flags: ['LIFETIME_REVIEW', 'LIFETIME_REVIEW'] })] }), report({ lines: [line({ providerMode: 'REAL' })] }),
    report({ lines: [line({ email: 'x@example.test' })] }), report({ lineCount: 2 }), report({ linesTruncated: true }),
    report({ rates: [] }), report({ rates: [rate({ ratePpm: 0 })] }), report({ missingLocations: [{ schoolId: 'x', schoolName: 'Dojo' }] }),
    report({ quarters: [{ quarter: '2027-Q5', complete: true, ...totals }] }), report({ byPlace: [{ place: 'CA', schools: 1, grossMinor: -1, refundsMinor: 0 }] }),
  ]) assert.throws(() => contracts.validateHqCaSalesTaxReport(bad), JSON.stringify(bad).slice(0, 160));
  assert.equal(contracts.hqCaTaxCurrentQuarterStart(new Date('2027-05-20T12:00:00Z')), '2027-04');
  assert.equal(contracts.hqCaTaxCurrentQuarterStart(new Date('2027-04-01T06:00:00Z')), '2027-01', 'still March 31 in California');
  assert.deepEqual(contracts.validateHqCaTaxQuery({}, new Date('2027-08-02T00:00:00Z')), { from: '2027-07', months: 3 });
  assert.deepEqual(contracts.validateHqCaTaxQuery({ from: '2027-01', months: '12' }), { from: '2027-01', months: 12 });
  for (const bad of [{ months: '0' }, { months: '13' }, { months: 3 }, { from: '2027-13' }, { from: '2027-1' }, { from: ['2027-01'] }, { schoolId: 'x' }])
    assert.throws(() => contracts.validateHqCaTaxQuery(bad), JSON.stringify(bad));
  const input = { matchKind: 'CITY', matchValue: 'San Jose', label: 'San Jose', ratePpm: 93750, effectiveFrom: '2027-01-01', sourceNote: 'CDTFA list' };
  assert.deepEqual(contracts.validateHqCaTaxRateInput(input), input);
  for (const bad of [{ ...input, ratePpm: 0 }, { ...input, ratePpm: 200001 }, { ...input, ratePpm: 1.5 }, { ...input, effectiveFrom: '2026-12-31' },
    { ...input, effectiveFrom: '2027-02-30' }, { ...input, matchKind: 'POSTAL_CODE', matchValue: '10001' }, { ...input, matchKind: 'STATEWIDE', matchValue: 'NV' },
    { ...input, label: ' San Jose' }, { ...input, sourceNote: '<script>' }, { ...input, extra: 1 }, { ...input, matchKind: 'COUNTY' }])
    assert.throws(() => contracts.validateHqCaTaxRateInput(bad), JSON.stringify(bad));
  assert.deepEqual([72500, 93750, 102500, 75000, 88750].map(contracts.formatHqCaTaxRate), ['7.25%', '9.375%', '10.25%', '7.50%', '8.875%']);
});

const send = (url, { method = 'GET', headers = {}, body } = {}) => new Promise((resolve, reject) => {
  const req = httpRequest(url, { method, headers }, res => { const chunks = []; res.on('data', c => chunks.push(c)); res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString() })); });
  req.on('error', reject); req.end(body);
});
async function appWith(callSaasBilling) {
  const module = await Test.createTestingModule({ controllers: [HqCaSalesTaxController],
    providers: [SaasSchoolBillingService, SaasBillingService, SaasReadGuard, SaasCommandGuard, { provide: RuntimeDatabaseService, useValue: { callSaasBilling } }] })
    .overrideGuard(HonIdentityGuard).useValue({ canActivate(context) { context.switchToHttp().getRequest().honIdentity = { externalSubject: 'verified-human' }; return true; } }).compile();
  const app = module.createNestApplication({ bodyParser: false });
  app.use(json({ strict: true })); app.setGlobalPrefix('v1'); await app.listen(0, '127.0.0.1');
  return { app, base: `http://127.0.0.1:${app.getHttpServer().address().port}/v1` };
}

test('HTTP: the report forwards only the subject, month and count; drifted answers are never shown', async () => {
  const calls = []; let reply = () => report();
  const { app, base } = await appWith(async (operation, params) => { calls.push([operation, params]); return reply(params); });
  const url = `${base}/hq/saas/ca-sales-tax`;
  try {
    const ok = await send(`${url}?from=2027-01&months=3`);
    assert.equal(ok.status, 200, ok.body); assert.equal(ok.headers['cache-control'], 'private, no-store');
    assert.deepEqual(calls.at(-1), ['readHqCaSalesTax', ['verified-human', '2027-01', '3']]);
    const n = calls.length;
    for (const q of ['months=0', 'months=13', 'from=2027-13', 'from=2027-01&from=2027-04', 'schoolId=x', 'subject=other'])
      assert.equal((await send(`${url}?${q}`)).status, 400, q);
    assert.equal(calls.length, n, 'refused requests never reach the database');
    assert.equal((await send(`${url}?from=2027-04&months=3`)).status, 503, 'an answer for another range');
    reply = () => report({ lines: [line({ locationStatus: 'OUTSIDE_US', country: 'CA', state: 'ON' })] });
    assert.equal((await send(`${url}?from=2027-01&months=3`)).status, 503, 'tax on a line outside California');
    reply = () => { const e = new Error('SAAS_FORBIDDEN'); e.code = '42501'; throw e; };
    const denied = await send(`${url}?from=2027-01&months=3`);
    assert.deepEqual([denied.status, JSON.parse(denied.body).code], [403, 'SAAS_FORBIDDEN']);
  } finally { await app.close(); }
});

test('HTTP: adding a rate needs the human command headers and a key; a duplicate rate is a conflict', async () => {
  process.env.HON_PUBLIC_ORIGIN = 'https://hon.example';
  const calls = []; let reply = () => ({ rate: rate({ matchKind: 'CITY', matchValue: 'san jose', ratePpm: 93750, seeded: false }), replayed: false });
  const { app, base } = await appWith(async (operation, params) => { calls.push([operation, params]); return reply(params); });
  const url = `${base}/hq/saas/ca-sales-tax/rates`, key = '22222222-3333-4444-8555-666666666666';
  const input = { matchKind: 'CITY', matchValue: 'San Jose', label: 'San Jose', ratePpm: 93750, effectiveFrom: '2027-01-01', sourceNote: 'CDTFA list' };
  const headers = (patch = {}) => ({ 'content-type': 'application/json', origin: 'https://hon.example', 'x-hon-human-command': contracts.SAAS_COMMANDS.addCaTaxRate,
    'sec-fetch-site': 'same-origin', 'sec-fetch-mode': 'same-origin', 'sec-fetch-dest': 'empty', 'idempotency-key': key, ...patch });
  try {
    const ok = await send(url, { method: 'POST', headers: headers(), body: JSON.stringify(input) });
    assert.equal(ok.status, 200, ok.body);
    assert.deepEqual(calls.at(-1), ['addHqCaTaxRate', ['verified-human', JSON.stringify(input), key]]);
    const n = calls.length;
    assert.equal((await send(url, { method: 'POST', headers: headers({ 'x-hon-human-command': 'other' }), body: JSON.stringify(input) })).status, 403);
    assert.equal((await send(url, { method: 'POST', headers: headers({ 'idempotency-key': 'nope' }), body: JSON.stringify(input) })).status, 400);
    assert.equal((await send(url, { method: 'POST', headers: headers(), body: JSON.stringify({ ...input, ratePpm: 0 }) })).status, 400);
    assert.equal(calls.length, n, 'refused requests never reach the database');
    reply = () => { const e = new Error('CA_TAX_RATE_EXISTS'); e.code = '40001'; throw e; };
    const dup = await send(url, { method: 'POST', headers: headers(), body: JSON.stringify(input) });
    assert.deepEqual([dup.status, JSON.parse(dup.body).code], [409, 'CA_TAX_RATE_EXISTS']);
    reply = () => { const e = new Error('SAAS_KEY_REUSED'); e.code = '23505'; throw e; };
    assert.equal(JSON.parse((await send(url, { method: 'POST', headers: headers(), body: JSON.stringify(input) })).body).code, 'IDEMPOTENCY_KEY_REUSED');
  } finally { await app.close(); }
});
