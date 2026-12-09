const { test } = require('node:test');
const assert = require('node:assert/strict');
const { CommunicationProviderError } = require('../dist/communication/delivery/communication-provider.js');
const { ContactTaskEmailDispatcher, contactTaskEmailApproved } = require('../dist/communication/delivery/contact-task-dispatcher.js');
const { contactTaskHtml, contactTaskUrl, contactTaskOrigin } = require('../dist/communication/delivery/contact-task-email.js');

const PERSON = '33333333-3333-4333-8333-333333333333';
const mail = (n, over = {}) => ({ emailId: `00000000-0000-4000-8000-00000000000${n}`, leaseToken: `00000000-0000-4000-9000-00000000000${n}`,
  organizationId: '11111111-1111-4111-8111-111111111111', schoolId: '22222222-2222-4222-8222-222222222222', schoolName: 'Alpha Dojo',
  recipientAddress: `coach${n}@example.test`, subject: 'New task: Call back about trial', body: 'You have a new task.', attempt: 1,
  taskTitle: 'Call back about trial', contactName: 'Sam Lee', personId: PERSON, dueLocal: 'Jan 5, 2027 3:00 PM', priority: 'HIGH',
  assignedByName: 'Dana Owner', assistantLabel: null, ...over });

function store(batches) {
  const calls = { claim: [], record: [] };
  return { calls, isConfigured: () => true,
    claimContactTaskEmails: async (limit, lease) => { calls.claim.push([limit, lease]); return batches.shift() ?? []; },
    recordContactTaskEmailResult: async (id, token, outcome, provider) => { calls.record.push([id, token, outcome, provider]);
      return { status: { ACCEPTED: 'SENT', RETRYABLE: 'QUEUED', FAILED: 'FAILED', UNKNOWN: 'UNKNOWN' }[outcome], accepted: true }; } };
}
const email = (send, readiness = 'READY') => ({ channel: 'EMAIL', provider: 'FAKE', readiness: () => readiness, sent: [],
  async send(request) { this.sent.push(request); return send(request); } });

test('0769 task email: off unless HON_CONTACT_TASK_EMAIL_APPROVED is exactly "true"', async () => {
  assert.equal(contactTaskEmailApproved({}), false);
  assert.equal(contactTaskEmailApproved({ HON_CONTACT_TASK_EMAIL_APPROVED: 'TRUE' }), false);
  assert.equal(contactTaskEmailApproved({ HON_CONTACT_TASK_EMAIL_APPROVED: 'true' }), true);
  delete process.env.HON_CONTACT_TASK_EMAIL_APPROVED;
  const s = store([[mail(1)]]);
  const adapter = email(async () => ({ providerMessageId: 'x' }));
  assert.equal((await new ContactTaskEmailDispatcher(s, [adapter]).runOnce()).claimed, 0);
  assert.deepEqual([s.calls.claim.length, adapter.sent.length], [0, 0]);
});

test('0769 task email: sends each leased email as INTERNAL to the assignee, records every outcome', async () => {
  process.env.HON_CONTACT_TASK_EMAIL_APPROVED = 'true';
  process.env.HON_PUBLIC_ORIGIN = 'https://app.myhonos.com';
  try {
    const s = store([[mail(1), mail(2)], [mail(3)]]);
    let n = 0;
    const adapter = email(async (r) => {
      n += 1;
      if (n === 2) throw new CommunicationProviderError('RETRYABLE');
      if (n === 3) throw new Error('network lost');
      return { providerMessageId: `sg-${r.deliveryId.slice(-1)}` };
    });
    const sms = { channel: 'SMS', readiness: () => 'READY', send: async () => { throw new Error('never'); } };
    const summary = await new ContactTaskEmailDispatcher(s, [sms, adapter]).runOnce();
    assert.deepEqual(summary, { claimed: 3, sent: 1, retrying: 1, failed: 0, unknown: 1, lateResults: 0 });
    assert.deepEqual(s.calls.claim[0], [2, 60], 'batches of two inside a 60 second lease');
    const first = adapter.sent[0];
    assert.equal(first.purpose, 'INTERNAL');
    assert.equal(first.statusCallback, false);
    assert.equal(first.recipientAddress, 'coach1@example.test');
    assert.equal(first.subject, 'New task: Call back about trial');
    assert.equal(first.content, 'You have a new task.');
    assert.match(first.html, /href="https:\/\/app\.myhonos\.com\/staff\/people\?person=33333333-3333-4333-8333-333333333333&amp;tab=tasks"/);
    assert.deepEqual(s.calls.record.map((r) => r[2]), ['ACCEPTED', 'RETRYABLE', 'UNKNOWN'], 'an unexpected error is UNKNOWN, never resent');
    assert.deepEqual(s.calls.record[0], [mail(1).emailId, mail(1).leaseToken, 'ACCEPTED', 'sg-1']);
  } finally { delete process.env.HON_CONTACT_TASK_EMAIL_APPROVED; delete process.env.HON_PUBLIC_ORIGIN; }
});

test('0769 task email: nothing is claimed while email is not READY or the worker is not configured', async () => {
  process.env.HON_CONTACT_TASK_EMAIL_APPROVED = 'true';
  try {
    const s = store([[mail(1)]]);
    assert.equal((await new ContactTaskEmailDispatcher(s, [email(async () => ({ providerMessageId: 'x' }), 'CONFIGURATION_REQUIRED')]).runOnce()).claimed, 0);
    assert.equal(s.calls.claim.length, 0);
    const off = { ...store([[mail(1)]]), isConfigured: () => false };
    assert.equal((await new ContactTaskEmailDispatcher(off, [email(async () => ({ providerMessageId: 'x' }))]).runOnce()).claimed, 0);
  } finally { delete process.env.HON_CONTACT_TASK_EMAIL_APPROVED; }
});

test('0769 task email card: escapes every value, names an assistant, no button without a valid origin', () => {
  const html = contactTaskHtml({ ...mail(1), taskTitle: '<script>x</script>', contactName: 'A & B', assistantLabel: 'Claude' }, 'https://app.myhonos.com');
  assert.doesNotMatch(html, /<script>/);
  assert.match(html, /&lt;script&gt;x&lt;\/script&gt;/);
  assert.match(html, /A &amp; B/);
  assert.match(html, /Dana Owner \(through Claude\)/);
  assert.match(html, />High</);
  assert.match(html, /Open the contact/);
  const bare = contactTaskHtml({ ...mail(1), assignedByName: null, assistantLabel: null, dueLocal: null }, null);
  assert.doesNotMatch(bare, /Open the contact|Assigned by|<img/);
  assert.match(bare, /No due date/);
  assert.equal(contactTaskUrl('https://app.myhonos.com', 'not-a-uuid'), null);
  assert.equal(contactTaskOrigin('javascript:alert(1)'), null);
});
