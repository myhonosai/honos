const { test } = require('node:test');
const assert = require('node:assert/strict');
const { CommunicationProviderError } = require('../dist/communication/delivery/communication-provider.js');
const { StaffAlertEmailDispatcher, staffAlertEmailApproved } = require('../dist/communication/delivery/staff-alert-dispatcher.js');
const { staffAlertHtml, staffAlertUrl, staffAlertOrigin } = require('../dist/communication/delivery/staff-alert-email.js');

const PERSON = '33333333-3333-4333-8333-333333333333';
const CONVO = '44444444-4444-4444-8444-444444444444';
const mail = (n, over = {}) => ({ emailId: `00000000-0000-4000-8000-00000000000${n}`, leaseToken: `00000000-0000-4000-9000-00000000000${n}`,
  organizationId: '11111111-1111-4111-8111-111111111111', schoolId: '22222222-2222-4222-8222-222222222222', schoolName: 'Alpha Dojo',
  recipientAddress: `coach${n}@example.test`, subject: 'New lead: Sam Lee', body: 'A new lead came in.', attempt: 1,
  kind: 'NEW_LEAD', contactName: 'Sam Lee', sourceLabel: 'Website form', preview: null, openPath: `/staff/people?person=${PERSON}`, ...over });

function store(batches) {
  const calls = { claim: [], record: [] };
  return { calls, isConfigured: () => true,
    claimStaffAlertEmails: async (limit, lease) => { calls.claim.push([limit, lease]); return batches.shift() ?? []; },
    recordStaffAlertEmailResult: async (id, token, outcome, provider) => { calls.record.push([id, token, outcome, provider]);
      return { status: { ACCEPTED: 'SENT', RETRYABLE: 'QUEUED', FAILED: 'FAILED', UNKNOWN: 'UNKNOWN' }[outcome], accepted: true }; } };
}
const email = (send, readiness = 'READY') => ({ channel: 'EMAIL', provider: 'FAKE', readiness: () => readiness, sent: [],
  async send(request) { this.sent.push(request); return send(request); } });

test('0780 staff alerts: off unless HON_STAFF_ALERT_EMAIL_APPROVED is exactly "true"', async () => {
  assert.equal(staffAlertEmailApproved({}), false);
  assert.equal(staffAlertEmailApproved({ HON_STAFF_ALERT_EMAIL_APPROVED: 'TRUE' }), false);
  assert.equal(staffAlertEmailApproved({ HON_STAFF_ALERT_EMAIL_APPROVED: 'true' }), true);
  delete process.env.HON_STAFF_ALERT_EMAIL_APPROVED;
  const s = store([[mail(1)]]);
  const adapter = email(async () => ({ providerMessageId: 'x' }));
  assert.equal((await new StaffAlertEmailDispatcher(s, [adapter]).runOnce()).claimed, 0);
  assert.deepEqual([s.calls.claim.length, adapter.sent.length], [0, 0]);
});

test('0780 staff alerts: sends each leased alert as INTERNAL, records every outcome, unexpected errors are UNKNOWN', async () => {
  process.env.HON_STAFF_ALERT_EMAIL_APPROVED = 'true';
  process.env.HON_PUBLIC_ORIGIN = 'https://app.myhonos.com';
  try {
    const s = store([[mail(1), mail(2, { kind: 'NEW_MESSAGE', subject: 'New text from Sam Lee', sourceLabel: 'Text', preview: 'Do you have classes Saturday?', openPath: `/staff/texts?conversation=${CONVO}` })], [mail(3)]]);
    let n = 0;
    const adapter = email(async (r) => {
      n += 1;
      if (n === 2) throw new CommunicationProviderError('RETRYABLE');
      if (n === 3) throw new Error('network lost');
      return { providerMessageId: `sg-${r.deliveryId.slice(-1)}` };
    });
    const sms = { channel: 'SMS', readiness: () => 'READY', send: async () => { throw new Error('never'); } };
    const summary = await new StaffAlertEmailDispatcher(s, [sms, adapter]).runOnce();
    assert.deepEqual(summary, { claimed: 3, sent: 1, retrying: 1, failed: 0, unknown: 1, lateResults: 0 });
    assert.deepEqual(s.calls.claim[0], [5, 60], 'batches of five inside a 60 second lease');
    const [first, second] = adapter.sent;
    assert.equal(first.purpose, 'INTERNAL');
    assert.equal(first.statusCallback, false);
    assert.equal(first.recipientAddress, 'coach1@example.test');
    assert.equal(first.subject, 'New lead: Sam Lee');
    assert.equal(first.content, 'A new lead came in.');
    assert.match(first.html, new RegExp(`href="https://app\\.myhonos\\.com/staff/people\\?person=${PERSON}"`));
    assert.match(first.html, /Open the lead/);
    assert.match(second.html, new RegExp(`href="https://app\\.myhonos\\.com/staff/texts\\?conversation=${CONVO}"`));
    assert.match(second.html, /Reply in HON/);
    assert.match(second.html, /Do you have classes Saturday\?/);
    assert.deepEqual(s.calls.record.map((r) => r[2]), ['ACCEPTED', 'RETRYABLE', 'UNKNOWN']);
    assert.deepEqual(s.calls.record[0], [mail(1).emailId, mail(1).leaseToken, 'ACCEPTED', 'sg-1']);
  } finally { delete process.env.HON_STAFF_ALERT_EMAIL_APPROVED; delete process.env.HON_PUBLIC_ORIGIN; }
});

