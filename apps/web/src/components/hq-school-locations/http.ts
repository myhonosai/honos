import { reportConfirmedSessionInvalidation } from '../session-invalidation';

/** 0737 "Add a location": a new school in an existing organization. The server decides authority on every request. */
export type LocationForm = Readonly<{ schoolName: string; schoolSlug: string; timezone: string }>;
export type LocationRequest = Readonly<{ organizationId: string; principalId: string; key: string; body: string }>;
export type LocationReceipt = Readonly<{ organizationId: string; schoolId: string; schoolName: string; locationCount: number; replayed: boolean; actorPrincipalId: string }>;
export type LocationProblem = 'INVALID' | 'SLUG_TAKEN' | 'LIMIT' | 'FORBIDDEN' | 'GONE' | 'MISMATCH' | 'BUSY' | 'OWNER_ONLY' | 'UNKNOWN';
export class LocationError extends Error { constructor(readonly problem: LocationProblem) { super('Location could not be added.'); } }
export interface LocationApi {
  authorize(signal: AbortSignal): Promise<string>;
  send(request: LocationRequest): Promise<LocationReceipt>;
}
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const UNSAFE = /[\x00-\x1f\x7f-\x9f​-‏‪-‮⁠-⁯﻿]/;
const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
function closed(value: unknown, keys: readonly string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).length !== keys.length || keys.some(k => !Object.hasOwn(value, k))) throw new LocationError('UNKNOWN');
  return value as Record<string, unknown>;
}
function id(value: unknown): string { if (typeof value !== 'string' || !UUID.test(value)) throw new LocationError('UNKNOWN'); return value.toLowerCase(); }

/** "Ideal Martial Arts — Thousand Oaks" -> "ideal-martial-arts-thousand-oaks" (at most 80). A suggestion only; HQ can change it. */
export function slugFromName(name: string): string {
  return name.normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80).replace(/-+$/, '');
}

export function createLocationRequest(organizationId: string, form: LocationForm, principalId: string): LocationRequest {
  const body = { schoolName: form.schoolName.trim(), schoolSlug: form.schoolSlug.trim().toLowerCase(), timezone: form.timezone.trim() };
  if (!body.schoolName || body.schoolName.length > 120 || UNSAFE.test(body.schoolName) || !SLUG.test(body.schoolSlug) || body.schoolSlug.length > 80
    || !body.timezone || body.timezone.length > 64) throw new LocationError('INVALID');
  try { new Intl.DateTimeFormat('en', { timeZone: body.timezone }); } catch { throw new LocationError('INVALID'); }
  return Object.freeze({ organizationId: id(organizationId), principalId: id(principalId), key: crypto.randomUUID(), body: JSON.stringify(body) });
}

export function verifyLocationReceipt(value: unknown, status: number, request: LocationRequest): LocationReceipt {
  const root = closed(value, ['data', 'meta']);
  const d = closed(root.data, ['organizationId', 'schoolId', 'schoolName', 'locationCount', 'replayed', 'actorPrincipalId']);
  const meta = closed(root.meta, ['replayed']);
  if (typeof d.replayed !== 'boolean' || meta.replayed !== d.replayed || status !== (d.replayed ? 200 : 201)) throw new LocationError('UNKNOWN');
  if (typeof d.schoolName !== 'string' || !d.schoolName || d.schoolName.length > 120 || UNSAFE.test(d.schoolName)
    || typeof d.locationCount !== 'number' || !Number.isInteger(d.locationCount) || d.locationCount < 2 || d.locationCount > 20) throw new LocationError('UNKNOWN');
  if (id(d.organizationId) !== request.organizationId || id(d.actorPrincipalId) !== request.principalId) throw new LocationError('UNKNOWN');
  return Object.freeze({ organizationId: id(d.organizationId), schoolId: id(d.schoolId), schoolName: d.schoolName, locationCount: d.locationCount,
    replayed: d.replayed, actorPrincipalId: id(d.actorPrincipalId) });
}

const CODES: Record<string, LocationProblem> = { HQ_PROVISIONING_INPUT_INVALID: 'INVALID', HQ_LOCATION_SLUG_TAKEN: 'SLUG_TAKEN', HQ_LOCATION_LIMIT: 'LIMIT',
  HQ_PROVISIONING_FORBIDDEN: 'FORBIDDEN', HQ_LOCATION_ORGANIZATION_UNAVAILABLE: 'GONE', HQ_EXPECTED_PRINCIPAL_MISMATCH: 'MISMATCH', HQ_PROVISIONING_IN_PROGRESS: 'BUSY' };
const options = { credentials: 'same-origin', mode: 'same-origin', cache: 'no-store', redirect: 'error', referrerPolicy: 'no-referrer' } as const;
export const locationApi: LocationApi = {
  async authorize(signal) {
    const response = await fetch('/api/v1/hq/session', { ...options, method: 'GET', headers: { Accept: 'application/json' }, signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]) });
    if (response.status === 401) reportConfirmedSessionInvalidation();
    if (!response.ok) throw new LocationError(response.status === 403 ? 'FORBIDDEN' : 'UNKNOWN');
    const scope = closed(closed(await response.json(), ['data']).data, ['principalId', 'hqRole']);
    // The session does not expose onboarding permission codes; the HQ owner is the only role the screen can prove.
    if (scope.hqRole !== 'HON_HQ_OWNER') throw new LocationError('OWNER_ONLY');
    return id(scope.principalId);
  },
  async send(request) {
    let response: Response;
    try {
      response = await fetch(`/api/v1/hq/organizations/${request.organizationId}/schools`, { ...options, method: 'POST',
        headers: { Accept: 'application/json', 'Content-Type': 'application/json', 'X-HON-Human-Command': 'hq-school-location-add',
          'X-HON-Expected-Principal': request.principalId, 'Idempotency-Key': request.key }, body: request.body, signal: AbortSignal.timeout(15000) });
    } catch { throw new LocationError('UNKNOWN'); }
    if (!response.ok) {
      let code: unknown = null;
      try { code = closed(await response.json(), ['code']).code; } catch { /* unverified refusals keep the unknown outcome */ }
      const problem = typeof code === 'string' && response.status < 500 ? CODES[code] : undefined;
      throw new LocationError(problem ?? 'UNKNOWN');
    }
    return verifyLocationReceipt(await response.json(), response.status, request);
  },
};
