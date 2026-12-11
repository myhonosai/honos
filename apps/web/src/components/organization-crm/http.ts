import {
  ORGANIZATION_AGREEMENT_TAKE_UPDATE_COMMAND, ORGANIZATION_CRM_COMMAND, ORGANIZATION_CRM_STAFF_COMMAND, validateOrganizationCrmStaffCommand, verifyOrganizationCrmStaff, verifyOrganizationCrmStaffResult,
  type OrganizationCrmStaff, type OrganizationCrmStaffCommand, type OrganizationCrmStaffResult, ORGANIZATION_PLAN_TAKE_UPDATE_COMMAND, ORGANIZATION_RANK_CHART_TAKE_UPDATE_COMMAND, validateOrganizationCrmCommand, verifyOrganizationCrm, verifyOrganizationCrmCommandResult,
  verifyOrganizationLocationResult, verifySchoolOrganizationAgreement, verifySchoolOrganizationMembershipPlans, verifySchoolOrganizationRankCharts,
  type OrganizationCrm, type OrganizationCrmCommand, type OrganizationCrmCommandResult, type OrganizationLocationResult, type SchoolOrganizationAgreementRead, type SchoolOrganizationMembershipPlans, type SchoolOrganizationRankCharts,
  verifyOrganizationSopProgress, type OrganizationSopProgress,
  ORGANIZATION_TEMPLATE_TAKE_UPDATE_COMMAND, ORGANIZATION_DESIGN_TAKE_UPDATE_COMMAND, verifySchoolOrganizationMarketing, type SchoolOrganizationMarketing,
  ORGANIZATION_AI_TAKE_UPDATE_COMMAND, verifySchoolOrganizationAi, type SchoolOrganizationAi,
  ORGANIZATION_CRM_TRANSFER_COMMAND, ORGANIZATION_CRM_STUDENT_SEARCH_COMMAND, validateOrganizationStudentTransfer, validateOrganizationStudentSearch,
  verifyOrganizationStudentTransferResult, verifyOrganizationStudentTransfers, verifyOrganizationStudentSearch, verifySchoolStudentTransfers,
  type OrganizationStudentTransferInput, type OrganizationStudentTransferResult, type OrganizationStudentTransfers, type OrganizationStudentSearch, type SchoolStudentTransfers,
  ORGANIZATION_CRM_PEOPLE_SEARCH_COMMAND, validateOrganizationPeopleSearch, verifyOrganizationPeopleSearch, type OrganizationPeopleSearch,
  ORGANIZATION_CRM_CALENDAR_COMMAND, validateOrganizationCalendar, verifyOrganizationCalendar, type OrganizationCalendar, type OrganizationCalendarInput,
  verifyMyOrganizations, type MyOrganizations,
} from '@hon/contracts';
import { reportConfirmedSessionInvalidation } from '../session-invalidation';

/**
 * Organization CRM (0746) from the browser: one read and one command route at the school in use. Every command sends its own
 * X-HON-Human-Command and Idempotency-Key; the server re-proves the live group owner and every rule.
 */
export type OrganizationCrmScope = Readonly<{ organizationId: string; schoolId: string }>;
/** Group-wide calls: a location (opened through School CRM) or none (Organization CRM at /org, 0785). */
export type OrganizationGroupScope = Readonly<{ organizationId: string; schoolId: string | null }>;
export type Owned = () => boolean;
export type OrganizationCrmErrorKind = 'SESSION' | 'DENIED' | 'CHANGED' | 'EXISTS' | 'STOPPED' | 'NO_CHANGE' | 'IN_USE' | 'INVALID' | 'GONE' | 'TOO_MANY' | 'UNKNOWN';
export class OrganizationCrmError extends Error { constructor(readonly kind: OrganizationCrmErrorKind) { super(kind); } }

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const JSON_TYPE = /^application\/json(?:\s*;|$)/i;
function id(value: string): string { if (!UUID.test(value)) throw new OrganizationCrmError('INVALID'); return value.toLowerCase(); }
/** The group's own routes: with no location (Organization CRM as its own layer, 0785) the server uses the group owner's own. */
const base = (scope: OrganizationGroupScope) => scope.schoolId === null ? `/api/v1/organizations/${id(scope.organizationId)}/organization-crm`
  : `/api/v1/organizations/${id(scope.organizationId)}/schools/${id(scope.schoolId)}/organization-crm`;