test('0780 staff alerts: never claims more than the run limit', async () => {
  process.env.HON_STAFF_ALERT_EMAIL_APPROVED = 'true';
  try {
    const s = store([[mail(1), mail(2), mail(3), mail(4), mail(5)], [mail(6), mail(7)], [mail(8)]]);
    const summary = await new StaffAlertEmailDispatcher(s, [email(async () => ({ providerMessageId: 'x' }))]).runOnce(7);
    assert.equal(summary.claimed, 7);
    assert.deepEqual(s.calls.claim.map((c) => c[0]), [5, 2]);
  } finally { delete process.env.HON_STAFF_ALERT_EMAIL_APPROVED; }
});

test('0780 staff alerts: nothing is claimed while email is not READY or the worker is not configured', async () => {
  process.env.HON_STAFF_ALERT_EMAIL_APPROVED = 'true';
  try {
    const s = store([[mail(1)]]);
    assert.equal((await new StaffAlertEmailDispatcher(s, [email(async () => ({ providerMessageId: 'x' }), 'CONFIGURATION_REQUIRED')]).runOnce()).claimed, 0);
    assert.equal(s.calls.claim.length, 0);
    const off = { ...store([[mail(1)]]), isConfigured: () => false };
    assert.equal((await new StaffAlertEmailDispatcher(off, [email(async () => ({ providerMessageId: 'x' }))]).runOnce()).claimed, 0);
  } finally { delete process.env.HON_STAFF_ALERT_EMAIL_APPROVED; }
});

test('0780 staff alert card: escapes every value, links only the two fixed paths, no button without a valid origin', () => {
  const html = staffAlertHtml({ kind: 'NEW_LEAD', schoolName: 'A & B Dojo', contactName: '<script>x</script>', sourceLabel: 'Website form', preview: null, openPath: `/staff/people?person=${PERSON}` }, 'https://app.myhonos.com');
  assert.doesNotMatch(html, /<script>/);
  assert.match(html, /&lt;script&gt;x&lt;\/script&gt;/);
  assert.match(html, /A &amp; B Dojo/);
  const chat = staffAlertHtml({ kind: 'NEW_MESSAGE', schoolName: 'Alpha', contactName: 'Sam', sourceLabel: 'Website chat', preview: 'hi', openPath: `/staff/texts?conversation=${CONVO}` }, null);
  assert.match(chat, /New website chat from Sam/);
  assert.doesNotMatch(chat, /Reply in HON|<img/);
  assert.equal(staffAlertUrl('https://app.myhonos.com', '/staff/people?person=not-a-uuid'), null);
  assert.equal(staffAlertUrl('https://app.myhonos.com', `/staff/people?person=${PERSON}&next=https://evil.test`), null);
  assert.equal(staffAlertUrl('https://app.myhonos.com', `https://evil.test/staff/people?person=${PERSON}`), null);
  assert.equal(staffAlertOrigin('javascript:alert(1)'), null);
});

test('0795 staff alert cards: booking, failed payment, expiring membership and promotion say what happened and link only fixed paths', () => {
  const origin = 'https://app.myhonos.com';
  const booking = staffAlertHtml({ kind: 'NEW_BOOKING', schoolName: 'Alpha', contactName: 'Mia Lopez', sourceLabel: 'Kids <Karate>', preview: 'Monday, December 21 at 5:00 PM', openPath: '/staff/schedule' }, origin);
  assert.match(booking, /New booking: Mia Lopez/);
  assert.match(booking, /Kids &lt;Karate&gt;/);
  assert.match(booking, /href="https:\/\/app\.myhonos\.com\/staff\/schedule"/);
  assert.match(booking, /Open the schedule/);
  assert.match(booking, /new booking alerts are on/);
  const payment = staffAlertHtml({ kind: 'PAYMENT_FAILED', schoolName: 'Alpha', contactName: 'Dana Payer', sourceLabel: 'Card declined', preview: '$120.00', openPath: '/staff/billing/autopay' }, origin);
  assert.match(payment, /Payment failed: Dana Payer/);
  assert.match(payment, /\$120\.00/);
  assert.match(payment, /href="https:\/\/app\.myhonos\.com\/staff\/billing\/autopay"/);
  const expiring = staffAlertHtml({ kind: 'MEMBERSHIP_EXPIRING', schoolName: 'Alpha', contactName: 'Ava', sourceLabel: 'Black Belt Club', preview: 'Ends Friday, December 18', openPath: `/staff/people?person=${PERSON}` }, origin);
  assert.match(expiring, /Membership ending soon: Ava/);
  assert.match(expiring, />Friday, December 18</);
  const promo = staffAlertHtml({ kind: 'PROMOTION', schoolName: 'Alpha', contactName: 'Leo Kim', sourceLabel: 'Yellow', preview: 'Was White', openPath: `/staff/people?person=${PERSON}` }, origin);
  assert.match(promo, /Promoted: Leo Kim/);
  assert.match(promo, />White</);
  assert.match(promo, /promotion alerts are on/);
  for (const bad of ['/staff/schedule/../hq', '/staff/schedule?x=1', '/staff/billing/autopay/x', '/staff/billing'])
    assert.equal(staffAlertUrl(origin, bad), null, bad);
});
