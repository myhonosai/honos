// T3c (docs/architecture/SCHOOL_A2P_TWILIO_CLIENT.md): the real Twilio A2P REST client, run against an in-memory Twilio.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createHash, randomBytes } = require('node:crypto');
const { A2P_FACT_CONFIRMATION } = require('@hon/contracts');
const { SchoolA2pWorker } = require('../dist/communication/delivery/school-a2p.js');
const {
  TwilioRestA2pClient, campaignForm, jobPosition, einFormat, a2pObjectName, SECONDARY_CUSTOMER_PROFILE_POLICY_SID, A2P_TRUST_PRODUCT_POLICY_SID,
} = require('../dist/communication/delivery/twilio-a2p-rest.js');
const { TwilioSubaccountVault } = require('../dist/communication/delivery/twilio-subaccounts.js');

const org = '33333333-3333-4333-8333-333333333333';
const school = '44444444-4444-4444-8444-444444444444';
const account = `AC${'a'.repeat(32)}`;
const service = `MG${'1'.repeat(32)}`;
const primary = `BU${'f'.repeat(32)}`;
const env = (over = {}) => ({ HON_TWILIO_A2P_SUBMIT_APPROVED: 'true', TWILIO_PRIMARY_CUSTOMER_PROFILE_SID: primary, HON_TWILIO_A2P_NOTIFY_EMAIL: 'a2p@myhonos.com', ...over });
const sub = { accountSid: account, authToken: 'sub-token' };

const business = { legalName: 'Austin Dojo LLC', ein: '123456789', businessType: 'LLC', street: '100 Main St', city: 'Austin', region: 'TX', postalCode: '78701',
  contactFirstName: 'Pat', contactLastName: 'Lee', contactTitle: 'Owner and Head Instructor', contactEmail: 'owner@austin-dojo-sample.com', contactPhone: '+15125550100' };
const draft = { engineVersion: 'A2P_PREPARATION_V1', language: 'en', state: 'DRAFT_FOR_OWNER_REVIEW', missingFields: [], warnings: [],
  answers: { campaignUseCase: 'Service', campaignDescription: 'Austin Dojo sends class reminders and trial confirmations to families who opted in on our forms.',
    messageFlow: 'Families opt in on https://austin-dojo-sample.com/forms/abc by ticking an unticked box that names Austin Dojo. Reply STOP to opt out, HELP for help.',
    websiteUrl: 'https://austin-dojo-sample.com', privacyPolicyUrl: 'https://austin-dojo-sample.com/privacy', termsAndConditionsUrl: 'https://austin-dojo-sample.com/terms',
    optInUrl: 'https://austin-dojo-sample.com/forms/abc' },
  sampleMessages: [{ template: 'CLASS_REMINDER', content: 'Austin Dojo: class tonight at 5pm. Reply STOP to opt out.' },
    { template: 'TRIAL_CONFIRMATION', content: 'Austin Dojo: your trial is booked, details at https://austin-dojo-sample.com. Reply STOP to opt out.' }],
  helpResponseSample: 'Austin Dojo: for help call (512) 555-0100. Reply STOP to opt out.', stopResponseSample: 'Austin Dojo: you are unsubscribed and will get no more texts.',
  copyPreparationAvailable: true, factsProvenance: 'OWNER_STATEMENTS_NOT_INDEPENDENTLY_VERIFIED', consentRecorded: false, saved: false, submitted: false, messagesSent: 0 };
void A2P_FACT_CONFIRMATION;
const facts = (over = {}) => ({ schoolId: school, brandType: 'LOW_VOLUME_STANDARD', useCase: 'ACCOUNT_NOTIFICATION', draft, business, ...over });

