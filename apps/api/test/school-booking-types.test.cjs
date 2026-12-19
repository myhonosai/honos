const { test } = require('node:test');
const assert = require('node:assert/strict');
const contracts = require('@hon/contracts');
const { BookingTypeService } = require('../dist/schedule/booking-type.service.js');
const { publicBookingTypeTransport } = require('../dist/schedule/public-booking-type-transport.js');

// 0286 school booking types: the shared validators match the database rules, the service refuses before any database
// call, public failures never leak detail, and the public transport accepts only the canonical paths (0797 adds lookups and reschedules).

const PUBLIC_ID = 'c'.repeat(48);
const ID = '11111111-1111-4111-8111-111111111111';
const T = '2026-11-20T17:00:00.000Z';
const good = {
  expectedVersion: 0, name: 'Belt test reservation', description: '', template: 'TEST_RESERVATION', durationMinutes: 30, spotsPerTime: 2,
  weeklyHours: [{ day: 6, start: '09:00', end: '12:00' }], horizonDays: 14, noticeHours: 12, audience: 'OPEN',
  questions: [{ label: 'Student name', kind: 'TEXT', required: true }, { label: 'First test?', kind: 'YES_NO', required: false }],
  waiver: 'I accept the rules.', thankYou: 'See you at the dojo.',
};

test('0286 type input: closed shape, hours, questions and limits', () => {
  assert.deepEqual(contracts.validateSaveBookingTypeInput(good), good);
  for (const patch of [{ name: '' }, { name: ' Test' }, { name: 'x'.repeat(81) }, { description: 'x'.repeat(501) }, { template: 'CLASS' }, { durationMinutes: 5 },
    { durationMinutes: 241 }, { spotsPerTime: 0 }, { spotsPerTime: 51 }, { weeklyHours: [] }, { weeklyHours: [{ day: 8, start: '09:00', end: '10:00' }] },
    { weeklyHours: [{ day: 1, start: '10:00', end: '09:00' }] }, { weeklyHours: [{ day: 1, start: '09:00', end: '11:00' }, { day: 1, start: '10:00', end: '12:00' }] },
    { horizonDays: 0 }, { horizonDays: 91 }, { noticeHours: 169 }, { audience: 'PUBLIC' }, { questions: Array(6).fill(good.questions[0]) },
    { questions: [{ label: 'Q', kind: 'NUMBER', required: true }] }, { waiver: 'x'.repeat(4001) }, { thankYou: 'x'.repeat(501) }, { extra: 1 }]) {
    assert.throws(() => contracts.validateSaveBookingTypeInput({ ...good, ...patch }), undefined, JSON.stringify(patch));
  }
  assert.deepEqual(contracts.validateSetBookingTypeStatusInput({ expectedVersion: 1, status: 'ACTIVE' }), { expectedVersion: 1, status: 'ACTIVE' });
  assert.throws(() => contracts.validateSetBookingTypeStatusInput({ expectedVersion: 1, status: 'DRAFT' }), undefined, 'never back to draft');
  assert.throws(() => contracts.validateSetBookingTypeBookingStatusInput({ expectedVersion: 0, status: 'ARRIVED' }));
});

test('0286 public booking input: contact, answers and waiver', () => {
  const view = { questions: good.questions, waiver: good.waiver };
  const base = { startsAt: T, name: 'Kim Family', email: 'Kim@Example.test', mobile: '', answers: ['Min-jun', true], waiverAccepted: true, website: '' };
  assert.equal(contracts.validatePublicBookingTypeInput(base, view).email, 'kim@example.test');
  assert.equal(contracts.validatePublicBookingTypeInput({ ...base, email: '', mobile: '+15555550101' }, view).mobile, '+15555550101');
  for (const patch of [{ email: '' }, { email: 'nope' }, { email: '', mobile: '5550101' }, { website: 'x' }, { name: '' }, { startsAt: '2026-11-20T17:00:30.000Z' },
    { answers: ['', null] }, { answers: ['Sam', 'yes'] }, { answers: ['Sam'] }, { waiverAccepted: false }, { note: 'hi' }]) {
    assert.throws(() => contracts.validatePublicBookingTypeInput({ ...base, ...patch }, view), undefined, JSON.stringify(patch));
  }
  assert.throws(() => contracts.validatePublicBookingTypeInput(base, { ...view, waiver: '' }), undefined, 'no waiver means nothing to accept');
  assert.equal(contracts.normalizeBookingTypeCode(' abcd-ef01-2345 '), 'ABCDEF012345');
  assert.deepEqual(contracts.verifyPublicBookingTypeOutcome({ result: 'FULL' }), { result: 'FULL' });
  assert.throws(() => contracts.verifyPublicBookingTypeOutcome({ result: 'FULL', code: 'ABCDEF012345' }), undefined, 'a refusal never carries a code');
  assert.equal(contracts.verifyPublicBookingTypeCancelOutcome({ result: 'STARTED' }), 'STARTED');
});

