import { BadRequestException, ConflictException, Controller, ForbiddenException, Get, Header, Headers, HttpException, Injectable, NotFoundException, Param, ParseUUIDPipe,
  Query, Req, ServiceUnavailableException, UseGuards } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { verifySchoolContactMergeRead, type SchoolContactMergeRead } from '@hon/contracts';
import { HonIdentityGuard } from '../foundation/hon-identity.guard.js';
import type { HonRequest } from '../foundation/hon-identity.service.js';
import { RuntimeDatabaseService } from '../foundation/runtime-database.service.js';
import type { MembershipLifecycleContext } from '../billing/membership.service.js';
import { SchoolContactsHumanUiGuard } from './school-contacts.controller.js';

const HUMAN_SETTINGS = "SELECT set_config('app.hon_source','HUMAN_UI',true),set_config('app.hon_external_subject',$1,true),set_config('app.hon_action_request_id','',true),set_config('app.hon_delegated_by_principal_id','',true)";
const READ_LIMITS = "SET LOCAL statement_timeout='10s'; SET LOCAL lock_timeout='3s'; SET LOCAL log_parameter_max_length_on_error=0";

function translate(error: unknown): never {
  if (error instanceof HttpException) throw error;
  const sqlState = (error as { code?: string })?.code ?? '';
  const message = (error as { message?: string })?.message ?? '';
  if (sqlState === '42501') throw new ForbiddenException({ code: 'SCHOOL_CONTACTS_FORBIDDEN' });
  if (sqlState === 'P0002' && message === 'SCHOOL_CONTACT_NOT_FOUND') throw new NotFoundException({ code: 'SCHOOL_CONTACT_NOT_FOUND' });
  if (['22023', '22P02'].includes(sqlState)) throw new BadRequestException({ code: 'VALIDATION_FAILED' });
  throw new ServiceUnavailableException({ code: 'SCHOOL_CONTACTS_UNAVAILABLE' });
}

/**
 * MT2 (0732): the contact merge tag values for one contact, so a one-person text or email can fill {{child_name}}, {{belt}},
 * {{next_class}} and {{plan_name}} in the browser and show exactly what is stored and sent. The database re-proves the direct
 * human and live people.read at the session school. Nothing is written, sent or charged.
 */
@Injectable()
export class SchoolMergeValuesService {
  constructor(private readonly database: RuntimeDatabaseService) {}

  async read(context: MembershipLifecycleContext, personId: string): Promise<SchoolContactMergeRead> {
    if (context.principalType !== 'HUMAN_USER' || context.source !== 'HUMAN_UI' || context.actionRequestId || context.delegatedByPrincipalId) {
      throw new ForbiddenException({ code: 'HUMAN_COMMAND_REQUIRED', detail: 'Contacts are for a signed-in staff member only.' });
    }
    const subject = context.externalSubject;
    if (typeof subject !== 'string' || !subject || subject.trim() !== subject || subject.length > 200) throw new ForbiddenException({ code: 'SCHOOL_CONTACTS_FORBIDDEN' });
    try {
      return await this.database.withTenantReadOnlyTransaction(context, async client => {
        await client.query(READ_LIMITS);
        await client.query(HUMAN_SETTINGS, [subject]);
        const result = await client.query<{ data: unknown }>('SELECT hon.read_school_contact_merge_values($1,$2::jsonb) AS data', [subject, JSON.stringify({ personId: personId.toLowerCase() })]);
        if (result.rows.length !== 1) throw new Error('Unverified merge values.');
        const read = verifySchoolContactMergeRead(result.rows[0]!.data);
        if (read.personId !== personId.toLowerCase()) throw new Error('Merge values for another contact.');
        return read;
      });
    } catch (error) { return translate(error); }
  }
}

@Controller('organizations/:organizationId/schools/:schoolId/contacts')
@UseGuards(HonIdentityGuard, SchoolContactsHumanUiGuard)
export class SchoolMergeValuesController {
  constructor(private readonly database: RuntimeDatabaseService, private readonly values: SchoolMergeValuesService) {}

  @Get(':personId/merge-values')
  @Header('Cache-Control', 'private, no-store')
  @Header('Referrer-Policy', 'no-referrer')
  async read(@Param('organizationId', new ParseUUIDPipe()) organizationId: string, @Param('schoolId', new ParseUUIDPipe()) schoolId: string,
    @Param('personId', new ParseUUIDPipe()) personId: string, @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Query() query: Record<string, unknown>, @Req() request: HonRequest) {
    if (idempotencyKey !== undefined) throw new ConflictException({ code: 'IDEMPOTENCY_KEY_NOT_ACCEPTED' });
    if (Object.keys(query ?? {}).length) throw new BadRequestException({ code: 'VALIDATION_FAILED' });
    const identity = request.honIdentity;
    if (!identity) throw new ForbiddenException('HON identity context is missing.');
    const scope = await this.database.resolveAuthorizedScope(identity.externalSubject, schoolId, 'people.read');
    if (!scope || scope.organizationId.toLowerCase() !== organizationId.toLowerCase() || scope.schoolId.toLowerCase() !== schoolId.toLowerCase()) {
      throw new ForbiddenException({ code: 'SCHOOL_CONTACTS_FORBIDDEN' });
    }
    const requestId = randomUUID();
    const context = { ...scope, principalType: 'HUMAN_USER' as const, requestId, correlationId: requestId, idempotencyKey: '', source: 'HUMAN_UI' as const,
      externalSubject: identity.externalSubject };
    return { data: await this.values.read(context, personId), meta: { requestId, correlationId: requestId } };
  }
}
