import {
  BadRequestException, ConflictException, ForbiddenException, HttpException, Injectable, NotFoundException, ServiceUnavailableException,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import { verifyBeltTestCommandResult, verifyBeltTestPage, type BeltTestCommand, type BeltTestCommandResult, type BeltTestPage } from '@hon/contracts';
import { RuntimeDatabaseService } from '../foundation/runtime-database.service.js';

/** The verified signed-in human at the school in use; the route ids are never authority. */
export interface BeltTestContext {
  organizationId: string; schoolId: string; principalId: string; principalType: 'HUMAN_USER'; requestId: string; correlationId: string;
  idempotencyKey: string; source: 'HUMAN_UI'; externalSubject: string;
}
const HUMAN_SETTINGS = "SELECT set_config('app.hon_source','HUMAN_UI',true),set_config('app.hon_external_subject',$1,true),set_config('app.hon_action_request_id','',true),set_config('app.hon_delegated_by_principal_id','',true)";
const LIMITS = "SET LOCAL statement_timeout='15s'; SET LOCAL lock_timeout='5s'; SET LOCAL log_parameter_max_length_on_error=0";
const CODES: Record<string, (code: string) => HttpException> = {
  BELT_TEST_INVALID: () => new BadRequestException({ code: 'INVALID_BELT_TEST_INPUT' }),
  BELT_TEST_NOT_FOUND: code => new NotFoundException({ code }),
  BELT_TEST_CURRICULUM_NOT_FOUND: code => new NotFoundException({ code }),
  BELT_TEST_STUDENT_NOT_FOUND: code => new NotFoundException({ code }),
  BELT_TEST_RANK_NOT_FOUND: code => new NotFoundException({ code }),
  BELT_TEST_VERSION_CONFLICT: () => new ConflictException({ code: 'VERSION_CONFLICT' }),
  BELT_TEST_KEY_REUSED: () => new ConflictException({ code: 'IDEMPOTENCY_KEY_REUSED' }),
  BELT_TEST_CLOSED: code => new ConflictException({ code }),
  BELT_TEST_NEXT_RANK_REQUIRED: code => new ConflictException({ code }),
  BELT_TEST_ALREADY_GRADED: code => new ConflictException({ code }),
  BELT_TEST_ALREADY_DECIDED: code => new ConflictException({ code }),
  BELT_TEST_NOT_TESTING: code => new ConflictException({ code }),
  BELT_TEST_DATE_NOT_FOUND: code => new ConflictException({ code }),
};

/** Map a database refusal to an HTTP answer without leaking anything else. */
export function translateBeltTestError(error: unknown): never {
  if (error instanceof HttpException) throw error;
  const sqlState = (error as { code?: string })?.code ?? '';
  const message = (error as { message?: string })?.message ?? '';
  if (sqlState === '42501') throw new ForbiddenException({ code: 'BELT_TEST_FORBIDDEN' });
  if (sqlState === '55P03' || sqlState === '40P01') throw new ConflictException({ code: 'BELT_TEST_BUSY', outcome: 'NOT_SUBMITTED' });
  const known = CODES[message];
  if (known) throw known(message);
  if (['22023', '22P02', '22007', '22008'].includes(sqlState)) throw new BadRequestException({ code: 'INVALID_BELT_TEST_INPUT' });
  throw new ServiceUnavailableException({ code: 'BELT_TEST_UNAVAILABLE' });
}

/**
 * Belt test page (0757): every call runs one SECURITY DEFINER function that re-proves the signed-in human and the permission
 * at the exact session school and does the work in one transaction with its own audit rows. Nothing is sent or charged.
 */
@Injectable()
export class BeltTestsService {
  constructor(private readonly database: RuntimeDatabaseService) {}

  read(context: BeltTestContext, testId: string | null): Promise<BeltTestPage> {
    return this.run(context, true, async client => verifyBeltTestPage(
      (await client.query<{ data: unknown }>('SELECT hon.read_belt_tests($1,$2::uuid) AS data', [context.externalSubject, testId])).rows[0]?.data));
  }

  command(context: BeltTestContext, input: BeltTestCommand): Promise<BeltTestCommandResult> {
    return this.run(context, false, async client => verifyBeltTestCommandResult(
      (await client.query<{ data: unknown }>('SELECT hon.manage_belt_test($1,$2::jsonb,$3,$4,$5) AS data',
        [context.externalSubject, JSON.stringify(input), context.idempotencyKey, context.requestId, context.correlationId])).rows[0]?.data, input));
  }

  private async run<T>(context: BeltTestContext, readOnly: boolean, work: (client: PoolClient) => Promise<T>): Promise<T> {
    const subject = context.externalSubject;
    if (context.principalType !== 'HUMAN_USER' || context.source !== 'HUMAN_UI' || typeof subject !== 'string' || !subject || subject.trim() !== subject || subject.length > 200) {
      throw new ForbiddenException({ code: 'BELT_TEST_FORBIDDEN' });
    }
    const body = async (client: PoolClient) => { await client.query(LIMITS); await client.query(HUMAN_SETTINGS, [subject]); return work(client); };
    try {
      return await (readOnly ? this.database.withTenantReadOnlyTransaction(context, body) : this.database.withTenantTransaction(context, body));
    } catch (error) { return translateBeltTestError(error); }
  }
}

/** Build the context from the verified session: the school in the route must be the one the person holds testing.manage at. */
export async function beltTestContext(database: RuntimeDatabaseService, externalSubject: string | undefined, organizationId: string,
  schoolId: string, idempotencyKey: string): Promise<BeltTestContext> {
  if (!externalSubject) throw new ForbiddenException('HON identity context is missing.');
  const scope = await database.resolveAuthorizedScope(externalSubject, schoolId, 'testing.manage');
  if (!scope || scope.organizationId.toLowerCase() !== organizationId.toLowerCase() || scope.schoolId.toLowerCase() !== schoolId.toLowerCase()) {
    throw new ForbiddenException({ code: 'BELT_TEST_FORBIDDEN' });
  }
  const requestId = randomUUID();
  return { organizationId: scope.organizationId, schoolId: scope.schoolId, principalId: scope.principalId, principalType: 'HUMAN_USER', requestId,
    correlationId: requestId, idempotencyKey, source: 'HUMAN_UI', externalSubject };
}
