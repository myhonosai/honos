const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { SchoolReviewRequestsService, reviewRequestSendApproved } = require('../dist/marketing/social/school-review-requests.service.js');
const {
  REVIEW_REQUEST_MAX_PLACEHOLDERS, fillReviewRequest, reviewRequestLinkOk, reviewRequestSubjectOk, reviewRequestTemplateOk, validateReviewRequestSendInput, validateReviewRequestSettingsInput,
  validateReviewRequestSkipInput, verifyReviewRequestSendResult, verifyReviewRequestView,
} = require('@hon/contracts');

// Mocked boundary tests for the 0739 review request API. Authority, readiness, consent and evidence are proven against
// PostgreSQL by test-school-review-requests.mjs. Nothing is sent: the database is a stub.
const at = '2026-12-04T05:00:00.000Z';
const scope = { organizationId: randomUUID(), schoolId: randomUUID(), principalId: randomUUID() };
const context = (patch = {}) => ({ ...scope, principalType: 'HUMAN_USER', source: 'HUMAN_UI', requestId: randomUUID(), correlationId: randomUUID(), idempotencyKey: 'request-key', externalSubject: 'verified-human', ...patch });
const readContext = () => context({ idempotencyKey: '' });
const status = (value, code) => (error) => { assert.equal(error.getStatus(), value, JSON.stringify(error.getResponse?.())); if (code) assert.equal(error.getResponse().code, code); return true; };
const LINK = 'https://g.page/r/SyntheticDojo/review';
const settings = (patch = {}) => ({ reviewLink: LINK, smsText: 'Hi [First name], a review helps: [Review link]', emailSubject: 'A favor, [First name]?',
  emailBody: 'Hi [First name],\n\n[Review link]\n\nThanks', afterPromotion: true, afterClasses: null, channel: 'SMS_THEN_EMAIL', version: 1, ...patch });
const s1 = randomUUID(), s2 = randomUUID(), r1 = randomUUID();
const view = { settings: settings(), ready: [{ studentId: s1, studentName: 'Kid Synth', reason: 'PROMOTION', reasonAt: at, recipientName: 'Parent Synth', recipientIsStudent: false, channel: 'SMS' }],
  recent: [{ requestId: r1, studentId: s2, studentName: 'Adult Synth', outcome: 'QUEUED', reason: 'CLASSES', channel: 'EMAIL', createdAt: at, delivery: 'PENDING' }] };