export function organizationCrmErrorKind(status: number, code: string | null): OrganizationCrmErrorKind {
  if (status === 403) return 'DENIED';
  if (status === 404) return 'GONE';
  if (status === 400) return 'INVALID';
  if (status === 409 && code === 'VERSION_CONFLICT') return 'CHANGED';
  if (status === 409 && (code === 'ORGANIZATION_CRM_NAME_EXISTS' || code === 'ORGANIZATION_CRM_STAFF_EXISTS')) return 'EXISTS';
  if (status === 409 && code === 'ORGANIZATION_CRM_ITEM_STOPPED') return 'STOPPED';
  if (status === 409 && code === 'ORGANIZATION_CRM_NO_CHANGE') return 'NO_CHANGE';
  if (status === 409 && (code === 'ORGANIZATION_CRM_RANK_IN_USE' || code === 'ORGANIZATION_CRM_TRANSFER_UNAVAILABLE')) return 'IN_USE';
  if (status === 409 && code === 'ORGANIZATION_CRM_TRANSFER_EXISTS') return 'EXISTS';
  if (status === 409 && code === 'IDEMPOTENCY_KEY_REUSED') return 'INVALID';
  if (status === 422 && code === 'ORGANIZATION_CRM_CALENDAR_TOO_MANY_LOCATIONS') return 'TOO_MANY';
  return 'UNKNOWN';
}
const codeOf = (v: unknown): string | null => {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const o = v as Record<string, unknown>;
  const inner = o.message && typeof o.message === 'object' ? (o.message as Record<string, unknown>).code : undefined;
  return typeof o.code === 'string' ? o.code : typeof inner === 'string' ? inner : null;
};

async function exchange<T>(path: string, verify: (v: unknown) => T, signal: AbortSignal, owned: Owned, command?: Readonly<{ body: unknown; key: string | null; name?: string }>): Promise<T> {
  if (command && command.key !== null && !UUID.test(command.key)) throw new OrganizationCrmError('INVALID');
  let r: Response;
  try {
    r = await fetch(path, { method: command ? 'POST' : 'GET', credentials: 'same-origin', mode: 'same-origin', cache: 'no-store', redirect: 'error',
      referrerPolicy: 'no-referrer', signal,
      headers: { Accept: 'application/json', ...(command ? { 'Content-Type': 'application/json', 'X-HON-Human-Command': command.name ?? ORGANIZATION_CRM_COMMAND, ...(command.key === null ? {} : { 'Idempotency-Key': command.key }) } : {}) },
      ...(command ? { body: JSON.stringify(command.body) } : {}) });
  } catch (error) { if (signal.aborted) throw error; throw new OrganizationCrmError('UNKNOWN'); }
  signal.throwIfAborted();
  if (r.status === 401) { if (owned()) reportConfirmedSessionInvalidation(); throw new OrganizationCrmError('SESSION'); }
  let value: unknown = null;
  if (!r.redirected && JSON_TYPE.test(r.headers.get('content-type') ?? '')) {
    const text = await r.text();
    if (text.length > 4_000_000) throw new OrganizationCrmError('UNKNOWN');
    try { value = JSON.parse(text) as unknown; } catch { value = null; }
  }
  if (r.status !== 200) throw new OrganizationCrmError(organizationCrmErrorKind(r.status, codeOf(value)));
  try {
    if (!value || typeof value !== 'object' || Array.isArray(value) || !Object.hasOwn(value, 'data')) throw new Error('shape');
    return verify((value as { data: unknown }).data);
  } catch { throw new OrganizationCrmError('UNKNOWN'); }
}

export interface OrganizationCrmApi {
  read(scope: OrganizationGroupScope, signal: AbortSignal, owned: Owned): Promise<OrganizationCrm>;
  command(scope: OrganizationGroupScope, input: OrganizationCrmCommand, key: string, signal: AbortSignal, owned: Owned): Promise<OrganizationCrmCommandResult>;
}
export const organizationCrmApi: OrganizationCrmApi = {
  read(scope, signal, owned) {
    return Promise.resolve().then(() => exchange(base(scope), (v) => verifyOrganizationCrm(v, scope.organizationId), signal, owned));
  },
  command(scope, input, key, signal, owned) {
    return Promise.resolve().then(() => {
      let body: OrganizationCrmCommand;
      try { body = validateOrganizationCrmCommand(input); } catch { throw new OrganizationCrmError('INVALID'); }
      return exchange(`${base(scope)}/items`, (v) => verifyOrganizationCrmCommandResult(v, body.operation), signal, owned, { body, key });
    });
  },
};