/** A tiny in-memory Twilio: Trust Hub bundles/end users/documents/assignments, addresses, brands and campaigns. */
function fakeTwilio(options = {}) {
  const state = { bundles: new Map(), endUsers: new Map(), documents: new Map(), addresses: new Map(), assignments: new Map(), brands: new Map(), campaigns: new Map(),
    posts: [], gets: 0, n: 0, compliant: options.compliant ?? true, lose: new Set(options.lose ?? []) };
  const sid = (prefix) => `${prefix}${createHash('sha256').update(String(state.n += 1)).digest('hex').slice(0, 32)}`;
  const json = (status, body) => ({ status, json: async () => body });
  const list = (key, rows) => json(200, { [key]: rows, meta: { key, next_page_url: null } });
  const transport = async (url, init) => {
    assert.equal(init.redirect, 'error');
    assert.equal(init.headers.authorization, `Basic ${Buffer.from(`${account}:sub-token`).toString('base64')}`, 'every call uses the school subaccount');
    const u = new URL(url);
    const path = `${u.host}${u.pathname}`;
    if (init.method === 'GET') {
      state.gets += 1;
      let m;
      if ((m = /^trusthub\.twilio\.com\/v1\/(CustomerProfiles|TrustProducts)$/.exec(path))) {
        return list('results', [...state.bundles.values()].filter((b) => b.kind === m[1] && (!u.searchParams.get('FriendlyName') || b.friendly_name === u.searchParams.get('FriendlyName'))));
      }
      if ((m = /^trusthub\.twilio\.com\/v1\/(CustomerProfiles|TrustProducts)\/(BU\w+)\/EntityAssignments$/.exec(path))) {
        return list('results', (state.assignments.get(m[2]) ?? []).map((o) => ({ object_sid: o })));
      }
      if ((m = /^trusthub\.twilio\.com\/v1\/(CustomerProfiles|TrustProducts)\/(BU\w+)$/.exec(path))) {
        const b = state.bundles.get(m[2]); return b ? json(200, b) : json(404, {});
      }
      if (path === 'trusthub.twilio.com/v1/EndUsers') return list('results', [...state.endUsers.values()]);
      if (path === 'trusthub.twilio.com/v1/SupportingDocuments') return list('results', [...state.documents.values()]);
      if (path === `api.twilio.com/2010-04-01/Accounts/${account}/Addresses.json`) return json(200, { addresses: [...state.addresses.values()].filter((a) => a.friendly_name === u.searchParams.get('FriendlyName')), next_page_uri: null });
      if (path === 'messaging.twilio.com/v1/a2p/BrandRegistrations') return list('data', [...state.brands.values()]);
      if ((m = /^messaging\.twilio\.com\/v1\/a2p\/BrandRegistrations\/(BN\w+)$/.exec(path))) { const b = state.brands.get(m[1]); return b ? json(200, b) : json(404, {}); }
      if (path === `messaging.twilio.com/v1/Services/${service}/Compliance/Usa2p`) return list('compliance', [...state.campaigns.values()]);
      if ((m = /^messaging\.twilio\.com\/v1\/Services\/MG\w+\/Compliance\/Usa2p\/(QE\w+)$/.exec(path))) { const c = state.campaigns.get(m[1]); return c ? json(200, c) : json(404, {}); }
      throw new Error(`unexpected GET ${url}`);
    }
    const form = new URLSearchParams(init.body);
    state.posts.push({ path, form });
    const made = (row) => { if (state.lose.has(path)) { state.lose.delete(path); throw new Error('socket hang up'); } return json(201, row); };
    let m;
    if ((m = /^trusthub\.twilio\.com\/v1\/(CustomerProfiles|TrustProducts)$/.exec(path))) {
      const row = { sid: sid('BU'), kind: m[1], friendly_name: form.get('FriendlyName'), policy_sid: form.get('PolicySid'), email: form.get('Email'), status: 'draft' };
      state.bundles.set(row.sid, row); return made(row);
    }
    if ((m = /^trusthub\.twilio\.com\/v1\/(CustomerProfiles|TrustProducts)\/(BU\w+)\/EntityAssignments$/.exec(path))) {
      const list = state.assignments.get(m[2]) ?? []; list.push(form.get('ObjectSid')); state.assignments.set(m[2], list); return json(201, { sid: sid('BV') });
    }
    if ((m = /^trusthub\.twilio\.com\/v1\/(CustomerProfiles|TrustProducts)\/(BU\w+)\/Evaluations$/.exec(path))) {
      return json(201, { sid: sid('EL'), status: state.compliant ? 'compliant' : 'noncompliant' });
    }
    if ((m = /^trusthub\.twilio\.com\/v1\/(CustomerProfiles|TrustProducts)\/(BU\w+)$/.exec(path))) {
      const b = state.bundles.get(m[2]); b.status = form.get('Status'); return json(200, b);
    }
    if (path === 'trusthub.twilio.com/v1/EndUsers') {
      const row = { sid: sid('IT'), friendly_name: form.get('FriendlyName'), type: form.get('Type'), attributes: JSON.parse(form.get('Attributes')) };
      state.endUsers.set(row.sid, row); return made(row);
    }
    if (path === 'trusthub.twilio.com/v1/SupportingDocuments') {
      const row = { sid: sid('RD'), friendly_name: form.get('FriendlyName'), type: form.get('Type'), attributes: JSON.parse(form.get('Attributes')) };
      state.documents.set(row.sid, row); return made(row);
    }
    if (path === `api.twilio.com/2010-04-01/Accounts/${account}/Addresses.json`) {
      const row = { sid: sid('AD'), friendly_name: form.get('FriendlyName'), customer_name: form.get('CustomerName'), region: form.get('Region') };
      state.addresses.set(row.sid, row); return made(row);
    }
    if (path === 'messaging.twilio.com/v1/a2p/BrandRegistrations') {
      const row = { sid: sid('BN'), customer_profile_bundle_sid: form.get('CustomerProfileBundleSid'), a2p_profile_bundle_sid: form.get('A2PProfileBundleSid'),
        skip_automatic_sec_vet: form.get('SkipAutomaticSecVet') === 'true', status: 'PENDING' };
      state.brands.set(row.sid, row); return made(row);
    }
    if (path === `messaging.twilio.com/v1/Services/${service}/Compliance/Usa2p`) {
      const row = { sid: sid('QE'), brand_registration_sid: form.get('BrandRegistrationSid'), campaign_status: 'PENDING' };
      state.campaigns.set(row.sid, row); return made(row);
    }
    throw new Error(`unexpected POST ${url}`);
  };
  return { state, transport };
}
const client = (twilio, over = {}, sleeps = []) => new TwilioRestA2pClient(() => env(over), twilio.transport, async (ms) => { sleeps.push(ms); }, () => 1_000_000);

