import {
  SCHOOL_NUMBER_TRANSFER_CANCEL_COMMAND, SCHOOL_NUMBER_TRANSFER_FILED_COMMAND, SCHOOL_NUMBER_TRANSFER_REQUEST_COMMAND,
  verifySchoolNumberTransfer, verifySchoolNumberTransferList, type SchoolNumberTransfer,
} from '@hon/contracts';
import { reportConfirmedSessionInvalidation } from '../session-invalidation';

/**
 * "Bring my number" (0743). Reads are plain same-origin GETs; requesting, cancelling and "I sent it" each send their own
 * X-HON-Human-Command and an Idempotency-Key, so a command whose outcome is unknown is sent again only with the same key.
 * Nothing here contacts Twilio: HON HQ approves each move first, and the owner files the request with Twilio Support.
 */
export type TransferErrorKind =
  /** Session ended. */ 'SESSION'
  /** Not allowed for this person at this school. Nothing was done. */ | 'DENIED'
  /** The school already has a number or a move, the number is already in HON, or the move changed. Nothing was done. */ | 'CONFLICT'
  /** The move is not available at this school. */ | 'GONE'
  /** Not accepted as written. Nothing was done. */ | 'INVALID'
  /** HON did not answer, or the outcome is not known. Only the identical request (same key) may be sent again. */ | 'UNKNOWN';
export class TransferError extends Error { constructor(readonly kind: TransferErrorKind, readonly code: string | null = null) { super(kind); } }
export type TransferScope = Readonly<{ organizationId: string; schoolId: string }>;
export type Owned = () => boolean;

const RESPONSE_MAX = 500_000;
const JSON_TYPE = /^application\/json(?:\s*;|$)/i;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NANP = /^\+1[2-9][0-9]{9}$/;
const ACCOUNT = /^AC[0-9a-f]{32}$/;
const codeOf = (v: unknown): string | null => v && typeof v === 'object' && !Array.isArray(v) && typeof (v as { code?: unknown }).code === 'string' ? (v as { code: string }).code : null;
function base(scope: TransferScope): string {
  if (!UUID.test(scope.organizationId) || !UUID.test(scope.schoolId)) throw new TransferError('INVALID');
  return `/api/v1/organizations/${scope.organizationId.toLowerCase()}/schools/${scope.schoolId.toLowerCase()}/communications/numbers/transfers`;
}
function data(value: unknown): unknown {
  if (!value || typeof value !== 'object' || Array.isArray(value) || !Object.hasOwn(value, 'data') || !Object.hasOwn(value, 'meta')) throw new Error('shape');
  return (value as { data: unknown }).data;
}
async function exchange(path: string, signal: AbortSignal, owned: Owned, command?: Readonly<{ name: string; body: string; key: string }>): Promise<{ status: number; value: unknown }> {
  let r: Response;
  try {
    r = await fetch(path, { method: command ? 'POST' : 'GET', credentials: 'same-origin', mode: 'same-origin', cache: 'no-store', redirect: 'error',
      referrerPolicy: 'no-referrer', signal,
      headers: { Accept: 'application/json', ...(command ? { 'Content-Type': 'application/json', 'X-HON-Human-Command': command.name, 'Idempotency-Key': command.key } : {}) },
      ...(command ? { body: command.body } : {}) });
  } catch (error) { if (signal.aborted && !command) throw error; throw new TransferError('UNKNOWN'); }
  signal.throwIfAborted();
  if (r.status === 401) { if (owned()) reportConfirmedSessionInvalidation(); throw new TransferError('SESSION'); }
  if (r.redirected || !JSON_TYPE.test(r.headers.get('content-type') ?? '')) return { status: r.status, value: null };
  const text = await r.text();
  if (text.length > RESPONSE_MAX) throw new TransferError('UNKNOWN');
  try { return { status: r.status, value: JSON.parse(text) as unknown }; } catch { return { status: r.status, value: null }; }
}

const CONFLICTS = new Set(['SCHOOL_NUMBER_EXISTS', 'NUMBER_ORDER_OPEN', 'NUMBER_TRANSFER_OPEN', 'NUMBER_ALREADY_IN_HON', 'NUMBER_TRANSFER_NOT_CANCELLABLE',
  'NUMBER_TRANSFER_NOT_WAITING', 'VERSION_CONFLICT']);
