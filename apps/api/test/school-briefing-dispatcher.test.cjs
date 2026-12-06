const { test } = require('node:test');
const assert = require('node:assert/strict');
const { CommunicationProviderError } = require('../dist/communication/delivery/communication-provider.js');
const { SchoolBriefingDispatcher } = require('../dist/communication/delivery/school-briefing-dispatcher.js');
const { SendGridEmailProvider } = require('../dist/communication/delivery/sendgrid-email-provider.js');

const issue = (n, over = {}) => ({ issueId: `00000000-0000-4000-8000-00000000000${n}`, leaseToken: `00000000-0000-4000-9000-00000000000${n}`,
  organizationId: '11111111-1111-4111-8111-111111111111', schoolId: '22222222-2222-4222-8222-222222222222', schoolName: 'Alpha Dojo',
  recipientAddress: `owner${n}@example.test`, subject: 'HON weekly briefing: Alpha Dojo', body: 'Counts only.', attempt: 1, ...over });

function store(batches, statuses = {}, queued = { queued: 2, skipped: 1, busy: false }) {
  const calls = { queue: [], claim: [], record: [] };
  return { calls, isConfigured: () => true,
    queueSchoolBriefings: async (limit) => { calls.queue.push(limit); return queued; },
    claimSchoolBriefings: async (limit, lease) => { calls.claim.push([limit, lease]); return batches.shift() ?? []; },
    recordSchoolBriefingResult: async (id, token, outcome, provider) => { calls.record.push([id, token, outcome, provider]);
      return statuses[id] ?? { status: { ACCEPTED: 'SENT', RETRYABLE: 'QUEUED', FAILED: 'FAILED', UNKNOWN: 'UNKNOWN' }[outcome], accepted: true }; } };
}
const email = (send, readiness = 'READY') => ({ channel: 'EMAIL', provider: 'FAKE', readiness: () => readiness, sent: [],
  async send(request) { this.sent.push(request); return send(request); } });

test('0756 briefing: queues, then sends each leased briefing as an INTERNAL email to the account address, and records the result', async () => {
  const s = store([[issue(1), issue(2)], [issue(3)]]);
  let n = 0;
  const adapter = email(async (r) => {
    n += 1;
    if (n === 2) throw new CommunicationProviderError('RETRYABLE');
    if (n === 3) throw new Error('network lost');
    return { providerMessageId: `sg-${r.deliveryId.slice(-1)}` };
  });
  const sms = { channel: 'SMS', readiness: () => 'READY', send: async () => { throw new Error('never'); } };
  const summary = await new SchoolBriefingDispatcher(s, [sms, adapter]).runOnce();
  assert.deepEqual(summary, { queued: 2, skipped: 1, claimed: 3, sent: 1, retrying: 1, failed: 0, unknown: 1, lateResults: 0 });
  assert.deepEqual(s.calls.queue, [100]);
  assert.deepEqual(s.calls.claim[0], [2, 60], 'batches of two inside a 60 second lease');
  const first = adapter.sent[0];
  assert.equal(first.channel, 'EMAIL');
  assert.equal(first.purpose, 'INTERNAL', 'the school receipt webhooks ignore it');
  assert.equal(first.recipientAddress, 'owner1@example.test');
  assert.equal(first.subject, 'HON weekly briefing: Alpha Dojo');
  assert.equal(first.content, 'Counts only.');
  assert.equal(first.statusCallback, false);
  assert.equal(first.origin, undefined, 'never an HQ send');
  assert.deepEqual(s.calls.record.map((r) => r[2]), ['ACCEPTED', 'RETRYABLE', 'UNKNOWN'], 'an unexpected error is UNKNOWN, never resent');
  assert.deepEqual(s.calls.record[0], [issue(1).issueId, issue(1).leaseToken, 'ACCEPTED', 'sg-1']);
});

test('0756 briefing: nothing is queued or claimed while email is not READY or the worker is not configured', async () => {
  const s = store([[issue(1)]]);
  assert.equal((await new SchoolBriefingDispatcher(s, [email(async () => ({ providerMessageId: 'x' }), 'CONFIGURATION_REQUIRED')]).runOnce()).claimed, 0);
  assert.deepEqual([s.calls.queue.length, s.calls.claim.length], [0, 0]);
  const off = { ...store([[issue(1)]]), isConfigured: () => false };
  assert.equal((await new SchoolBriefingDispatcher(off, [email(async () => ({ providerMessageId: 'x' }))]).runOnce()).claimed, 0);
});

test('0756 briefing: a late answer is counted, and the claim limit is respected', async () => {
  const s = store([[issue(1), issue(2)], [issue(3), issue(4)]], { [issue(1).issueId]: { status: 'UNKNOWN', accepted: false } });
  const summary = await new SchoolBriefingDispatcher(s, [email(async () => ({ providerMessageId: 'sg' }))]).runOnce(3);
  assert.equal(summary.lateResults, 1);
  assert.equal(summary.claimed, 4, 'the second batch asks for at most the remainder');
  assert.deepEqual(s.calls.claim.map((c) => c[0]), [2, 1]);
});

test('0756 briefing: SendGrid sends it from "<school> via HON" with the briefing subject and the INTERNAL tag, untracked', () => {
  const sg = new SendGridEmailProvider(() => ({ SENDGRID_API_KEY: 'k', HON_EMAIL_FROM: 'hello@hon.example', HON_EMAIL_SEND_APPROVED: 'true' }));
  const body = sg.requestBody({ deliveryId: issue(1).issueId, messageId: issue(1).issueId, organizationId: issue(1).organizationId, schoolId: issue(1).schoolId,
    channel: 'EMAIL', recipientAddress: 'owner1@example.test', content: 'Counts only.', subject: 'HON weekly briefing: Alpha Dojo', schoolName: 'Alpha Dojo',
    attempt: 1, purpose: 'INTERNAL', statusCallback: false });
  assert.equal(body.subject, 'HON weekly briefing: Alpha Dojo');
  assert.deepEqual(body.from, { email: 'hello@hon.example', name: 'Alpha Dojo via HON' });
  assert.equal(body.personalizations[0].custom_args.hon_purpose, 'INTERNAL');
  assert.equal(body.tracking_settings.open_tracking.enable, false);
  assert.deepEqual(body.content, [{ type: 'text/plain', value: 'Counts only.' }]);
});
