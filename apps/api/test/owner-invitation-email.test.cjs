const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID, randomBytes } = require('node:crypto');
const { SchoolOwnerInvitationService } = require('../dist/accounts/school-owner-invitation.service.js');
const { ownerInvitationEmail } = require('../dist/accounts/owner-invitation-email.js');
const { CommunicationProviderError } = require('../dist/communication/delivery/communication-provider.js');
const c = require('@hon/contracts');

// HQ "Email the invitation" for school-owner (and whole-organization owner) invitations.
const ids = { invitationId: randomUUID(), organizationId: randomUUID(), schoolId: randomUUID() };
const token = randomBytes(32).toString('base64url');
const later = new Date(Date.now() + 3600_000).toISOString();
const row = (over = {}) => ({ ...ids, email: 'owner@example.invalid', expiresAt: later, status: 'PENDING', ...over });
const body = (over = {}) => ({ schoolId: ids.schoolId, invitationId: ids.invitationId, token, ...over });
const req = () => ({ honIdentity: { externalSubject: 'oidc:fixture:hq-' + randomUUID() }, headers: {}, res: { setHeader() {} } });
const adapter = (send, readiness = 'READY') => ({ provider: 'FAKE', channel: 'EMAIL', readiness: () => readiness, send });
async function withOrigin(value, work) { const saved = process.env.HON_PUBLIC_ORIGIN; if (value === undefined) delete process.env.HON_PUBLIC_ORIGIN; else process.env.HON_PUBLIC_ORIGIN = value;
  try { return await work(); } finally { if (saved === undefined) delete process.env.HON_PUBLIC_ORIGIN; else process.env.HON_PUBLIC_ORIGIN = saved; } }

test('the owner email has one button to the fixed page with the invitation in the fragment only', () => {
  const mail = ownerInvitationEmail({ origin: 'https://app.hon.example', invitationId: ids.invitationId, token, expiresAt: '2026-12-10T03:00:00.000Z' });
  assert.equal(mail.link, `https://app.hon.example/owner-invite#i=${ids.invitationId}&c=${token}`);
  assert.equal(new URL(mail.link).search, '');
  assert.equal(mail.html.split('<a href=').length, 2);
  assert(mail.text.includes(mail.link) && mail.text.includes('December 10, 2026') && mail.text.includes('Accept my owner invitation'));
  assert(!/[\r\n]/.test(mail.subject));
  assert.throws(() => c.ownerInviteLink('https://app.hon.example', ids.invitationId, 'short'));
});

test('email input is closed: no address or extra field can be supplied', () => {
  assert.deepEqual(c.validateOwnerInvitationEmailInput(body()), body());
  for (const patch of [{ email: 'other@example.invalid' }, { token: 'short' }, { schoolId: 'x' }, { invitationId: undefined }, { scope: 'GROUP' }])
    assert.throws(() => c.validateOwnerInvitationEmailInput({ ...body(), ...patch }));
  assert.throws(() => c.validateOwnerInvitationEmailReceipt({ invitationId: ids.invitationId, email: 'owner@example.invalid', delivery: 'QUEUED' }));
});

test('nothing is read or sent while email sending is off or the public origin is missing', async () => {
  for (const [adapters, origin] of [[[], 'https://app.hon.example'], [[adapter(async () => { throw new Error('never'); }, 'CONFIGURATION_REQUIRED')], 'https://app.hon.example'],
    [[adapter(async () => { throw new Error('never'); })], undefined]]) {
    const calls = [], service = new SchoolOwnerInvitationService({ callSchoolAccount: async (...a) => { calls.push(a); return [row()]; } }, adapters);
    await withOrigin(origin, () => assert.rejects(() => service.email(req(), body(), randomUUID()), e => e.status === 503 && e.response.code === 'ACCOUNT_EMAIL_OFF'));
    assert.equal(calls.length, 0);
  }
});

test('the HQ-owner invitation read decides the invitation and the only address; the token rides only inside the link', async () => {
  const calls = [], sends = [], key = randomUUID(), identity = req();
  const service = new SchoolOwnerInvitationService({ callSchoolAccount: async (...a) => { calls.push(a); return [row({ invitationId: randomUUID(), email: 'someone@example.invalid' }), row()]; } },
    [adapter(async r => { sends.push(r); return { providerMessageId: 'x', sentAs: 'EMAIL' }; })]);
  const receipt = await withOrigin('https://app.hon.example', () => service.email(identity, body(), key));
  assert.deepEqual(receipt, { invitationId: ids.invitationId, email: 'owner@example.invalid', delivery: 'SENT' });
  assert.deepEqual(calls, [['list', [identity.honIdentity.externalSubject, ids.schoolId]]]);
  assert.equal(sends.length, 1);
  assert.equal(sends[0].recipientAddress, 'owner@example.invalid'); assert.equal(sends[0].purpose, 'ACCOUNT'); assert.equal(sends[0].deliveryId, key);
  assert(sends[0].html.includes(`#i=${ids.invitationId}&amp;c=${token}`));
});

test('only a pending, unexpired invitation of that school is emailed; refusals and provider outcomes map', async () => {
  for (const rows of [[], [row({ status: 'ACCEPTED' })], [row({ status: 'REVOKED' })], [row({ expiresAt: new Date(Date.now() - 1000).toISOString() })]]) {
    const sends = [], service = new SchoolOwnerInvitationService({ callSchoolAccount: async () => rows }, [adapter(async r => { sends.push(r); })]);
    await withOrigin('https://app.hon.example', () => assert.rejects(() => service.email(req(), body(), randomUUID()), e => e.status === 404));
    assert.equal(sends.length, 0);
  }
  const denied = new SchoolOwnerInvitationService({ callSchoolAccount: async () => { throw Object.assign(new Error('x'), { code: '42501' }); } }, [adapter(async () => {})]);
  await withOrigin('https://app.hon.example', () => assert.rejects(() => denied.email(req(), body(), randomUUID()), e => e.status === 403));
  for (const [error, delivery] of [[new CommunicationProviderError('FAILED'), 'NOT_SENT'], [new CommunicationProviderError('RETRYABLE'), 'NOT_SENT'], [new Error('boom'), 'UNKNOWN']]) {
    const service = new SchoolOwnerInvitationService({ callSchoolAccount: async () => [row()] }, [adapter(async () => { throw error; })]);
    assert.equal((await withOrigin('https://app.hon.example', () => service.email(req(), body(), randomUUID()))).delivery, delivery);
  }
  await assert.rejects(() => new SchoolOwnerInvitationService({ callSchoolAccount: async () => [row()] }, []).email(req(), body({ email: 'x@example.invalid' }), randomUUID()), e => e.status === 400);
});