test('readiness: the switch, HON\'s primary profile and the status email are all needed; off, Twilio is never contacted', async () => {
  const twilio = fakeTwilio();
  assert.equal(client(twilio).readiness(), 'READY');
  for (const over of [{ HON_TWILIO_A2P_SUBMIT_APPROVED: undefined }, { HON_TWILIO_A2P_SUBMIT_APPROVED: 'TRUE' }, { TWILIO_PRIMARY_CUSTOMER_PROFILE_SID: undefined },
    { TWILIO_PRIMARY_CUSTOMER_PROFILE_SID: 'BU123' }, { HON_TWILIO_A2P_NOTIFY_EMAIL: 'nope' }]) {
    const off = client(twilio, over);
    assert.equal(off.readiness(), 'CONFIGURATION_REQUIRED');
    await assert.rejects(off.customerProfile(sub, facts()), (e) => e.outcome === 'RETRYABLE' && e.code === 'A2P_CLIENT_NOT_READY');
    await assert.rejects(off.brand(sub, facts(), primary, primary), (e) => e.code === 'A2P_CLIENT_NOT_READY');
  }
  assert.equal(twilio.state.gets + twilio.state.posts.length, 0, 'no request was made');
});

test('profile and trust product: every object is made once with Twilio\'s values, attached, evaluated and submitted; a second call only reads', async () => {
  const twilio = fakeTwilio();
  const c = client(twilio);
  const profile = await c.customerProfile(sub, facts());
  assert.deepEqual(profile.review, 'PENDING');
  const cp = twilio.state.bundles.get(profile.sid);
  assert.deepEqual([cp.friendly_name, cp.policy_sid, cp.email, cp.status], [a2pObjectName(school, 'profile'), SECONDARY_CUSTOMER_PROFILE_POLICY_SID, 'a2p@myhonos.com', 'pending-review']);
  const users = [...twilio.state.endUsers.values()];
  const biz = users.find((u) => u.type === 'customer_profile_business_information').attributes;
  assert.deepEqual(biz, { business_name: 'Austin Dojo LLC', business_type: 'Limited Liability Corporation', business_industry: 'EDUCATION', business_registration_identifier: 'EIN',
    business_registration_number: '12-3456789', business_identity: 'direct_customer', business_regions_of_operation: 'USA_AND_CANADA', website_url: 'https://austin-dojo-sample.com' });
  const rep = users.find((u) => u.type === 'authorized_representative_1').attributes;
  assert.deepEqual([rep.business_title, rep.job_position, rep.email, rep.phone_number], ['Owner and Head Instructor', 'CEO', 'owner@austin-dojo-sample.com', '+15125550100']);
  const doc = [...twilio.state.documents.values()][0];
  assert.equal(doc.type, 'customer_profile_address');
  assert.ok(twilio.state.addresses.has(doc.attributes.address_sids));
  const attached = twilio.state.assignments.get(profile.sid);
  assert.equal(attached.length, 4);
  assert.ok(attached.includes(primary), 'HON\'s primary customer profile is attached');
  for (const u of users) assert.ok(!JSON.stringify(u).includes('Austin Dojo LLC') || u.friendly_name.startsWith(`hon-school-${school}`), 'Twilio names carry the school id only');

  const trust = await c.a2pProfile(sub, facts(), profile.sid);
  const tp = twilio.state.bundles.get(trust.sid);
  assert.deepEqual([tp.policy_sid, tp.status], [A2P_TRUST_PRODUCT_POLICY_SID, 'pending-review']);
  assert.deepEqual(users.length + 1, twilio.state.endUsers.size);
  assert.deepEqual([...twilio.state.endUsers.values()].find((u) => u.type === 'us_a2p_messaging_profile_information').attributes, { company_type: 'private' });
  assert.ok(twilio.state.assignments.get(trust.sid).includes(profile.sid));

  const posts = twilio.state.posts.length;
  assert.deepEqual(await c.customerProfile(sub, facts()), profile, 'found by its HON name');
  assert.deepEqual(await c.customerProfile(sub, facts({ known: { customerProfileSid: profile.sid } })), profile, 'read by its recorded SID');
  assert.deepEqual(await c.a2pProfile(sub, facts(), profile.sid), trust);
  assert.equal(twilio.state.posts.length, posts, 'nothing is created or submitted twice');
});

