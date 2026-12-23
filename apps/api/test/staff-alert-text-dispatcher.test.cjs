const { test } = require('node:test');
const assert = require('node:assert/strict');
const { CommunicationProviderError } = require('../dist/communication/delivery/communication-provider.js');
const { StaffAlertTextDispatcher, staffAlertTextApproved } = require('../dist/communication/delivery/staff-alert-text-dispatcher.js');

const PERSON = '33333333-3333-4333-8333-333333333333';
const text = (n, over = {}) => ({ textId: `00000000-0000-4000-8000-00000000000${n}`, leaseToken: `00000000-0000-4000-9000-00000000000${n}`,
  organizationId: '11111111-1111-4111-8111-111111111111', schoolId: '22222222-2222-4222-8222-222222222222', schoolName: 'Alpha Dojo',
  recipientAddress: `+1555555010${n}`, senderServiceId: 'MG0000000000000000000000000000000a', attempt: 1, kind: 'NEW_LEAD',
  body: 'HON: New lead at Alpha Dojo: Jane D. (Website form). Reply fast:', openPath: `/staff/people?person=${PERSON}`, ...over });

function store(batches) {
  const calls = { claim: [], record: [] };
  return { calls, isConfigured: () => true,
    claimStaffAlertTexts: async (limit, lease) => { calls.claim.push([limit, lease]); return batches.shift() ?? []; },
    recordStaffAlertTextResult: async (id, token, outcome, provider) => { calls.record.push([id, token, outcome, provider]);
      return { status: { ACCEPTED: 'SENT', RETRYABLE: 'QUEUED', FAILED: 'FAILED', UNKNOWN: 'UNKNOWN' }[outcome], accepted: true }; } };
}
const sms = (send, readiness = 'READY') => ({ channel: 'SMS', provider: 'FAKE', readiness: () => readiness, sent: [],
  async send(request) { this.sent.push(request); return send(request); } });

test('0820 staff alert texts: off unless HON_STAFF_ALERT_TEXT_APPROVED is exactly "true", and only with a READY SMS adapter', async () => {
  assert.equal(staffAlertTextApproved({}), false);
  assert.equal(staffAlertTextApproved({ HON_STAFF_ALERT_TEXT_APPROVED: 'TRUE' }), false);
  assert.equal(staffAlertTextApproved({ HON_STAFF_ALERT_EMAIL_APPROVED: 'true' }), false, 'the email switch does not turn texts on');
  assert.equal(staffAlertTextApproved({ HON_STAFF_ALERT_TEXT_APPROVED: 'true' }), true);
  delete process.env.HON_STAFF_ALERT_TEXT_APPROVED;
  const off = store([[text(1)]]);
  const adapter = sms(async () => ({ providerMessageId: 'x' }));
  assert.equal((await new StaffAlertTextDispatcher(off, [adapter]).runOnce()).claimed, 0);
  assert.deepEqual([off.calls.claim.length, adapter.sent.length], [0, 0]);
  process.env.HON_STAFF_ALERT_TEXT_APPROVED = 'true';
  try {
    const notReady = store([[text(1)]]);
    const email = { channel: 'EMAIL', readiness: () => 'READY', send: async () => { throw new Error('never'); } };
    assert.equal((await new StaffAlertTextDispatcher(notReady, [email, sms(async () => ({}), 'NOT_CONFIGURED')]).runOnce()).claimed, 0);
    assert.equal(notReady.calls.claim.length, 0, 'nothing is claimed while no SMS adapter is READY');
  } finally { delete process.env.HON_STAFF_ALERT_TEXT_APPROVED; }
});

test('0820 staff alert texts: sends from the school sender with the HON link, records every outcome, unexpected errors are UNKNOWN', async () => {
  process.env.HON_STAFF_ALERT_TEXT_APPROVED = 'true';
  process.env.HON_PUBLIC_ORIGIN = 'https://app.myhonos.com';
  try {
    const s = store([[text(1), text(2, { kind: 'VERIFY', openPath: null, body: 'HON: Your Alpha Dojo alert code is 123456. It expires in 10 minutes.' })],
      [text(3, { kind: 'NO_REPLY', body: 'HON: Nobody has answered Jane D. yet (Website form, 11 min ago) at Alpha Dojo.' })]]);
    let n = 0;
    const adapter = sms(async (r) => {
      n += 1;
      if (n === 2) throw new CommunicationProviderError('RETRYABLE');
      if (n === 3) throw new Error('network lost');
      return { providerMessageId: `SM${r.deliveryId.slice(-1)}` };
    });
    const summary = await new StaffAlertTextDispatcher(s, [adapter]).runOnce();
    assert.deepEqual(summary, { claimed: 3, sent: 1, retrying: 1, failed: 0, unknown: 1, lateResults: 0 });
    assert.deepEqual(s.calls.claim[0], [2, 60], 'batches of two inside a 60 second lease');
    const [lead, code, noReply] = adapter.sent;
    assert.equal(lead.channel, 'SMS');
    assert.equal(lead.statusCallback, false);
    assert.equal(lead.senderServiceId, 'MG0000000000000000000000000000000a');
    assert.equal(lead.recipientAddress, '+15555550101');
    assert.equal(lead.content, `HON: New lead at Alpha Dojo: Jane D. (Website form). Reply fast: https://app.myhonos.com/staff/people?person=${PERSON}`);
    assert.equal(code.content, 'HON: Your Alpha Dojo alert code is 123456. It expires in 10 minutes.', 'a code text has no link');
    assert.match(noReply.content, new RegExp(`at Alpha Dojo\\. https://app\\.myhonos\\.com/staff/people\\?person=${PERSON}$`));
    assert.deepEqual(s.calls.record.map((r) => r[2]), ['ACCEPTED', 'RETRYABLE', 'UNKNOWN']);
    assert.deepEqual(s.calls.record[0], [text(1).textId, text(1).leaseToken, 'ACCEPTED', 'SM1']);
  } finally { delete process.env.HON_STAFF_ALERT_TEXT_APPROVED; delete process.env.HON_PUBLIC_ORIGIN; }
});

test('0820 staff alert texts: no valid origin or an unexpected path means no link; a late result is counted', async () => {
  process.env.HON_STAFF_ALERT_TEXT_APPROVED = 'true';
  delete process.env.HON_PUBLIC_ORIGIN;
  try {
    const s = store([[text(1), text(2, { openPath: 'https://evil.example/x' })]]);
    s.recordStaffAlertTextResult = async () => ({ status: 'UNKNOWN', accepted: false });
    const adapter = sms(async () => ({ providerMessageId: 'SM1' }));
    const summary = await new StaffAlertTextDispatcher(s, [adapter]).runOnce();
    assert.equal(summary.lateResults, 2);
    assert.equal(adapter.sent[0].content, text(1).body);
    process.env.HON_PUBLIC_ORIGIN = 'https://app.myhonos.com';
    const s2 = store([[text(2, { openPath: 'https://evil.example/x' })]]);
    const a2 = sms(async () => ({ providerMessageId: 'SM2' }));
    await new StaffAlertTextDispatcher(s2, [a2]).runOnce();
    assert.equal(a2.sent[0].content, text(2).body);
  } finally { delete process.env.HON_STAFF_ALERT_TEXT_APPROVED; delete process.env.HON_PUBLIC_ORIGIN; }
});
