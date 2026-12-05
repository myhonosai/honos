import type { SchoolA2pBusinessType } from '@hon/contracts';
import type { A2pReview, A2pStep, SchoolA2pFacts, TwilioA2pClient } from './school-a2p.js';
import { TwilioProvisioningError, type TwilioSubaccountCredential } from './twilio-subaccounts.js';

/**
 * T3c (docs/architecture/SCHOOL_A2P_TWILIO_CLIENT.md): the real Twilio REST client for a school's A2P 10DLC
 * registration, following Twilio's "Standard and Low-Volume Standard Brand Onboarding Guide for ISVs":
 *   1. Secondary Customer Profile (Trust Hub) with business information, authorized representative, address and
 *      HON's Primary Customer Profile attached, evaluated and submitted for review;
 *   2. A2P TrustProduct with the messaging profile information and the customer profile, evaluated and submitted;
 *   3. BrandRegistration (billed: the school pays this one-time fee);
 *   5. the campaign (Usa2p) on the school's own Messaging Service (billed monthly to HON).
 * Every object is found before it is created: by the SID HON already recorded, else by HON's fixed name for that
 * school. A create whose answer was lost is therefore found by the next attempt and never made (or billed) twice.
 *
 * READY only when HON_TWILIO_A2P_SUBMIT_APPROVED is exactly 'true' AND HON's Primary Customer Profile SID and the
 * status email HON owns are set. Off, it never contacts Twilio.
 */

const BUNDLE_SID = /^BU[0-9a-f]{32}$/;
const ACCOUNT_SID = /^AC[0-9a-f]{32}$/;
const BRAND_SID = /^BN[0-9a-f]{32}$/;
const SERVICE_SID = /^MG[0-9a-f]{32}$/;
const CAMPAIGN_SID = /^QE[0-9a-f]{32}$/;
const END_USER_SID = /^IT[0-9a-f]{32}$/;
const DOCUMENT_SID = /^RD[0-9a-f]{32}$/;
const ADDRESS_SID = /^AD[0-9a-f]{32}$/;
const EMAIL = /^[^@\s]{1,64}@[^@\s]+\.[A-Za-z]{2,}$/;

/** Twilio's fixed policy (rule set) SIDs from the ISV guide; never change them. */
export const SECONDARY_CUSTOMER_PROFILE_POLICY_SID = 'RNdfbf3fae0e1107f8aded0e7cead80bf5';
export const A2P_TRUST_PRODUCT_POLICY_SID = 'RNb0d4771c2c98518d916a3d4cd70a8f8b';

const TRUSTHUB = 'https://trusthub.twilio.com/v1';
const MESSAGING = 'https://messaging.twilio.com/v1';
const API = 'https://api.twilio.com/2010-04-01';

type Json = Record<string, unknown>;
type Form = [string, string][];

/** HON's own names for a school's Twilio objects: the school id only, never the school's or owner's name. */
export function a2pObjectName(schoolId: string, part: 'profile' | 'business' | 'representative' | 'address' | 'address-document' | 'a2p-profile' | 'messaging-profile'): string {
  return `hon-school-${schoolId.toLowerCase()}-${part}`;
}

const BUSINESS_TYPE: Record<SchoolA2pBusinessType, string> = {
  CORPORATION: 'Corporation', LLC: 'Limited Liability Corporation', PARTNERSHIP: 'Partnership', NON_PROFIT: 'Non-profit Corporation', CO_OPERATIVE: 'Co-operative',
};

