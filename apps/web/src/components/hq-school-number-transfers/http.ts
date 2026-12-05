import { SAAS_COMMANDS, verifyHqSchoolNumberTransfer, verifyHqSchoolNumberTransferList, type HqSchoolNumberTransfer } from '@hon/contracts';
import { reportConfirmedSessionInvalidation } from '../session-invalidation';
import { hqNumberErrorFor, HqNumberError, noteOk, type Owned } from '../hq-school-numbers/http';

/**
 * HQ "bring my number" moves (0743). The list is a SaaS read; approve, reject, "HON filed" and give up are SaaS human
 * commands only a human HQ owner may run. Each carries the version the person saw, so a repeat after a lost answer is
 * refused as a conflict and never acts twice. Nothing here contacts Twilio.
 */
const ROOT = '/api/v1/hq/saas/school-number-transfers';
const RESPONSE_MAX = 2_000_000;
const JSON_TYPE = /^application\/json(?:\s*;|$)/i;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Twilio Support ticket numbers as the server accepts them. */
export const ticketOk = (v: string) => /^[A-Za-z0-9#-]{1,40}$/.test(v);
const codeOf = (v: unknown): string | null => v && typeof v === 'object' && !Array.isArray(v) && typeof (v as { code?: unknown }).code === 'string' ? (v as { code: string }).code : null;

async function exchange(path: string, signal: AbortSignal, owned: Owned, command?: Readonly<{ name: string; body: string }>): Promise<{ status: number; value: unknown }> {
  let r: Response;
  try {
    r = await fetch(path, { method: command ? 'POST' : 'GET', credentials: 'same-origin', mode: 'same-origin', cache: 'no-store', redirect: 'error',
      referrerPolicy: 'no-referrer', signal,
      headers: { Accept: 'application/json', ...(command ? { 'Content-Type': 'application/json', 'X-HON-Human-Command': command.name } : {}) },
      ...(command ? { body: command.body } : {}) });
  } catch (error) { if (signal.aborted && !command) throw error; throw new HqNumberError('UNKNOWN'); }
  signal.throwIfAborted();
  if (r.status === 401) { if (owned()) reportConfirmedSessionInvalidation(); throw new HqNumberError('SESSION'); }
  if (r.redirected || !JSON_TYPE.test(r.headers.get('content-type') ?? '')) return { status: r.status, value: null };
  const text = await r.text();
  if (text.length > RESPONSE_MAX) throw new HqNumberError('UNKNOWN');
  try { return { status: r.status, value: JSON.parse(text) as unknown }; } catch { return { status: r.status, value: null }; }
}
function data(value: unknown): unknown {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).join(',') !== 'data') throw new Error('shape');
  return (value as { data: unknown }).data;
}
async function command(transferId: string, verb: 'decision' | 'update', name: string, body: unknown, signal: AbortSignal, owned: Owned): Promise<HqSchoolNumberTransfer> {
  if (!UUID.test(transferId)) throw new HqNumberError('INVALID');
  const answer = await exchange(`${ROOT}/${transferId.toLowerCase()}/${verb}`, signal, owned, { name, body: JSON.stringify(body) });
  if (answer.status !== 200) throw hqNumberErrorFor(answer.status, codeOf(answer.value));
  try {
    const t = verifyHqSchoolNumberTransfer(data(answer.value));
    if (t.transferId.toLowerCase() !== transferId.toLowerCase()) throw new Error('transfer');
    return t;
  } catch { throw new HqNumberError('UNKNOWN'); }
}
const version = (v: number) => { if (!Number.isSafeInteger(v) || v < 1) throw new HqNumberError('INVALID'); return v; };

export const hqTransferApi = {
  /** Up to 200 moves across all schools, oldest first. */
  async list(signal: AbortSignal, owned: Owned): Promise<HqSchoolNumberTransfer[]> {
    const answer = await exchange(ROOT, signal, owned);
    if (answer.status !== 200) throw hqNumberErrorFor(answer.status, codeOf(answer.value));
    try {
      const v = data(answer.value);
      if (!v || typeof v !== 'object' || Array.isArray(v) || Object.keys(v).join(',') !== 'transfers') throw new Error('shape');
      return verifyHqSchoolNumberTransferList((v as { transfers: unknown }).transfers);
    } catch { throw new HqNumberError('UNKNOWN'); }
  },
  async decide(transferId: string, decision: 'APPROVE' | 'REJECT', note: string, expectedVersion: number, signal: AbortSignal, owned: Owned) {
    if (decision === 'REJECT' ? !noteOk(note) : note !== '' && !noteOk(note)) throw new HqNumberError('INVALID');
    return command(transferId, 'decision', SAAS_COMMANDS.decideSchoolNumberTransfer,
      { decision, expectedVersion: version(expectedVersion), ...(note === '' ? {} : { note }) }, signal, owned);
  },
  /** FILED: HON's own Twilio Support ticket number. GIVE_UP: why the move will not happen, shown to the owner. */
  async update(transferId: string, action: 'FILED' | 'GIVE_UP', value: string, expectedVersion: number, signal: AbortSignal, owned: Owned) {
    if (action === 'FILED' ? !ticketOk(value) : !noteOk(value)) throw new HqNumberError('INVALID');
    return command(transferId, 'update', SAAS_COMMANDS.updateSchoolNumberTransfer, { action, value, expectedVersion: version(expectedVersion) }, signal, owned);
  },
};
export type HqTransferApi = typeof hqTransferApi;
