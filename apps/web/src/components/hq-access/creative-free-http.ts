import { SAAS_COMMANDS, saasUuid, validateCreativeFreeSchoolInput, validateCreativeFreeSchoolList, validateCreativeFreeSchoolReceipt,
  type CreativeFreeSchoolInput, type CreativeFreeSchoolList, type CreativeFreeSchoolMode, type CreativeFreeSchoolReceipt } from '@hon/contracts';
import { reportConfirmedSessionInvalidation } from '../session-invalidation';
import type { Owned } from './http';

/**
 * 0726: Creative Studio on a free-access school (OFF, HQ_CREDITS, HON_OWN). The read is advisory; the database decides every
 * command again (HQ owner only, live exception for this school, version).
 */
export type CreativeFreeErrorKind = 'SESSION' | 'DENIED' | 'CHANGED' | 'INVALID' | 'UNKNOWN';
export class CreativeFreeError extends Error {
  constructor(readonly kind: CreativeFreeErrorKind, readonly code: string | null = null) { super(kind); }
}
const JSON_TYPE = /^application\/json(?:\s*;|$)/i;
const RESPONSE_MAX = 2_000_000;
/** The row is no longer what was read (version, the exception ended, nothing to turn off). Nothing was changed. */
const CHANGED = new Set(['SAAS_VERSION_CONFLICT', 'AI_EXCEPTION_NOT_LIVE', 'CREATIVE_FREE_SCHOOL_NOT_SET']);
const PATH = '/api/v1/hq/creative/free-schools';

export function creativeFreeErrorFor(status: number, code: string | null): CreativeFreeError {
  if (status === 403) return new CreativeFreeError('DENIED', code);
  if (status === 400) return new CreativeFreeError('INVALID', code);
  if (status === 404 && code === 'SAAS_UNAVAILABLE') return new CreativeFreeError('CHANGED', code);
  if ((status === 409 || status === 422) && code !== null && CHANGED.has(code)) return new CreativeFreeError('CHANGED', code);
  return new CreativeFreeError('UNKNOWN', code);
}
const codeOf = (v: unknown): string | null => v && typeof v === 'object' && !Array.isArray(v) && typeof (v as { code?: unknown }).code === 'string' ? (v as { code: string }).code : null;
function data(value: unknown): unknown {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).length !== 1 || !Object.hasOwn(value, 'data')) throw new Error('shape');
  return (value as { data: unknown }).data;
}
async function exchange(signal: AbortSignal, owned: Owned, command?: Readonly<{ body: string; key: string }>): Promise<{ status: number; value: unknown }> {
  const r = await fetch(PATH, { method: command ? 'POST' : 'GET', credentials: 'same-origin', mode: 'same-origin', cache: 'no-store', redirect: 'error',
    referrerPolicy: 'no-referrer', signal,
    headers: { Accept: 'application/json', ...(command ? { 'Content-Type': 'application/json', 'X-HON-Human-Command': SAAS_COMMANDS.creativeFreeSchool, 'Idempotency-Key': command.key } : {}) },
    ...(command ? { body: command.body } : {}) });
  signal.throwIfAborted();
  if (r.status === 401) { if (owned()) reportConfirmedSessionInvalidation(); throw new CreativeFreeError('SESSION'); }
  if (r.redirected || !JSON_TYPE.test(r.headers.get('content-type') ?? '')) return { status: r.status, value: null };
  const text = await r.text();
  if (text.length > RESPONSE_MAX) throw new CreativeFreeError('UNKNOWN');
  try { return { status: r.status, value: JSON.parse(text) as unknown }; } catch { return { status: r.status, value: null }; }
}

export const creativeFreeApi = {
  async list(signal: AbortSignal, owned: Owned): Promise<CreativeFreeSchoolList> {
    const { status, value } = await exchange(signal, owned);
    if (status === 403) throw new CreativeFreeError('DENIED', codeOf(value));
    if (status !== 200) throw new CreativeFreeError('UNKNOWN', codeOf(value));
    try { return validateCreativeFreeSchoolList(data(value)); } catch { throw new CreativeFreeError('UNKNOWN'); }
  },
  /** One mode change. The same key and body replay the saved answer. */
  async command(input: CreativeFreeSchoolInput, key: string, signal: AbortSignal, owned: Owned): Promise<CreativeFreeSchoolReceipt> {
    const body = validateCreativeFreeSchoolInput(input), k = saasUuid(key);
    let answer: { status: number; value: unknown };
    try { answer = await exchange(signal, owned, { body: JSON.stringify(body), key: k }); }
    catch (error) { if (error instanceof CreativeFreeError) throw error; throw new CreativeFreeError('UNKNOWN'); }
    if (answer.status !== 200) throw creativeFreeErrorFor(answer.status, codeOf(answer.value));
    try {
      const receipt = validateCreativeFreeSchoolReceipt(data(answer.value));
      if (receipt.schoolId.toLowerCase() !== body.schoolId.toLowerCase() || receipt.mode !== body.mode) throw new Error('mismatch');
      return receipt;
    } catch { throw new CreativeFreeError('UNKNOWN'); }
  },
};
export type CreativeFreeApi = typeof creativeFreeApi;

export function creativeFreeInput(schoolId: string, version: number, mode: CreativeFreeSchoolMode, reason: string): CreativeFreeSchoolInput | null {
  try { return validateCreativeFreeSchoolInput({ schoolId, mode, reason: reason.trim(), expectedVersion: version }); } catch { return null; }
}