test('0286 public read projection is exact and carries no names', () => {
  const view = {
    publicId: PUBLIC_ID, schoolName: 'Apex Dojo', branding: { logoUrl: null, coverUrl: null, accentColor: '#1d4ed8', contactLine: null }, name: 'Belt test', description: '',
    template: 'TEST_RESERVATION', durationMinutes: 30, audience: 'OPEN', questions: good.questions, waiver: good.waiver, timezone: 'America/Los_Angeles', status: 'OPEN',
    times: [{ startsAt: T, localDate: '2026-11-20', localStart: '09:00', localEnd: '09:30', spotsLeft: 2 }],
  };
  assert.deepEqual(contracts.verifyPublicBookingType(view, PUBLIC_ID), view);
  assert.throws(() => contracts.verifyPublicBookingType({ ...view, times: [{ ...view.times[0], names: ['x'] }] }, PUBLIC_ID), undefined, 'no names');
  assert.throws(() => contracts.verifyPublicBookingType(view, 'd'.repeat(48)), undefined, 'bound to the requested link');
  assert.throws(() => contracts.verifyPublicBookingType({ ...view, audience: 'FAMILIES_ONLY' }, PUBLIC_ID), undefined, 'families-only links show no times');
});

test('0286 service refuses before any database call and hides failures', async () => {
  let calls = 0;
  const database = new Proxy({}, { get: () => () => { calls += 1; throw new Error('database must not be reached'); } });
  const service = new BookingTypeService(database);
  const human = { organizationId: ID, schoolId: ID, principalId: ID, principalType: 'HUMAN_USER', source: 'HUMAN_UI', externalSubject: 'subject', requestId: ID, correlationId: ID, idempotencyKey: 'key-1' };
  await assert.rejects(() => service.save({ ...human, source: 'AI_AGENT' }, null, good), (e) => e.response.code === 'HUMAN_COMMAND_REQUIRED');
  await assert.rejects(() => service.save({ ...human, actionRequestId: ID }, null, good), (e) => e.response.code === 'HUMAN_COMMAND_REQUIRED');
  await assert.rejects(() => service.save({ ...human, idempotencyKey: '' }, null, good), (e) => e.response.code === 'IDEMPOTENCY_KEY_REQUIRED');
  await assert.rejects(() => service.save(human, null, { ...good, name: '' }), (e) => e.response.code === 'VALIDATION_FAILED');
  await assert.rejects(() => service.list(human), (e) => e.response.code === 'IDEMPOTENCY_KEY_NOT_ACCEPTED');
  await assert.rejects(() => service.detail({ ...human, idempotencyKey: '' }, 'nope'), (e) => e.response.code === 'VALIDATION_FAILED');
  assert.equal(await service.published('nope'), null);
  const family = { startsAt: T, name: 'A', email: 'a@example.test', mobile: '', answers: [], waiverAccepted: false, website: '' };
  assert.deepEqual(await service.book(PUBLIC_ID, { ...family, email: '' }, 'k'.repeat(20)), { result: 'INVALID' });
  assert.deepEqual(await service.book(PUBLIC_ID, family, 'short'), { result: 'INVALID' });
  assert.equal(await service.cancel(PUBLIC_ID, { code: 'nope' }), 'INVALID');
  assert.equal(await service.cancel(PUBLIC_ID, { code: 'ABCDEF012345', more: 1 }), 'INVALID');
  assert.equal(calls, 0);
  const failing = new BookingTypeService({ runPublicEventCall: async () => { throw Object.assign(new Error('boom detail kim@example.test'), { code: 'XX000' }); } });
  assert.deepEqual(await failing.book(PUBLIC_ID, family, 'k'.repeat(20)), { result: 'UNAVAILABLE' });
  assert.equal(await failing.cancel(PUBLIC_ID, { code: 'ABCDEF012345' }), 'UNAVAILABLE');
});

