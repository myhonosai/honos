import {
  SAAS_COMMANDS, SAAS_LIVE_PAYMENTS_OFF_CONFIRMATION, SAAS_PAID_ACCESS_OFF_CONFIRMATION, SAAS_PAID_ACCESS_ON_CONFIRMATION, SAAS_LIVE_PAYMENTS_ON_CONFIRMATION, SAAS_LIVE_TUITION_OFF_CONFIRMATION, SAAS_LIVE_TUITION_ON_CONFIRMATION,
  saasUuid, validateSaasLivePaymentProgramInput, validateSaasLivePaymentProgramReceipt, validateSaasLivePaymentProgramView,
  type SaasLivePaymentProgramInput, type SaasLivePaymentProgramReceipt, type SaasLivePaymentProgramView,
} from '@hon/contracts';
import { reportConfirmedSessionInvalidation } from '../session-invalidation';

/**
 * HQ Payments (0783 plans, 0784 tuition, 0809 paid access): the HQ owner's live payment switches, which start OFF. Reads send only Accept;
 * the database decides who may read and who may switch (a live HQ owner only), and the API refuses to turn a switch on
 * unless this server already runs with live Stripe keys. Nothing here charges, refunds or talks to Stripe.
 */
export type LivePaymentsErrorKind =
  /** Session ended. */ 'SESSION'
  /** Not allowed (only the HQ owner may switch). Nothing changed. */ | 'DENIED'
  /** Read failed. Nothing is assumed. */ | 'UNAVAILABLE'
  /** A response or request that did not match the contract. */ | 'INVALID'
  /** The switch changed since it was read. Nothing changed. */ | 'CHANGED'
  /** The server is not set up with live keys for this switch. Nothing changed. */ | 'NOT_CONFIGURED'
  /** 0809: paid access turns on only while plans take real payments. Nothing changed. */ | 'NEEDS_LIVE'
  /** The outcome is not known. Only the identical request with the same key may be sent again. */ | 'UNKNOWN';
export class LivePaymentsError extends Error { constructor(readonly kind: LivePaymentsErrorKind, readonly code: string | null = null) { super(kind); } }
export type Owned = () => boolean;
export type LiveSwitchAction = SaasLivePaymentProgramInput['action'];
export const LIVE_SWITCH_PHRASE: Readonly<Record<LiveSwitchAction, string>> = Object.freeze({
  TURN_ON_LIVE: SAAS_LIVE_PAYMENTS_ON_CONFIRMATION, TURN_OFF: SAAS_LIVE_PAYMENTS_OFF_CONFIRMATION,
  TURN_ON_LIVE_TUITION: SAAS_LIVE_TUITION_ON_CONFIRMATION, TURN_OFF_TUITION: SAAS_LIVE_TUITION_OFF_CONFIRMATION,
  TURN_ON_PAID_ACCESS: SAAS_PAID_ACCESS_ON_CONFIRMATION, TURN_OFF_PAID_ACCESS: SAAS_PAID_ACCESS_OFF_CONFIRMATION,
});

const PATH = '/api/v1/hq/saas/live-payments';
const RESPONSE_MAX = 200_000;
const JSON_TYPE = /^application\/json(?:\s*;|$)/i;

function envelope<T>(text: string, validate: (value: unknown) => T): T {
  const v: unknown = JSON.parse(text);
  if (!v || typeof v !== 'object' || Array.isArray(v) || Object.keys(v).length !== 1 || !Object.hasOwn(v, 'data')) throw Error();
  return validate((v as { data: unknown }).data);
}

/** Definite answers given before any write. Anything else (busy, 5xx, an unknown code) is UNKNOWN. */
export function commandErrorFor(status: number, code: string | null): LivePaymentsError {
  if (status === 403) return new LivePaymentsError('DENIED', code);
  if (status === 400) return new LivePaymentsError('INVALID', code);
  if (status === 409 && (code === 'SAAS_VERSION_CONFLICT' || code === 'SAAS_TRANSITION_NOT_ALLOWED')) return new LivePaymentsError('CHANGED', code);
  if (status === 409 && code === 'IDEMPOTENCY_KEY_REUSED') return new LivePaymentsError('INVALID', code);
  if (status === 422 && code === 'SAAS_PAID_ACCESS_NEEDS_LIVE') return new LivePaymentsError('NEEDS_LIVE', code);
  // Refused by this API before it reached the database: nothing changed.
  if (status === 503 && (code === 'SAAS_LIVE_PAYMENTS_NOT_CONFIGURED' || code === 'SAAS_LIVE_TUITION_NOT_CONFIGURED')) return new LivePaymentsError('NOT_CONFIGURED', code);
  return new LivePaymentsError('UNKNOWN', code);
}
/** Keep the idempotency key only when the same request may be sent again. */
export const keepForRetry = (error: unknown) => !(error instanceof LivePaymentsError) || error.kind === 'UNKNOWN';

