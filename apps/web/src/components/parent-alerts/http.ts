import {
  validateSetParentAutoAlertSettingsInput, verifyParentAutoAlertSettings, type ParentAutoAlertSettings, type ParentAutoAlertSwitches,
} from '@hon/contracts';

/**
 * Automatic parent app alerts (0800): same-origin browser commands only. Staff send the shell's school scope, which the
 * server checks again with family_messages.manage. Saving only records the switches; phones get alerts from the push worker.
 */
export class ParentAlertsAccessError extends Error { constructor(message: string, readonly status: number) { super(message); } }
/** A definite refusal: nothing was saved, so a retry is a new command. */
export class ParentAlertsRefusal extends Error {}
export type ParentAlertsScope = Readonly<{ organizationId: string; schoolId: string }>;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function invalid(): never { throw new Error('The answer could not be checked. Nothing is assumed. Refresh to see the current switches.'); }
const MESSAGES: Record<string, string> = {
  VERSION_CONFLICT: 'Someone changed these switches. Refresh to see the latest.',
  VALIDATION_FAILED: 'These switches could not be saved. Refresh and try again.',
  IDEMPOTENCY_KEY_REUSED: 'This save could not be matched to the earlier one. Refresh and try again.',
};

async function call(url: string, method: 'GET' | 'POST', body?: unknown, key?: string): Promise<unknown> {
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (method === 'POST') { headers['Content-Type'] = 'application/json'; headers['X-HON-Human-Command'] = 'parent_alerts.set'; if (key) headers['Idempotency-Key'] = key; }
  const response = await fetch(url, { method, credentials: 'same-origin', mode: 'same-origin', redirect: 'error', cache: 'no-store', referrerPolicy: 'no-referrer', headers,
    ...(method === 'POST' ? { body: JSON.stringify(body) } : {}) });
  if (!/^application\/json(?:\s*;|$)/i.test(response.headers.get('content-type') ?? '')) invalid();
  const value: unknown = await response.json().catch(() => invalid());
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid();
  const root = value as Record<string, unknown>;
  if (!response.ok) {
    if (response.status === 401) throw new ParentAlertsAccessError('Your session has ended. Sign in again.', 401);
    if (response.status === 403) throw new ParentAlertsAccessError('Parent app notifications are not available on this account right now.', 403);
    if (MESSAGES[String(root.code)]) throw new ParentAlertsRefusal(MESSAGES[String(root.code)]!);
    throw new Error('Parent app notifications are unavailable right now. If you were saving, it may or may not have gone through. Refresh to check.');
  }
  if (!Object.hasOwn(root, 'data')) invalid();
  return root.data;
}
function path(scope: ParentAlertsScope): string {
  if (!UUID.test(scope.organizationId) || !UUID.test(scope.schoolId)) invalid();
  return `/api/v1/organizations/${scope.organizationId.toLowerCase()}/schools/${scope.schoolId.toLowerCase()}/parent-alerts`;
}
export async function loadParentAlerts(scope: ParentAlertsScope): Promise<ParentAutoAlertSettings> {
  return verifyParentAutoAlertSettings(await call(path(scope), 'GET'));
}
export async function saveParentAlerts(scope: ParentAlertsScope, switches: ParentAutoAlertSwitches, expectedVersion: number, key: string): Promise<ParentAutoAlertSettings> {
  const input = validateSetParentAutoAlertSettingsInput({ ...switches, expectedVersion });
  return verifyParentAutoAlertSettings(await call(path(scope), 'POST', input, key), input);
}
