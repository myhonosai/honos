import { BadRequestException, ConflictException, ForbiddenException, Inject, Injectable, InternalServerErrorException, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import {
  TEACHING_LIMITS, type HonAiTone, validateTeachingAssistantRequest, validateTeachingCurriculumOptions, validateTeachingDraft,
  type AiDraftWorkItem, type TeachingAssistantContext, type TeachingCurriculumOptions, type TeachingInvocationView,
} from '@hon/contracts';
import { RuntimeDatabaseService } from '../foundation/runtime-database.service.js';
import { AiInvocationPlanService } from '../ai/ai-invocation-plan.service.js';
import { CLAIRE_PROVIDER_RUNTIME, ClaireProviderRuntimeError, type ClaireProviderRuntime, type TeachingTextInvocation, type TeachingTextResult } from '../ai/claire-provider-runtime.js';
import { ActionEngineService } from '../action/action-engine.service.js';
import type { PoolClient } from 'pg';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
function uuid(value: unknown): asserts value is string {
  if (typeof value !== 'string' || !UUID.test(value)) throw new BadRequestException({ code: 'INVALID_TEACHING_IDENTIFIER' });
}
function directHuman(context: TeachingAssistantContext) {
  if (context.principalType !== 'HUMAN_USER' || context.source !== 'HUMAN_UI' || context.actionRequestId || context.delegatedByPrincipalId || !context.externalSubject)
    throw new ForbiddenException({ code: 'CLAIRE_HUMAN_STAFF_REQUIRED' });
  for (const id of [context.organizationId, context.schoolId, context.principalId, context.requestId, context.correlationId]) uuid(id);
}
function boundaryError(error: unknown): never {
  const code = (error as { code?: string }).code;
  if (code === '42501') throw new ForbiddenException({ code: 'TEACHING_ASSISTANT_FORBIDDEN', detail: 'A direct verified staff member in the one current Complete school is required.' });
  if (code === 'P0002') throw new NotFoundException({ code: 'TEACHING_ASSISTANT_UNAVAILABLE' });
  if (['40001', '23505', '55P03', '40P01'].includes(code ?? ''))
    throw new ConflictException({ code: 'TEACHING_ASSISTANT_CONFLICT', detail: 'Retain the exact request key. Never resend an unknown provider outcome.' });
  if (['22023', '22P02', '23514', '23503', '22003'].includes(code ?? '')) throw new BadRequestException({ code: 'INVALID_TEACHING_REQUEST' });
  if (code === '57014') throw new ServiceUnavailableException({ code: 'TEACHING_ASSISTANT_TIMEOUT', detail: 'No success assumed. Read durable state before any retry.' });
  throw error;
}

@Injectable()
export class TeachingAssistantService {
  constructor(
    private readonly database: RuntimeDatabaseService,
    private readonly plans: AiInvocationPlanService,
    private readonly actions: ActionEngineService,
    @Inject(CLAIRE_PROVIDER_RUNTIME) private readonly provider: ClaireProviderRuntime
  ) {}

  private async transaction<T>(context: TeachingAssistantContext, work: (client: PoolClient) => Promise<T>): Promise<T> {
    directHuman(context);
    try {
      return await this.database.withTenantTransaction(context, async (client) => {
        await client.query("SELECT set_config('app.hon_source','HUMAN_UI',true),set_config('app.hon_action_request_id','',true),set_config('app.hon_delegated_by_principal_id','',true)");
        await client.query("SET LOCAL statement_timeout='10s'; SET LOCAL lock_timeout='5s'");
        return work(client);
      });
    } catch (error) { return boundaryError(error); }
  }

  private async readTransaction<T>(context: TeachingAssistantContext, work: (client: PoolClient) => Promise<T>): Promise<T> {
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

  read(context: TeachingAssistantContext, id: string): Promise<TeachingInvocationView> {
    uuid(id);
    return this.transaction(context, async (client) =>
      (await client.query<{ data: TeachingInvocationView }>('SELECT hon.read_teaching_invocation($1,$2::uuid) data', [context.externalSubject, id])).rows[0]!.data);
  }

  /** Kai delegation picker: the caller school's PUBLISHED curricula (ids, names, versions only), checked by the same teaching-assistant actor gate. */
  async listCurricula(context: TeachingAssistantContext): Promise<TeachingCurriculumOptions> {
    const raw = await this.transaction(context, async (client) =>
      (await client.query<{ data: unknown }>('SELECT hon.list_teaching_assistant_curricula($1) data', [context.externalSubject])).rows[0]?.data);
    try { return validateTeachingCurriculumOptions(raw); } catch { throw new InternalServerErrorException({ code: 'TEACHING_CURRICULA_UNVERIFIED' }); }
  }

  listMine(context: TeachingAssistantContext): Promise<AiDraftWorkItem[]> {
    return this.transaction(context, async (client) =>
      (await client.query<{ data: AiDraftWorkItem[] }>('SELECT hon.list_my_teaching_invocations($1) data', [context.externalSubject])).rows[0]?.data ?? []);
  }

  async submit(context: TeachingAssistantContext, input: unknown): Promise<TeachingInvocationView> {
    uuid(context.idempotencyKey);
    let normalized;
    try { normalized = validateTeachingAssistantRequest(input); } catch {
      throw new BadRequestException({ code: 'INVALID_TEACHING_REQUEST', detail: 'Supply only a known published curriculum UUID and an optional bounded safe brief. Never enter personal records, URLs, files, or credentials.' });
    }
    const view = await this.transaction(context, async (client) =>
      (await client.query<{ data: TeachingInvocationView }>('SELECT hon.begin_teaching_request($1,$2::jsonb,$3::uuid) data',
        [context.externalSubject, JSON.stringify(normalized), context.idempotencyKey])).rows[0]!.data);
    if (view.status !== 'PENDING') return view;
    return this.generate(context, view.id);
  }

  async generate(context: TeachingAssistantContext, id: string): Promise<TeachingInvocationView> {
    uuid(id);
    const ref = await this.transaction(context, async (client) =>
      (await client.query<{ data: { planId: string | null; workItemId: string; workVersion: number } | null }>('SELECT hon.teaching_planning_reference($1,$2::uuid) data',
        [context.externalSubject, id])).rows[0]!.data);
    if (!ref) { await this.resumeRecorded(context, id); return this.read(context, id); }
    let planId = ref.planId;
    if (!planId) {
      const planned = await this.plans.plan({ ...context, idempotencyKey: id }, ref.workItemId, {
        expectedVersion: ref.workVersion, expectedState: 'READY', agentKey: 'kai', modality: 'TEXT', taskClass: 'DRAFT_TEACHING',
        inputBudget: TEACHING_LIMITS.inputTokens, outputBudget: TEACHING_LIMITS.outputTokens, maxProviderCostMicrounits: TEACHING_LIMITS.maxProviderCostMicrounits
      });
      planId = planned.status === 'PLANNED' ? planned.plan.id : null;
    }
    const ready = this.provider.readiness('OPENROUTER') === 'READY';
    const invocation = await this.transaction(context, async (client) => {
      const prepared = (await client.query<{ data: TeachingTextInvocation | null }>('SELECT hon.prepare_teaching_invocation($1,$2::uuid,$3::uuid,$4) data',
        [context.externalSubject, id, planId, ready])).rows[0]!.data;
      /* 0256: Kai writes in the school's tone, a closed key read in the same transaction. */
      return prepared ? { ...prepared, tone: (await client.query<{ tone: HonAiTone }>('SELECT hon.hon_ai_tone() tone')).rows[0]!.tone } : prepared;
    });
    if (!invocation) return this.read(context, id);
    let result: TeachingTextResult;
    try {
      result = await this.provider.generate(invocation);
      result = { ...result, draft: validateTeachingDraft(result.draft) };
      if (!Number.isSafeInteger(result.inputTokens) || result.inputTokens < 1 || result.inputTokens > 1_000_000
        || !Number.isSafeInteger(result.outputTokens) || result.outputTokens < 1 || result.outputTokens > 1_000_000
        || !Number.isSafeInteger(result.providerCostMicrounits) || result.providerCostMicrounits < 0 || result.providerCostMicrounits > 1_000_000_000)
        throw new ClaireProviderRuntimeError('UNKNOWN', 'PROVIDER_UNKNOWN');
    } catch (error) {
      const failure = error instanceof ClaireProviderRuntimeError ? error : new ClaireProviderRuntimeError('UNKNOWN', 'PROVIDER_UNKNOWN');
      await this.transaction(context, async (client) => {
        await client.query('SELECT hon.fail_teaching_invocation($1,$2::uuid,$3,$4)', [context.externalSubject, id, failure.outcome, failure.reason]);
      });
      return this.read(context, id);
    }
    // S4-a transaction 1: durable usage evidence only; never shares a transaction with draft creation.
    let payload: Record<string, unknown> | null;
    try {
      payload = await this.transaction(context, async (client) =>
        (await client.query<{ data: Record<string, unknown> | null }>('SELECT hon.record_teaching_result($1,$2::uuid,$3::jsonb) data',
          [context.externalSubject, id, JSON.stringify(result)])).rows[0]!.data);
    } catch {
      try {
        await this.transaction(context, async (client) => {
          await client.query('SELECT hon.fail_teaching_invocation($1,$2::uuid,$3,$4)', [context.externalSubject, id, 'UNKNOWN', 'PROVIDER_UNKNOWN']);
        });
      } catch { /* Durable unknown is intentionally quarantined. */ }
      throw new ServiceUnavailableException({ code: 'TEACHING_PERSISTENCE_UNKNOWN', detail: 'Provider outcome requires reconciliation. No resend is allowed.' });
    }
    if (payload) await this.bindRecorded(context, id, payload);
    return this.read(context, id);
  }

  /** Re-attempts the approval proposal for a recorded or held result (for example after access returns). Never calls a provider. */
  private async resumeRecorded(context: TeachingAssistantContext, id: string): Promise<void> {
    const payload = await this.transaction(context, async (client) =>
      (await client.query<{ data: Record<string, unknown> | null }>('SELECT hon.read_teaching_result_payload($1,$2::uuid) data', [context.externalSubject, id])).rows[0]!.data);
    if (payload) await this.bindRecorded(context, id, payload);
  }

  /** S4-a transaction 2: proposal under the full access gate. A refusal never touches the recorded usage. */
  private async bindRecorded(context: TeachingAssistantContext, id: string, payload: Record<string, unknown>): Promise<void> {
    try {
      await this.transaction(context, async (client) => {
        const proposal = await this.actions.proposeInTransaction({ ...context, idempotencyKey: `teaching-draft:${id}` }, { actionCode: 'teaching.draft.save', normalizedPayload: payload }, client);
        if (proposal.effectiveAuthorityMode !== 'CONFIRM' || proposal.status !== 'AWAITING_APPROVAL') throw new ConflictException({ code: 'TEACHING_CONFIRM_REQUIRED' });
        await client.query('SELECT hon.bind_teaching_proposal($1,$2::uuid,$3::uuid)', [context.externalSubject, id, proposal.id]);
      });
    } catch (error) {
      // Hold succeeds only when the database confirms access has lapsed; otherwise the result stays RESULT_RECORDED for retry.
      try { await this.transaction(context, async (client) => { await client.query('SELECT hon.hold_teaching_result($1,$2::uuid)', [context.externalSubject, id]); }); } catch { throw error; }
      throw new ForbiddenException({ code: 'TEACHING_RESULT_HELD', detail: 'The result and its usage are recorded and held. It becomes reviewable only after access returns.' });
    }
  }

  /** Internal typed adapter only; it cannot create/revise/publish lessons, resources, assessments, or student data. */
  saveApproved(context: TeachingAssistantContext, id: string): Promise<TeachingInvocationView> {
    uuid(id);
    return this.transaction(context, async (client) =>
      (await client.query<{ data: TeachingInvocationView }>('SELECT hon.save_approved_teaching_draft($1,$2::uuid) data', [context.externalSubject, id])).rows[0]!.data);
  }
}
