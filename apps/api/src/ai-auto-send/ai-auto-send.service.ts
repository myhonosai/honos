import { BadRequestException, ConflictException, ForbiddenException, HttpException, Injectable, ServiceUnavailableException } from '@nestjs/common';
import { validateAiAutoSendInput, verifyAiAutoSendSettings, type AiAutoSendSettings } from '@hon/contracts';
import type { PoolClient } from 'pg';
import { RuntimeDatabaseService } from '../foundation/runtime-database.service.js';
import type { MembershipLifecycleContext } from '../billing/membership.service.js';

const HUMAN_SETTINGS = "SELECT set_config('app.hon_source','HUMAN_UI',true),set_config('app.hon_external_subject',$1,true),set_config('app.hon_action_request_id','',true),set_config('app.hon_delegated_by_principal_id','',true)";
const LIMITS = "SET LOCAL statement_timeout='5s'; SET LOCAL lock_timeout='3s'; SET LOCAL log_parameter_max_length_on_error=0";

function translate(error: unknown): never {
  if (error instanceof HttpException) throw error;
  const sqlState = (error as { code?: string })?.code ?? '';
  const message = (error as { message?: string })?.message ?? '';
  if (sqlState === '42501') throw new ForbiddenException({ code: 'AI_AUTO_SEND_FORBIDDEN', detail: 'Only the school owner can change automatic AI sending.' });
  if (message === 'AI_AUTO_SEND_STALE' || message === 'IDEMPOTENCY_KEY_REUSED' || ['40001', '40P01', '55P03', '23505'].includes(sqlState)) {
    throw new ConflictException({ code: message === 'IDEMPOTENCY_KEY_REUSED' ? message : 'AI_AUTO_SEND_STALE', detail: 'This setting changed since you opened it. Reload and try again.' });
  }
  if (['22023', '22P02'].includes(sqlState)) throw new BadRequestException({ code: 'AI_AUTO_SEND_INVALID' });
  throw new ServiceUnavailableException({ code: 'AI_AUTO_SEND_UNAVAILABLE', detail: 'No change is assumed. Reload before trying again.' });
}

/** 0813: the school owner's switch for automatic AI sending (off by default). The database decides who may read or change it. */
@Injectable()
export class AiAutoSendService {
  constructor(private readonly database: RuntimeDatabaseService) {}

  read(context: MembershipLifecycleContext): Promise<AiAutoSendSettings> {
    return this.tx(context, async c => verifyAiAutoSendSettings((await c.query<{ data: unknown }>('SELECT hon.read_school_ai_auto_send($1) data', [context.externalSubject])).rows[0]?.data));
  }

  async set(context: MembershipLifecycleContext, input: unknown): Promise<{ settings: AiAutoSendSettings; replayed: boolean }> {
    let change;
    try { change = validateAiAutoSendInput(input); } catch { throw new BadRequestException({ code: 'AI_AUTO_SEND_INVALID', detail: 'Send on or off with the version you read.' }); }
    return this.tx(context, async c => {
      const data = (await c.query<{ data: Record<string, unknown> }>('SELECT hon.set_school_ai_auto_send($1,$2::jsonb,$3) data',
        [context.externalSubject, JSON.stringify(change), context.idempotencyKey])).rows[0]?.data ?? {};
      const { replayed, ...settings } = data;
      return { settings: verifyAiAutoSendSettings(settings), replayed: replayed === true };
    });
  }

  private async tx<T>(context: MembershipLifecycleContext, work: (client: PoolClient) => Promise<T>): Promise<T> {
    if (context.principalType !== 'HUMAN_USER' || context.source !== 'HUMAN_UI' || context.actionRequestId || context.delegatedByPrincipalId) {
      throw new ForbiddenException({ code: 'HUMAN_COMMAND_REQUIRED' });
    }
    try {
      return await this.database.withTenantTransaction(context, async c => { await c.query(LIMITS); await c.query(HUMAN_SETTINGS, [context.externalSubject]); return work(c); });
    } catch (error) { return translate(error); }
  }
}
