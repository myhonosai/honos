import { validateStaffAlertReceipt, validateStaffAlertSettings, validateStaffAlertSettingsInput, type StaffAlertReceipt, type StaffAlertSettings, type StaffAlertSettingsInput } from '@hon/contracts';
import { reportConfirmedSessionInvalidation } from '../session-invalidation';

/**
 * 0780/0795 own alert switches. Fixed same-origin path for exactly one verified school; the ids are selectors only and the API
 * re-derives the person, school and permission from the signed session. A save is frozen with its key, so an unknown
 * outcome is retried byte for byte and never counted as saved.
 */
export type StaffAlertScope = Readonly<{ organizationId: string; schoolId: string }>;
export type StaffAlertFailure = 'SESSION' | 'FORBIDDEN' | 'INVALID' | 'CONFLICT' | 'UNAVAILABLE' | 'UNKNOWN';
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
