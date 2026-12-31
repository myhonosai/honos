import { BadRequestException, ConflictException, ForbiddenException, Inject, Injectable, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import {
  CHAD_FOLLOW_UP_LIMITS, splitAutoSend, validateChadAutoSend, validateChadFollowUpAssistantRequest, validateFollowUpDraft,
  type AiDraftWorkItem, type ChadFollowUpAssistantContext, type ChadFollowUpInvocationView,
} from '@hon/contracts';
import { RuntimeDatabaseService } from '../foundation/runtime-database.service.js';
import { AiInvocationPlanService } from '../ai/ai-invocation-plan.service.js';
import { CHAD_PROVIDER_RUNTIME, ChadProviderRuntimeError, type ChadProviderRuntime, type ChadTextInvocation, type ChadTextResult } from '../ai/chad-provider-runtime.js';
import { ActionEngineService } from '../action/action-engine.service.js';
import type { PoolClient } from 'pg';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
function uuid(value: unknown): asserts value is string {
  if (typeof value !== 'string' || !UUID.test(value)) throw new BadRequestException({ code: 'INVALID_FOLLOW_UP_DRAFT_IDENTIFIER' });
}
function directHuman(context: ChadFollowUpAssistantContext) {
  if (context.principalType !== 'HUMAN_USER' || context.source !== 'HUMAN_UI' || context.actionRequestId || context.delegatedByPrincipalId || !context.externalSubject)
    throw new ForbiddenException({ code: 'CHAD_HUMAN_STAFF_REQUIRED' });
  for (const id of [context.organizationId, context.schoolId, context.principalId, context.requestId, context.correlationId]) uuid(id);
}
const SEND_ERRORS: Record<string, () => Error> = {
  CHAD_SEND_PLAN_INVALID: () => new BadRequestException({ code: 'CHAD_SEND_PLAN_INVALID', detail: 'Pick text or email (or no send), and now or a time up to 30 days ahead.' }),
  CHAD_SEND_PLAN_NO_CONSENT: () => new ConflictException({ code: 'CHAD_SEND_PLAN_NO_CONSENT', detail: 'This contact has not agreed to messages on that channel. Nothing will be sent.' }),
  CHAD_SEND_PLAN_NO_ADDRESS: () => new ConflictException({ code: 'CHAD_SEND_PLAN_NO_ADDRESS', detail: 'This contact has no phone number or email for that channel.' }),
  CHAD_SEND_PLAN_CLOSED: () => new ConflictException({ code: 'CHAD_SEND_PLAN_CLOSED', detail: 'This draft was already reviewed, so its send plan can no longer change.' }),
  CHAD_SEND_NOT_CANCELLABLE: () => new ConflictException({ code: 'CHAD_SEND_NOT_CANCELLABLE', detail: 'This message was not queued or is already being sent.' }),
  CHAD_FOLLOW_UP_NOT_FOUND: () => new NotFoundException({ code: 'FOLLOW_UP_DRAFT_UNAVAILABLE' }),
  IDEMPOTENCY_KEY_REUSED: () => new ConflictException({ code: 'IDEMPOTENCY_KEY_REUSED' }),
  AI_AUTO_SEND_INVALID: () => new BadRequestException({ code: 'AI_AUTO_SEND_INVALID', detail: 'Pick text or email, and now or a time up to 30 days ahead.' }),
  AI_AUTO_SEND_OFF: () => new ForbiddenException({ code: 'AI_AUTO_SEND_OFF', detail: 'Automatic sending is off for this school. The owner can turn it on in Settings.' }),
  AI_AUTO_SEND_NO_CONSENT: () => new ConflictException({ code: 'AI_AUTO_SEND_NO_CONSENT', detail: 'This contact has not agreed to messages on that channel. Nothing was asked or sent.' }),
  AI_AUTO_SEND_NO_ADDRESS: () => new ConflictException({ code: 'AI_AUTO_SEND_NO_ADDRESS', detail: 'This contact has no phone number or email for that channel. Nothing was asked or sent.' }),
  AI_AUTO_SEND_TOO_LATE: () => new ConflictException({ code: 'AI_AUTO_SEND_TOO_LATE', detail: 'This draft is already written, so it goes through approval.' }),
};
function boundaryError(error: unknown): never {
  const code = (error as { code?: string }).code;
  const known = SEND_ERRORS[(error as { message?: string }).message ?? ''];
  if (known && ['22023', '40001', 'P0002', '23505', '42501'].includes(code ?? '')) throw known();
  if (code === '42501')
    throw new ForbiddenException({ code: 'FOLLOW_UP_DRAFT_FORBIDDEN', detail: 'Current direct school staff authority, active Complete entitlement, and a permitted current lead are required.' });
  if (code === 'P0002') throw new NotFoundException({ code: 'FOLLOW_UP_DRAFT_UNAVAILABLE' });
  if (['40001', '23505', '55P03', '40P01'].includes(code ?? ''))
    throw new ConflictException({ code: 'FOLLOW_UP_DRAFT_CONFLICT', detail: 'Retain the exact request key; refresh the known lead version before retrying.' });
  if (['22023', '22P02', '23514', '23503', '22003'].includes(code ?? '')) throw new BadRequestException({ code: 'INVALID_FOLLOW_UP_DRAFT_REQUEST' });
  if (code === '57014') throw new ServiceUnavailableException({ code: 'FOLLOW_UP_DRAFT_TIMEOUT', detail: 'No success is assumed; read durable state before any retry.' });
  throw error;
}

@Injectable()
export class ChadFollowUpAssistantService {
  constructor(
    private readonly database: RuntimeDatabaseService,
    private readonly plans: AiInvocationPlanService,
    private readonly actions: ActionEngineService,
    @Inject(CHAD_PROVIDER_RUNTIME) private readonly provider: ChadProviderRuntime
  ) {}

  private async transaction<T>(context: ChadFollowUpAssistantContext, work: (client: PoolClient) => Promise<T>): Promise<T> {
    directHuman(context);
    try {
      return await this.database.withTenantTransaction(context, async (client) => {
        await client.query("SELECT set_config('app.hon_source','HUMAN_UI',true),set_config('app.hon_action_request_id','',true),set_config('app.hon_delegated_by_principal_id','',true)");
        await client.query("SET LOCAL statement_timeout='10s'; SET LOCAL lock_timeout='5s'");
        return work(client);
      });
    } catch (error) { return boundaryError(error); }
  }

  private async readTransaction<T>(context: ChadFollowUpAssistantContext, work: (client: PoolClient) => Promise<T>): Promise<T> {
    directHuman(context);
    try {
      return await this.database.withTenantReadOnlyTransaction(context, async (client) => {
        await client.query("SELECT set_config('app.hon_source',$1,true),set_config('app.hon_external_subject',$2,true),set_config('app.hon_action_request_id',$3,true),set_config('app.hon_delegated_by_principal_id',$4,true)",
          [context.source, context.externalSubject, context.actionRequestId ?? '', context.delegatedByPrincipalId ?? '']);
        await client.query("SET LOCAL statement_timeout='5s'; SET LOCAL lock_timeout='3s'; SET LOCAL log_parameter_max_length_on_error=0");
        return work(client);
      });
    } catch (error) { return boundaryError(error); }
  }

  read(context: ChadFollowUpAssistantContext, id: string): Promise<ChadFollowUpInvocationView> {
    uuid(id);
    return this.transaction(context, async (client) =>
      (await client.query<{ data: ChadFollowUpInvocationView }>('SELECT hon.read_chad_follow_up_invocation($1,$2::uuid) data', [context.externalSubject, id])).rows[0]!.data);
  }

  listMine(context: ChadFollowUpAssistantContext): Promise<AiDraftWorkItem[]> {
    return this.transaction(context, async (client) =>
      (await client.query<{ data: AiDraftWorkItem[] }>('SELECT hon.list_my_chad_follow_up_invocations($1) data', [context.externalSubject])).rows[0]?.data ?? []);
  }

  async submit(context: ChadFollowUpAssistantContext, body: unknown): Promise<ChadFollowUpInvocationView> {
    uuid(context.idempotencyKey);
    const { rest: input, autoSend: rawAutoSend } = splitAutoSend(body);
    let normalized, autoSend;
    try {
      normalized = validateChadFollowUpAssistantRequest(input);
      autoSend = rawAutoSend === undefined ? undefined : validateChadAutoSend(rawAutoSend);
    } catch {
      throw new BadRequestException({ code: 'INVALID_FOLLOW_UP_DRAFT_REQUEST', detail: 'Supply only an already-known current school lead UUID, observed lead version, and closed follow-up purpose.' });
    }
    const view = await this.transaction(context, async (client) => {
      const begun = (await client.query<{ data: ChadFollowUpInvocationView }>('SELECT hon.begin_chad_follow_up_request($1,$2::jsonb,$3::uuid) data',
        [context.externalSubject, JSON.stringify(normalized), context.idempotencyKey])).rows[0]!.data;
      if (autoSend) await client.query('SELECT hon.request_chad_auto_send($1,$2::uuid,$3::jsonb)', [context.externalSubject, begun.id, JSON.stringify(autoSend)]);
      return begun;
    });
    return view.status === 'PENDING' ? this.generate(context, view.id) : view;
  }

  async generate(context: ChadFollowUpAssistantContext, id: string): Promise<ChadFollowUpInvocationView> {
    uuid(id);
    const ref = await this.transaction(context, async (client) =>
      (await client.query<{ data: { planId: string | null; workItemId: string; workVersion: number } | null }>('SELECT hon.chad_follow_up_planning_reference($1,$2::uuid) data',
        [context.externalSubject, id])).rows[0]!.data);
    if (!ref) { await this.resumeRecorded(context, id); return this.read(context, id); }
    let planId = ref.planId;
    if (!planId) {
      const planned = await this.plans.plan({ ...context, idempotencyKey: id }, ref.workItemId, {
        expectedVersion: ref.workVersion, expectedState: 'READY', agentKey: 'chad', modality: 'TEXT', taskClass: 'DRAFT_FOLLOW_UP',
        inputBudget: CHAD_FOLLOW_UP_LIMITS.inputTokens, outputBudget: CHAD_FOLLOW_UP_LIMITS.outputTokens, maxProviderCostMicrounits: CHAD_FOLLOW_UP_LIMITS.maxProviderCostMicrounits
      });
      planId = planned.status === 'PLANNED' ? planned.plan.id : null;
    }
    const ready = this.provider.readiness('OPENROUTER') === 'READY';
    const invocation = await this.transaction(context, async (client) =>
      (await client.query<{ data: ChadTextInvocation | null }>('SELECT hon.prepare_chad_follow_up_invocation($1,$2::uuid,$3::uuid,$4) data',
        [context.externalSubject, id, planId, ready])).rows[0]!.data);
    if (!invocation) return this.read(context, id);
    let result: ChadTextResult;
    try {
      result = await this.provider.generate(invocation);
      result = { ...result, draft: validateFollowUpDraft(result.draft) };
      if (!Number.isSafeInteger(result.inputTokens) || result.inputTokens < 1 || !Number.isSafeInteger(result.outputTokens) || result.outputTokens < 1
        || !Number.isSafeInteger(result.providerCostMicrounits) || result.providerCostMicrounits < 0)
        throw new ChadProviderRuntimeError('UNKNOWN', 'PROVIDER_UNKNOWN');
    } catch (error) {
      const failure = error instanceof ChadProviderRuntimeError ? error : new ChadProviderRuntimeError('UNKNOWN', 'PROVIDER_UNKNOWN');
      await this.transaction(context, async (client) => {
        await client.query('SELECT hon.fail_chad_follow_up_invocation($1,$2::uuid,$3,$4)', [context.externalSubject, id, failure.outcome, failure.reason]);
      });
      return this.read(context, id);
    }
    // S4-a transaction 1: durable usage evidence only; never shares a transaction with draft creation.
    let payload: Record<string, unknown> | null;
    try {
      payload = await this.transaction(context, async (client) =>
        (await client.query<{ data: Record<string, unknown> | null }>('SELECT hon.record_chad_follow_up_result($1,$2::uuid,$3::jsonb) data',
          [context.externalSubject, id, JSON.stringify(result)])).rows[0]!.data);
    } catch {
      try {
        await this.transaction(context, async (client) => {
          await client.query('SELECT hon.fail_chad_follow_up_invocation($1,$2::uuid,$3,$4)', [context.externalSubject, id, 'UNKNOWN', 'PROVIDER_UNKNOWN']);
        });
      } catch { /* Durable ambiguous outcome remains quarantined. */ }
      throw new ServiceUnavailableException({ code: 'FOLLOW_UP_DRAFT_PERSISTENCE_UNKNOWN', detail: 'Provider outcome requires reconciliation; no resend is allowed.' });
    }
    if (payload) await this.bindRecorded(context, id, payload);
    return this.read(context, id);
  }

  /** 0647: the requester's send plan for a draft awaiting review ({channel: SMS|EMAIL|NONE, sendAt: ISO|null}). */
  async setSendPlan(context: ChadFollowUpAssistantContext, id: string, input: unknown): Promise<unknown> {
    uuid(id);
    if (!context.idempotencyKey || context.idempotencyKey.length > 200 || context.idempotencyKey.trim() !== context.idempotencyKey) throw new ConflictException({ code: 'IDEMPOTENCY_KEY_REQUIRED' });
    if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).sort().join(',') !== 'channel,sendAt') throw new BadRequestException({ code: 'CHAD_SEND_PLAN_INVALID' });
    return this.transaction(context, async (client) =>
      (await client.query<{ data: unknown }>('SELECT hon.set_chad_draft_send_plan($1,$2::uuid,$3::jsonb,$4) data',
        [context.externalSubject, id, JSON.stringify(input), context.idempotencyKey])).rows[0]!.data);
  }
  /** 0647: the plan and what happened at approval (queued, or why not), for the requester or the approver. */
  readSend(context: ChadFollowUpAssistantContext, id: string): Promise<unknown> {
    uuid(id);
    return this.transaction(context, async (client) =>
      (await client.query<{ data: unknown }>('SELECT hon.read_chad_draft_send($1,$2::uuid) data', [context.externalSubject, id])).rows[0]!.data);
  }
  /** 0647: cancel a queued approved-draft message before the delivery worker claims it. */
  cancelSend(context: ChadFollowUpAssistantContext, id: string): Promise<unknown> {
    uuid(id);
    return this.transaction(context, async (client) =>
      (await client.query<{ data: unknown }>('SELECT hon.cancel_chad_draft_send($1,$2::uuid) data', [context.externalSubject, id])).rows[0]!.data);
  }

  /** Re-attempts the approval proposal for a recorded or held result (for example after access returns). Never calls a provider. */
  private async resumeRecorded(context: ChadFollowUpAssistantContext, id: string): Promise<void> {
    const payload = await this.transaction(context, async (client) =>
      (await client.query<{ data: Record<string, unknown> | null }>('SELECT hon.read_chad_follow_up_result_payload($1,$2::uuid) data', [context.externalSubject, id])).rows[0]!.data);
    if (payload) await this.bindRecorded(context, id, payload);
  }

  /** S4-a transaction 2: proposal under the full access gate. A refusal never touches the recorded usage. */
  private async bindRecorded(context: ChadFollowUpAssistantContext, id: string, payload: Record<string, unknown>): Promise<void> {
    try {
      // 0813: asked with "send automatically" while the owner's switch is on: queued now, unedited, with no approval request.
      // Any other outcome (switch off, no consent, daily cap) leaves the draft to the normal approval below.
      const auto = await this.transaction(context, async (client) =>
        (await client.query<{ outcome: string }>('SELECT hon.auto_send_chad_follow_up($1,$2::uuid) outcome', [context.externalSubject, id])).rows[0]!.outcome);
      if (auto === 'SENT') return;
      await this.transaction(context, async (client) => {
        const proposal = await this.actions.proposeInTransaction({ ...context, idempotencyKey: `follow-up-draft:${id}` }, { actionCode: 'crm.follow_up_draft.propose', normalizedPayload: payload }, client);
        if (proposal.effectiveAuthorityMode !== 'CONFIRM' || proposal.status !== 'AWAITING_APPROVAL') throw new ConflictException({ code: 'FOLLOW_UP_DRAFT_CONFIRM_REQUIRED' });
        await client.query('SELECT hon.bind_chad_follow_up_proposal($1,$2::uuid,$3::uuid)', [context.externalSubject, id, proposal.id]);
      });
    } catch (error) {
      // Hold succeeds only when the database confirms access has lapsed; otherwise the result stays RESULT_RECORDED for retry.
      try { await this.transaction(context, async (client) => { await client.query('SELECT hon.hold_chad_follow_up_result($1,$2::uuid)', [context.externalSubject, id]); }); } catch { throw error; }
      throw new ForbiddenException({ code: 'FOLLOW_UP_DRAFT_RESULT_HELD', detail: 'The result and its usage are recorded and held. It becomes reviewable only after access returns.' });
    }
  }
}