export const livePaymentsApi = {
  async load(signal: AbortSignal, owned: Owned): Promise<SaasLivePaymentProgramView> {
    let r: Response;
    try {
      r = await fetch(PATH, { method: 'GET', credentials: 'same-origin', mode: 'same-origin', cache: 'no-store', redirect: 'error',
        referrerPolicy: 'no-referrer', signal, headers: { Accept: 'application/json' } });
    } catch (error) { if (signal.aborted) throw error; throw new LivePaymentsError('UNAVAILABLE'); }
    signal.throwIfAborted();
    if (r.status === 401) { if (owned()) reportConfirmedSessionInvalidation(); throw new LivePaymentsError('SESSION'); }
    if (r.status === 403) throw new LivePaymentsError('DENIED');
    if (r.status !== 200 || r.redirected || !JSON_TYPE.test(r.headers.get('content-type') ?? '')) throw new LivePaymentsError('UNAVAILABLE');
    const text = await r.text();
    if (text.length > RESPONSE_MAX) throw new LivePaymentsError('INVALID');
    try { return envelope(text, validateSaasLivePaymentProgramView); } catch { throw new LivePaymentsError('INVALID'); }
  },
  /** HQ owner: flip one switch. The receipt must show exactly the requested state at the next version. */
  async set(action: LiveSwitchAction, expectedVersion: number, authorizationReference: string, typed: string, key: string,
    signal: AbortSignal, owned: Owned): Promise<SaasLivePaymentProgramReceipt> {
    let body: SaasLivePaymentProgramInput;
    try {
      body = validateSaasLivePaymentProgramInput({ action, expectedVersion, authorizationReference: authorizationReference.trim(), confirmation: typed.trim() });
      saasUuid(key);
    } catch { throw new LivePaymentsError('INVALID'); }
    let r: Response;
    try {
      r = await fetch(PATH, { method: 'POST', credentials: 'same-origin', mode: 'same-origin', cache: 'no-store', redirect: 'error', referrerPolicy: 'no-referrer', signal,
        headers: { Accept: 'application/json', 'Content-Type': 'application/json', 'X-HON-Human-Command': SAAS_COMMANDS.setLivePaymentProgram, 'Idempotency-Key': key },
        body: JSON.stringify(body) });
    } catch (error) { if (signal.aborted) throw error; throw new LivePaymentsError('UNKNOWN'); }
    if (r.status === 401) { if (owned()) reportConfirmedSessionInvalidation(); throw new LivePaymentsError('SESSION'); }
    const text = await r.text().catch(() => '');
    if (r.status !== 200) {
      let code: string | null = null;
      try { if (text.length < 4000) { const v: unknown = JSON.parse(text); if (v && typeof v === 'object' && typeof (v as { code?: unknown }).code === 'string') code = (v as { code: string }).code; } } catch { /* never show private bodies */ }
      throw commandErrorFor(r.status, code);
    }
    if (r.redirected || !JSON_TYPE.test(r.headers.get('content-type') ?? '') || text.length > RESPONSE_MAX) throw new LivePaymentsError('UNKNOWN');
    let receipt: SaasLivePaymentProgramReceipt;
    try { receipt = envelope(text, validateSaasLivePaymentProgramReceipt); } catch { throw new LivePaymentsError('UNKNOWN'); }
    const p = receipt.program;
    const want = action === 'TURN_ON_LIVE' ? p.status === 'LIVE' : action === 'TURN_OFF' ? p.status === 'OFF'
      : action === 'TURN_ON_LIVE_TUITION' ? p.tuitionStatus === 'LIVE' : action === 'TURN_OFF_TUITION' ? p.tuitionStatus === 'OFF'
      : action === 'TURN_ON_PAID_ACCESS' ? p.paidAccessStatus === 'ON' : p.paidAccessStatus === 'OFF';
    if (!want || p.version !== expectedVersion + 1) throw new LivePaymentsError('UNKNOWN');
    return receipt;
  },
};
export type LivePaymentsApi = typeof livePaymentsApi;
