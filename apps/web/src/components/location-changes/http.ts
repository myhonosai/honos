import { SAAS_COMMANDS, saasUuid, validateSaasLocationChangeReceipt, validateSaasLocationChangesView,
  type SaasLocationChangeInput, type SaasLocationChangeReceipt, type SaasLocationChangesView } from '@hon/contracts';
import { currentSessionGeneration, reportSessionInvalidationIfCurrent } from '../session-invalidation';

/**
 * 0812 (owner, 2026-12-19: "Owner adds it, sees new total"): the school owner adds or closes a location after subscribing.
 * The page reads the next total, the owner confirms it, and the server refuses if the total changed since. A paying plan's
 * change goes to the payment provider first; the location appears only once the provider says yes.
 */
export class LocationChangeError extends Error {
  constructor(readonly code: string, readonly status = 0, readonly uncertain = false) { super('HON could not confirm this step.'); }
}
const CODES = new Set(['SAAS_FORBIDDEN','SAAS_UNAVAILABLE','SAAS_LOCATION_CHANGE_UNAVAILABLE','SAAS_LOCATION_CHANGE_IN_PROGRESS',
  'SAAS_LOCATION_CLOSE_NOT_ALLOWED','SAAS_LOCATION_LIMIT','SAAS_LOCATION_SLUG_TAKEN','SAAS_LOCATION_PRICE_CONFIRMATION_REQUIRED',
  'SAAS_LOCATION_PRICE_UNAVAILABLE','SAAS_SCHEDULE_PROVIDER_UNAVAILABLE','SAAS_SCHEDULE_PROVIDER_MODE_MISMATCH','SAAS_OUTCOME_UNKNOWN',
  'IDEMPOTENCY_KEY_REUSED','IDEMPOTENCY_IN_PROGRESS','INVALID_SAAS_INPUT','SAAS_LOCATION_COUNT_MISMATCH','SAAS_LOCATION_CLOSE_AUTOPAY_ACTIVE',
  // 0828 plan changes share this exchange.
  'SAAS_PLAN_CHANGE_UNAVAILABLE','SAAS_PLAN_CHANGE_NOT_ALLOWED','SAAS_PLAN_PRICE_CONFIRMATION_REQUIRED','SAAS_PLAN_CHANGE_IN_PROGRESS']);
const options = { mode: 'same-origin', credentials: 'same-origin', cache: 'no-store', redirect: 'error', referrerPolicy: 'no-referrer' } as const;

export async function exchange(path: string, command?: { key: string | null; body: unknown }, commandName: string = SAAS_COMMANDS.changeLocations): Promise<unknown> {
  let response: Response;
  const sentIn = currentSessionGeneration();
  try {
    response = await fetch(path, { ...options, method: command ? 'POST' : 'GET', signal: AbortSignal.timeout(command ? 45_000 : 15_000),
      headers: { Accept: 'application/json', ...(command ? { 'Content-Type': 'application/json', 'X-HON-Human-Command': commandName,
        ...(command.key ? { 'Idempotency-Key': command.key } : {}) } : {}) },
      ...(command ? { body: JSON.stringify(command.body) } : {}) });
  } catch { throw new LocationChangeError(command ? 'UNKNOWN' : 'UNAVAILABLE', 0, !!command); }
  // An expired sign-in ends the session (only the one this request was sent in), so the page asks to sign in again.
  if (response.status === 401) reportSessionInvalidationIfCurrent(sentIn);
  if (!response.ok) {
    let code = '';
    try { const raw = await response.text(); if (raw.length < 4000) { const v = JSON.parse(raw) as { code?: unknown }; if (typeof v?.code === 'string' && CODES.has(v.code)) code = v.code; } } catch { /* never show private bodies */ }
    // A provider that did not answer leaves the change saved and waiting: the same key asks again, nothing happens twice.
    const uncertain = !!command && (![400,401,403,404,409,422].includes(response.status) || code === 'IDEMPOTENCY_IN_PROGRESS' || code === 'SAAS_OUTCOME_UNKNOWN');
    throw new LocationChangeError(response.status === 401 ? 'UNAUTHORIZED' : response.status === 403 ? 'FORBIDDEN' : code || (uncertain ? 'UNKNOWN' : 'UNAVAILABLE'), response.status, uncertain);
  }
  try {
    if (response.status !== 200 || response.redirected || !/^application\/json(?:\s*;|$)/i.test(response.headers.get('content-type') ?? '')
      || !/(?:^|,)\s*no-store\s*(?:,|$)/i.test(response.headers.get('cache-control') ?? '')) throw new Error('shape');
    const raw = await response.text(); if (raw.length > 200_000) throw new Error('size');
    const body = JSON.parse(raw) as unknown;
    if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).length !== 1 || !Object.hasOwn(body, 'data')) throw new Error('shape');
    return (body as { data: unknown }).data;
  } catch { throw new LocationChangeError(command ? 'UNKNOWN' : 'INVALID_RESPONSE', 0, !!command); }
}

const base = (schoolId: string) => `/api/v1/schools/${saasUuid(schoolId)}/hon-os-subscription-schedule-bindings/locations`;

export interface LocationChangesApi {
  read(schoolId: string): Promise<SaasLocationChangesView>;
  change(schoolId: string, input: SaasLocationChangeInput, key: string): Promise<SaasLocationChangeReceipt>;
  /** "Check again": finish a change still waiting on the provider, from any device, by anyone allowed to change locations. */
  resume(schoolId: string, changeId: string): Promise<SaasLocationChangeReceipt>;
}
export const locationChangesApi: LocationChangesApi = {
  async read(schoolId) {
    let r: SaasLocationChangesView;
    try { r = validateSaasLocationChangesView(await exchange(base(schoolId))); } catch (e) { if (e instanceof LocationChangeError) throw e; throw new LocationChangeError('INVALID_RESPONSE'); }
    if (r.schoolId.toLowerCase() !== schoolId.toLowerCase()) throw new LocationChangeError('INVALID_RESPONSE');
    return r;
  },
  async change(schoolId, input, key) {
    const data = await exchange(base(schoolId), { key, body: input });
    try { return validateSaasLocationChangeReceipt(data); } catch { throw new LocationChangeError('UNKNOWN', 0, true); }
  },
  async resume(schoolId, changeId) {
    const data = await exchange(`${base(schoolId)}/${saasUuid(changeId)}/resume`, { key: null, body: {} });
    let r: SaasLocationChangeReceipt;
    try { r = validateSaasLocationChangeReceipt(data); } catch { throw new LocationChangeError('UNKNOWN', 0, true); }
    if (r.change.changeId.toLowerCase() !== changeId.toLowerCase()) throw new LocationChangeError('UNKNOWN', 0, true);
    return r;
  },
};

/** A web address name from a location name: lowercase letters and digits joined by single hyphens. */
export function slugFrom(name: string): string {
  return name.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60).replace(/-+$/, '');
}
