import {
  GOOGLE_LEADS_SET_COMMAND, validateGoogleLeadSetInput, verifyGoogleLeadSetResult, verifyGoogleLeadView,
  type GoogleLeadSetInput, type GoogleLeadSetResult, type GoogleLeadView,
} from '@hon/contracts';
import { reportConfirmedSessionInvalidation } from '../session-invalidation';

/**
 * Google lead forms (0764). The read is a plain same-origin GET; saving sends its own X-HON-Human-Command and an
 * Idempotency-Key. The server makes the key and decides the permission; nothing here is authority.
 */
export type GoogleLeadsErrorKind = 'SESSION' | 'DENIED' | 'STALE' | 'GONE' | 'BUSY' | 'INVALID' | 'UNKNOWN';
export class GoogleLeadsError extends Error { constructor(readonly kind: GoogleLeadsErrorKind, readonly code: string | null = null) { super(kind); } }
export type GoogleLeadsScope = Readonly<{ organizationId: string; schoolId: string }>;
type Owned = () => boolean;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const JSON_TYPE = /^application\/json(?:\s*;|$)/i;
const codeOf = (v: unknown): string | null => v && typeof v === 'object' && !Array.isArray(v) && typeof (v as { code?: unknown }).code === 'string' ? (v as { code: string }).code : null;
function path(scope: GoogleLeadsScope): string {
  if (!UUID.test(scope.organizationId) || !UUID.test(scope.schoolId)) throw new GoogleLeadsError('INVALID');
  return `/api/v1/organizations/${scope.organizationId.toLowerCase()}/schools/${scope.schoolId.toLowerCase()}/marketing/google-lead-forms`;
}
function data(value: unknown): unknown {
  if (!value || typeof value !== 'object' || Array.isArray(value) || !Object.hasOwn(value, 'data') || !Object.hasOwn(value, 'meta')) throw new Error('shape');
  return (value as { data: unknown }).data;
}
export function googleLeadsErrorFor(status: number, code: string | null): GoogleLeadsError {
  if (status === 403) return new GoogleLeadsError('DENIED', code);
  if (status === 404) return new GoogleLeadsError('GONE', code);
  if (status === 400) return new GoogleLeadsError('INVALID', code);
  if (status === 409 && code === 'GOOGLE_LEADS_VERSION_CONFLICT') return new GoogleLeadsError('STALE', code);
  if (status === 409 && code === 'GOOGLE_LEADS_BUSY') return new GoogleLeadsError('BUSY', code);
  if (status === 409 && code === 'IDEMPOTENCY_KEY_REUSED') return new GoogleLeadsError('INVALID', code);
  return new GoogleLeadsError('UNKNOWN', code);
}
export const keepGoogleLeadsForRetry = (error: unknown) => !(error instanceof GoogleLeadsError) || error.kind === 'UNKNOWN' || error.kind === 'BUSY';

async function exchange(url: string, signal: AbortSignal, owned: Owned, command?: { body: string; key: string }): Promise<{ status: number; value: unknown }> {
  const r = await fetch(url, { method: command ? 'POST' : 'GET', credentials: 'same-origin', mode: 'same-origin', cache: 'no-store', redirect: 'error', referrerPolicy: 'no-referrer', signal,
    headers: { Accept: 'application/json', ...(command ? { 'Content-Type': 'application/json', 'X-HON-Human-Command': GOOGLE_LEADS_SET_COMMAND, 'Idempotency-Key': command.key } : {}) },
    ...(command ? { body: command.body } : {}) });
  signal.throwIfAborted();
  if (r.status === 401) { if (owned()) reportConfirmedSessionInvalidation(); throw new GoogleLeadsError('SESSION'); }
  if (r.redirected || !JSON_TYPE.test(r.headers.get('content-type') ?? '')) return { status: r.status, value: null };
  const text = await r.text();
  try { return { status: r.status, value: JSON.parse(text) as unknown }; } catch { return { status: r.status, value: null }; }
}

export const googleLeadsApi = {
  async read(scope: GoogleLeadsScope, signal: AbortSignal, owned: Owned): Promise<GoogleLeadView> {
    let answer;
    try { answer = await exchange(path(scope), signal, owned); }
    catch (error) { if (error instanceof GoogleLeadsError || signal.aborted) throw error; throw new GoogleLeadsError('UNKNOWN'); }
    if (answer.status !== 200) throw googleLeadsErrorFor(answer.status, codeOf(answer.value));
    try { return verifyGoogleLeadView(data(answer.value)); } catch { throw new GoogleLeadsError('UNKNOWN'); }
  },
  async save(scope: GoogleLeadsScope, input: GoogleLeadSetInput, key: string, signal: AbortSignal, owned: Owned): Promise<GoogleLeadSetResult> {
    let body: GoogleLeadSetInput;
    try { body = validateGoogleLeadSetInput(input); } catch { throw new GoogleLeadsError('INVALID'); }
    if (!UUID.test(key)) throw new GoogleLeadsError('INVALID');
    let answer;
    try { answer = await exchange(path(scope), signal, owned, { body: JSON.stringify(body), key }); }
    catch (error) { if (error instanceof GoogleLeadsError) throw error; throw new GoogleLeadsError('UNKNOWN'); }
    if (answer.status !== 200) throw googleLeadsErrorFor(answer.status, codeOf(answer.value));
    try { return verifyGoogleLeadSetResult(data(answer.value)); } catch { throw new GoogleLeadsError('UNKNOWN'); }
  },
};
export type GoogleLeadsApi = typeof googleLeadsApi;
