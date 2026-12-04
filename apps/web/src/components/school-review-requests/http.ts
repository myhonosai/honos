import {
  REVIEW_REQUEST_SEND_COMMAND, REVIEW_REQUEST_SETTINGS_COMMAND, REVIEW_REQUEST_SKIP_COMMAND,
  validateReviewRequestSendInput, validateReviewRequestSettingsInput, validateReviewRequestSkipInput,
  verifyReviewRequestSendResult, verifyReviewRequestSettings, verifyReviewRequestSkipResult, verifyReviewRequestView,
  type ReviewRequestSendResult, type ReviewRequestSettings, type ReviewRequestSettingsInput, type ReviewRequestSkipResult, type ReviewRequestView,
} from '@hon/contracts';
import { reportConfirmedSessionInvalidation } from '../session-invalidation';

/**
 * Ask for reviews (0739). The read is a plain same-origin GET; saving settings, sending and skipping each send their own
 * X-HON-Human-Command and an Idempotency-Key, so a retried request with the same key is replayed, never sent twice.
 * The server decides the permission and whether sending is turned on. Nothing here is authority.
 */
export type RequestsErrorKind =
  /** Session ended. */ 'SESSION'
  /** Not allowed for this person at this school. Nothing changed. */ | 'DENIED'
  /** Sending is not turned on on the server. Nothing was recorded. */ | 'NOT_ENABLED'
  /** No review link yet. Nothing was sent. */ | 'NO_LINK'
  /** Someone changed the settings first. Nothing changed. */ | 'STALE'
  /** Still running. Only the identical request may be sent again. */ | 'BUSY'
  /** Not this school's student. */ | 'GONE'
  /** Not accepted as written. Nothing changed. */ | 'INVALID'
  /** The outcome is not known. Only the identical request (same key) may be sent again. */ | 'UNKNOWN';
export class RequestsError extends Error { constructor(readonly kind: RequestsErrorKind, readonly code: string | null = null) { super(kind); } }
export type RequestsScope = Readonly<{ organizationId: string; schoolId: string }>;
export type Owned = () => boolean;

const RESPONSE_MAX = 2_000_000;
const JSON_TYPE = /^application\/json(?:\s*;|$)/i;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const codeOf = (v: unknown): string | null => v && typeof v === 'object' && !Array.isArray(v) && typeof (v as { code?: unknown }).code === 'string' ? (v as { code: string }).code : null;
function base(scope: RequestsScope): string {
  if (!UUID.test(scope.organizationId) || !UUID.test(scope.schoolId)) throw new RequestsError('INVALID');
  return `/api/v1/organizations/${scope.organizationId.toLowerCase()}/schools/${scope.schoolId.toLowerCase()}/marketing/review-requests`;
}
function data(value: unknown): unknown {
  if (!value || typeof value !== 'object' || Array.isArray(value) || !Object.hasOwn(value, 'data') || !Object.hasOwn(value, 'meta')) throw new Error('shape');
  return (value as { data: unknown }).data;
}
type Command = Readonly<{ method: 'POST'; name: string; body: string; key: string }>;
async function exchange(path: string, signal: AbortSignal, owned: Owned, command?: Command): Promise<{ status: number; value: unknown }> {
  const r = await fetch(path, { method: command ? command.method : 'GET', credentials: 'same-origin', mode: 'same-origin', cache: 'no-store', redirect: 'error',
    referrerPolicy: 'no-referrer', signal,
    headers: { Accept: 'application/json', ...(command ? { 'Content-Type': 'application/json', 'X-HON-Human-Command': command.name, 'Idempotency-Key': command.key } : {}) },
    ...(command ? { body: command.body } : {}) });
  signal.throwIfAborted();
  if (r.status === 401) { if (owned()) reportConfirmedSessionInvalidation(); throw new RequestsError('SESSION'); }
  if (r.redirected || !JSON_TYPE.test(r.headers.get('content-type') ?? '')) return { status: r.status, value: null };
  const text = await r.text();
  if (text.length > RESPONSE_MAX) throw new RequestsError('UNKNOWN');
  try { return { status: r.status, value: JSON.parse(text) as unknown }; } catch { return { status: r.status, value: null }; }
}
/** Only these exact answers are definitive; anything else (5xx, drift) is UNKNOWN. */
export function requestsErrorFor(status: number, code: string | null): RequestsError {
  if (status === 403) return new RequestsError('DENIED', code);
  if (status === 404) return new RequestsError('GONE', code);
  if (status === 400) return new RequestsError('INVALID', code);
  if (status === 409 && code === 'REVIEW_REQUEST_NO_LINK') return new RequestsError('NO_LINK', code);
  if (status === 409 && code === 'REVIEW_REQUEST_VERSION_CONFLICT') return new RequestsError('STALE', code);
  if (status === 409 && code === 'REVIEW_REQUEST_BUSY') return new RequestsError('BUSY', code);
  if (status === 409 && code === 'IDEMPOTENCY_KEY_REUSED') return new RequestsError('INVALID', code);
  if (status === 503 && code === 'REVIEW_REQUEST_SEND_NOT_ENABLED') return new RequestsError('NOT_ENABLED', code);
  return new RequestsError('UNKNOWN', code);
}
/** Only an unknown or still-running outcome may be retried, and only with the same key. */
export const keepRequestsForRetry = (error: unknown) => !(error instanceof RequestsError) || error.kind === 'UNKNOWN' || error.kind === 'BUSY';