/** School CRM (0747): which membership plans here came from the organization, and taking a newer Starting point version. */
const plansBase = (scope: OrganizationCrmScope) => `/api/v1/organizations/${id(scope.organizationId)}/schools/${id(scope.schoolId)}/billing/membership-plans`;
export const schoolOrganizationPlansApi = {
  read(scope: OrganizationCrmScope, signal: AbortSignal, owned: Owned): Promise<SchoolOrganizationMembershipPlans> {
    return Promise.resolve().then(() => exchange(`${plansBase(scope)}/organization`, verifySchoolOrganizationMembershipPlans, signal, owned));
  },
  takeUpdate(scope: OrganizationCrmScope, planId: string, key: string, signal: AbortSignal, owned: Owned): Promise<OrganizationLocationResult> {
    return Promise.resolve().then(() => exchange(`${plansBase(scope)}/${id(planId)}/take-organization-update`, verifyOrganizationLocationResult, signal, owned,
      { body: {}, key, name: ORGANIZATION_PLAN_TAKE_UPDATE_COMMAND }));
  },
};

/** School CRM (0748): whether this location's membership agreement came from the organization, and taking a newer Starting point version. */
const agreementBase = (scope: OrganizationCrmScope) => `/api/v1/organizations/${id(scope.organizationId)}/schools/${id(scope.schoolId)}/membership-agreement/organization`;
export const schoolOrganizationAgreementApi = {
  read(scope: OrganizationCrmScope, signal: AbortSignal, owned: Owned): Promise<SchoolOrganizationAgreementRead> {
    return Promise.resolve().then(() => exchange(agreementBase(scope), verifySchoolOrganizationAgreement, signal, owned));
  },
  takeUpdate(scope: OrganizationCrmScope, itemId: string, key: string, signal: AbortSignal, owned: Owned): Promise<OrganizationLocationResult> {
    return Promise.resolve().then(() => exchange(`${agreementBase(scope)}/${id(itemId)}/take-update`, verifyOrganizationLocationResult, signal, owned,
      { body: {}, key, name: ORGANIZATION_AGREEMENT_TAKE_UPDATE_COMMAND }));
  },
};
/** School CRM (0749): which rank setup programs here came from the organization, and taking a newer Starting point belt chart. */
const rankBase = (scope: OrganizationCrmScope) => `/api/v1/organizations/${id(scope.organizationId)}/schools/${id(scope.schoolId)}/rank-setup`;
export const schoolOrganizationRankChartsApi = {
  read(scope: OrganizationCrmScope, signal: AbortSignal, owned: Owned): Promise<SchoolOrganizationRankCharts> {
    return Promise.resolve().then(() => exchange(`${rankBase(scope)}/organization`, verifySchoolOrganizationRankCharts, signal, owned));
  },
  takeUpdate(scope: OrganizationCrmScope, curriculumId: string, key: string, signal: AbortSignal, owned: Owned): Promise<OrganizationLocationResult> {
    return Promise.resolve().then(() => exchange(`${rankBase(scope)}/programs/${id(curriculumId)}/take-organization-update`, verifyOrganizationLocationResult, signal, owned,
      { body: {}, key, name: ORGANIZATION_RANK_CHART_TAKE_UPDATE_COMMAND }));
  },
};

/** Organization CRM staff and regions (0750): one read and one command route, its own command marker. */
export const organizationStaffApi = {
  read(scope: OrganizationGroupScope, signal: AbortSignal, owned: Owned): Promise<OrganizationCrmStaff> {
    return Promise.resolve().then(() => exchange(`${base(scope)}/staff`, verifyOrganizationCrmStaff, signal, owned));
  },
  command(scope: OrganizationGroupScope, input: OrganizationCrmStaffCommand, key: string, signal: AbortSignal, owned: Owned): Promise<OrganizationCrmStaffResult> {
    return Promise.resolve().then(() => {
      let body: OrganizationCrmStaffCommand;
      try { body = validateOrganizationCrmStaffCommand(input); } catch { throw new OrganizationCrmError('INVALID'); }
      return exchange(`${base(scope)}/staff`, (v) => verifyOrganizationCrmStaffResult(v, body.operation), signal, owned, { body, key, name: ORGANIZATION_CRM_STAFF_COMMAND });
    });
  },
};
export type OrganizationStaffApi = typeof organizationStaffApi;