function run(middleware, req) {
  return new Promise((resolve) => {
    const res = { headers: {}, statusCode: 200, setHeader(k, v) { this.headers[k.toLowerCase()] = v; }, status(code) { this.statusCode = code; return this; },
      json(body) { resolve({ status: this.statusCode, body, headers: this.headers }); }, on() {}, once() {}, emit() {} };
    middleware({ headers: {}, originalUrl: req.path, ...req }, res, () => resolve({ next: true, headers: res.headers }));
  });
}
test('0286 public transport: canonical paths only', async () => {
  const mw = publicBookingTypeTransport();
  assert.equal((await run(mw, { method: 'GET', path: '/v1/other' })).next, true, 'other paths pass through untouched');
  const read = await run(mw, { method: 'GET', path: `/v1/public/booking-types/${PUBLIC_ID}` });
  assert.equal(read.next, true); assert.equal(read.headers['cache-control'], 'no-store');
  for (const req of [{ method: 'GET', path: `/v1/public/booking-types/${PUBLIC_ID.toUpperCase()}` },
    { method: 'GET', path: `/v1/public/booking-types/${PUBLIC_ID}`, originalUrl: `/v1/public/booking-types/${PUBLIC_ID}?x=1` },
    { method: 'DELETE', path: `/v1/public/booking-types/${PUBLIC_ID}` }, { method: 'POST', path: `/v1/public/booking-types/${PUBLIC_ID}/other` },
    { method: 'POST', path: `/v1/public/booking-types/${PUBLIC_ID}/bookings`, headers: { 'content-type': 'text/plain' } }]) {
    const out = await run(mw, req);
    assert.equal(out.status, 400, JSON.stringify(req)); assert.deepEqual(out.body, { result: 'INVALID' });
  }
});

// 0797 booking page self-service: page sections, find my booking, change the time.
test('0797 page sections: optional on save, exact shape, same limits as the database', () => {
  const page = { whatToBring: 'Water bottle\nUniform', faq: [{ question: 'Parking?', answer: 'Behind the school.' }], mapAddress: '12 Main St, Springfield' };
  assert.deepEqual(contracts.validateSaveBookingTypeInput({ ...good, page }), { ...good, page });
  assert.equal('page' in contracts.validateSaveBookingTypeInput(good), false, 'absent page stays absent so an edit keeps the saved page');
  for (const bad of [null, {}, { ...page, extra: 1 }, { ...page, whatToBring: 'x'.repeat(1001) }, { ...page, mapAddress: 'a\nb' }, { ...page, mapAddress: 'x'.repeat(201) },
    { ...page, faq: Array(9).fill(page.faq[0]) }, { ...page, faq: [{ question: '', answer: 'a' }] }, { ...page, faq: [{ question: 'q', answer: '' }] },
    { ...page, faq: [{ question: 'q', answer: 'a', more: 1 }] }]) {
    assert.throws(() => contracts.validateSaveBookingTypeInput({ ...good, page: bad }), undefined, JSON.stringify(bad));
  }
  const view = {
    publicId: PUBLIC_ID, schoolName: 'Apex Dojo', branding: { logoUrl: null, coverUrl: null, accentColor: '#1d4ed8', contactLine: null }, name: 'Belt test', description: '',
    template: 'TEST_RESERVATION', durationMinutes: 30, audience: 'OPEN', questions: [], waiver: '', timezone: 'America/Los_Angeles', status: 'OPEN', times: [],
  };
  assert.deepEqual(contracts.verifyPublicBookingType({ ...view, page }, PUBLIC_ID), { ...view, page });
  assert.deepEqual(contracts.verifyPublicBookingType(view, PUBLIC_ID), view, 'an older API without page still reads');
  assert.throws(() => contracts.verifyPublicBookingType({ ...view, page: { ...page, faq: 'x' } }, PUBLIC_ID));
});

