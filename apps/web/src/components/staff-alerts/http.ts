import {
  validateStaffAlertPhone, validateStaffAlertPhoneInput, validateStaffAlertPhoneReceipt, validateStaffAlertPhoneVerifyInput, validateStaffAlertReceipt,
  validateStaffAlertSettings, validateStaffAlertSettingsInput, type StaffAlertPhone, type StaffAlertPhoneInput, type StaffAlertPhoneReceipt,
  type StaffAlertPhoneVerifyInput, type StaffAlertReceipt, type StaffAlertSettings, type StaffAlertSettingsInput,
} from '@hon/contracts';
import { reportConfirmedSessionInvalidation } from '../session-invalidation';

/**
 * 0780/0795 own alert switches. Fixed same-origin path for exactly one verified school; the ids are selectors only and the API
 * re-derives the person, school and permission from the signed session. A save is frozen with its key, so an unknown
 * outcome is retried byte for byte and never counted as saved.
 */
export type StaffAlertScope = Readonly<{ organizationId: string; schoolId: string }>;
export type StaffAlertFailure = 'SESSION' | 'FORBIDDEN' | 'INVALID' | 'CONFLICT' | 'UNAVAILABLE' | 'UNKNOWN' | 'CODE_LIMIT' | 'CODE_EXPIRED';
export class StaffAlertError extends Error { constructor(readonly kind: StaffAlertFailure) { super('Alert settings could not be verified.'); } }
export const STAFF_ALERTS_COMMAND = 'staff-alerts';
export type PreparedStaffAlerts = Readonly<{ path: string; key: string; body: string }>;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export function staffAlertsPath(scope: StaffAlertScope): string {
  const org = scope.organizationId.trim().toLowerCase(), school = scope.schoolId.trim().toLowerCase();
  if (!UUID.test(org) || !UUID.test(school)) throw new StaffAlertError('INVALID');
  return `/api/v1/organizations/${org}/schools/${school}/staff-alerts/me`;
}
function data(body: unknown): unknown {
  if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).length !== 1 || !('data' in body)) throw new StaffAlertError('UNAVAILABLE');
  return (body as { data: unknown }).data;
}
async function failure(response: Response): Promise<never> {
  if (response.status === 401) { reportConfirmedSessionInvalidation(); throw new StaffAlertError('SESSION'); }
  if (response.status === 403) throw new StaffAlertError('FORBIDDEN');
  if (response.status === 400) throw new StaffAlertError('INVALID');
  if (response.status === 409) throw new StaffAlertError('CONFLICT');
  throw new StaffAlertError(response.status === 503 ? 'UNKNOWN' : 'UNAVAILABLE');
}

export function prepareStaffAlerts(scope: StaffAlertScope, input: StaffAlertSettingsInput): PreparedStaffAlerts {
  let checked;
  try { checked = validateStaffAlertSettingsInput(input); } catch { throw new StaffAlertError('INVALID'); }
  return Object.freeze({ path: staffAlertsPath(scope), key: crypto.randomUUID(), body: JSON.stringify(checked) });
}

export interface StaffAlertsApi {
  read(scope: StaffAlertScope, signal: AbortSignal): Promise<StaffAlertSettings>;
  send(prepared: PreparedStaffAlerts): Promise<StaffAlertReceipt>;
}
export const STAFF_ALERTS_API: StaffAlertsApi = {
  async read(scope, signal) {
    let response: Response;
    try {
      response = await fetch(staffAlertsPath(scope), { method: 'GET', credentials: 'same-origin', mode: 'same-origin', cache: 'no-store', redirect: 'error', referrerPolicy: 'no-referrer',
        headers: { Accept: 'application/json' }, signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]) });
    } catch (error) { if (signal.aborted) throw error; throw new StaffAlertError('UNAVAILABLE'); }
    if (response.status !== 200) {
      // A read that failed changed nothing: a 503 is simply unavailable here.
      if (response.status === 503) throw new StaffAlertError('UNAVAILABLE');
      return failure(response);
    }
    try { return validateStaffAlertSettings(data(await response.json())); } catch { throw new StaffAlertError('UNAVAILABLE'); }
  },
  async send(prepared) {
    let response: Response;
    try {
      response = await fetch(prepared.path, { method: 'POST', credentials: 'same-origin', mode: 'same-origin', cache: 'no-store', redirect: 'error', referrerPolicy: 'no-referrer',
        headers: { Accept: 'application/json', 'Content-Type': 'application/json', 'X-HON-Human-Command': STAFF_ALERTS_COMMAND, 'Idempotency-Key': prepared.key },
        body: prepared.body, signal: AbortSignal.timeout(20000) });
    } catch { throw new StaffAlertError('UNKNOWN'); }
    if (response.status !== 200) return failure(response);
    try { return validateStaffAlertReceipt(data(await response.json())); } catch { throw new StaffAlertError('UNKNOWN'); }
  },
};