test('profile: Twilio\'s evaluation saying something is missing fails with a code before submitting; a missing website fails first', async () => {
  const twilio = fakeTwilio({ compliant: false });
  await assert.rejects(client(twilio).customerProfile(sub, facts()), (e) => e.outcome === 'FAILED' && e.code === 'CUSTOMER_PROFILE_INCOMPLETE');
  assert.ok(![...twilio.state.bundles.values()].some((b) => b.status === 'pending-review'));
  const noSite = fakeTwilio();
  await assert.rejects(client(noSite).customerProfile(sub, facts({ draft: { ...draft, answers: { ...draft.answers, websiteUrl: '' } } })),
    (e) => e.code === 'WEBSITE_URL_MISSING');
});

test('worker + REST client: brand and campaign registered once each, low-volume rules, paced; then approved', async () => {
  const vault = new TwilioSubaccountVault(randomBytes(32), 'test-1');
  const sealed = vault.seal({ schoolId: school, accountSid: account }, 'sub-token');
  const twilio = fakeTwilio();
  const sleeps = [];
  const c = client(twilio, {}, sleeps);
  const claims = [];
  const recorded = [];
  const store = { isConfigured: () => true, readTwilioWebhookAccount: async () => ({ schoolId: school, vaultKeyId: 'test-1', sealedAuthToken: sealed }),
    claimSchoolA2pRegistrations: async () => claims.splice(0), recordSchoolA2pProgress: async (r) => { recorded.push(r); return { status: r.outcome, version: 1 }; } };
  const worker = new SchoolA2pWorker(store, c, { vault: () => vault, approved: () => true });
  const claim = (over) => ({ registrationId: '66666666-6666-4666-8666-666666666666', leaseToken: '77777777-7777-4777-8777-777777777777', schoolId: school, organizationId: org,
    stage: 'SUBMITTING', attempt: 1, outcomeUnknown: false, accountSid: account, brandType: 'LOW_VOLUME_STANDARD', useCase: 'ACCOUNT_NOTIFICATION', draft, business,
    customerProfileSid: null, a2pProfileSid: null, brandSid: null, campaignSid: null, messagingServiceSid: service, ...over });

  claims.push(claim()); await worker.runOnce();
  assert.equal(recorded[0].outcome, 'BRAND_PENDING');
  const brand = twilio.state.brands.get(recorded[0].sids.brandSid);
  assert.equal(brand.skip_automatic_sec_vet, true, 'a low-volume brand skips secondary vetting');
  assert.equal(brand.customer_profile_bundle_sid, recorded[0].sids.customerProfileSid);

  claims.push(claim({ stage: 'BRAND_PENDING', ...recorded[0].sids })); await worker.runOnce();
  assert.equal(recorded[1].outcome, 'BRAND_PENDING', 'still in review: nothing new is made');
  assert.equal(twilio.state.brands.size, 1);
  brand.status = 'APPROVED';
  claims.push(claim({ stage: 'BRAND_PENDING', ...recorded[0].sids })); await worker.runOnce();
  assert.equal(recorded[2].outcome, 'CAMPAIGN_PENDING');
  const post = twilio.state.posts.find((p) => p.path.endsWith('/Compliance/Usa2p')).form;
  assert.equal(post.get('UsAppToPersonUsecase'), 'LOW_VOLUME', 'a low-volume brand registers the low-volume use case');
  assert.equal(post.getAll('MessageSamples').length, 2);
  assert.deepEqual([post.get('HasEmbeddedLinks'), post.get('HasEmbeddedPhone')], ['true', 'false']);
  assert.deepEqual(post.getAll('HelpKeywords'), ['HELP', 'INFO']);
  assert.ok(post.getAll('OptOutKeywords').includes('STOP'));
  assert.equal(post.get('OptOutMessage'), draft.stopResponseSample);
  assert.equal(post.get('PrivacyPolicyUrl'), draft.answers.privacyPolicyUrl);
  twilio.state.campaigns.get(recorded[2].sids.campaignSid).campaign_status = 'VERIFIED';
  claims.push(claim({ stage: 'CAMPAIGN_PENDING', ...recorded[2].sids })); await worker.runOnce();
  assert.equal(recorded[3].outcome, 'APPROVED');
  const billed = twilio.state.posts.filter((p) => p.path.endsWith('BrandRegistrations') || p.path.endsWith('Usa2p'));
  assert.equal(billed.length, 2, 'one brand and one campaign, ever');
  assert.equal(sleeps.length, 1, 'the second billed call waited for Twilio\'s one-a-second limit');
});

