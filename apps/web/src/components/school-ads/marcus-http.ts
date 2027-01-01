import {
  AI_ADS_ASK_COMMAND, AI_ADS_DISMISS_COMMAND, AI_ADS_LAUNCH_COMMAND, AI_ADS_SWITCH_COMMAND, validateAiAdAsk, validateAiAdsSwitchInput, verifyAiAdPlanList,
  verifyAiAdPlanView, verifyAiAdsSwitch, verifySocialAd, type AiAdAsk, type AiAdPlanView, type AiAdsSwitch, type AiAdsSwitchInput, type SocialAd,
} from '@hon/contracts';
import { exchangeJson } from '../http-exchange';
import type { AdsScope, Owned } from './http';

/**
 * Marcus runs ads within the owner's cap (0829). The read is a plain GET; each write is its own human command with its own
 * Idempotency-Key, so only an unknown outcome is sent again, and only with the same key. The server decides everything.
 */
export type MarcusAdsErrorKind = 'SESSION' | 'DENIED' | 'STOPPED' | 'STALE' | 'NO_SCHOOL_CAP' | 'OVER_SCHOOL_CAP' | 'BUSY' | 'NOT_OPEN' | 'GONE' | 'INVALID' | 'UNKNOWN';
export class MarcusAdsError extends Error { constructor(readonly kind: MarcusAdsErrorKind, readonly code: string | null = null) { super(kind); } }
export type MarcusAdsRead = Readonly<{ switch: AiAdsSwitch; plans: AiAdPlanView[]; askEnabled: boolean }>;
export type MarcusSwitchResult = Readonly<{ switch: AiAdsSwitch; replayed: boolean; paused: number; pauseFailed: number }>;
export type MarcusLaunchResult = Readonly<{ plan: AiAdPlanView; ad: SocialAd | null; stopped: string | null }>;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const keys = (v: Record<string, unknown>, k: string[]) => Object.keys(v).sort().join(',') === [...k].sort().join(',');
const codeOf = (v: unknown): string | null => isObject(v) && typeof v.code === 'string' ? v.code : null;
function base(scope: AdsScope): string {
  if (!UUID.test(scope.organizationId) || !UUID.test(scope.schoolId)) throw new MarcusAdsError('INVALID');
  return `/api/v1/organizations/${scope.organizationId.toLowerCase()}/schools/${scope.schoolId.toLowerCase()}/marketing/social/ads/ai`;
}
const CONFLICTS: Readonly<Record<string, MarcusAdsErrorKind>> = {
  AI_ADS_STALE: 'STALE', AI_ADS_NO_SCHOOL_CAP: 'NO_SCHOOL_CAP', AI_ADS_OVER_SCHOOL_CAP: 'OVER_SCHOOL_CAP', AI_ADS_BUSY: 'BUSY', AI_AD_PLAN_NOT_OPEN: 'NOT_OPEN',
  IDEMPOTENCY_KEY_REUSED: 'INVALID', IDEMPOTENCY_KEY_REQUIRED: 'INVALID',
};
/** Only these exact answers are definitive; anything else is UNKNOWN. */
export function marcusAdsErrorFor(status: number, code: string | null): MarcusAdsError {
  if (status === 403) return new MarcusAdsError(code === 'AI_ADS_SPEND_STOPPED' ? 'STOPPED' : 'DENIED', code);
  if (status === 404) return new MarcusAdsError('GONE', code);
  if (status === 400) return new MarcusAdsError('INVALID', code);
  if (status === 409 && code && CONFLICTS[code]) return new MarcusAdsError(CONFLICTS[code]!, code);
  return new MarcusAdsError('UNKNOWN', code);
}
export const keepMarcusForRetry = (error: unknown) => !(error instanceof MarcusAdsError) || error.kind === 'UNKNOWN';

