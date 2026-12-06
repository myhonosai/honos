import {
  SCHOOL_PAY_AUTOPAY_CONSENT_VERSION, validateCancelSchoolPayAutopayInput, validateChangeSchoolPayAutopayMethodInput, validateEnrollSchoolPayAutopayInput,
  validatePrepareSchoolPayAutopayCycleInput, validateSetSchoolPayAutopayStateInput, validateSetSchoolPayDiscountRuleInput, validateStartSchoolPayChargeInput,
  verifySchoolPayAutopayCycleReceipt, verifySchoolPayAutopayPlanReceipt, verifySchoolPayChargeReceipt, verifySchoolPayDiscountRuleRead,
  verifySchoolPayDiscountRuleReceipt, verifySchoolPayPayerAutopay, verifySchoolPayPayerCharges,
  type SchoolPayAutopayCycle, type SchoolPayAutopayPlan, type SchoolPayChargeAttempt, type SchoolPayDiscountRule, type SchoolPayDiscountRuleRead,
  type SchoolPayPayerAutopay, type SchoolPayPayerCharges,
} from '@hon/contracts';
import { reportConfirmedSessionInvalidation } from '../session-invalidation';

/**
 * Autopay plans, sibling discounts and autopay charges for one school (B-TUI-2 pieces 4 and 5a, 0322 and 0337), test
 * mode only. Reads send no Idempotency-Key; each command sends its own X-HON-Human-Command and an Idempotency-Key. The
 * server decides every permission, version and state again. HON takes no fee.
 */
export type AutopayErrorKind =
  /** Session ended. */ 'SESSION'
  /** Not allowed for this staff member at this school. Nothing changed. */ | 'DENIED'
  /** The payer, plan, cycle or charge is not available at this school. */ | 'GONE'
  /** It changed since it was read. Nothing changed. */ | 'CHANGED'
  /** Not in a state that allows this. Nothing changed. */ | 'STATE'
  /** The saved method cannot be used for autopay. */ | 'METHOD_UNUSABLE'
  /** Nothing is due for that date, or a sibling discount would make a line free. */ | 'NOTHING_DUE'
  /** The total shown is no longer the cycle total. */ | 'TOTAL_CHANGED'
  /** The payment processor is not set up in this environment. Nothing was sent. */ | 'NOT_CONFIGURED'
  /** The request was not accepted as sent. Nothing changed. */ | 'INVALID'
  /** Too many requests. Nothing changed. */ | 'RATE'
  /** Busy, or the outcome is not known. Only the identical request (same key) may be sent again. */ | 'UNKNOWN';
export class AutopayError extends Error { constructor(readonly kind: AutopayErrorKind, readonly code: string | null = null) { super(kind); } }
export type Owned = () => boolean;
export type AutopayScope = Readonly<{ organizationId: string; schoolId: string }>;

const RESPONSE_MAX = 1_000_000;
const JSON_TYPE = /^application\/json(?:\s*;|$)/i;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const AUTOPAY_COMMANDS = {
  discount: 'school_pay.discount.set', enroll: 'school_pay.autopay.enroll', method: 'school_pay.autopay.method', state: 'school_pay.autopay.state',
  cancel: 'school_pay.autopay.cancel', cycle: 'school_pay.autopay.cycle', charge: 'school_pay.autopay.charge', reconcile: 'school_pay.autopay.reconcile',
} as const;
export type AutopayCommand = keyof typeof AUTOPAY_COMMANDS;
export const AUTOPAY_CONSENT_VERSION = SCHOOL_PAY_AUTOPAY_CONSENT_VERSION;

const codeOf = (v: unknown): string | null => v && typeof v === 'object' && !Array.isArray(v) && typeof (v as { code?: unknown }).code === 'string' ? (v as { code: string }).code : null;
function envelope(value: unknown): unknown {
  if (!value || typeof value !== 'object' || Array.isArray(value) || !Object.hasOwn(value, 'data') || !Object.hasOwn(value, 'meta')) throw new Error('shape');
  return (value as { data: unknown }).data;
}
function id(value: string): string { if (!UUID.test(value)) throw new AutopayError('INVALID'); return value.toLowerCase(); }
function base(scope: AutopayScope): string { return `/api/v1/organizations/${id(scope.organizationId)}/schools/${id(scope.schoolId)}/payments`; }