test('a lost brand create is UNKNOWN and found by the next attempt, never registered twice; a standard brand keeps vetting', async () => {
  const twilio = fakeTwilio({ lose: ['messaging.twilio.com/v1/a2p/BrandRegistrations'] });
  const c = client(twilio);
  const profile = await c.customerProfile(sub, facts({ brandType: 'STANDARD' }));
  const trust = await c.a2pProfile(sub, facts({ brandType: 'STANDARD' }), profile.sid);
  await assert.rejects(c.brand(sub, facts({ brandType: 'STANDARD' }), profile.sid, trust.sid), (e) => e.outcome === 'UNKNOWN');
  const found = await c.brand(sub, facts({ brandType: 'STANDARD' }), profile.sid, trust.sid);
  assert.equal(twilio.state.brands.size, 1);
  assert.equal(twilio.state.brands.get(found.sid).skip_automatic_sec_vet, false);
  await assert.rejects(c.brand(sub, facts({ known: { brandSid: `BN${'9'.repeat(32)}` } }), profile.sid, trust.sid), (e) => e.code === 'RECORDED_BRAND_MISSING');
});

test('campaign: fields outside Twilio\'s limits fail before any billed call; another brand\'s campaign on the service is refused', async () => {
  const brand = `BN${'2'.repeat(32)}`;
  assert.throws(() => campaignForm(facts({ draft: { ...draft, sampleMessages: draft.sampleMessages.slice(0, 1) } }), brand), (e) => e.code === 'CAMPAIGN_FIELD_INVALID');
  assert.throws(() => campaignForm(facts({ draft: { ...draft, answers: { ...draft.answers, messageFlow: 'too short' } } }), brand), (e) => e.code === 'CAMPAIGN_FIELD_INVALID');
  assert.throws(() => campaignForm(facts({ draft: { ...draft, helpResponseSample: 'Help' } }), brand), (e) => e.code === 'CAMPAIGN_FIELD_INVALID');
  assert.equal(new URLSearchParams(campaignForm(facts({ brandType: 'STANDARD', useCase: 'MIXED' }), brand)).get('UsAppToPersonUsecase'), 'MIXED');
  const twilio = fakeTwilio();
  const c = client(twilio);
  await assert.rejects(c.campaign(sub, facts({ draft: { ...draft, sampleMessages: [] } }), brand, service), (e) => e.code === 'CAMPAIGN_FIELD_INVALID');
  assert.equal(twilio.state.posts.length, 0);
  twilio.state.campaigns.set(`QE${'3'.repeat(32)}`, { sid: `QE${'3'.repeat(32)}`, brand_registration_sid: `BN${'4'.repeat(32)}`, campaign_status: 'VERIFIED' });
  await assert.rejects(c.campaign(sub, facts(), brand, service), (e) => e.code === 'SERVICE_HAS_OTHER_CAMPAIGN');
  assert.equal(twilio.state.posts.length, 0);
});

test('helpers: Twilio job positions, EIN format, school-id-only names', () => {
  assert.equal(jobPosition('Owner'), 'CEO');
  assert.equal(jobPosition('Vice President'), 'VP');
  assert.equal(jobPosition('General Manager'), 'GM');
  assert.equal(jobPosition('Program Director'), 'Director');
  assert.equal(jobPosition('Head Instructor'), 'Other');
  assert.equal(einFormat('12-3456789'), '12-3456789');
  assert.equal(einFormat('123456789'), '12-3456789');
  assert.throws(() => einFormat('1234'), (e) => e.code === 'INVALID_EIN');
  assert.equal(a2pObjectName('ABCDEF00-0000-4000-8000-000000000000', 'profile'), 'hon-school-abcdef00-0000-4000-8000-000000000000-profile');
});
