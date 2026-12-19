import { BadRequestException, ConflictException, ForbiddenException, HttpException, Injectable, ServiceUnavailableException } from '@nestjs/common';
import { verifyFindMoney, type FindMoney } from '@hon/contracts';
import { RuntimeDatabaseService } from '../foundation/runtime-database.service.js';
import type { MembershipLifecycleContext } from '../billing/membership.service.js';

const HUMAN_SETTINGS = "SELECT set_config('app.hon_source','HUMAN_UI',true),set_config('app.hon_external_subject',$1,true),set_config('app.hon_action_request_id','',true),set_config('app.hon_delegated_by_principal_id','',true)";
const READ_LIMITS = "SET LOCAL statement_timeout='8s'; SET LOCAL lock_timeout='3s'; SET LOCAL log_parameter_max_length_on_error=0";

/** Exact 0810 refusals; every other database failure is unavailable, never an empty list. */
export function translateFindMoneyError(error: unknown): never {
  if (error instanceof HttpException) throw error;
  const sqlState = (error as { code?: string })?.code ?? '';
  if (sqlState === '42501') throw new ForbiddenException({ code: 'FIND_MONEY_FORBIDDEN' });
  if (['40001', '40P01', '55P03'].includes(sqlState)) throw new ConflictException({ code: 'FIND_MONEY_CONFLICT' });
  if (['22023', '22P02'].includes(sqlState)) throw new BadRequestException({ code: 'VALIDATION_FAILED' });
  throw new ServiceUnavailableException({ code: 'FIND_MONEY_UNAVAILABLE' });
}

/**
 * Find money and Power hour (0810): one protected definer read that re-proves the direct human at the exact school and each
 * section's own permission. Nothing is written, sent, charged or sent to an AI provider.
 */
@Injectable()
export class FindMoneyService {
  constructor(private readonly database: RuntimeDatabaseService) {}

  async read(context: MembershipLifecycleContext): Promise<FindMoney> {
    if (context.principalType !== 'HUMAN_USER' || context.source !== 'HUMAN_UI' || context.actionRequestId || context.delegatedByPrincipalId) {
      throw new ForbiddenException({ code: 'HUMAN_UI_REQUIRED' });
    }
    const subject = context.externalSubject;
    if (typeof subject !== 'string' || !subject || subject.trim() !== subject || subject.length > 200) throw new ForbiddenException({ code: 'FIND_MONEY_FORBIDDEN' });
    if (context.idempotencyKey !== '') throw new ConflictException({ code: 'IDEMPOTENCY_KEY_NOT_ACCEPTED' });
    try {
      return await this.database.withTenantReadOnlyTransaction(context, async client => {
        await client.query(READ_LIMITS);
        await client.query(HUMAN_SETTINGS, [subject]);
        const result = await client.query<{ data: unknown }>("SELECT hon.read_school_find_money($1,'{}'::jsonb) AS data", [subject]);
        if (result.rows.length !== 1) throw new Error('Unverified Find money read.');
        return verifyFindMoney(result.rows[0]!.data);
      });
    } catch (error) { return translateFindMoneyError(error); }
  }
}
