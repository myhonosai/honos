import {
  SCHOOL_PAY_CARD_LINK_CONFIRMATION, SCHOOL_PAY_CARD_LINK_CONSENT_VERSION, SCHOOL_PAY_CARD_LINK_FINISH_RESULTS, SCHOOL_PAY_CARD_LINK_START_RESULTS,
  SCHOOL_PAY_CARD_LINK_TOKEN, validateFinishSchoolPayCardLinkInput, validateSendSchoolPayCardLinkInput, verifySchoolPayCardLinkSendReceipt,
  verifySchoolPayCardLinkView, verifySchoolPayCardLinks,
  type SchoolPayCardLinkChannel, type SchoolPayCardLinkFinishResult, type SchoolPayCardLinkSendReceipt, type SchoolPayCardLinkStartResult,
  type SchoolPayCardLinkView, type SchoolPayCardLinks, type SendSchoolPayCardLinkInput,
} from '@hon/contracts';
import { reportConfirmedSessionInvalidation } from '../session-invalidation';
import { safeOnboardingUrl } from '../payment-processors/http';

/**
 * 0788 card-update link. Staff: the server decides authority from the verified session; the browser names the school and
 * the payer and sends one closed body with the exact human-command marker and an idempotency key. The browser makes the
 * 43-character token (the server keeps only its SHA-256) so the person who sent it can also copy the link once.
 * Family: no account; the token in the page address is the only key.
 */
export const CARD_LINK_COMMANDS = { read: 'school_pay.card_links.read', send: 'school_pay.card_link.send' } as const;
export type CardLinkErrorKind = 'SESSION' | 'DENIED' | 'INVALID' | 'GONE' | 'NO_PROCESSOR' | 'RATE' | 'ORIGIN' | 'UNKNOWN';
export class CardLinkError extends Error { constructor(readonly kind: CardLinkErrorKind, readonly code: string | null = null) { super(kind); } }
export type Owned = () => boolean;
export type CardLinkScope = Readonly<{ organizationId: string; schoolId: string }>;
const RESPONSE_MAX = 200_000;
const JSON_TYPE = /^application\/json(?:\s*;|$)/i;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const codeOf = (v: unknown): string | null => v && typeof v === 'object' && !Array.isArray(v) && typeof (v as { code?: unknown }).code === 'string' ? (v as { code: string }).code : null;
function dataOf(value: unknown): { data: unknown; meta: Record<string, unknown> } {
  if (!value || typeof value !== 'object' || Array.isArray(value) || !Object.hasOwn(value, 'data')) throw new Error('shape');
  const meta = (value as { meta?: unknown }).meta;
  return { data: (value as { data: unknown }).data, meta: meta && typeof meta === 'object' && !Array.isArray(meta) ? meta as Record<string, unknown> : {} };
}
function id(value: string): string { if (!UUID.test(value)) throw new CardLinkError('INVALID'); return value.toLowerCase(); }

export function cardLinkErrorFor(status: number, code: string | null): CardLinkError {
  if (status === 403) return new CardLinkError('DENIED', code);
  if (status === 404) return new CardLinkError('GONE', code);
  if (status === 400) return new CardLinkError('INVALID', code);
  if (status === 409 && code === 'IDEMPOTENCY_KEY_REUSED') return new CardLinkError('INVALID', code);
  if (status === 422 && code === 'SCHOOL_PAY_METHODS_UNAVAILABLE') return new CardLinkError('NO_PROCESSOR', code);
  if (status === 429) return new CardLinkError('RATE', code);
  if (status === 503 && code === 'HUMAN_UI_ORIGIN_NOT_CONFIGURED') return new CardLinkError('ORIGIN', code);
  return new CardLinkError('UNKNOWN', code);
}
/** Only an unknown outcome keeps the exact request for Try again. */
export const keepCardLinkForRetry = (error: unknown) => !(error instanceof CardLinkError) || error.kind === 'UNKNOWN';