async function exchange(path: string, signal: AbortSignal, owned: Owned, command?: Readonly<{ name: string; body: string; key: string }>): Promise<{ status: number; value: unknown }> {
  const r = await fetch(path, { method: command ? 'POST' : 'GET', credentials: 'same-origin', mode: 'same-origin', cache: 'no-store', redirect: 'error',
    referrerPolicy: 'no-referrer', signal,
    headers: { Accept: 'application/json', ...(command ? { 'Content-Type': 'application/json', 'X-HON-Human-Command': command.name, 'Idempotency-Key': command.key } : {}) },
    ...(command ? { body: command.body } : {}) });
  signal.throwIfAborted();
  if (r.status === 401) { if (owned()) reportConfirmedSessionInvalidation(); throw new AutopayError('SESSION'); }
  if (r.redirected || !JSON_TYPE.test(r.headers.get('content-type') ?? '')) return { status: r.status, value: null };
  const text = await r.text();
  if (text.length > RESPONSE_MAX) throw new AutopayError('UNKNOWN');
  try { return { status: r.status, value: JSON.parse(text) as unknown }; } catch { return { status: r.status, value: null }; }
}

/** What a refused answer means. Only these exact answers are definitive; anything else is UNKNOWN. */
export function autopayErrorFor(status: number, code: string | null): AutopayError {
  if (status === 403) return new AutopayError('DENIED', code);
  if (status === 404) return new AutopayError('GONE', code);
  if (status === 400) return new AutopayError('INVALID', code);
  if (status === 429) return new AutopayError('RATE', code);
  if (status === 503 && code === 'SCHOOL_PAY_PROVIDER_NOT_CONFIGURED') return new AutopayError('NOT_CONFIGURED', code);
  if (status === 409 || status === 422) {
    if (code === 'VERSION_CONFLICT') return new AutopayError('CHANGED', code);
    if (code === 'SCHOOL_PAY_AUTOPAY_METHOD_UNUSABLE') return new AutopayError('METHOD_UNUSABLE', code);
    if (code === 'SCHOOL_PAY_AUTOPAY_NOTHING_DUE' || code === 'SCHOOL_PAY_AUTOPAY_ZERO_LINE') return new AutopayError('NOTHING_DUE', code);
    if (code === 'SCHOOL_PAY_CHARGE_AMOUNT_MISMATCH') return new AutopayError('TOTAL_CHANGED', code);
    if (code === 'IDEMPOTENCY_KEY_REUSED') return new AutopayError('INVALID', code);
    if (code !== null && /^SCHOOL_PAY_(AUTOPAY|CHARGE|DISCOUNT)_/.test(code)) return new AutopayError('STATE', code);
  }
  return new AutopayError('UNKNOWN', code);
}

async function read<T>(path: string, verify: (v: unknown) => T, signal: AbortSignal, owned: Owned): Promise<T> {
  let answer: { status: number; value: unknown };
  try { answer = await exchange(path, signal, owned); }
  catch (error) { if (error instanceof AutopayError || signal.aborted) throw error; throw new AutopayError('UNKNOWN'); }
  if (answer.status !== 200) throw autopayErrorFor(answer.status, codeOf(answer.value));
  try { return verify(envelope(answer.value)); } catch { throw new AutopayError('UNKNOWN'); }
}
async function command<T>(path: string, name: string, body: unknown, key: string, verify: (data: unknown) => T, signal: AbortSignal, owned: Owned): Promise<T> {
  if (typeof key !== 'string' || !UUID.test(key)) throw new AutopayError('INVALID');
  let answer: { status: number; value: unknown };
  try { answer = await exchange(path, signal, owned, { name, body: JSON.stringify(body), key }); }
  catch (error) { if (error instanceof AutopayError) throw error; throw new AutopayError('UNKNOWN'); }
  if (answer.status !== 200 && answer.status !== 201) throw autopayErrorFor(answer.status, codeOf(answer.value));
  try { return verify(envelope(answer.value)); } catch { throw new AutopayError('UNKNOWN'); }
}
function checked<T>(validate: () => T): T { try { return validate(); } catch { throw new AutopayError('INVALID'); } }