/** Twilio's job_position allows only these; the owner's own title still goes in business_title exactly as typed. */
export function jobPosition(title: string): 'Director' | 'GM' | 'VP' | 'CEO' | 'CFO' | 'General Counsel' | 'Other' {
  const t = title.trim().toLowerCase();
  if (/\b(ceo|owner|co-owner|president|founder|chief executive|head instructor and owner)\b/.test(t) && !/vice/.test(t)) return 'CEO';
  if (/\b(cfo|chief financial)\b/.test(t)) return 'CFO';
  if (/\b(vp|vice president)\b/.test(t)) return 'VP';
  if (/\b(gm|general manager|manager)\b/.test(t)) return 'GM';
  if (/\bgeneral counsel\b/.test(t)) return 'General Counsel';
  if (/\bdirector\b/.test(t)) return 'Director';
  return 'Other';
}

/** "123456789" or "12-3456789" to Twilio's EIN format "12-3456789". */
export function einFormat(ein: string): string {
  const digits = ein.replace('-', '');
  if (!/^[0-9]{9}$/.test(digits)) throw new TwilioProvisioningError('FAILED', 'INVALID_EIN');
  return `${digits.slice(0, 2)}-${digits.slice(2)}`;
}

const trustReview = (status: unknown): A2pReview | 'DRAFT' => {
  switch (status) {
    case 'draft': return 'DRAFT';
    case 'pending-review': case 'in-review': return 'PENDING';
    case 'twilio-approved': return 'APPROVED';
    case 'twilio-rejected': return 'REJECTED';
    default: throw new TwilioProvisioningError('RETRYABLE', 'TRUST_STATUS_UNKNOWN');
  }
};
const brandReview = (status: unknown): A2pReview => {
  switch (status) {
    case 'APPROVED': return 'APPROVED';
    case 'PENDING': case 'IN_REVIEW': return 'PENDING';
    case 'FAILED': case 'SUSPENDED': case 'DELETED': return 'REJECTED';
    default: throw new TwilioProvisioningError('RETRYABLE', 'BRAND_STATUS_UNKNOWN');
  }
};
const campaignReview = (status: unknown): A2pReview => {
  switch (status) {
    case 'VERIFIED': return 'APPROVED';
    case 'PENDING': case 'IN_PROGRESS': return 'PENDING';
    case 'FAILED': return 'REJECTED';
    default: throw new TwilioProvisioningError('RETRYABLE', 'CAMPAIGN_STATUS_UNKNOWN');
  }
};

const URL_IN_TEXT = /(https?:\/\/|www\.)\S+/i;
const PHONE_IN_TEXT = /(\+?1[\s.-]?)?\(?[2-9][0-9]{2}\)?[\s.-]?[0-9]{3}[\s.-]?[0-9]{4}/;
const within = (value: unknown, min: number, max: number): value is string => typeof value === 'string' && value.trim().length >= min && value.length <= max;