/** Organization CRM staff SOPs (0751): who has not read each group SOP's current version at each location. */
export const organizationSopApi = {
  progress(scope: OrganizationGroupScope, signal: AbortSignal, owned: Owned): Promise<OrganizationSopProgress> {
    return Promise.resolve().then(() => exchange(`${base(scope)}/sops`, verifyOrganizationSopProgress, signal, owned));
  },
};
export type OrganizationSopApi = typeof organizationSopApi;

/** School CRM (0752/0753): what this location has from the organization (brand kit, templates, announcements, posts, designs); Take update for a template or design. */
const marketingBase = (scope: OrganizationCrmScope) => `/api/v1/organizations/${id(scope.organizationId)}/schools/${id(scope.schoolId)}/organization-marketing`;
export const schoolOrganizationMarketingApi = {
  read(scope: OrganizationCrmScope, signal: AbortSignal, owned: Owned): Promise<SchoolOrganizationMarketing> {
    return Promise.resolve().then(() => exchange(marketingBase(scope), verifySchoolOrganizationMarketing, signal, owned));
  },
  takeUpdate(scope: OrganizationCrmScope, templateId: string, key: string, signal: AbortSignal, owned: Owned): Promise<OrganizationLocationResult> {
    return Promise.resolve().then(() => exchange(`${marketingBase(scope)}/templates/${id(templateId)}/take-update`, verifyOrganizationLocationResult, signal, owned,
      { body: {}, key, name: ORGANIZATION_TEMPLATE_TAKE_UPDATE_COMMAND }));
  },
  /** 0753: replace this location's copy of a group design with the group's newest version. */
  takeDesignUpdate(scope: OrganizationCrmScope, designId: string, key: string, signal: AbortSignal, owned: Owned): Promise<OrganizationLocationResult> {
    return Promise.resolve().then(() => exchange(`${marketingBase(scope)}/designs/${id(designId)}/take-update`, verifyOrganizationLocationResult, signal, owned,
      { body: {}, key, name: ORGANIZATION_DESIGN_TAKE_UPDATE_COMMAND }));
  },
};
export type SchoolOrganizationMarketingApi = typeof schoolOrganizationMarketingApi;
export const NO_ORGANIZATION_MARKETING: SchoolOrganizationMarketing = Object.freeze({ branding: null, templates: [], announcements: [], posts: [], designs: [] });
/** What the organization sends here; null while unknown. Only a refused read (403) means "nothing". */
export async function readOrganizationMarketing(scope: OrganizationCrmScope, signal: AbortSignal, api: SchoolOrganizationMarketingApi = schoolOrganizationMarketingApi): Promise<SchoolOrganizationMarketing | null> {
  try { return await api.read(scope, signal, () => true); }
  catch (e) { return e instanceof OrganizationCrmError && e.kind === 'DENIED' ? NO_ORGANIZATION_MARKETING : null; }
}

/** School CRM (0754): the AI training cards, AI reply rules and lead forms this location has from the organization; Take update for a
 * Starting point card or reply rules (by the organization item, since reply rules have no row of their own to name). */
const aiBase = (scope: OrganizationCrmScope) => `/api/v1/organizations/${id(scope.organizationId)}/schools/${id(scope.schoolId)}/organization-ai`;
export const schoolOrganizationAiApi = {
  read(scope: OrganizationCrmScope, signal: AbortSignal, owned: Owned): Promise<SchoolOrganizationAi> {
    return Promise.resolve().then(() => exchange(aiBase(scope), verifySchoolOrganizationAi, signal, owned));
  },
  takeUpdate(scope: OrganizationCrmScope, itemId: string, key: string, signal: AbortSignal, owned: Owned): Promise<OrganizationLocationResult> {
    return Promise.resolve().then(() => exchange(`${aiBase(scope)}/items/${id(itemId)}/take-update`, verifyOrganizationLocationResult, signal, owned,
      { body: {}, key, name: ORGANIZATION_AI_TAKE_UPDATE_COMMAND }));
  },
};
export type SchoolOrganizationAiApi = typeof schoolOrganizationAiApi;
export const NO_ORGANIZATION_AI: SchoolOrganizationAi = Object.freeze({ settings: null, trainingItems: [], leadForms: [] });
/** What the organization sends to this location's AI team and lead forms; null while unknown. Only a refused read (403) means "nothing". */
export async function readOrganizationAi(scope: OrganizationCrmScope, signal: AbortSignal, api: SchoolOrganizationAiApi = schoolOrganizationAiApi): Promise<SchoolOrganizationAi | null> {
  try { return await api.read(scope, signal, () => true); }
  catch (e) { return e instanceof OrganizationCrmError && e.kind === 'DENIED' ? NO_ORGANIZATION_AI : null; }
}