export const autopayApi = {
  discount(scope: AutopayScope, signal: AbortSignal, owned: Owned): Promise<SchoolPayDiscountRuleRead> {
    return Promise.resolve().then(() => read(`${base(scope)}/sibling-discount`, verifySchoolPayDiscountRuleRead, signal, owned));
  },
  payer(scope: AutopayScope, payerId: string, signal: AbortSignal, owned: Owned): Promise<SchoolPayPayerAutopay> {
    return Promise.resolve().then(() => read(`${base(scope)}/payers/${id(payerId)}/autopay`, (v) => verifySchoolPayPayerAutopay(v, payerId.toLowerCase()), signal, owned));
  },
  charges(scope: AutopayScope, payerId: string, signal: AbortSignal, owned: Owned): Promise<SchoolPayPayerCharges> {
    return Promise.resolve().then(() => read(`${base(scope)}/payers/${id(payerId)}/autopay/charges`, (v) => verifySchoolPayPayerCharges(v, payerId.toLowerCase()), signal, owned));
  },
  async setDiscount(scope: AutopayScope, input: unknown, key: string, signal: AbortSignal, owned: Owned): Promise<SchoolPayDiscountRule> {
    const body = checked(() => validateSetSchoolPayDiscountRuleInput(input));
    return command(`${base(scope)}/sibling-discount`, AUTOPAY_COMMANDS.discount, body, key, (d) => verifySchoolPayDiscountRuleReceipt(d).rule, signal, owned);
  },
  async enroll(scope: AutopayScope, payerId: string, input: unknown, key: string, signal: AbortSignal, owned: Owned): Promise<SchoolPayAutopayPlan> {
    const body = checked(() => validateEnrollSchoolPayAutopayInput(input));
    return command(`${base(scope)}/payers/${id(payerId)}/autopay`, AUTOPAY_COMMANDS.enroll, body, key,
      (d) => verifySchoolPayAutopayPlanReceipt(d, { billingAccountId: payerId.toLowerCase() }).plan, signal, owned);
  },
  async changeMethod(scope: AutopayScope, planId: string, input: unknown, key: string, signal: AbortSignal, owned: Owned): Promise<SchoolPayAutopayPlan> {
    const body = checked(() => validateChangeSchoolPayAutopayMethodInput(input));
    return command(`${base(scope)}/autopay/${id(planId)}/method`, AUTOPAY_COMMANDS.method, body, key, (d) => verifySchoolPayAutopayPlanReceipt(d, { planId: planId.toLowerCase() }).plan, signal, owned);
  },
  async setState(scope: AutopayScope, planId: string, input: unknown, key: string, signal: AbortSignal, owned: Owned): Promise<SchoolPayAutopayPlan> {
    const body = checked(() => validateSetSchoolPayAutopayStateInput(input));
    return command(`${base(scope)}/autopay/${id(planId)}/state`, AUTOPAY_COMMANDS.state, body, key,
      (d) => verifySchoolPayAutopayPlanReceipt(d, { planId: planId.toLowerCase(), state: body.state }).plan, signal, owned);
  },
  async cancel(scope: AutopayScope, planId: string, input: unknown, key: string, signal: AbortSignal, owned: Owned): Promise<SchoolPayAutopayPlan> {
    const body = checked(() => validateCancelSchoolPayAutopayInput(input));
    return command(`${base(scope)}/autopay/${id(planId)}/cancel`, AUTOPAY_COMMANDS.cancel, body, key,
      (d) => verifySchoolPayAutopayPlanReceipt(d, { planId: planId.toLowerCase(), state: 'CANCELLED' }).plan, signal, owned);
  },
  async prepare(scope: AutopayScope, planId: string, input: unknown, key: string, signal: AbortSignal, owned: Owned): Promise<SchoolPayAutopayCycle> {
    const body = checked(() => validatePrepareSchoolPayAutopayCycleInput(input));
    return command(`${base(scope)}/autopay/${id(planId)}/cycles`, AUTOPAY_COMMANDS.cycle, body, key, (d) => verifySchoolPayAutopayCycleReceipt(d, { planId: planId.toLowerCase() }).cycle, signal, owned);
  },
  async charge(scope: AutopayScope, cycleId: string, input: unknown, key: string, signal: AbortSignal, owned: Owned): Promise<SchoolPayChargeAttempt> {
    const body = checked(() => validateStartSchoolPayChargeInput(input));
    return command(`${base(scope)}/autopay/cycles/${id(cycleId)}/charge`, AUTOPAY_COMMANDS.charge, body, key, (d) => verifySchoolPayChargeReceipt(d, { cycleId: cycleId.toLowerCase() }).attempt, signal, owned);
  },
  async reconcile(scope: AutopayScope, attemptId: string, key: string, signal: AbortSignal, owned: Owned): Promise<SchoolPayChargeAttempt> {
    return command(`${base(scope)}/autopay/charges/${id(attemptId)}/reconcile`, AUTOPAY_COMMANDS.reconcile, {}, key,
      (d) => verifySchoolPayChargeReceipt(d, { attemptId: attemptId.toLowerCase() }).attempt, signal, owned);
  },
};
export type AutopayApi = typeof autopayApi;

export const keepForRetry = (error: unknown) => !(error instanceof AutopayError) || error.kind === 'UNKNOWN' || error.kind === 'RATE';

/** Money in minor units as the currency shows it (USD 12345 -> $123.45). */
export function money(minor: number, currency: string): string {
  try { return new Intl.NumberFormat('en-US', { style: 'currency', currency }).format(minor / 100); } catch { return `${(minor / 100).toFixed(2)} ${currency}`; }
}
