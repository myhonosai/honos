import { SAAS_COMMANDS, HQ_CA_TAX_MONTHS_MAX, saasUuid, validateHqCaSalesTaxReport, validateHqCaTaxRateInput, validateHqCaTaxRateReceipt,
  type HqCaSalesTaxReport, type HqCaTaxRateInput, type HqCaTaxRateReceipt } from '@hon/contracts';
import { reportConfirmedSessionInvalidation } from '../session-invalidation';

/**
 * HQ California sales tax (0725). The report is one plain same-origin GET; adding a rate is one human command with an
 * idempotency key. The database decides who may read (HQ owner or hq.billing.manage) and who may add (HQ owner) every time.
 */
export type TaxErrorKind =
  /** Session ended. */ 'SESSION'
  /** Not allowed (read: not an HQ billing reader; add: not the HQ owner). */ | 'DENIED'
  /** A rate for that place and date is already recorded. Nothing was added. */ | 'EXISTS'
  /** The request was not accepted as sent. Nothing was added. */ | 'INVALID'
  /** The outcome is not known. Retry only the identical request with the same key. */ | 'UNKNOWN';
export class TaxError extends Error {
  constructor(readonly kind: TaxErrorKind) { super(kind); }
}
export type Owned = () => boolean;
const RESPONSE_MAX = 5_000_000;
const JSON_TYPE = /^application\/json(?:\s*;|$)/i;
const PATH = '/api/v1/hq/saas/ca-sales-tax';
const MONTH = /^20[2-9][0-9]-(0[1-9]|1[0-2])$/;

async function exchange(url: string, signal: AbortSignal, owned: Owned, command?: Readonly<{ body: string; key: string }>): Promise<{ status: number; value: unknown }> {
  let r: Response;
  try {
    r = await fetch(url, { method: command ? 'POST' : 'GET', credentials: 'same-origin', mode: 'same-origin', cache: 'no-store', redirect: 'error',
      referrerPolicy: 'no-referrer', signal,
      headers: { Accept: 'application/json', ...(command ? { 'Content-Type': 'application/json', 'X-HON-Human-Command': SAAS_COMMANDS.addCaTaxRate, 'Idempotency-Key': command.key } : {}) },
      ...(command ? { body: command.body } : {}) });
  } catch (error) { if (signal.aborted) throw error; throw new TaxError('UNKNOWN'); }
  signal.throwIfAborted();
  if (r.status === 401) { if (owned()) reportConfirmedSessionInvalidation(); throw new TaxError('SESSION'); }
  if (r.redirected || !JSON_TYPE.test(r.headers.get('content-type') ?? '')) return { status: r.status, value: null };
  const text = await r.text();
  if (text.length > RESPONSE_MAX) throw new TaxError('UNKNOWN');
  try { return { status: r.status, value: JSON.parse(text) as unknown }; } catch { return { status: r.status, value: null }; }
}
const codeOf = (v: unknown): string | null => v && typeof v === 'object' && !Array.isArray(v) && typeof (v as { code?: unknown }).code === 'string' ? (v as { code: string }).code : null;
function data(value: unknown): unknown {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).length !== 1 || !Object.hasOwn(value, 'data')) throw new Error('shape');
  return (value as { data: unknown }).data;
}

export const taxApi = {
  async report(from: string, months: number, signal: AbortSignal, owned: Owned): Promise<HqCaSalesTaxReport> {
    if (!MONTH.test(from) || !Number.isInteger(months) || months < 1 || months > HQ_CA_TAX_MONTHS_MAX) throw new TaxError('INVALID');
    const { status, value } = await exchange(`${PATH}?from=${from}&months=${months}`, signal, owned);
    if (status === 403) throw new TaxError('DENIED');
    if (status === 400) throw new TaxError('INVALID');
    if (status !== 200) throw new TaxError('UNKNOWN');
    let view: HqCaSalesTaxReport;
    try { view = validateHqCaSalesTaxReport(data(value)); } catch { throw new TaxError('UNKNOWN'); }
    // The answer must be for the range that was asked for.
    if (view.range.from !== from || view.range.months !== months) throw new TaxError('UNKNOWN');
    return view;
  },
  /** One rate add. The same key and body replay the saved answer. */
  async addRate(input: HqCaTaxRateInput, key: string, signal: AbortSignal, owned: Owned): Promise<HqCaTaxRateReceipt> {
    let body: HqCaTaxRateInput, k: string;
    try { body = validateHqCaTaxRateInput(input); k = saasUuid(key); } catch { throw new TaxError('INVALID'); }
    const { status, value } = await exchange(`${PATH}/rates`, signal, owned, { body: JSON.stringify(body), key: k });
    const code = codeOf(value);
    if (status === 403) throw new TaxError('DENIED');
    if (status === 400) throw new TaxError('INVALID');
    if (status === 409 && code === 'CA_TAX_RATE_EXISTS') throw new TaxError('EXISTS');
    if (status !== 200) throw new TaxError('UNKNOWN');
    try {
      const receipt = validateHqCaTaxRateReceipt(data(value)), r = receipt.rate;
      if (r.matchKind !== body.matchKind || r.ratePpm !== body.ratePpm || r.effectiveFrom !== body.effectiveFrom || r.label !== body.label) throw new Error('mismatch');
      return receipt;
    } catch { throw new TaxError('UNKNOWN'); }
  },
};
export type TaxApi = typeof taxApi;