async function exchange(path: string, signal: AbortSignal, owned: Owned | null, command?: Readonly<{ body: string; name?: string; key?: string }>): Promise<{ status: number; value: unknown }> {
  let r: Response;
  try {
    r = await fetch(path, { method: command ? 'POST' : 'GET', credentials: owned ? 'same-origin' : 'omit', mode: 'same-origin', cache: 'no-store', redirect: 'error',
      referrerPolicy: 'no-referrer', signal,
      headers: { Accept: 'application/json', ...(command ? { 'Content-Type': 'application/json' } : {}),
        ...(command?.name && command.key ? { 'X-HON-Human-Command': command.name, 'Idempotency-Key': command.key } : {}) },
      ...(command ? { body: command.body } : {}) });
  } catch (error) { if (signal.aborted && !command) throw error; throw new CardLinkError('UNKNOWN'); }
  if (signal.aborted && !command) signal.throwIfAborted();
  if (owned && r.status === 401) { if (owned()) reportConfirmedSessionInvalidation(); throw new CardLinkError('SESSION'); }
  if (r.redirected || !JSON_TYPE.test(r.headers.get('content-type') ?? '')) return { status: r.status, value: null };
  let text: string;
  try { text = await r.text(); } catch { throw new CardLinkError('UNKNOWN'); }
  if (text.length > RESPONSE_MAX) throw new CardLinkError('UNKNOWN');
  try { return { status: r.status, value: JSON.parse(text) as unknown }; } catch { return { status: r.status, value: null }; }
}