/** 0820 "Text me about new leads": the person's own mobile number, its 6-digit code and one switch. Same rules as above. */
export const staffAlertPhonePath = (scope: StaffAlertScope) => `${staffAlertsPath(scope)}/phone`;

/** Turns what a person types into +E.164: a 10-digit number is taken as US/Canada. Anything else is null (the server re-checks). */
export function toE164(typed: string): string | null {
  const digits = typed.replace(/[^0-9]/g, '');
  const e164 = typed.trim().startsWith('+') ? `+${digits}` : digits.length === 10 ? `+1${digits}` : digits.length === 11 && digits.startsWith('1') ? `+${digits}` : '';
  return /^\+[1-9][0-9]{7,14}$/.test(e164) ? e164 : null;
}

export function prepareStaffAlertPhone(scope: StaffAlertScope, action: 'SET', input: StaffAlertPhoneInput): PreparedStaffAlerts;
export function prepareStaffAlertPhone(scope: StaffAlertScope, action: 'VERIFY', input: StaffAlertPhoneVerifyInput): PreparedStaffAlerts;
export function prepareStaffAlertPhone(scope: StaffAlertScope, action: 'SET' | 'VERIFY', input: StaffAlertPhoneInput | StaffAlertPhoneVerifyInput): PreparedStaffAlerts {
  let checked;
  try { checked = action === 'SET' ? validateStaffAlertPhoneInput(input) : validateStaffAlertPhoneVerifyInput(input); } catch { throw new StaffAlertError('INVALID'); }
  return Object.freeze({ path: action === 'SET' ? staffAlertPhonePath(scope) : `${staffAlertPhonePath(scope)}/verify`, key: crypto.randomUUID(), body: JSON.stringify(checked) });
}

export interface StaffAlertPhoneApi {
  read(scope: StaffAlertScope, signal: AbortSignal): Promise<StaffAlertPhone>;
  send(prepared: PreparedStaffAlerts): Promise<StaffAlertPhoneReceipt>;
}
export const STAFF_ALERT_PHONE_API: StaffAlertPhoneApi = {
  async read(scope, signal) {
    let response: Response;
    try {
      response = await fetch(staffAlertPhonePath(scope), { method: 'GET', credentials: 'same-origin', mode: 'same-origin', cache: 'no-store', redirect: 'error', referrerPolicy: 'no-referrer',
        headers: { Accept: 'application/json' }, signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]) });
    } catch (error) { if (signal.aborted) throw error; throw new StaffAlertError('UNAVAILABLE'); }
    if (response.status !== 200) {
      if (response.status === 503) throw new StaffAlertError('UNAVAILABLE');
      return failure(response);
    }
    try { return validateStaffAlertPhone(data(await response.json())); } catch { throw new StaffAlertError('UNAVAILABLE'); }
  },
  async send(prepared) {
    let response: Response;
    try {
      response = await fetch(prepared.path, { method: 'POST', credentials: 'same-origin', mode: 'same-origin', cache: 'no-store', redirect: 'error', referrerPolicy: 'no-referrer',
        headers: { Accept: 'application/json', 'Content-Type': 'application/json', 'X-HON-Human-Command': STAFF_ALERTS_COMMAND, 'Idempotency-Key': prepared.key },
        body: prepared.body, signal: AbortSignal.timeout(20000) });
    } catch { throw new StaffAlertError('UNKNOWN'); }
    if (response.status === 429) throw new StaffAlertError('CODE_LIMIT');
    if (response.status === 409) {
      const code = await response.json().then((b: { code?: unknown }) => b?.code, () => null);
      if (code === 'STAFF_ALERT_CODE_EXPIRED') throw new StaffAlertError('CODE_EXPIRED');
    }
    if (response.status !== 200) return failure(response);
    try { return validateStaffAlertPhoneReceipt(data(await response.json())); } catch { throw new StaffAlertError('UNKNOWN'); }
  },
};