async function command<T>(path: string, method: 'POST', name: string, body: unknown, key: string, verify: (v: unknown) => T, signal: AbortSignal, owned: Owned): Promise<T> {
  if (typeof key !== 'string' || !UUID.test(key)) throw new RequestsError('INVALID');
  let answer: { status: number; value: unknown };
  try { answer = await exchange(path, signal, owned, { method, name, body: JSON.stringify(body), key }); }
  catch (error) { if (error instanceof RequestsError) throw error; throw new RequestsError('UNKNOWN'); }
  if (answer.status !== 200) throw requestsErrorFor(answer.status, codeOf(answer.value));
  try { return verify(data(answer.value)); } catch { throw new RequestsError('UNKNOWN'); }
}
function checked<T>(validate: () => T): T { try { return validate(); } catch { throw new RequestsError('INVALID'); } }

export const requestsApi = {
  async read(scope: RequestsScope, signal: AbortSignal, owned: Owned): Promise<ReviewRequestView> {
    let answer: { status: number; value: unknown };
    try { answer = await exchange(base(scope), signal, owned); }
    catch (error) { if (error instanceof RequestsError || signal.aborted) throw error; throw new RequestsError('UNKNOWN'); }
    if (answer.status !== 200) throw requestsErrorFor(answer.status, codeOf(answer.value));
    try { return verifyReviewRequestView(data(answer.value)); } catch { throw new RequestsError('UNKNOWN'); }
  },
  async saveSettings(scope: RequestsScope, input: ReviewRequestSettingsInput, key: string, signal: AbortSignal, owned: Owned): Promise<ReviewRequestSettings> {
    return command(`${base(scope)}/settings`, 'POST', REVIEW_REQUEST_SETTINGS_COMMAND, checked(() => validateReviewRequestSettingsInput(input)), key, verifyReviewRequestSettings, signal, owned);
  },
  /** One queued message per ready, reachable student; the answer names each student's outcome in the same order. */
  async send(scope: RequestsScope, studentIds: readonly string[], key: string, signal: AbortSignal, owned: Owned): Promise<ReviewRequestSendResult> {
    const input = checked(() => validateReviewRequestSendInput({ studentIds: [...studentIds] }));
    return command(`${base(scope)}/send`, 'POST', REVIEW_REQUEST_SEND_COMMAND, input, key, (v) => verifyReviewRequestSendResult(v, input.studentIds), signal, owned);
  },
  async skip(scope: RequestsScope, studentId: string, key: string, signal: AbortSignal, owned: Owned): Promise<ReviewRequestSkipResult> {
    const input = checked(() => validateReviewRequestSkipInput({ studentId }));
    return command(`${base(scope)}/skip`, 'POST', REVIEW_REQUEST_SKIP_COMMAND, input, key, (v) => verifyReviewRequestSkipResult(v, input.studentId), signal, owned);
  },
};
export type RequestsApi = typeof requestsApi;