/** 32 random bytes as base64url (43 characters). */
export function newCardLinkToken(random: (b: Uint8Array) => Uint8Array = b => globalThis.crypto.getRandomValues(b)): string {
  const bytes = random(new Uint8Array(32));
  let s = ''; for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
/** The family's page for a token, on this site. */
export const cardLinkUrl = (origin: string, token: string) => `${origin.replace(/\/$/, '')}/card/${token}`;

export type CardLinkSend = Readonly<{ scope: CardLinkScope; payerId: string; input: SendSchoolPayCardLinkInput; key: string }>;
const base = (scope: CardLinkScope, payerId: string) => `/api/v1/organizations/${id(scope.organizationId)}/schools/${id(scope.schoolId)}/payments/payers/${id(payerId)}/card-links`;
export const cardLinkApi = {
  async read(scope: CardLinkScope, payerId: string, signal: AbortSignal, owned: Owned): Promise<SchoolPayCardLinks> {
    let path: string; try { path = base(scope, payerId); } catch { throw new CardLinkError('INVALID'); }
    const { status, value } = await exchange(path, signal, owned);
    if (status !== 200) throw cardLinkErrorFor(status, codeOf(value));
    try { return verifySchoolPayCardLinks(dataOf(value).data, payerId); } catch { throw new CardLinkError('UNKNOWN'); }
  },
  /** The closed send request, made once and kept for an exact Try again. */
  prepare(scope: CardLinkScope, payerId: string, channels: readonly SchoolPayCardLinkChannel[], token: string, key: string): CardLinkSend {
    try {
      return { scope, payerId: id(payerId), key: id(key),
        input: validateSendSchoolPayCardLinkInput({ channels: [...channels], token, confirmation: SCHOOL_PAY_CARD_LINK_CONFIRMATION }) };
    } catch { throw new CardLinkError('INVALID'); }
  },
  async send(request: CardLinkSend, signal: AbortSignal, owned: Owned): Promise<SchoolPayCardLinkSendReceipt> {
    const { status, value } = await exchange(base(request.scope, request.payerId), signal, owned,
      { body: JSON.stringify(request.input), name: CARD_LINK_COMMANDS.send, key: request.key });
    if (status !== 200) throw cardLinkErrorFor(status, codeOf(value));
    try { return verifySchoolPayCardLinkSendReceipt(dataOf(value).data, { billingAccountId: request.payerId, channels: request.input.channels }); }
    catch { throw new CardLinkError('UNKNOWN'); }
  },
};
export type CardLinkApi = typeof cardLinkApi;

export type PublicCardRead = SchoolPayCardLinkView | 'GONE' | 'UNAVAILABLE';
export type PublicCardStart = Readonly<{ result: Exclude<SchoolPayCardLinkStartResult, 'STARTED'> }> | Readonly<{ result: 'STARTED'; setupUrl: string }>;
export const publicCardLinkApi = {
  async read(token: string, signal: AbortSignal): Promise<PublicCardRead> {
    if (!SCHOOL_PAY_CARD_LINK_TOKEN.test(token)) return 'GONE';
    let answer;
    try { answer = await exchange(`/api/v1/public/card-links/${token}`, signal, null); } catch (error) { if (signal.aborted) throw error; return 'UNAVAILABLE'; }
    if (answer.status === 404 || answer.status === 400) return 'GONE';
    if (answer.status !== 200) return 'UNAVAILABLE';
    try { return verifySchoolPayCardLinkView(dataOf(answer.value).data); } catch { return 'UNAVAILABLE'; }
  },
  async start(token: string, signal: AbortSignal): Promise<PublicCardStart> {
    if (!SCHOOL_PAY_CARD_LINK_TOKEN.test(token)) return { result: 'GONE' };
    let answer;
    try { answer = await exchange(`/api/v1/public/card-links/${token}/setup`, signal, null, { body: JSON.stringify({ consentTextVersion: SCHOOL_PAY_CARD_LINK_CONSENT_VERSION }) }); }
    catch { return { result: 'UNAVAILABLE' }; }
    const v = answer.value as { result?: unknown; setupUrl?: unknown } | null;
    if (answer.status === 200 && v?.result === 'STARTED' && typeof v.setupUrl === 'string') {
      const url = safeOnboardingUrl(v.setupUrl);
      return url ? { result: 'STARTED', setupUrl: url } : { result: 'UNAVAILABLE' };
    }
    const r = v?.result;
    return typeof r === 'string' && r !== 'STARTED' && (SCHOOL_PAY_CARD_LINK_START_RESULTS as readonly string[]).includes(r)
      ? { result: r as Exclude<SchoolPayCardLinkStartResult, 'STARTED'> } : { result: 'UNAVAILABLE' };
  },
  async finish(token: string, setupId: string, setupState: string, signal: AbortSignal): Promise<SchoolPayCardLinkFinishResult> {
    if (!SCHOOL_PAY_CARD_LINK_TOKEN.test(token)) return 'GONE';
    let body; try { body = validateFinishSchoolPayCardLinkInput({ setupId, setupState }); } catch { return 'INVALID'; }
    let answer;
    try { answer = await exchange(`/api/v1/public/card-links/${token}/finish`, signal, null, { body: JSON.stringify(body) }); } catch { return 'UNAVAILABLE'; }
    const r = (answer.value as { result?: unknown } | null)?.result;
    return typeof r === 'string' && (SCHOOL_PAY_CARD_LINK_FINISH_RESULTS as readonly string[]).includes(r) ? r as SchoolPayCardLinkFinishResult : 'UNAVAILABLE';
  },
  /** SQ-2 (0816): the Square card form's one-time card token for this link's pending setup. */
  async squareCard(token: string, setupId: string, sourceId: string, signal: AbortSignal): Promise<'ATTACHED' | 'DECLINED' | 'GONE' | 'INVALID' | 'UNAVAILABLE'> {
    if (!SCHOOL_PAY_CARD_LINK_TOKEN.test(token)) return 'GONE';
    let answer;
    try { answer = await exchange(`/api/v1/public/card-links/${token}/square-card`, signal, null, { body: JSON.stringify({ setupId, sourceId }) }); } catch { return 'UNAVAILABLE'; }
    const r = (answer.value as { result?: unknown } | null)?.result;
    return r === 'ATTACHED' || r === 'DECLINED' || r === 'GONE' || r === 'INVALID' ? r : 'UNAVAILABLE';
  },
};
export type PublicCardLinkApi = typeof publicCardLinkApi;

/** What the processor page sent the family back with (?setup=&state=). Only well-formed values are accepted. */
export function cardReturnFrom(search: string): { setupId: string; setupState: string } | null {
  const q = new URLSearchParams(search);
  const setup = q.get('setup'), state = q.get('state');
  return setup && UUID.test(setup) && state && /^[A-Za-z0-9_-]{32,128}$/.test(state) ? { setupId: setup.toLowerCase(), setupState: state } : null;
}
