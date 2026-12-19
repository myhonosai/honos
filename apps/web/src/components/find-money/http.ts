import { verifyFindMoney, type FindMoney } from '@hon/contracts';
import { reportConfirmedSessionInvalidation } from '../session-invalidation';

/**
 * Find money and Power hour (0810). One read-only GET with no Idempotency-Key and no x-hon header. The server decides
 * every section (each behind its own permission) and whether phone numbers may be shown.
 */
export type FindMoneyErrorKind = 'SESSION' | 'DENIED' | 'INVALID' | 'RATE' | 'UNKNOWN';
export class FindMoneyError extends Error { constructor(readonly kind: FindMoneyErrorKind) { super(kind); } }
export type FindMoneyScope = Readonly<{ organizationId: string; schoolId: string }>;

const RESPONSE_MAX = 1_000_000;
const JSON_TYPE = /^application\/json(?:\s*;|$)/i;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function id(value: string): string { if (!UUID.test(value)) throw new FindMoneyError('INVALID'); return value.toLowerCase(); }

export function findMoneyErrorFor(status: number): FindMoneyError {
  if (status === 403) return new FindMoneyError('DENIED');
  if (status === 400) return new FindMoneyError('INVALID');
  if (status === 429) return new FindMoneyError('RATE');
  return new FindMoneyError('UNKNOWN');
}

export const findMoneyApi = {
  async read(scope: FindMoneyScope, signal: AbortSignal, owned: () => boolean): Promise<FindMoney> {
    const path = `/api/v1/organizations/${id(scope.organizationId)}/schools/${id(scope.schoolId)}/find-money`;
    let response: Response;
    try {
      response = await fetch(path, { method: 'GET', credentials: 'same-origin', mode: 'same-origin', cache: 'no-store', redirect: 'error', referrerPolicy: 'no-referrer',
        signal, headers: { Accept: 'application/json' } });
    } catch (error) { if (signal.aborted) throw error; throw new FindMoneyError('UNKNOWN'); }
    // A retired request (aborted, or no longer the one shown) never ends a newer session.
    signal.throwIfAborted();
    if (response.status === 401) { if (owned()) reportConfirmedSessionInvalidation(); throw new FindMoneyError('SESSION'); }
    if (response.status !== 200) throw findMoneyErrorFor(response.status);
    if (response.redirected || !JSON_TYPE.test(response.headers.get('content-type') ?? '')) throw new FindMoneyError('UNKNOWN');
    const text = await response.text();
    if (text.length > RESPONSE_MAX) throw new FindMoneyError('UNKNOWN');
    try {
      const value = JSON.parse(text) as unknown;
      if (!value || typeof value !== 'object' || Array.isArray(value) || !Object.hasOwn(value, 'data') || !Object.hasOwn(value, 'meta')) throw new Error('shape');
      return verifyFindMoney((value as { data: unknown }).data);
    } catch { throw new FindMoneyError('UNKNOWN'); }
  },
};
export type FindMoneyApi = typeof findMoneyApi;