function fixture(options = {}) {
  const queries = [];
  const answer = (name, fallback) => { const v = options[name] ?? fallback; return { rows: [{ data: typeof v === 'function' ? v() : v }] }; };
  const db = {
    async transaction(c, work, readOnly) {
      return work({ query: async (sql, args = []) => {
        queries.push({ sql, args, readOnly });
        if (/^SET LOCAL/.test(sql) || /set_config\('app\.hon_source','HUMAN_UI'/.test(sql)) return { rows: [] };
        if (options.error) throw options.error;
        if (/read_school_review_requests\(/.test(sql)) return answer('read', view);
        if (/save_school_review_request_settings\(/.test(sql)) return answer('save', { record: settings({ version: 2 }), replayed: false });
        if (/send_school_review_requests\(/.test(sql)) return answer('send', () => ({ record: { results: JSON.parse(args[1]).studentIds.map((id, i) => i === 0
          ? { studentId: id, outcome: 'QUEUED', channel: 'SMS', requestId: randomUUID() } : { studentId: id, outcome: 'NOT_READY' }) }, replayed: false }));
        if (/skip_school_review_request\(/.test(sql)) return answer('skip', () => ({ record: { studentId: JSON.parse(args[1]).studentId, requestId: r1, outcome: 'SKIPPED' }, replayed: false }));
        throw new Error('Unexpected SQL: ' + sql);
      } });
    },
    withTenantTransaction(c, work) { return this.transaction(c, work, false); },
    withTenantReadOnlyTransaction(c, work) { return this.transaction(c, work, true); },
  };
  return { db, queries };
}
const withSwitch = async (on, fn) => {
  const prior = process.env.HON_REVIEW_REQUEST_SEND_APPROVED;
  if (on) process.env.HON_REVIEW_REQUEST_SEND_APPROVED = 'true'; else delete process.env.HON_REVIEW_REQUEST_SEND_APPROVED;
  try { return await fn(); } finally { if (prior === undefined) delete process.env.HON_REVIEW_REQUEST_SEND_APPROVED; else process.env.HON_REVIEW_REQUEST_SEND_APPROVED = prior; }
};

test('templates, subject and link follow the database rules', () => {
  assert.equal(reviewRequestTemplateOk('Hi [First name]: [Review link]', 320), true);
  assert.equal(reviewRequestTemplateOk('Line one\n[Review link]', 320), true);
  for (const bad of ['No link', 'Hi [Name] [Review link]', ' [Review link]', '[Review link]\t', 'x'.repeat(320) + '[Review link]', '[Review link]\u0007']) assert.equal(reviewRequestTemplateOk(bad, 320), false, bad);
  assert.equal(reviewRequestSubjectOk('Hello [First name]'), true);
  for (const bad of ['Hi [Review link]', ' Hi', 'Hi\nthere', '', 'x'.repeat(121)]) assert.equal(reviewRequestSubjectOk(bad), false, bad);
  for (const ok of [LINK, 'https://search.google.com/local/writereview?placeid=ChIJ_abc', 'https://maps.app.goo.gl/AbC123', 'https://www.google.com/maps/place/x']) assert.equal(reviewRequestLinkOk(ok), true, ok);
  for (const bad of ['http://g.page/r/x', 'https://evil.example/r', 'https://g.page.evil.example/r', 'https://g.page/', 'https://g.page/r x', 'https://g.page/' + 'a'.repeat(300), 'javascript:alert(1)']) assert.equal(reviewRequestLinkOk(bad), false, bad);
  assert.equal(fillReviewRequest('Hi [First name] [First name]: [Review link]', 'Sam', LINK), `Hi Sam Sam: ${LINK}`);
});

test('0740: at most three of each placeholder, and only Google review or Maps links', () => {
  assert.equal(REVIEW_REQUEST_MAX_PLACEHOLDERS, 3);
  assert.equal(reviewRequestTemplateOk('[First name] [First name] [First name] [Review link] [Review link] [Review link]', 2000), true);
  assert.equal(reviewRequestTemplateOk('[Review link] [Review link] [Review link] [Review link]', 2000), false);
  assert.equal(reviewRequestTemplateOk('[First name] [First name] [First name] [First name] [Review link]', 2000), false);
  // The longest filled body still fits the queue's 4000 characters: 2000 + 3 x (300 - 13) + 3 x (60 - 12).
  assert.ok(2000 + 3 * (300 - '[Review link]'.length) + 3 * (60 - '[First name]'.length) <= 4000);
  for (const ok of ['https://google.com/maps?cid=123', 'https://g.page/SyntheticDojo/review', 'https://search.google.com/local/reviews?placeid=x']) assert.equal(reviewRequestLinkOk(ok), true, ok);
  for (const bad of ['https://www.google.com/url?q=https://evil.example/', 'https://google.com/url?q=x', 'https://www.google.com/search?q=dojo',
    'https://search.google.com/search?q=x', 'https://www.google.com/mapsx', 'https://maps.app.goo.gl/',
    'https://www.google.com/maps/../url?q=https://evil.example/', 'https://google.com/maps/%2e%2e/url?q=x', 'https://google.com/maps/%2E%2E/url?q=x', 'https://g.page/./r']) assert.equal(reviewRequestLinkOk(bad), false, bad);
});

test('inputs are strict', () => {
  const input = { ...settings(), expectedVersion: 0 }; delete input.version;
  assert.deepEqual(validateReviewRequestSettingsInput(input), input);
  for (const bad of [{ ...input, extra: 1 }, { ...input, afterClasses: 15 }, { ...input, channel: 'PUSH' }, { ...input, expectedVersion: -1 }, { ...input, reviewLink: 'https://x.test/' }, settings()]) {
    assert.throws(() => validateReviewRequestSettingsInput(bad));
  }
  const upper = s1.toUpperCase();
  assert.deepEqual(validateReviewRequestSendInput({ studentIds: [upper] }), { studentIds: [s1] });
  for (const bad of [{ studentIds: [] }, { studentIds: [s1, upper] }, { studentIds: ['x'] }, { studentIds: Array.from({ length: 51 }, randomUUID) }, { ids: [s1] }, null]) {
    assert.throws(() => validateReviewRequestSendInput(bad));
  }
  assert.deepEqual(validateReviewRequestSkipInput({ studentId: upper }), { studentId: s1 });
  assert.throws(() => validateReviewRequestSkipInput({ studentId: s1, more: 1 }));
});

test('receipts are verified', () => {
  assert.equal(verifyReviewRequestView({ ...view, sendEnabled: false }).ready.length, 1);
  assert.throws(() => verifyReviewRequestView({ ...view, sendEnabled: false, ready: [view.ready[0], view.ready[0]] }));
  assert.throws(() => verifyReviewRequestView({ ...view, sendEnabled: false, recent: [{ ...view.recent[0], outcome: 'SKIPPED' }] }));
  assert.throws(() => verifyReviewRequestView({ ...view, sendEnabled: false, settings: settings({ reviewLink: 'https://x.test/' }) }));
  assert.throws(() => verifyReviewRequestView({ ...view }));
  assert.throws(() => verifyReviewRequestSendResult({ results: [{ studentId: s2, outcome: 'NOT_READY' }] }, [s1]));
  assert.throws(() => verifyReviewRequestSendResult({ results: [{ studentId: s1, outcome: 'QUEUED', channel: 'SMS' }] }, [s1]));
});

test('the send switch is exact and off by default', () => {
  assert.equal(reviewRequestSendApproved({}), false);
  assert.equal(reviewRequestSendApproved({ HON_REVIEW_REQUEST_SEND_APPROVED: '1' }), false);
  assert.equal(reviewRequestSendApproved({ HON_REVIEW_REQUEST_SEND_APPROVED: 'TRUE' }), false);
  assert.equal(reviewRequestSendApproved({ HON_REVIEW_REQUEST_SEND_APPROVED: 'true' }), true);
});

test('read is a read-only call and reports the switch', async () => {
  const { db, queries } = fixture();
  const service = new SchoolReviewRequestsService(db);
  const off = await withSwitch(false, () => service.read(readContext()));
  assert.equal(off.sendEnabled, false);
  const on = await withSwitch(true, () => service.read(readContext()));
  assert.equal(on.sendEnabled, true);
  assert.ok(queries.filter(q => /read_school_review_requests/.test(q.sql)).every(q => q.readOnly));
  await assert.rejects(service.read(context()), status(403, 'SOCIAL_FORBIDDEN'));
});

test('sending is refused with no database call while the switch is off', async () => {
  const { db, queries } = fixture();
  const service = new SchoolReviewRequestsService(db);
  await withSwitch(false, () => assert.rejects(service.send(context(), { studentIds: [s1] }), status(503, 'REVIEW_REQUEST_SEND_NOT_ENABLED')));
  assert.equal(queries.length, 0);
  await withSwitch(true, () => assert.rejects(service.send(context(), { studentIds: [] }), status(400, 'REVIEW_REQUEST_INVALID')));
  assert.equal(queries.length, 0);
  const sent = await withSwitch(true, () => service.send(context(), { studentIds: [s1, s2] }));
  assert.deepEqual(sent.result.results.map(r => r.outcome), ['QUEUED', 'NOT_READY']);
  const call = queries.find(q => /send_school_review_requests/.test(q.sql));
  assert.deepEqual([JSON.parse(call.args[1]), call.args[2], call.readOnly], [{ studentIds: [s1, s2] }, 'request-key', false]);
});

test('commands need a human with a key; agents and delegated callers are refused before the database', async () => {
  const { db, queries } = fixture();
  const service = new SchoolReviewRequestsService(db);
  for (const patch of [{ idempotencyKey: '' }, { principalType: 'AGENT' }, { source: 'AGENT' }, { delegatedByPrincipalId: randomUUID() }, { actionRequestId: randomUUID() }]) {
    await assert.rejects(service.skip(context(patch), { studentId: s1 }), status(403, 'SOCIAL_FORBIDDEN'));
  }
  assert.equal(queries.length, 0);
  const skipped = await service.skip(context(), { studentId: s1 });
  assert.equal(skipped.result.outcome, 'SKIPPED');
  const saved = await service.saveSettings(context(), (({ version, ...rest }) => ({ ...rest, expectedVersion: 1 }))(settings()));
  assert.equal(saved.result.version, 2);
});

test('database refusals map to fixed answers and a bad receipt is never trusted', async () => {
  const cases = [['REVIEW_REQUEST_NO_LINK', '23514', 409], ['REVIEW_REQUEST_VERSION_CONFLICT', '40001', 409], ['REVIEW_REQUEST_NOT_FOUND', 'P0002', 404],
    ['SOCIAL_FORBIDDEN', '42501', 403], ['IDEMPOTENCY_KEY_REUSED', '23505', 409], ['something else', 'XX000', 503]];
  for (const [message, code, http] of cases) {
    const error = Object.assign(new Error(message), { code });
    const service = new SchoolReviewRequestsService(fixture({ error }).db);
    await withSwitch(true, () => assert.rejects(service.send(context(), { studentIds: [s1] }), status(http)));
  }
  const wrong = new SchoolReviewRequestsService(fixture({ skip: { record: { studentId: s2, requestId: r1, outcome: 'SKIPPED' }, replayed: false } }).db);
  await assert.rejects(wrong.skip(context(), { studentId: s1 }), /Unverified review request skip result/);
});
