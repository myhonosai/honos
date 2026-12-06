import {
  MEMBERSHIP_AGREEMENT_HUMAN_COMMAND, validateMembershipAgreementDraftInput, validateMembershipAgreementDraftResult, validateMembershipAgreementPublishInput,
  validateMembershipAgreementPublishResult, validateMembershipAgreementRead,
  type MembershipAgreementDraftInput, type MembershipAgreementDraftResult, type MembershipAgreementPublishInput, type MembershipAgreementPublishResult,
  type MembershipAgreementRead,
} from '@hon/contracts';
import { reportConfirmedSessionInvalidation } from '../session-invalidation';

/**
 * School CRM membership agreement (0463) from the browser: the staff read, saving a draft per language and publishing the
 * previewed drafts. Commands send the 0463 human-command marker and an idempotency key; the server decides every permission.
 */
export type Owned = () => boolean;
export type AgreementErrorKind = 'SESSION' | 'DENIED' | 'LOCKED' | 'CHANGED' | 'UNCHANGED' | 'BUSY' | 'INVALID' | 'UNKNOWN';
export class AgreementError extends Error { constructor(readonly kind: AgreementErrorKind) { super(kind); } }

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const JSON_TYPE = /^application\/json(?:\s*;|$)/i;
const codeOf = (v: unknown): string | null => {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const o = v as Record<string, unknown>;
  const inner = o.message && typeof o.message === 'object' ? (o.message as Record<string, unknown>).code : undefined;
  return typeof o.code === 'string' ? o.code : typeof inner === 'string' ? inner : null;
};

export function agreementErrorKind(status: number, code: string | null): AgreementErrorKind {
  if (status === 403) return 'DENIED';
  if (status === 409 && code === 'ORGANIZATION_LOCKED') return 'LOCKED';
  if (status === 409 && (code === 'MEMBERSHIP_AGREEMENT_VERSION_CONFLICT' || code === 'MEMBERSHIP_AGREEMENT_DRAFT_CHANGED')) return 'CHANGED';
  if (status === 400 && code === 'MEMBERSHIP_AGREEMENT_UNCHANGED') return 'UNCHANGED';
  if (status === 503 && code === 'MEMBERSHIP_AGREEMENT_BUSY') return 'BUSY';
  if (status === 400 || status === 404 || (status === 409 && code === 'MEMBERSHIP_AGREEMENT_KEY_REUSED')) return 'INVALID';
  return 'UNKNOWN';
}

async function exchange<T>(path: string, verify: (v: unknown) => T, signal: AbortSignal, owned: Owned, command?: Readonly<{ body: unknown; key: string }>): Promise<T> {
  if (command && !UUID.test(command.key)) throw new AgreementError('INVALID');
  let r: Response;
  try {
    r = await fetch(path, { method: command ? 'POST' : 'GET', credentials: 'same-origin', mode: 'same-origin', cache: 'no-store', redirect: 'error',
      referrerPolicy: 'no-referrer', signal,
      headers: { Accept: 'application/json', ...(command ? { 'Content-Type': 'application/json', 'X-HON-Human-Command': MEMBERSHIP_AGREEMENT_HUMAN_COMMAND, 'Idempotency-Key': command.key } : {}) },
      ...(command ? { body: JSON.stringify(command.body) } : {}) });
  } catch (error) { if (signal.aborted && !command) throw error; throw new AgreementError('UNKNOWN'); }
  if (!command) signal.throwIfAborted();
  if (r.status === 401) { if (owned()) reportConfirmedSessionInvalidation(); throw new AgreementError('SESSION'); }
  let value: unknown = null;
  if (!r.redirected && JSON_TYPE.test(r.headers.get('content-type') ?? '')) {
    let text: string;
    try { text = await r.text(); } catch { throw new AgreementError('UNKNOWN'); }
    if (text.length > 400_000) throw new AgreementError('UNKNOWN');
    try { value = JSON.parse(text) as unknown; } catch { value = null; }
  }
  if (r.status !== 200) throw new AgreementError(agreementErrorKind(r.status, codeOf(value)));
  try {
    if (!value || typeof value !== 'object' || Array.isArray(value) || !Object.hasOwn(value, 'data')) throw new Error('shape');
    return verify((value as { data: unknown }).data);
  } catch { throw new AgreementError('UNKNOWN'); }
}

export interface SchoolAgreementApi {
  read(schoolId: string, signal: AbortSignal, owned: Owned): Promise<MembershipAgreementRead>;
  saveDraft(input: MembershipAgreementDraftInput, key: string, signal: AbortSignal, owned: Owned): Promise<MembershipAgreementDraftResult>;
  publish(input: MembershipAgreementPublishInput, key: string, signal: AbortSignal, owned: Owned): Promise<MembershipAgreementPublishResult>;
}
export const schoolAgreementApi: SchoolAgreementApi = {
  read(schoolId, signal, owned) {
    return Promise.resolve().then(() => {
      if (!UUID.test(schoolId)) throw new AgreementError('INVALID');
      return exchange(`/api/v1/school/schools/${schoolId.toLowerCase()}/membership-agreement`, validateMembershipAgreementRead, signal, owned);
    });
  },
  saveDraft(input, key, signal, owned) {
    return Promise.resolve().then(() => {
      let body: MembershipAgreementDraftInput;
      try { body = validateMembershipAgreementDraftInput(input); } catch { throw new AgreementError('INVALID'); }
      return exchange('/api/v1/school/membership-agreement/draft', validateMembershipAgreementDraftResult, signal, owned, { body, key });
    });
  },
  publish(input, key, signal, owned) {
    return Promise.resolve().then(() => {
      let body: MembershipAgreementPublishInput;
      try { body = validateMembershipAgreementPublishInput(input); } catch { throw new AgreementError('INVALID'); }
      return exchange('/api/v1/school/membership-agreement/publish', validateMembershipAgreementPublishResult, signal, owned, { body, key });
    });
  },
};
