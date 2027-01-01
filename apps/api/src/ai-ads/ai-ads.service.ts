import { BadRequestException, ConflictException, ForbiddenException, HttpException, Inject, Injectable, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import {
  AI_AD_LIMITS, normalizeAiAdAnswer, validateAiAdAsk, validateAiAdPlan, validateAiAdsSwitchInput, verifyAiAdPlanList, verifyAiAdPlanView, verifyAiAdsSwitch, verifySocialAd,
  type AiAdPlanView, type AiAdsSwitch, type SocialAd,
} from '@hon/contracts';
import type { PoolClient } from 'pg';
import { RuntimeDatabaseService } from '../foundation/runtime-database.service.js';
import { AiInvocationPlanService } from '../ai/ai-invocation-plan.service.js';
import type { MembershipLifecycleContext } from '../billing/membership.service.js';
import { AI_AD_PROVIDER_RUNTIME, MerchProviderRuntimeError, type MerchProviderRuntime, type MerchTextInvocation, type MerchTextResult } from '../commerce/shopify/merch-provider-runtime.js';
import { SchoolSocialAdsService } from '../marketing/social/school-social-ads.service.js';

export type AiAdsContext = MembershipLifecycleContext;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const HUMAN_SETTINGS = "SELECT set_config('app.hon_source','HUMAN_UI',true),set_config('app.hon_external_subject',$1,true),set_config('app.hon_action_request_id','',true),set_config('app.hon_delegated_by_principal_id','',true)";
const LIMITS = "SET LOCAL statement_timeout='10s'; SET LOCAL lock_timeout='5s'; SET LOCAL log_parameter_max_length_on_error=0";

const ERRORS: Record<string, (code: string) => HttpException> = {
  AI_AD_FORBIDDEN: () => new ForbiddenException({ code: 'AI_ADS_FORBIDDEN', detail: 'Asking Marcus for an ad needs ads access and Marcus at this school, and an active Complete plan.' }),
  AI_AUTO_SEND_FORBIDDEN: () => new ForbiddenException({ code: 'AI_ADS_FORBIDDEN', detail: 'Only the school owner can change what Marcus may spend on ads.' }),
  SOCIAL_FORBIDDEN: () => new ForbiddenException({ code: 'AI_ADS_FORBIDDEN', detail: 'Ads permission at this school is required.' }),
  AI_AD_INVALID: code => new BadRequestException({ code, detail: 'Describe the goal in up to 600 characters and pick a post or a Google account.' }),
  AI_ADS_INVALID: code => new BadRequestException({ code }),
  AI_ADS_STALE: code => new ConflictException({ code, detail: 'Someone changed this. Reload and try again.' }),
  AI_ADS_NO_SCHOOL_CAP: code => new ConflictException({ code, detail: 'Set the school\'s monthly ad spend cap first.' }),
  AI_ADS_OVER_SCHOOL_CAP: code => new ConflictException({ code, detail: 'Marcus\'s cap must be more than 0 and no more than the school\'s monthly ad spend cap.' }),
  AI_ADS_BUSY: code => new ConflictException({ code, detail: 'Marcus is turning an ad on right now. Try again in a minute.' }),
  AI_AD_KEY_REUSED: () => new ConflictException({ code: 'IDEMPOTENCY_KEY_REUSED' }),
  IDEMPOTENCY_KEY_REUSED: () => new ConflictException({ code: 'IDEMPOTENCY_KEY_REUSED', detail: 'The idempotency key was already used for a different request.' }),
  AI_TEXT_PROPOSAL_NOT_FOUND: () => new NotFoundException({ code: 'AI_AD_PLAN_NOT_FOUND' }),
  AI_TEXT_PROPOSAL_NOT_OPEN: () => new ConflictException({ code: 'AI_AD_PLAN_NOT_OPEN', detail: 'This plan was already used or dismissed.' }),
  AI_TEXT_PROPOSAL_REPLAY_SWAP: () => new ConflictException({ code: 'IDEMPOTENCY_KEY_REUSED', detail: 'The idempotency key was already used for a different request.' }),
  SOCIAL_POST_NOT_FOUND: code => new NotFoundException({ code }),
  SOCIAL_ACCOUNT_NOT_FOUND: code => new NotFoundException({ code }),
  SOCIAL_AD_POST_NOT_PUBLISHED: code => new ConflictException({ code, detail: 'Only a post HON already published on Facebook can be boosted.' }),
  SOCIAL_ADS_OFF: code => new ConflictException({ code, detail: 'Ads are turned off for this account. Turn them on in Social accounts first.' }),
  SOCIAL_AD_NO_BUDGET: code => new ConflictException({ code, detail: 'Set the school\'s monthly ad spend cap first.' }),
  SOCIAL_AD_OVER_CAP: code => new ConflictException({ code, detail: 'This plan is over the school\'s monthly ad spend cap.' }),
  SOCIAL_INVALID: code => new BadRequestException({ code }),
};
function translate(error: unknown): never {
  if (error instanceof HttpException) throw error;
  const sqlState = (error as { code?: string })?.code ?? '';
  const message = (error as { message?: string })?.message ?? '';
  const known = ERRORS[message];
  if (known && ['22023', '42501', 'P0002', '40001', '23505', '23514', '55000', '55P03'].includes(sqlState)) throw known(message);
  // An S4 spend decision refused the start (an HQ pause, ended access, the school's cost ceiling). Nothing was sent.
  if (sqlState === '42501' && /^AI_[A-Z_]{1,60}$/.test(message)) throw new ForbiddenException({ code: 'AI_ADS_SPEND_STOPPED', reason: message, detail: 'AI help is paused or not available for this school right now. Nothing was sent.' });
  if (sqlState === '42501') throw new ForbiddenException({ code: 'AI_ADS_FORBIDDEN' });
  if (sqlState === 'P0002') throw new NotFoundException({ code: 'AI_AD_PLAN_NOT_FOUND' });
  if (['40001', '40P01', '55P03', '23505'].includes(sqlState)) throw new ConflictException({ code: 'AI_ADS_CONFLICT', detail: 'Keep the same key. A sent request is never sent again.' });
  if (['22023', '22P02', '22003', '23514', '23503'].includes(sqlState)) throw new BadRequestException({ code: 'AI_AD_INVALID' });
  throw new ServiceUnavailableException({ code: 'AI_ADS_UNAVAILABLE', detail: 'No success is assumed. Reload before trying again.' });
}
const validUsage = (r: MerchTextResult) => [r.inputTokens, r.outputTokens].every(n => Number.isSafeInteger(n) && n >= 1 && n <= 1_000_000)
  && Number.isSafeInteger(r.providerCostMicrounits) && r.providerCostMicrounits >= 0 && r.providerCostMicrounits <= 1_000_000_000;
const codeOf = (error: unknown) => { const r = (error as { getResponse?: () => unknown })?.getResponse?.(); return typeof r === 'object' && r && typeof (r as { code?: unknown }).code === 'string' ? (r as { code: string }).code : 'AI_ADS_UNAVAILABLE'; };

export interface AiAdLaunchResult { plan: AiAdPlanView; ad: SocialAd | null; stopped: string | null }
export interface AiAdsSwitchResult { switch: AiAdsSwitch; replayed: boolean; paused: number; pauseFailed: number }

/**
 * Marcus runs ads within the owner's cap (0829). The ask is a kind on the shared AI text proposals (0550) on the live text
 * route (S4 spend controls). A recorded plan becomes an ordinary school ad: automatic launches run the existing 0445 CREATE,
 * then ACTIVATE through hon.start_ai_ad_activation (which re-checks the switch and the AI cap), each sent to Zernio once by
 * SchoolSocialAdsService. Lowering the cap or switching off pauses Marcus's running ads with the existing PAUSE.
 */
@Injectable()
export class AiAdsService {
  constructor(private readonly database: RuntimeDatabaseService, private readonly plans: AiInvocationPlanService,
    @Inject(AI_AD_PROVIDER_RUNTIME) private readonly provider: MerchProviderRuntime, private readonly ads: SchoolSocialAdsService) {}

  /** Whether the paid text route is configured on this server (the database still decides everything else). */
  available(): boolean { return this.provider.readiness('OPENROUTER') === 'READY'; }

  async read(context: AiAdsContext): Promise<{ switch: AiAdsSwitch; plans: AiAdPlanView[]; askEnabled: boolean }> {
    return this.tx(context, false, async c => ({
      switch: verifyAiAdsSwitch((await c.query<{ data: unknown }>('SELECT hon.read_ai_ads_switch($1) data', [context.externalSubject])).rows[0]?.data),
      plans: verifyAiAdPlanList((await c.query<{ data: unknown }>('SELECT hon.read_ai_ad_plans($1,NULL) data', [context.externalSubject])).rows[0]?.data),
      askEnabled: this.available(),
    }));
  }

  /** AA1/AA4: the owner's switch and cap. Marcus's running ads the database names are then paused, each with its own key. */
  async setSwitch(context: AiAdsContext, value: unknown): Promise<AiAdsSwitchResult> {
    let input;
    try { input = validateAiAdsSwitchInput(value); } catch { throw new BadRequestException({ code: 'AI_ADS_INVALID' }); }
    const data = await this.tx(context, true, async c => (await c.query<{ data: Record<string, unknown> }>('SELECT hon.set_ai_ads_switch($1,$2::jsonb,$3) data',
      [context.externalSubject, JSON.stringify(input), context.idempotencyKey])).rows[0]?.data);
    if (!data || Object.keys(data).sort().join(',') !== 'replayed,switch,toPause' || typeof data.replayed !== 'boolean' || !Array.isArray(data.toPause)) throw new Error('Unverified AI ads switch receipt.');
    let paused = 0, pauseFailed = 0;
    for (const item of data.toPause as { adId?: unknown; version?: unknown }[]) {
      if (typeof item?.adId !== 'string' || !UUID.test(item.adId) || !Number.isSafeInteger(item.version)) throw new Error('Unverified AI ads switch receipt.');
      try {
        const { ad } = await this.ads.operation({ ...context, idempotencyKey: `${context.idempotencyKey.slice(0, 140)}:pause:${item.adId}:${item.version}` }, item.adId, { operation: 'PAUSE', expectedVersion: item.version });
        if (ad.status === 'PAUSED' || ad.status === 'PAUSING') paused += 1; else pauseFailed += 1;
      } catch { pauseFailed += 1; }
    }
    return { switch: verifyAiAdsSwitch(data.switch), replayed: data.replayed, paused, pauseFailed };
  }

  /** AA2 then AA3: ask Marcus, record his plan, and launch it in the same call. */
  async ask(context: AiAdsContext, value: unknown): Promise<AiAdLaunchResult> {
    if (!UUID.test(context.idempotencyKey)) throw new ConflictException({ code: 'IDEMPOTENCY_KEY_REQUIRED', detail: 'The Idempotency-Key must be a UUID for this request.' });
    let ask;
    try { ask = validateAiAdAsk(value); } catch { throw new BadRequestException({ code: 'AI_AD_INVALID', detail: 'Describe the goal in up to 600 characters and pick a post or a Google account.' }); }
    const begun = await this.tx(context, true, async c => verifyAiAdPlanView((await c.query<{ data: unknown }>('SELECT hon.begin_ai_ad_plan($1,$2::jsonb,$3::uuid) data',
      [context.externalSubject, JSON.stringify(ask), context.idempotencyKey])).rows[0]?.data));
    const view = ['PENDING', 'CONFIGURATION_REQUIRED', 'BLOCKED'].includes(begun.status) ? await this.generate(context, begun) : begun;
    if (view.status !== 'RESULT_RECORDED' && !(view.status === 'APPLIED' && view.launch)) return { plan: view, ad: null, stopped: null };
    return this.launch(context, view.id);
  }

  /** AA3: the recorded plan becomes a school ad. Safe to call again: each step is keyed on the plan and the ad's version, and driven by the ad's state. */
  async launch(context: AiAdsContext, id: string): Promise<AiAdLaunchResult> {
    this.uuid(id);
    const data = await this.tx(context, true, async c => (await c.query<{ data: Record<string, unknown> }>('SELECT hon.launch_ai_ad_plan($1,$2::uuid,$3,$4::uuid,$5::uuid) data',
      [context.externalSubject, id, `${id}:launch`, context.requestId, context.correlationId])).rows[0]?.data);
    if (!data || Object.keys(data).sort().join(',') !== 'ad,plan,replayed') throw new Error('Unverified AI ad launch receipt.');
    const plan = verifyAiAdPlanView(data.plan);
    let ad = verifySocialAd(data.ad);
    if (!plan.launch || plan.launch.adId !== ad.adId) throw new Error('Unverified AI ad launch receipt.');
    if (!plan.launch.auto) return { plan, ad, stopped: null };
    try {
      if (ad.status === 'DRAFT') ({ ad } = await this.ads.operation({ ...context, idempotencyKey: `${id}:create:${ad.version}` }, ad.adId, { operation: 'CREATE', expectedVersion: ad.version }));
      if (ad.status === 'PAUSED') {
        const r = await this.ads.activateForAi({ ...context, idempotencyKey: `${id}:activate:${ad.version}` }, ad.adId);
        ad = r.ad;
        if (r.held) return { plan, ad, stopped: 'AI_ADS_HELD' };
      }
    } catch (error) {
      // The ad stays where it stopped (a DRAFT or a PAUSED ad) for a person; nothing beyond what was recorded reached Zernio.
      return { plan, ad, stopped: codeOf(error) };
    }
    return { plan, ad, stopped: null };
  }

  async dismiss(context: AiAdsContext, id: string): Promise<AiAdPlanView> {
    this.uuid(id);
    return this.tx(context, true, async c => verifyAiAdPlanView((await c.query<{ data: unknown }>('SELECT hon.dismiss_ai_ad_plan($1,$2::uuid) data', [context.externalSubject, id])).rows[0]?.data));
  }

  private async view(context: AiAdsContext, id: string): Promise<AiAdPlanView> {
    return this.tx(context, true, async c => verifyAiAdPlanView((await c.query<{ data: unknown }>('SELECT hon.read_ai_ad_plans($1,$2::uuid) data', [context.externalSubject, id])).rows[0]?.data));
  }

  private async generate(context: AiAdsContext, begun: AiAdPlanView): Promise<AiAdPlanView> {
    const id = begun.id;
    const ref = await this.tx(context, true, async c => (await c.query<{ data: { planId: string | null; workItemId: string; workVersion: number } | null }>(
      'SELECT hon.plan_ai_ad_plan($1,$2::uuid) data', [context.externalSubject, id])).rows[0]!.data);
    if (!ref) return this.view(context, id);
    let planId = ref.planId;
    if (!planId) {
      try {
        const planned = await this.plans.plan({ ...context, idempotencyKey: id }, ref.workItemId, { expectedVersion: ref.workVersion, expectedState: 'READY', agentKey: 'marcus', modality: 'TEXT',
          taskClass: 'DRAFT_MARKETING', inputBudget: AI_AD_LIMITS.inputTokens, outputBudget: AI_AD_LIMITS.outputTokens, maxProviderCostMicrounits: AI_AD_LIMITS.maxProviderCostMicrounits });
        planId = planned.status === 'PLANNED' ? planned.plan.id : null;
      } catch (error) { return translate(error); }
    }
    const invocation = await this.tx(context, true, async c => (await c.query<{ data: MerchTextInvocation | null }>('SELECT hon.prepare_ai_ad_plan($1,$2::uuid,$3::uuid,$4) data',
      [context.externalSubject, id, planId, this.available()])).rows[0]!.data);
    if (!invocation) return this.view(context, id);
    let result: MerchTextResult;
    try {
      result = await this.provider.generate(invocation);
      if (!validUsage(result)) throw new MerchProviderRuntimeError('UNKNOWN', 'PROVIDER_UNKNOWN');
    } catch (error) {
      const failure = error instanceof MerchProviderRuntimeError ? error : new MerchProviderRuntimeError('UNKNOWN', 'PROVIDER_UNKNOWN');
      await this.tx(context, true, async c => { await c.query('SELECT hon.fail_ai_ad_plan($1,$2::uuid,$3,$4)', [context.externalSubject, id, failure.outcome, failure.reason]); });
      return this.view(context, id);
    }
    // A paid answer: check it against the channel and record it either way (accepted, or rejected with its problems).
    let proposal: unknown = null;
    try { proposal = validateAiAdPlan(normalizeAiAdAnswer(result.proposal, begun.ask.channel), begun.ask.channel); } catch { proposal = null; }
    const evidence = { usage: { inputTokens: result.inputTokens, outputTokens: result.outputTokens, providerCostMicrounits: result.providerCostMicrounits }, proposal, problems: [] };
    try {
      return await this.tx(context, true, async c => {
        const data = (await c.query<{ data: Record<string, unknown> }>('SELECT hon.record_ai_ad_plan($1,$2::uuid,$3::jsonb) data', [context.externalSubject, id, JSON.stringify(evidence)])).rows[0]?.data;
        const { recorded: _recorded, ...view } = data ?? {};
        return verifyAiAdPlanView(view);
      });
    } catch {
      try { await this.tx(context, true, async c => { await c.query('SELECT hon.fail_ai_ad_plan($1,$2::uuid,$3,$4)', [context.externalSubject, id, 'UNKNOWN', 'PROVIDER_UNKNOWN']); }); }
      catch { /* The SENDING hold stays; it reads as UNKNOWN and the HQ owner resolves it. */ }
      throw new ServiceUnavailableException({ code: 'AI_ADS_PERSISTENCE_UNKNOWN', detail: 'The answer could not be saved. It is held for review and is never sent again.' });
    }
  }

  private async tx<T>(context: AiAdsContext, command: boolean, work: (client: PoolClient) => Promise<T>): Promise<T> {
    this.assertHuman(context, command);
    try {
      return await this.database.withTenantTransaction(context, async c => { await c.query(LIMITS); await c.query(HUMAN_SETTINGS, [context.externalSubject]); return work(c); });
    } catch (error) { return translate(error); }
  }

  private uuid(id: string): void { if (typeof id !== 'string' || !UUID.test(id)) throw new BadRequestException({ code: 'AI_AD_INVALID' }); }

  private assertHuman(context: AiAdsContext, command: boolean): void {
    if (context.principalType !== 'HUMAN_USER' || context.source !== 'HUMAN_UI' || context.actionRequestId || context.delegatedByPrincipalId) {
      throw new ForbiddenException({ code: 'HUMAN_COMMAND_REQUIRED', detail: 'AI ads accept only direct human commands.' });
    }
    const subject = context.externalSubject;
    if (typeof subject !== 'string' || !subject || subject.trim() !== subject || subject.length > 200) throw new ForbiddenException({ code: 'AI_ADS_FORBIDDEN' });
    if (!command) { if (context.idempotencyKey !== '') throw new ConflictException({ code: 'IDEMPOTENCY_KEY_NOT_ACCEPTED' }); return; }
    if (!context.idempotencyKey || context.idempotencyKey !== context.idempotencyKey.trim() || context.idempotencyKey.length > 200 || /[\u0000-\u001f\u007f]/.test(context.idempotencyKey)) {
      throw new ConflictException({ code: 'IDEMPOTENCY_KEY_REQUIRED', detail: 'A unique Idempotency-Key header is required.' });
    }
  }
}
