import { EMAIL_DRAFT_COMMAND, validateEmailDraftBrief, verifyEmailDraftPrice, verifyEmailDraftView, type DesignDraftLanguage, type EmailDraftBrief, type EmailDraftPrice, type EmailDraftView } from '@hon/contracts';

/**
 * Email AI draft calls (0731, docs/architecture/EMAIL_DESIGNER.md M2). Same-origin only; the school in the path is the
 * shell's verified school. The server decides who may ask, whether AI is switched on and what it costs. Failures carry a
 * code the designer turns into words in the person's language.
 */
export type EmailDraftScope = Readonly<{ organizationId: string; schoolId: string }>;
export class EmailDraftError extends Error { constructor(readonly code: string) { super(code); } }
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const base = (scope: EmailDraftScope) => {
  if (!UUID.test(scope.organizationId) || !UUID.test(scope.schoolId)) throw new EmailDraftError('EMAIL_DRAFT_UNAVAILABLE');
  return `/api/v1/organizations/${scope.organizationId.toLowerCase()}/schools/${scope.schoolId.toLowerCase()}/marketing/email-drafts`;
};

async function call(url: string, body?: object, key?: string): Promise<unknown> {
  const headers: Record<string, string> = { Accept: 'application/json', 'X-Hon-Human-Command': EMAIL_DRAFT_COMMAND };
  if (body) { headers['Content-Type'] = 'application/json'; headers['Idempotency-Key'] = key ?? ''; }
  const response = await fetch(url, { method: body ? 'POST' : 'GET', credentials: 'same-origin', mode: 'same-origin', redirect: 'error', cache: 'no-store', referrerPolicy: 'no-referrer',
    headers, ...(body ? { body: JSON.stringify(body) } : {}) });
  const json = /^application\/json(?:\s*;|$)/i.test(response.headers.get('content-type') ?? '');
  const value: unknown = json ? await response.json().catch(() => null) : null;
  const root = value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
  if (!response.ok) {
    if (response.status === 401) throw new EmailDraftError('SESSION');
    const code = String(root?.code ?? '');
    throw new EmailDraftError(/^EMAIL_DRAFT_[A-Z_]{1,40}$/.test(code) ? code : response.status === 403 ? 'EMAIL_DRAFT_FORBIDDEN' : 'EMAIL_DRAFT_UNAVAILABLE');
  }
  if (!root || !Object.hasOwn(root, 'data')) throw new EmailDraftError('EMAIL_DRAFT_UNAVAILABLE');
  return root.data;
}

/** Whether AI email writing is on for this server, and what the next email is paid with when the server says. */
export type EmailDraftStatus = Readonly<{ available: boolean; price: EmailDraftPrice | null }>;
export type EmailDraftApi = Readonly<{
  status: (scope: EmailDraftScope) => Promise<EmailDraftStatus>;
  draft: (scope: EmailDraftScope, brief: string, language: DesignDraftLanguage, key: string) => Promise<EmailDraftView>;
  close: (scope: EmailDraftScope, id: string, status: 'APPLIED' | 'DISMISSED', key: string) => Promise<void>;
}>;

export const emailDraftApi: EmailDraftApi = {
  /** Any failure reads as "not available": the box then explains and stays off. A price that does not verify is not shown. */
  async status(scope) {
    try {
      const data = await call(base(scope)) as { aiAvailable?: unknown; price?: unknown } | null;
      let price: EmailDraftPrice | null = null;
      try { price = data?.price == null ? null : verifyEmailDraftPrice(data.price); } catch { price = null; }
      return { available: data?.aiAvailable === true, price };
    } catch { return { available: false, price: null }; }
  },
  async draft(scope, brief, language, key) {
    let input: EmailDraftBrief;
    try { input = validateEmailDraftBrief({ brief, language }); } catch { throw new EmailDraftError('EMAIL_DRAFT_INVALID'); }
    try { return verifyEmailDraftView(await call(base(scope), input, key)); }
    catch (error) { throw error instanceof EmailDraftError ? error : new EmailDraftError('EMAIL_DRAFT_UNAVAILABLE'); }
  },
  async close(scope, id, status, key) {
    if (!UUID.test(id)) return; await call(`${base(scope)}/${id.toLowerCase()}/close`, { status }, key);
  },
};

/** The screen language as the AI draft takes it: en, ko or es (anything else asks in English). */
export function emailDraftLanguage(language: string): DesignDraftLanguage {
  const two = (language || 'en').toLowerCase().slice(0, 2);
  return two === 'ko' || two === 'es' ? two : 'en';
}
