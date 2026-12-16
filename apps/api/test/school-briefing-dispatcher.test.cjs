const { test } = require('node:test');
const assert = require('node:assert/strict');
const { CommunicationProviderError } = require('../dist/communication/delivery/communication-provider.js');
const { SchoolBriefingDispatcher } = require('../dist/communication/delivery/school-briefing-dispatcher.js');
const { SendGridEmailProvider } = require('../dist/communication/delivery/sendgrid-email-provider.js');
const { CommunicationDispatchScheduler } = require('../dist/communication/delivery/communication-dispatcher.js');
const { schoolBriefingHtml, schoolBriefingDashboardUrl, briefingDayText } = require('../dist/communication/delivery/school-briefing-email.js');

process.env.HON_SCHOOL_BRIEFING_SEND_APPROVED = 'true';

const issue = (n, over = {}) => ({ issueId: `00000000-0000-4000-8000-00000000000${n}`, leaseToken: `00000000-0000-4000-9000-00000000000${n}`,
  organizationId: '11111111-1111-4111-8111-111111111111', schoolId: '22222222-2222-4222-8222-222222222222', schoolName: 'Alpha Dojo',
  recipientAddress: `owner${n}@example.test`, subject: 'HON weekly briefing: Alpha Dojo', body: 'Counts only.', attempt: 1,
  kind: 'WEEKLY', sendDate: '2027-01-04', figures: [{ label: 'New leads in the last 24 hours', value: '2' }], ...over });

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
  assert.match(first.html, /Weekly briefing · week of Jan 4, 2027/);
  assert.match(first.html, /New leads in the last 24 hours<\/td><td[^>]*>2<\/td>/);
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

test('0756 briefing: nothing runs until the owner sets HON_SCHOOL_BRIEFING_SEND_APPROVED=true exactly', async () => {
  for (const value of [undefined, '', 'TRUE', '1', 'yes']) {
    if (value === undefined) delete process.env.HON_SCHOOL_BRIEFING_SEND_APPROVED; else process.env.HON_SCHOOL_BRIEFING_SEND_APPROVED = value;
    const s = store([[issue(1)]]);
    const adapter = email(async () => ({ providerMessageId: 'x' }));
    assert.equal((await new SchoolBriefingDispatcher(s, [adapter]).runOnce()).claimed, 0, String(value));
    assert.deepEqual([s.calls.queue.length, s.calls.claim.length, adapter.sent.length], [0, 0, 0], String(value));
  }
  process.env.HON_SCHOOL_BRIEFING_SEND_APPROVED = 'true';
});

test('0756 briefing: a briefing error does not stop the school posts in the same tick', async () => {
  let posts = 0;
  const scheduler = new CommunicationDispatchScheduler(
    { runOnce: async () => ({ claimed: 0 }) }, { runOnce: async () => ({ claimed: 0 }) },
    { runOnce: async () => { posts += 1; return { claimed: 0 }; } }, { runOnce: async () => { throw new Error('database gone'); } });
  await scheduler.tick();
  assert.equal(posts, 1);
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

test('0756 briefing: the daily card names the day it covers, escapes every value and links the dashboard only for a valid origin', () => {
  assert.equal(briefingDayText('2027-01-05', 1), 'Jan 4, 2027');
  assert.equal(briefingDayText('2027-03-01', 1), 'Feb 28, 2027');
  assert.equal(schoolBriefingDashboardUrl('https://app.myhonos.com'), 'https://app.myhonos.com/staff/dashboard');
  for (const bad of [undefined, '', 'http://evil.example', 'https://a.example/path', 'javascript:alert(1)']) assert.equal(schoolBriefingDashboardUrl(bad), null, String(bad));
  const html = schoolBriefingHtml({ kind: 'DAILY', sendDate: '2027-01-05', schoolName: 'Ideal <Martial> & Arts',
    figures: [{ label: 'New leads', value: '3' }, { label: 'Revenue', value: '$1,234.50' }, { label: 'Open "tasks"', value: '0' }] }, 'https://app.myhonos.com/staff/dashboard');
  assert.match(html, /Daily summary · Jan 4, 2027/);
  assert.match(html, /Ideal &lt;Martial&gt; &amp; Arts/);
  assert.match(html, /Open &quot;tasks&quot;/);
  assert.match(html, /\$1,234\.50/);
  assert.match(html, /href="https:\/\/app\.myhonos\.com\/staff\/dashboard"[^>]*>View your dashboard/);
  assert.match(html, /Email me daily/);
  assert.match(html, /<img src="https:\/\/app\.myhonos\.com\/brand\/icon-192\.png"/, 'the HON mark from the site');
  assert.match(html, /background:#071426/, 'HON navy');
  assert.doesNotMatch(schoolBriefingHtml({ kind: 'DAILY', sendDate: '2027-01-05', schoolName: 'A', figures: [{ label: 'x', value: '1' }] }, null), /View your dashboard/);
});

test('0756 briefing: SendGrid carries the briefing card as the HTML part of an INTERNAL email, and a daily subject passes', () => {
  const sg = new SendGridEmailProvider(() => ({ SENDGRID_API_KEY: 'k', HON_EMAIL_FROM: 'hello@hon.example', HON_EMAIL_SEND_APPROVED: 'true' }));
  const body = sg.requestBody({ deliveryId: issue(1).issueId, messageId: issue(1).issueId, organizationId: issue(1).organizationId, schoolId: issue(1).schoolId,
    channel: 'EMAIL', recipientAddress: 'owner1@example.test', content: 'Daily summary.', subject: 'Daily summary, Jan 4, 2027: Alpha Dojo', schoolName: 'Alpha Dojo',
    attempt: 1, purpose: 'INTERNAL', statusCallback: false, html: '<p>card</p>' });
  assert.equal(body.subject, 'Daily summary, Jan 4, 2027: Alpha Dojo');
  assert.deepEqual(body.content, [{ type: 'text/plain', value: 'Daily summary.' }, { type: 'text/html', value: '<p>card</p>' }]);
  const school = sg.requestBody({ deliveryId: issue(1).issueId, messageId: issue(1).issueId, organizationId: issue(1).organizationId, schoolId: issue(1).schoolId,
    channel: 'EMAIL', recipientAddress: 'owner1@example.test', content: 'Hi', schoolName: 'Alpha Dojo', attempt: 1, html: '<p>never</p>' });
  assert.deepEqual(school.content.map((c) => c.type), ['text/plain', 'text/html']);
  assert.ok(!school.content[1].value.includes('never'), 'a school email never takes a caller HTML part (0792: its own words as HTML instead)');
});