/** Organization CRM (0755): find students at a location, move one to another location, and the group's moves. */
export const organizationTransfersApi = {
  students(scope: OrganizationGroupScope, schoolId: string, text: string, signal: AbortSignal, owned: Owned): Promise<OrganizationStudentSearch> {
    return Promise.resolve().then(() => {
      let body;
      try { body = validateOrganizationStudentSearch({ schoolId, text }); } catch { throw new OrganizationCrmError('INVALID'); }
      return exchange(`${base(scope)}/transfers/students`, (v) => verifyOrganizationStudentSearch(v, body.schoolId), signal, owned,
        { body, key: null, name: ORGANIZATION_CRM_STUDENT_SEARCH_COMMAND });
    });
  },
  transfers(scope: OrganizationGroupScope, signal: AbortSignal, owned: Owned): Promise<OrganizationStudentTransfers> {
    return Promise.resolve().then(() => exchange(`${base(scope)}/transfers`, verifyOrganizationStudentTransfers, signal, owned));
  },
  transfer(scope: OrganizationGroupScope, input: OrganizationStudentTransferInput, key: string, signal: AbortSignal, owned: Owned): Promise<OrganizationStudentTransferResult> {
    return Promise.resolve().then(() => {
      let body: OrganizationStudentTransferInput;
      try { body = validateOrganizationStudentTransfer(input); } catch { throw new OrganizationCrmError('INVALID'); }
      return exchange(`${base(scope)}/transfers`, (v) => verifyOrganizationStudentTransferResult(v, body), signal, owned, { body, key, name: ORGANIZATION_CRM_TRANSFER_COMMAND });
    });
  },
};
export type OrganizationTransfersApi = typeof organizationTransfersApi;

/** School CRM (0755): students moved into or out of this location (people.read). */
export const schoolStudentTransfersApi = {
  read(scope: OrganizationCrmScope, signal: AbortSignal, owned: Owned): Promise<SchoolStudentTransfers> {
    return Promise.resolve().then(() => exchange(`/api/v1/organizations/${id(scope.organizationId)}/schools/${id(scope.schoolId)}/student-transfers`,
      verifySchoolStudentTransfers, signal, owned));
  },
};
export type SchoolStudentTransfersApi = typeof schoolStudentTransfersApi;

/** Organization CRM (0772): people and open leads at every active location of the group, by name, email or phone (read only). */
export const organizationPeopleApi = {
  search(scope: OrganizationGroupScope, text: string, signal: AbortSignal, owned: Owned): Promise<OrganizationPeopleSearch> {
    return Promise.resolve().then(() => {
      let body;
      try { body = validateOrganizationPeopleSearch({ text }); } catch { throw new OrganizationCrmError('INVALID'); }
      return exchange(`${base(scope)}/people/search`, verifyOrganizationPeopleSearch, signal, owned, { body, key: null, name: ORGANIZATION_CRM_PEOPLE_SEARCH_COMMAND });
    });
  },
};
export type OrganizationPeopleApi = typeof organizationPeopleApi;

/** 0773: every active location's classes for up to 14 days, read only. */
export const organizationCalendarApi = {
  read(scope: OrganizationGroupScope, input: OrganizationCalendarInput, signal: AbortSignal, owned: Owned): Promise<OrganizationCalendar> {
    return Promise.resolve().then(() => {
      let body: OrganizationCalendarInput;
      try { body = validateOrganizationCalendar(input); } catch { throw new OrganizationCrmError('INVALID'); }
      return exchange(`${base(scope)}/calendar`, (v) => verifyOrganizationCalendar(v, body), signal, owned, { body, key: null, name: ORGANIZATION_CRM_CALENDAR_COMMAND });
    });
  },
};
export type OrganizationCalendarApi = typeof organizationCalendarApi;

/** 0785: the organizations this person runs as a live group owner, with their active locations (Organization CRM at /org). */
export interface MyOrganizationsApi { read(signal: AbortSignal, owned: Owned): Promise<MyOrganizations> }
export const myOrganizationsApi: MyOrganizationsApi = {
  read(signal, owned) { return exchange('/api/v1/staff/my-organizations', verifyMyOrganizations, signal, owned); },
};