async function call<T>(path: string, verify: (v: unknown) => T, signal: AbortSignal, owned: Owned, command?: Readonly<{ name: string; body: unknown; key: string }>): Promise<T> {
  if (command && !UUID.test(command.key)) throw new MarcusAdsError('INVALID');
  let answer: { status: number; value: unknown };
  try { answer = await exchangeJson(path, signal, owned, kind => new MarcusAdsError(kind), command && { name: command.name, body: JSON.stringify(command.body), key: command.key }, 1_000_000); }
  catch (error) { if (error instanceof MarcusAdsError || (!command && signal.aborted)) throw error; throw new MarcusAdsError('UNKNOWN'); }
  if (answer.status !== 200) throw marcusAdsErrorFor(answer.status, codeOf(answer.value));
  try {
    const v = answer.value;
    if (!isObject(v) || !keys(v, ['data', 'meta'])) throw new Error('shape');
    return verify(v.data);
  } catch { throw new MarcusAdsError('UNKNOWN'); }
}
function verifyRead(v: unknown): MarcusAdsRead {
  if (!isObject(v) || !keys(v, ['switch', 'plans', 'askEnabled']) || typeof v.askEnabled !== 'boolean') throw new Error('read');
  return { switch: verifyAiAdsSwitch(v.switch), plans: verifyAiAdPlanList(v.plans), askEnabled: v.askEnabled };
}
function verifySwitchResult(v: unknown): MarcusSwitchResult {
  if (!isObject(v) || !keys(v, ['switch', 'replayed', 'paused', 'pauseFailed']) || typeof v.replayed !== 'boolean'
    || ![v.paused, v.pauseFailed].every(n => Number.isSafeInteger(n) && (n as number) >= 0 && (n as number) <= 10_000)) throw new Error('switch');
  return { switch: verifyAiAdsSwitch(v.switch), replayed: v.replayed, paused: v.paused as number, pauseFailed: v.pauseFailed as number };
}
const verifyLaunch = (id: string | null) => (v: unknown): MarcusLaunchResult => {
  if (!isObject(v) || !keys(v, ['plan', 'ad', 'stopped']) || !(v.stopped === null || (typeof v.stopped === 'string' && /^[A-Z_]{1,80}$/.test(v.stopped)))) throw new Error('launch');
  const plan = verifyAiAdPlanView(v.plan), ad = v.ad === null ? null : verifySocialAd(v.ad);
  if ((id && plan.id !== id.toLowerCase()) || (ad && plan.launch?.adId !== ad.adId)) throw new Error('launch');
  return { plan, ad, stopped: v.stopped };
};
function planId(id: string): string { if (!UUID.test(id)) throw new MarcusAdsError('INVALID'); return id.toLowerCase(); }
function checked<T>(validate: () => T): T { try { return validate(); } catch { throw new MarcusAdsError('INVALID'); } }

export const marcusAdsApi = {
  read: async (scope: AdsScope, signal: AbortSignal, owned: Owned) => call(base(scope), verifyRead, signal, owned),
  setSwitch: async (scope: AdsScope, input: AiAdsSwitchInput, key: string, signal: AbortSignal, owned: Owned) =>
    call(`${base(scope)}/switch`, verifySwitchResult, signal, owned, { name: AI_ADS_SWITCH_COMMAND, body: checked(() => validateAiAdsSwitchInput(input)), key }),
  ask: async (scope: AdsScope, input: AiAdAsk, key: string, signal: AbortSignal, owned: Owned) =>
    call(`${base(scope)}/plans`, verifyLaunch(null), signal, owned, { name: AI_ADS_ASK_COMMAND, body: checked(() => validateAiAdAsk(input)), key }),
  launch: async (scope: AdsScope, id: string, key: string, signal: AbortSignal, owned: Owned) =>
    call(`${base(scope)}/plans/${planId(id)}/launch`, verifyLaunch(id), signal, owned, { name: AI_ADS_LAUNCH_COMMAND, body: {}, key }),
  dismiss: async (scope: AdsScope, id: string, key: string, signal: AbortSignal, owned: Owned) =>
    call(`${base(scope)}/plans/${planId(id)}/dismiss`, (v) => { const p = verifyAiAdPlanView(v); if (p.id !== id.toLowerCase()) throw new Error('plan'); return p; },
      signal, owned, { name: AI_ADS_DISMISS_COMMAND, body: {}, key }),
};
export type MarcusAdsApi = typeof marcusAdsApi;
