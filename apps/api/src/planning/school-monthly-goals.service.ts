import {
  BadRequestException, ConflictException, ForbiddenException, HttpException, Injectable, ServiceUnavailableException,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import {
  verifySaveSchoolMonthlyGoalResult, verifySchoolMonthlyGoals,
  type SaveSchoolMonthlyGoalInput, type SaveSchoolMonthlyGoalResult, type SchoolMonthlyGoals,
} from '@hon/contracts';
import { RuntimeDatabaseService } from '../foundation/runtime-database.service.js';

/** The verified signed-in human at the school in use; the route ids are never authority. */
export interface SchoolMonthlyGoalsContext {
  organizationId: string; schoolId: string; principalId: string; principalType: 'HUMAN_USER'; requestId: string; correlationId: string;
  idempotencyKey: string; source: 'HUMAN_UI'; externalSubject: string;
}
const HUMAN_SETTINGS = "SELECT set_config('app.hon_source','HUMAN_UI',true),set_config('app.hon_external_subject',$1,true),set_config('app.hon_action_request_id','',true),set_config('app.hon_delegated_by_principal_id','',true)";
const LIMITS = "SET LOCAL statement_timeout='15s'; SET LOCAL lock_timeout='5s'; SET LOCAL log_parameter_max_length_on_error=0";

/** Map a database refusal to an HTTP answer without leaking anything else. */
export function translateSchoolMonthlyGoalsError(error: unknown): never {
  if (error instanceof HttpException) throw error;
  const sqlState = (error as { code?: string })?.code ?? '';
  const message = (error as { message?: string })?.message ?? '';
  if (message === 'ORGANIZATION_LOCKED') throw new ForbiddenException({ code: 'ORGANIZATION_LOCKED' });
  if (sqlState === '42501') throw new ForbiddenException({ code: 'SCHOOL_MONTHLY_GOAL_FORBIDDEN' });
  if (message === 'SCHOOL_MONTHLY_GOAL_VERSION_CONFLICT') throw new ConflictException({ code: 'VERSION_CONFLICT' });
  if (message === 'SCHOOL_MONTHLY_GOAL_KEY_REUSED') throw new ConflictException({ code: 'IDEMPOTENCY_KEY_REUSED' });
  if (message === 'SCHOOL_MONTHLY_GOAL_NO_CHANGE') throw new ConflictException({ code: 'NO_CHANGE' });
  if (message === 'SCHOOL_TIMEZONE_INVALID') throw new ConflictException({ code: 'SCHOOL_TIMEZONE_INVALID' });
  if (sqlState === '55P03' || sqlState === '40P01') throw new ConflictException({ code: 'SCHOOL_MONTHLY_GOAL_BUSY', outcome: 'NOT_SUBMITTED' });
  if (['22023', '22P02', '22007', '22008'].includes(sqlState)) throw new BadRequestException({ code: 'VALIDATION_FAILED' });
  throw new ServiceUnavailableException({ code: 'SCHOOL_MONTHLY_GOALS_UNAVAILABLE' });
}

/**
 * Monthly goals on the school dashboard (0767). Each call runs one SECURITY DEFINER function that re-proves the signed-in
 * human and reporting.view (save also planning.revenue.manage) at the exact session school. Revenue is read from completed
 * payments only; nothing is charged, sent or scheduled.
 */
@Injectable()
export class SchoolMonthlyGoalsService {
  constructor(private readonly database: RuntimeDatabaseService) {}

  read(context: SchoolMonthlyGoalsContext, query: { month?: string }): Promise<SchoolMonthlyGoals> {
    return this.run(context, true, async client => verifySchoolMonthlyGoals(
      (await client.query<{ data: unknown }>('SELECT hon.read_school_monthly_goals($1,$2::jsonb) AS data',
        [context.externalSubject, JSON.stringify(query)])).rows[0]?.data, context.schoolId, query.month));
  }

  save(context: SchoolMonthlyGoalsContext, input: SaveSchoolMonthlyGoalInput): Promise<SaveSchoolMonthlyGoalResult> {
    return this.run(context, false, async client => verifySaveSchoolMonthlyGoalResult(
      (await client.query<{ data: unknown }>('SELECT hon.save_school_monthly_goal($1,$2::jsonb,$3,$4,$5) AS data',
        [context.externalSubject, JSON.stringify(input), context.idempotencyKey, context.requestId, context.correlationId])).rows[0]?.data, input));
  }

  private async run<T>(context: SchoolMonthlyGoalsContext, readOnly: boolean, work: (client: PoolClient) => Promise<T>): Promise<T> {
    const subject = context.externalSubject;
    if (context.principalType !== 'HUMAN_USER' || context.source !== 'HUMAN_UI' || typeof subject !== 'string' || !subject || subject.trim() !== subject || subject.length > 200) {
      throw new ForbiddenException({ code: 'SCHOOL_MONTHLY_GOAL_FORBIDDEN' });
    }
    const body = async (client: PoolClient) => { await client.query(LIMITS); await client.query(HUMAN_SETTINGS, [subject]); return work(client); };
    try {
      return await (readOnly ? this.database.withTenantReadOnlyTransaction(context, body) : this.database.withTenantTransaction(context, body));
    } catch (error) { return translateSchoolMonthlyGoalsError(error); }
  }
}

/** Build the context from the verified session: the school in the route must be one the person holds reporting.view at. */
export async function schoolMonthlyGoalsContext(database: RuntimeDatabaseService, externalSubject: string | undefined, organizationId: string,
  schoolId: string, idempotencyKey: string): Promise<SchoolMonthlyGoalsContext> {
  if (!externalSubject) throw new ForbiddenException('HON identity context is missing.');
  const scope = await database.resolveAuthorizedScope(externalSubject, schoolId, 'reporting.view');
  if (!scope || scope.organizationId.toLowerCase() !== organizationId.toLowerCase() || scope.schoolId.toLowerCase() !== schoolId.toLowerCase()) {
    throw new ForbiddenException({ code: 'SCHOOL_MONTHLY_GOAL_FORBIDDEN' });
  }
  const requestId = randomUUID();
  return { organizationId: scope.organizationId, schoolId: scope.schoolId, principalId: scope.principalId, principalType: 'HUMAN_USER', requestId,
    correlationId: requestId, idempotencyKey, source: 'HUMAN_UI', externalSubject };
}