/** Only these exact answers are definitive; anything else (busy, 5xx, drift) is UNKNOWN. */
export function transferErrorFor(status: number, code: string | null): TransferError {
  if (status === 403) return new TransferError('DENIED', code);
  if (status === 404) return new TransferError('GONE', code);
  if (status === 400) return new TransferError('INVALID', code);
  if (status === 409 && code !== null && CONFLICTS.has(code)) return new TransferError('CONFLICT', code);
  if (status === 409 && code === 'IDEMPOTENCY_KEY_REUSED') return new TransferError('INVALID', code);
  return new TransferError('UNKNOWN', code);
}
async function command(path: string, name: string, body: unknown, key: string, check: (t: SchoolNumberTransfer) => boolean, signal: AbortSignal, owned: Owned): Promise<SchoolNumberTransfer> {
  if (typeof key !== 'string' || !UUID.test(key)) throw new TransferError('INVALID');
  const answer = await exchange(path, signal, owned, { name, body: JSON.stringify(body), key });
  if (answer.status !== 200) throw transferErrorFor(answer.status, codeOf(answer.value));
  try { const t = verifySchoolNumberTransfer(data(answer.value)); if (!check(t)) throw new Error('drift'); return t; } catch { throw new TransferError('UNKNOWN'); }
}

export type TransferDraft = Readonly<{ phone: string; accountSid: string; confirmed: boolean }>;
export const EMPTY_TRANSFER: TransferDraft = { phone: '', accountSid: '', confirmed: false };
/** "(805) 555-0101", "805-555-0101" or "+18055550101" to +18055550101; null when it is not a US number. */
export function phoneE164(input: string): string | null {
  const digits = input.replace(/\D/g, '');
  const e164 = digits.length === 10 ? `+1${digits}` : digits.length === 11 && digits.startsWith('1') ? `+${digits}` : null;
  return e164 && NANP.test(e164) ? e164 : null;
}
/** The request body exactly as the server accepts it; null when not ready. */
export function transferRequest(draft: TransferDraft): { phoneE164: string; losingAccountSid: string; confirmed: true } | null {
  const phone = phoneE164(draft.phone), sid = draft.accountSid.trim();
  return phone && ACCOUNT.test(sid) && draft.confirmed ? { phoneE164: phone, losingAccountSid: sid, confirmed: true } : null;
}

export const transferApi = {
  /** This school's number moves, newest first (up to 20). */
  async list(scope: TransferScope, signal: AbortSignal, owned: Owned): Promise<SchoolNumberTransfer[]> {
    const answer = await exchange(base(scope), signal, owned);
    if (answer.status !== 200) throw transferErrorFor(answer.status, codeOf(answer.value));
    try {
      const v = data(answer.value);
      if (!v || typeof v !== 'object' || Array.isArray(v) || Object.keys(v).join(',') !== 'transfers') throw new Error('shape');
      return verifySchoolNumberTransferList((v as { transfers: unknown }).transfers);
    } catch { throw new TransferError('UNKNOWN'); }
  },
  /** Ask HON to bring this number. Nothing moves until HQ approves and both sides file with Twilio Support. */
  async request(scope: TransferScope, body: { phoneE164: string; losingAccountSid: string; confirmed: true }, key: string, signal: AbortSignal, owned: Owned) {
    if (!NANP.test(body.phoneE164) || !ACCOUNT.test(body.losingAccountSid) || body.confirmed !== true) throw new TransferError('INVALID');
    return command(base(scope), SCHOOL_NUMBER_TRANSFER_REQUEST_COMMAND, body, key,
      (t) => t.phoneE164 === body.phoneE164 && t.schoolId.toLowerCase() === scope.schoolId.toLowerCase(), signal, owned);
  },
  async cancel(scope: TransferScope, transferId: string, expectedVersion: number, key: string, signal: AbortSignal, owned: Owned) {
    if (!UUID.test(transferId) || !Number.isSafeInteger(expectedVersion) || expectedVersion < 1) throw new TransferError('INVALID');
    return command(`${base(scope)}/${transferId.toLowerCase()}/cancel`, SCHOOL_NUMBER_TRANSFER_CANCEL_COMMAND, { expectedVersion }, key,
      (t) => t.transferId.toLowerCase() === transferId.toLowerCase(), signal, owned);
  },
  /** Record that the owner sent the move request to Twilio Support (a record only). */
  async filed(scope: TransferScope, transferId: string, expectedVersion: number, key: string, signal: AbortSignal, owned: Owned) {
    if (!UUID.test(transferId) || !Number.isSafeInteger(expectedVersion) || expectedVersion < 1) throw new TransferError('INVALID');
    return command(`${base(scope)}/${transferId.toLowerCase()}/filed`, SCHOOL_NUMBER_TRANSFER_FILED_COMMAND, { expectedVersion }, key,
      (t) => t.transferId.toLowerCase() === transferId.toLowerCase(), signal, owned);
  },
};
export type TransferApi = typeof transferApi;

export const keepForRetry = (error: unknown) => !(error instanceof TransferError) || error.kind === 'UNKNOWN';
export const OPEN_STATUSES = ['REQUESTED', 'APPROVED', 'WORKING', 'WAITING'] as const;
export function openTransferOf(transfers: readonly SchoolNumberTransfer[]): SchoolNumberTransfer | null {
  return transfers.find((t) => (OPEN_STATUSES as readonly string[]).includes(t.status)) ?? null;
}