/** The campaign form, checked against Twilio's limits before anything billed is sent; a bad field fails with no fee. */
export function campaignForm(facts: SchoolA2pFacts, brandSid: string): Form {
  const answers = facts.draft.answers;
  const samples = facts.draft.sampleMessages.map((s) => s.content).filter((s) => within(s, 20, 1024)).slice(0, 5);
  if (!within(answers.campaignDescription, 40, 4096) || !within(answers.messageFlow, 40, 2048) || samples.length < 2
    || !within(facts.draft.helpResponseSample, 20, 320) || !within(facts.draft.stopResponseSample, 20, 320)) {
    throw new TwilioProvisioningError('FAILED', 'CAMPAIGN_FIELD_INVALID');
  }
  const useCase = facts.brandType === 'LOW_VOLUME_STANDARD' ? 'LOW_VOLUME' : facts.useCase;
  const form: Form = [
    ['BrandRegistrationSid', brandSid], ['Description', answers.campaignDescription], ['MessageFlow', answers.messageFlow],
    ...samples.map((s): [string, string] => ['MessageSamples', s]),
    ['UsAppToPersonUsecase', useCase],
    ['HasEmbeddedLinks', String(samples.some((s) => URL_IN_TEXT.test(s)))], ['HasEmbeddedPhone', String(samples.some((s) => PHONE_IN_TEXT.test(s)))],
    ['SubscriberOptIn', 'true'], ['AgeGated', 'false'], ['DirectLending', 'false'],
    // HON sends the school-named STOP and HELP replies, so the campaign states them and their keywords.
    ['OptOutMessage', facts.draft.stopResponseSample], ['HelpMessage', facts.draft.helpResponseSample],
    ...['STOP', 'STOPALL', 'UNSUBSCRIBE', 'CANCEL', 'END', 'QUIT'].map((k): [string, string] => ['OptOutKeywords', k]),
    ...['HELP', 'INFO'].map((k): [string, string] => ['HelpKeywords', k]),
  ];
  if (typeof answers.privacyPolicyUrl === 'string' && /^https:\/\//.test(answers.privacyPolicyUrl)) form.push(['PrivacyPolicyUrl', answers.privacyPolicyUrl]);
  if (typeof answers.termsAndConditionsUrl === 'string' && /^https:\/\//.test(answers.termsAndConditionsUrl)) form.push(['TermsAndConditionsUrl', answers.termsAndConditionsUrl]);
  return form;
}

export class TwilioRestA2pClient implements TwilioA2pClient {
  private lastBilledCall = 0;
  constructor(private readonly environment: () => Record<string, string | undefined> = () => process.env,
    private readonly transport: typeof fetch = fetch,
    private readonly sleep: (ms: number) => Promise<void> = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    private readonly now: () => number = Date.now) {}

  readiness() {
    const env = this.environment();
    return env.HON_TWILIO_A2P_SUBMIT_APPROVED === 'true' && BUNDLE_SID.test(env.TWILIO_PRIMARY_CUSTOMER_PROFILE_SID ?? '')
      && EMAIL.test(env.HON_TWILIO_A2P_NOTIFY_EMAIL ?? '') ? 'READY' as const : 'CONFIGURATION_REQUIRED' as const;
  }

  private check(sub: TwilioSubaccountCredential): { primary: string; email: string } {
    if (this.readiness() !== 'READY') throw new TwilioProvisioningError('RETRYABLE', 'A2P_CLIENT_NOT_READY');
    if (!ACCOUNT_SID.test(sub.accountSid) || !sub.authToken) throw new TwilioProvisioningError('FAILED', 'INVALID_SUBACCOUNT');
    const env = this.environment();
    return { primary: env.TWILIO_PRIMARY_CUSTOMER_PROFILE_SID!, email: env.HON_TWILIO_A2P_NOTIFY_EMAIL! };
  }

  private static auth(c: TwilioSubaccountCredential) { return `Basic ${Buffer.from(`${c.accountSid}:${c.authToken}`).toString('base64')}`; }

  /** A read: null on 404 when asked, RETRYABLE on any other failure. */
  private async get(url: string, sub: TwilioSubaccountCredential, missingIsNull = false): Promise<Json | null> {
    let response: Response;
    try {
      response = await this.transport(url, { method: 'GET', headers: { authorization: TwilioRestA2pClient.auth(sub), 'x-twilio-api-version': 'v1.2' },
        redirect: 'error', signal: AbortSignal.timeout(15_000) });
    } catch { throw new TwilioProvisioningError('RETRYABLE', 'PROVIDER_UNREACHABLE'); }
    if (missingIsNull && response.status === 404) return null;
    if (response.status !== 200) throw new TwilioProvisioningError('RETRYABLE', 'PROVIDER_FAILED');
    try { return await response.json() as Json; } catch { throw new TwilioProvisioningError('RETRYABLE', 'PROVIDER_FAILED'); }
  }

  /** Every row of a Twilio list, following next_page_url on the same host for at most ten pages. */
  private async list(url: string, sub: TwilioSubaccountCredential): Promise<Json[]> {
    const host = new URL(url).host;
    const rows: Json[] = [];
    let next: string | null = url;
    for (let page = 0; next && page < 10; page += 1) {
      const body: Json = (await this.get(next, sub))!;
      const meta = (body.meta ?? {}) as Json;
      const key = typeof meta.key === 'string' ? meta.key : Object.keys(body).find((k) => Array.isArray(body[k]));
      const found = key && Array.isArray(body[key]) ? body[key] as Json[] : [];
      rows.push(...found.filter((r) => r && typeof r === 'object'));
      const raw: string | null = typeof meta.next_page_url === 'string' ? meta.next_page_url : typeof body.next_page_uri === 'string' ? `https://${host}${body.next_page_uri}` : null;
      next = raw && new URL(raw).host === host ? raw : null;
    }
    if (next) throw new TwilioProvisioningError('FAILED', 'TOO_MANY_TWILIO_OBJECTS');
    return rows;
  }

  /** A create or change: 2xx is its answer, a refusal is FAILED (or RETRYABLE when Twilio is busy), else UNKNOWN. */
  private async post(url: string, sub: TwilioSubaccountCredential, form: Form, failureCode = 'PROVIDER_REJECTED'): Promise<Json> {
    let response: Response;
    const body = new URLSearchParams();
    for (const [k, v] of form) body.append(k, v);
    try {
      response = await this.transport(url, {
        method: 'POST', headers: { authorization: TwilioRestA2pClient.auth(sub), 'content-type': 'application/x-www-form-urlencoded', 'x-twilio-api-version': 'v1.2' },
        body: body.toString(), redirect: 'error', signal: AbortSignal.timeout(20_000),
      });
    } catch { throw new TwilioProvisioningError('UNKNOWN'); }
    if (response.status === 200 || response.status === 201) {
      try { return await response.json() as Json; } catch { throw new TwilioProvisioningError('UNKNOWN'); }
    }
    if (response.status === 429 || response.status === 401 || response.status === 403) throw new TwilioProvisioningError('RETRYABLE', 'PROVIDER_FAILED');
    if (response.status >= 400 && response.status < 500) throw new TwilioProvisioningError('FAILED', failureCode);
    throw new TwilioProvisioningError('UNKNOWN');
  }

  /** Twilio asks for at most one brand or campaign request a second. */
  private async paceBilled(): Promise<void> {
    const wait = this.lastBilledCall + 1100 - this.now();
    if (wait > 0) await this.sleep(wait);
    this.lastBilledCall = this.now();
  }

  private static one(rows: Json[], duplicateCode: string): Json | null {
    if (rows.length > 1) throw new TwilioProvisioningError('FAILED', duplicateCode);
    return rows[0] ?? null;
  }

  private async findEndUser(sub: TwilioSubaccountCredential, name: string, type: string): Promise<string | null> {
    const found = (await this.list(`${TRUSTHUB}/EndUsers?PageSize=100`, sub)).filter((r) => r.friendly_name === name && r.type === type);
    const row = TwilioRestA2pClient.one(found, 'DUPLICATE_END_USER');
    return row && typeof row.sid === 'string' && END_USER_SID.test(row.sid) ? row.sid : null;
  }

  private async ensureEndUser(sub: TwilioSubaccountCredential, name: string, type: string, attributes: Json): Promise<string> {
    const found = await this.findEndUser(sub, name, type);
    if (found) return found;
    const made = await this.post(`${TRUSTHUB}/EndUsers`, sub, [['FriendlyName', name], ['Type', type], ['Attributes', JSON.stringify(attributes)]]);
    if (typeof made.sid !== 'string' || !END_USER_SID.test(made.sid)) throw new TwilioProvisioningError('UNKNOWN');
    return made.sid;
  }

  private async ensureAddressDocument(sub: TwilioSubaccountCredential, facts: SchoolA2pFacts): Promise<string> {
    const docName = a2pObjectName(facts.schoolId, 'address-document');
    const docs = (await this.list(`${TRUSTHUB}/SupportingDocuments?PageSize=100`, sub))
      .filter((r) => r.friendly_name === docName && r.type === 'customer_profile_address');
    const doc = TwilioRestA2pClient.one(docs, 'DUPLICATE_SUPPORTING_DOCUMENT');
    if (doc && typeof doc.sid === 'string' && DOCUMENT_SID.test(doc.sid)) return doc.sid;
    const addressName = a2pObjectName(facts.schoolId, 'address');
    const addresses = (await this.list(`${API}/Accounts/${sub.accountSid}/Addresses.json?${new URLSearchParams({ FriendlyName: addressName, PageSize: '50' })}`, sub))
      .filter((r) => r.friendly_name === addressName);
    let address = TwilioRestA2pClient.one(addresses, 'DUPLICATE_ADDRESS')?.sid;
    if (typeof address !== 'string' || !ADDRESS_SID.test(address)) {
      const b = facts.business;
      const made = await this.post(`${API}/Accounts/${sub.accountSid}/Addresses.json`, sub, [['FriendlyName', addressName], ['CustomerName', b.legalName],
        ['Street', b.street], ['City', b.city], ['Region', b.region], ['PostalCode', b.postalCode], ['IsoCountry', 'US']], 'ADDRESS_REJECTED');
      if (typeof made.sid !== 'string' || !ADDRESS_SID.test(made.sid)) throw new TwilioProvisioningError('UNKNOWN');
      address = made.sid;
    }
    const made = await this.post(`${TRUSTHUB}/SupportingDocuments`, sub, [['FriendlyName', docName], ['Type', 'customer_profile_address'],
      ['Attributes', JSON.stringify({ address_sids: address })]]);
    if (typeof made.sid !== 'string' || !DOCUMENT_SID.test(made.sid)) throw new TwilioProvisioningError('UNKNOWN');
    return made.sid;
  }

  /** A Trust Hub bundle (CustomerProfiles or TrustProducts): the recorded SID, else the one with HON's name, else a new one. */
  private async bundle(sub: TwilioSubaccountCredential, kind: 'CustomerProfiles' | 'TrustProducts', known: string | undefined, name: string, policy: string,
    email: string): Promise<{ sid: string; status: unknown }> {
    if (known) {
      if (!BUNDLE_SID.test(known)) throw new TwilioProvisioningError('FAILED', 'INVALID_RECORDED_SID');
      const row = await this.get(`${TRUSTHUB}/${kind}/${known}`, sub, true);
      if (!row || row.sid !== known) throw new TwilioProvisioningError('FAILED', 'RECORDED_PROFILE_MISSING');
      return { sid: known, status: row.status };
    }
    const rows = (await this.list(`${TRUSTHUB}/${kind}?${new URLSearchParams({ FriendlyName: name, PolicySid: policy, PageSize: '50' })}`, sub))
      .filter((r) => r.friendly_name === name && r.policy_sid === policy);
    const row = TwilioRestA2pClient.one(rows, 'DUPLICATE_PROFILE');
    if (row && typeof row.sid === 'string' && BUNDLE_SID.test(row.sid)) return { sid: row.sid, status: row.status };
    const made = await this.post(`${TRUSTHUB}/${kind}`, sub, [['FriendlyName', name], ['Email', email], ['PolicySid', policy]]);
    if (typeof made.sid !== 'string' || !BUNDLE_SID.test(made.sid)) throw new TwilioProvisioningError('UNKNOWN');
    return { sid: made.sid, status: made.status };
  }

  /** Attaches each object once, evaluates the bundle and submits it for Twilio's review. */
  private async complete(sub: TwilioSubaccountCredential, kind: 'CustomerProfiles' | 'TrustProducts', sid: string, policy: string, objects: string[],
    incompleteCode: string): Promise<A2pStep> {
    const attached = new Set((await this.list(`${TRUSTHUB}/${kind}/${sid}/EntityAssignments?PageSize=100`, sub)).map((r) => r.object_sid));
    for (const object of objects) {
      if (!attached.has(object)) await this.post(`${TRUSTHUB}/${kind}/${sid}/EntityAssignments`, sub, [['ObjectSid', object]]);
    }
    const evaluation = await this.post(`${TRUSTHUB}/${kind}/${sid}/Evaluations`, sub, [['PolicySid', policy]]);
    if (evaluation.status !== 'compliant') throw new TwilioProvisioningError('FAILED', incompleteCode);
    const submitted = await this.post(`${TRUSTHUB}/${kind}/${sid}`, sub, [['Status', 'pending-review']]);
    const review = trustReview(submitted.status);
    if (review === 'DRAFT') throw new TwilioProvisioningError('UNKNOWN');
    return { sid, review };
  }

  async customerProfile(sub: TwilioSubaccountCredential, facts: SchoolA2pFacts): Promise<A2pStep> {
    const { primary, email } = this.check(sub);
    const found = await this.bundle(sub, 'CustomerProfiles', facts.known?.customerProfileSid, a2pObjectName(facts.schoolId, 'profile'),
      SECONDARY_CUSTOMER_PROFILE_POLICY_SID, email);
    const review = trustReview(found.status);
    if (review !== 'DRAFT') return { sid: found.sid, review };
    const b = facts.business;
    const website = facts.draft.answers.websiteUrl;
    if (typeof website !== 'string' || !/^https?:\/\//.test(website)) throw new TwilioProvisioningError('FAILED', 'WEBSITE_URL_MISSING');
    const business = await this.ensureEndUser(sub, a2pObjectName(facts.schoolId, 'business'), 'customer_profile_business_information', {
      business_name: b.legalName, business_type: BUSINESS_TYPE[b.businessType], business_industry: b.businessType === 'NON_PROFIT' ? 'NOT_FOR_PROFIT' : 'EDUCATION',
      business_registration_identifier: 'EIN', business_registration_number: einFormat(b.ein), business_identity: 'direct_customer',
      business_regions_of_operation: 'USA_AND_CANADA', website_url: website,
    });
    const representative = await this.ensureEndUser(sub, a2pObjectName(facts.schoolId, 'representative'), 'authorized_representative_1', {
      first_name: b.contactFirstName, last_name: b.contactLastName, business_title: b.contactTitle, job_position: jobPosition(b.contactTitle),
      email: b.contactEmail, phone_number: b.contactPhone,
    });
    const address = await this.ensureAddressDocument(sub, facts);
    return this.complete(sub, 'CustomerProfiles', found.sid, SECONDARY_CUSTOMER_PROFILE_POLICY_SID, [business, representative, address, primary],
      'CUSTOMER_PROFILE_INCOMPLETE');
  }

  async a2pProfile(sub: TwilioSubaccountCredential, facts: SchoolA2pFacts, customerProfileSid: string): Promise<A2pStep> {
    const { email } = this.check(sub);
    if (!BUNDLE_SID.test(customerProfileSid)) throw new TwilioProvisioningError('FAILED', 'INVALID_RECORDED_SID');
    const found = await this.bundle(sub, 'TrustProducts', facts.known?.a2pProfileSid, a2pObjectName(facts.schoolId, 'a2p-profile'), A2P_TRUST_PRODUCT_POLICY_SID, email);
    const review = trustReview(found.status);
    if (review !== 'DRAFT') return { sid: found.sid, review };
    const messaging = await this.ensureEndUser(sub, a2pObjectName(facts.schoolId, 'messaging-profile'), 'us_a2p_messaging_profile_information', {
      company_type: facts.business.businessType === 'NON_PROFIT' ? 'non-profit' : 'private',
    });
    return this.complete(sub, 'TrustProducts', found.sid, A2P_TRUST_PRODUCT_POLICY_SID, [messaging, customerProfileSid], 'A2P_PROFILE_INCOMPLETE');
  }

  async brand(sub: TwilioSubaccountCredential, facts: SchoolA2pFacts, customerProfileSid: string, a2pProfileSid: string): Promise<A2pStep> {
    this.check(sub);
    if (!BUNDLE_SID.test(customerProfileSid) || !BUNDLE_SID.test(a2pProfileSid)) throw new TwilioProvisioningError('FAILED', 'INVALID_RECORDED_SID');
    const known = facts.known?.brandSid;
    let row: Json | null;
    if (known) {
      if (!BRAND_SID.test(known)) throw new TwilioProvisioningError('FAILED', 'INVALID_RECORDED_SID');
      row = await this.get(`${MESSAGING}/a2p/BrandRegistrations/${known}`, sub, true);
      if (!row || row.sid !== known) throw new TwilioProvisioningError('FAILED', 'RECORDED_BRAND_MISSING');
    } else {
      row = TwilioRestA2pClient.one((await this.list(`${MESSAGING}/a2p/BrandRegistrations?PageSize=50`, sub))
        .filter((r) => r.a2p_profile_bundle_sid === a2pProfileSid && r.customer_profile_bundle_sid === customerProfileSid), 'DUPLICATE_BRAND');
      if (!row) {
        // Billed: the brand registration fee (and vetting, for a Standard brand) is the school's one-time cost.
        await this.paceBilled();
        const form: Form = [['CustomerProfileBundleSid', customerProfileSid], ['A2PProfileBundleSid', a2pProfileSid]];
        if (facts.brandType === 'LOW_VOLUME_STANDARD') form.push(['SkipAutomaticSecVet', 'true']);
        row = await this.post(`${MESSAGING}/a2p/BrandRegistrations`, sub, form, 'BRAND_REJECTED');
      }
    }
    if (typeof row.sid !== 'string' || !BRAND_SID.test(row.sid)) throw new TwilioProvisioningError('UNKNOWN');
    return { sid: row.sid, review: brandReview(row.status) };
  }

  async campaign(sub: TwilioSubaccountCredential, facts: SchoolA2pFacts, brandSid: string, serviceSid: string): Promise<A2pStep> {
    this.check(sub);
    if (!BRAND_SID.test(brandSid) || !SERVICE_SID.test(serviceSid)) throw new TwilioProvisioningError('FAILED', 'INVALID_RECORDED_SID');
    const base = `${MESSAGING}/Services/${serviceSid}/Compliance/Usa2p`;
    const known = facts.known?.campaignSid;
    let row: Json | null;
    if (known) {
      if (!CAMPAIGN_SID.test(known)) throw new TwilioProvisioningError('FAILED', 'INVALID_RECORDED_SID');
      row = await this.get(`${base}/${known}`, sub, true);
      if (!row || row.sid !== known) throw new TwilioProvisioningError('FAILED', 'RECORDED_CAMPAIGN_MISSING');
    } else {
      const rows = await this.list(`${base}?PageSize=50`, sub);
      // One campaign per school service: one for another brand means the service is not HON's to register on.
      if (rows.some((r) => r.brand_registration_sid !== brandSid)) throw new TwilioProvisioningError('FAILED', 'SERVICE_HAS_OTHER_CAMPAIGN');
      row = TwilioRestA2pClient.one(rows, 'DUPLICATE_CAMPAIGN');
      if (!row) {
        const form = campaignForm(facts, brandSid);
        // Billed: campaign vetting and the monthly campaign fee (HON pays the monthly fee).
        await this.paceBilled();
        row = await this.post(base, sub, form, 'CAMPAIGN_REJECTED');
      }
    }
    if (typeof row.sid !== 'string' || !CAMPAIGN_SID.test(row.sid)) throw new TwilioProvisioningError('UNKNOWN');
    return { sid: row.sid, review: campaignReview(row.campaign_status) };
  }
}