test('0797 find and reschedule: outcomes are exact and carry no names', () => {
  const found = { result: 'FOUND', startsAt: T, endsAt: '2026-11-20T17:30:00.000Z', localDate: '2026-11-20', localStart: '09:00', durationMinutes: 30, status: 'BOOKED', rescheduleLeft: 5 };
  const { result, ...booking } = found;
  assert.deepEqual(contracts.verifyPublicBookingTypeFindOutcome(found), { result, booking });
  assert.deepEqual(contracts.verifyPublicBookingTypeFindOutcome({ result: 'INVALID' }), { result: 'INVALID' });
  assert.throws(() => contracts.verifyPublicBookingTypeFindOutcome({ ...found, name: 'Kim' }), undefined, 'no name');
  assert.throws(() => contracts.verifyPublicBookingTypeFindOutcome({ ...found, rescheduleLeft: 6 }));
  assert.throws(() => contracts.verifyPublicBookingTypeFindOutcome({ result: 'INVALID', startsAt: T }), undefined, 'a refusal carries nothing');
  const moved = { result: 'RESCHEDULED', startsAt: T, localDate: '2026-11-20', localStart: '09:00' };
  assert.deepEqual(contracts.verifyPublicBookingTypeRescheduleOutcome(moved), moved);
  assert.deepEqual(contracts.verifyPublicBookingTypeRescheduleOutcome({ result: 'LIMIT' }), { result: 'LIMIT' });
  assert.throws(() => contracts.verifyPublicBookingTypeRescheduleOutcome({ result: 'MOVED' }));
  assert.deepEqual(contracts.validatePublicBookingTypeRescheduleInput({ code: 'abcd-ef01-2345', startsAt: T }), { code: 'ABCDEF012345', startsAt: T });
  for (const bad of [{ code: 'nope', startsAt: T }, { code: 'ABCDEF012345', startsAt: '2026-11-20T17:00:30.000Z' }, { code: 'ABCDEF012345' }, { code: 'ABCDEF012345', startsAt: T, x: 1 }]) {
    assert.throws(() => contracts.validatePublicBookingTypeRescheduleInput(bad), undefined, JSON.stringify(bad));
  }
});

test('0797 service: find and reschedule refuse before the database and hide failures', async () => {
  let calls = 0;
  const service = new BookingTypeService(new Proxy({}, { get: () => () => { calls += 1; throw new Error('database must not be reached'); } }));
  assert.deepEqual(await service.find('nope', { code: 'ABCDEF012345' }), { result: 'INVALID' });
  assert.deepEqual(await service.find(PUBLIC_ID, { code: 'nope' }), { result: 'INVALID' });
  assert.deepEqual(await service.find(PUBLIC_ID, { code: 'ABCDEF012345', more: 1 }), { result: 'INVALID' });
  assert.deepEqual(await service.reschedule(PUBLIC_ID, { code: 'ABCDEF012345', startsAt: 'soon' }), { result: 'INVALID' });
  assert.equal(calls, 0);
  const seen = [];
  const failing = new BookingTypeService({ runPublicEventCall: async (statement, values) => { seen.push([statement, values]); throw new Error('boom kim@example.test'); } });
  assert.deepEqual(await failing.find(PUBLIC_ID, { code: 'abcd-ef01-2345' }), { result: 'UNAVAILABLE' });
  assert.deepEqual(await failing.reschedule(PUBLIC_ID, { code: 'ABCDEF012345', startsAt: T }), { result: 'UNAVAILABLE' });
  assert.deepEqual(seen.map(([s]) => s), ['SELECT hon.read_public_school_booking_type_booking($1,$2::jsonb) AS data', 'SELECT hon.reschedule_public_school_booking_type_booking($1,$2::jsonb) AS data']);
  assert.equal(seen[0][1][1], JSON.stringify({ code: 'ABCDEF012345' }), 'normalized code only');
  const bad = new BookingTypeService({ runPublicEventCall: async () => ({ result: 'FOUND', name: 'Kim' }) });
  assert.deepEqual(await bad.find(PUBLIC_ID, { code: 'ABCDEF012345' }), { result: 'UNAVAILABLE' }, 'an unverified answer is never passed on');
});

test('0797 public transport: lookups and reschedules are canonical POST paths', async () => {
  const mw = publicBookingTypeTransport();
  for (const tail of ['lookups', 'reschedules']) {
    const out = await run(mw, { method: 'POST', path: `/v1/public/booking-types/${PUBLIC_ID}/${tail}`, headers: { 'content-type': 'text/plain' } });
    assert.equal(out.status, 400, `${tail}: JSON only`);
    const get = await run(mw, { method: 'GET', path: `/v1/public/booking-types/${PUBLIC_ID}/${tail}` });
    assert.equal(get.status, 400, `${tail}: POST only`);
  }
});
