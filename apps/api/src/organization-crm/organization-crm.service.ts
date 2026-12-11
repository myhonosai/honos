import {
  BadRequestException, ConflictException, ForbiddenException, HttpException, Injectable, NotFoundException, ServiceUnavailableException, UnprocessableEntityException,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import {
  verifyOrganizationCrm, verifyOrganizationCrmCommandResult, verifyOrganizationSopProgress, verifySchoolSopAcknowledgement, verifySchoolSopCommandResult, verifySchoolSopList, verifySchoolSopRead,
  type OrganizationSopProgress, type SchoolSopAcknowledgement, type SchoolSopCommand, type SchoolSopCommandResult, type SchoolSopList, type SchoolSopRead, verifyOrganizationCrmStaff, verifyOrganizationCrmStaffResult, verifyOrganizationLocationResult, verifySchoolOrganizationAgreement, verifySchoolOrganizationMembershipPlans, verifySchoolOrganizationPrograms, verifySchoolOrganizationRankCharts, verifySchoolOrganizationMarketing, type SchoolOrganizationMarketing, verifySchoolOrganizationAi, type SchoolOrganizationAi,
  verifyOrganizationStudentTransferResult, verifyOrganizationStudentTransfers, verifyOrganizationStudentSearch, verifySchoolStudentTransfers,
  verifyOrganizationPeopleSearch, type OrganizationPeopleSearch, type OrganizationPeopleSearchInput,
  verifyOrganizationCalendar, type OrganizationCalendar, type OrganizationCalendarInput,
  type OrganizationStudentTransferInput, type OrganizationStudentTransferResult, type OrganizationStudentTransfers, type OrganizationStudentSearchInput,
  type OrganizationStudentSearch, type SchoolStudentTransfers,
  type OrganizationCrm, type OrganizationCrmCommand, type OrganizationCrmStaff, type OrganizationCrmStaffCommand, type OrganizationCrmStaffResult, type OrganizationCrmCommandResult, type OrganizationLocationResult, type SchoolOrganizationAgreementRead, type SchoolOrganizationMembershipPlans,
  type SchoolOrganizationPrograms, type SchoolOrganizationRankCharts,
} from '@hon/contracts';
import { RuntimeDatabaseService } from '../foundation/runtime-database.service.js';

/** The verified signed-in human at the school in use; the route ids are never authority. */
export interface OrganizationCrmContext {
  organizationId: string; schoolId: string; principalId: string; principalType: 'HUMAN_USER'; requestId: string; correlationId: string;
  idempotencyKey: string; source: 'HUMAN_UI'; externalSubject: string;
}
const HUMAN_SETTINGS = "SELECT set_config('app.hon_source','HUMAN_UI',true),set_config('app.hon_external_subject',$1,true),set_config('app.hon_action_request_id','',true),set_config('app.hon_delegated_by_principal_id','',true)";
const LIMITS = "SET LOCAL statement_timeout='15s'; SET LOCAL lock_timeout='5s'; SET LOCAL log_parameter_max_length_on_error=0";
const CODES: Record<string, (code: string) => HttpException> = {
  ORGANIZATION_CRM_KEY_REUSED: code => new ConflictException({ code: 'IDEMPOTENCY_KEY_REUSED' }),
  ORGANIZATION_CRM_NAME_EXISTS: code => new ConflictException({ code }),
  ORGANIZATION_CRM_PROGRAM_NAME_EXISTS: code => new ConflictException({ code }),
  ORGANIZATION_CRM_VERSION_CONFLICT: code => new ConflictException({ code: 'VERSION_CONFLICT' }),
  ORGANIZATION_CRM_ITEM_STOPPED: code => new ConflictException({ code }),
  ORGANIZATION_CRM_NO_CHANGE: code => new ConflictException({ code }),
  ORGANIZATION_CRM_LOCATION_NOT_FOUND: code => new BadRequestException({ code }),
  ORGANIZATION_CRM_ITEM_NOT_FOUND: code => new NotFoundException({ code }),
  ORGANIZATION_CRM_PLAN_UNAVAILABLE: code => new ConflictException({ code }),
  ORGANIZATION_CRM_AGREEMENT_UNAVAILABLE: code => new ConflictException({ code }),
  ORGANIZATION_CRM_RANK_CHART_UNAVAILABLE: code => new ConflictException({ code }),
  ORGANIZATION_CRM_RANK_IN_USE: code => new ConflictException({ code }),
  ORGANIZATION_CRM_STAFF_EXISTS: code => new ConflictException({ code }),
  ORGANIZATION_CRM_STAFF_GONE: code => new NotFoundException({ code }),
  ORGANIZATION_CRM_STAFF_INVALID: code => new BadRequestException({ code }),
  SOP_INVALID: () => new BadRequestException({ code: 'INVALID_SOP_INPUT' }),
  SOP_NOT_FOUND: code => new NotFoundException({ code }),
  SOP_VERSION_CONFLICT: () => new ConflictException({ code: 'VERSION_CONFLICT' }),
  SOP_NO_CHANGE: code => new ConflictException({ code }),
  SOP_TITLE_EXISTS: code => new ConflictException({ code }),
  SOP_KEY_REUSED: () => new ConflictException({ code: 'IDEMPOTENCY_KEY_REUSED' }),
  SOP_LIMIT: code => new ConflictException({ code }),
  SOP_NOT_CURRENT: code => new ConflictException({ code }),
  ORGANIZATION_CRM_TEMPLATE_NAME_EXISTS: code => new ConflictException({ code }),
  MESSAGE_TEMPLATE_FORBIDDEN: () => new ForbiddenException({ code: 'ORGANIZATION_CRM_FORBIDDEN' }),
  ORGANIZATION_CRM_DESIGN_UNAVAILABLE: code => new ConflictException({ code }),
  CREATIVE_DESIGN_FORBIDDEN: () => new ForbiddenException({ code: 'ORGANIZATION_CRM_FORBIDDEN' }),
  ORGANIZATION_CRM_AI_UNAVAILABLE: code => new ConflictException({ code }),
  CONVERSATION_AI_FORBIDDEN: () => new ForbiddenException({ code: 'ORGANIZATION_CRM_FORBIDDEN' }),
  ORGANIZATION_CRM_TRANSFER_INVALID: () => new BadRequestException({ code: 'INVALID_ORGANIZATION_CRM_INPUT' }),
  ORGANIZATION_CRM_PEOPLE_INVALID: () => new BadRequestException({ code: 'INVALID_ORGANIZATION_CRM_INPUT' }),
  ORGANIZATION_CRM_CALENDAR_INVALID: () => new BadRequestException({ code: 'INVALID_ORGANIZATION_CRM_INPUT' }),
  ORGANIZATION_CRM_CALENDAR_TOO_MANY_LOCATIONS: () => new UnprocessableEntityException({ code: 'ORGANIZATION_CRM_CALENDAR_TOO_MANY_LOCATIONS' }),
  ORGANIZATION_CRM_TRANSFER_NOT_FOUND: code => new NotFoundException({ code }),
  ORGANIZATION_CRM_TRANSFER_EXISTS: code => new ConflictException({ code }),
  ORGANIZATION_CRM_TRANSFER_UNAVAILABLE: code => new ConflictException({ code }),
};

/** Map a database refusal to an HTTP answer without leaking anything else. */
export function translateOrganizationCrmError(error: unknown): never {
  if (error instanceof HttpException) throw error;
  const sqlState = (error as { code?: string })?.code ?? '';
  const message = (error as { message?: string })?.message ?? '';
  if (sqlState === '42501') throw new ForbiddenException({ code: message === 'ORGANIZATION_LOCKED' ? 'ORGANIZATION_LOCKED' : 'ORGANIZATION_CRM_FORBIDDEN' });
  // 55P03: another account or staff change holds the IAM locks right now; nothing was written, so the same request may be retried.
  if (sqlState === '55P03') throw new ConflictException({ code: 'ORGANIZATION_CRM_BUSY', outcome: 'NOT_SUBMITTED' });
  const known = CODES[message];
  if (known) throw known(message);
  if (['22023', '22P02'].includes(sqlState)) throw new BadRequestException({ code: 'INVALID_ORGANIZATION_CRM_INPUT' });
  throw new ServiceUnavailableException({ code: 'ORGANIZATION_CRM_UNAVAILABLE' });
}

/**
 * Organization CRM (0746): the group library and School CRM's view of what the organization sent. Every call runs one
 * SECURITY DEFINER function that re-proves the signed-in human (and, for Organization CRM, the live group membership) and
 * does all the work in one transaction with its own audit rows. Nothing is sent, charged or called outside the database.
 */
@Injectable()
export class OrganizationCrmService {
  constructor(private readonly database: RuntimeDatabaseService) {}

  read(context: OrganizationCrmContext): Promise<OrganizationCrm> {
    return this.run(context, true, async client => verifyOrganizationCrm(
      (await client.query<{ data: unknown }>('SELECT hon.read_organization_crm($1) AS data', [context.externalSubject])).rows[0]?.data, context.organizationId));
  }

  command(context: OrganizationCrmContext, input: OrganizationCrmCommand): Promise<OrganizationCrmCommandResult> {
    return this.run(context, false, async client => verifyOrganizationCrmCommandResult(
      (await client.query<{ data: unknown }>('SELECT hon.manage_organization_crm_item($1,$2::jsonb,$3,$4,$5) AS data',
        [context.externalSubject, JSON.stringify(input), context.idempotencyKey, context.requestId, context.correlationId])).rows[0]?.data, input.operation));
  }

  schoolPrograms(context: OrganizationCrmContext, inside?: PoolClient): Promise<SchoolOrganizationPrograms> {
    const work = async (client: PoolClient) => {
      await client.query(HUMAN_SETTINGS, [context.externalSubject]);
      return verifySchoolOrganizationPrograms((await client.query<{ data: unknown }>('SELECT hon.read_school_organization_programs($1) AS data',
        [context.externalSubject])).rows[0]?.data);
    };
    return inside ? work(inside) : this.run(context, true, work);
  }

  takeUpdate(context: OrganizationCrmContext, programId: string): Promise<OrganizationLocationResult> {
    return this.run(context, false, async client => verifyOrganizationLocationResult(
      (await client.query<{ data: unknown }>('SELECT hon.take_organization_program_update($1,$2,$3,$4) AS data',
        [context.externalSubject, programId, context.requestId, context.correlationId])).rows[0]?.data));
  }

  schoolPlans(context: OrganizationCrmContext, inside?: PoolClient): Promise<SchoolOrganizationMembershipPlans> {
    const work = async (client: PoolClient) => {
      await client.query(HUMAN_SETTINGS, [context.externalSubject]);
      return verifySchoolOrganizationMembershipPlans((await client.query<{ data: unknown }>('SELECT hon.read_school_organization_membership_plans($1) AS data',
        [context.externalSubject])).rows[0]?.data);
    };
    return inside ? work(inside) : this.run(context, true, work);
  }

  takePlanUpdate(context: OrganizationCrmContext, planId: string): Promise<OrganizationLocationResult> {
    return this.run(context, false, async client => verifyOrganizationLocationResult(
      (await client.query<{ data: unknown }>('SELECT hon.take_organization_membership_plan_update($1,$2,$3,$4) AS data',
        [context.externalSubject, planId, context.requestId, context.correlationId])).rows[0]?.data));
  }

  schoolAgreement(context: OrganizationCrmContext): Promise<SchoolOrganizationAgreementRead> {
    return this.run(context, true, async client => verifySchoolOrganizationAgreement(
      (await client.query<{ data: unknown }>('SELECT hon.read_school_organization_agreement($1) AS data', [context.externalSubject])).rows[0]?.data));
  }

  takeAgreementUpdate(context: OrganizationCrmContext, itemId: string): Promise<OrganizationLocationResult> {
    return this.run(context, false, async client => verifyOrganizationLocationResult(
      (await client.query<{ data: unknown }>('SELECT hon.take_organization_agreement_update($1,$2,$3,$4) AS data',
        [context.externalSubject, itemId, context.requestId, context.correlationId])).rows[0]?.data));
  }

  schoolRankCharts(context: OrganizationCrmContext): Promise<SchoolOrganizationRankCharts> {
    return this.run(context, true, async client => verifySchoolOrganizationRankCharts(
      (await client.query<{ data: unknown }>('SELECT hon.read_school_organization_rank_charts($1) AS data', [context.externalSubject])).rows[0]?.data));
  }

  takeRankChartUpdate(context: OrganizationCrmContext, curriculumId: string): Promise<OrganizationLocationResult> {
    return this.run(context, false, async client => verifyOrganizationLocationResult(
      (await client.query<{ data: unknown }>('SELECT hon.take_organization_rank_chart_update($1,$2,$3,$4) AS data',
        [context.externalSubject, curriculumId, context.requestId, context.correlationId])).rows[0]?.data));
  }

  /** 0752: the brand kit, templates and announcements this location has from the organization. */
  schoolMarketing(context: OrganizationCrmContext): Promise<SchoolOrganizationMarketing> {
    return this.run(context, true, async client => verifySchoolOrganizationMarketing(
      (await client.query<{ data: unknown }>('SELECT hon.read_school_organization_marketing($1) AS data', [context.externalSubject])).rows[0]?.data));
  }

  takeTemplateUpdate(context: OrganizationCrmContext, templateId: string): Promise<OrganizationLocationResult> {
    return this.run(context, false, async client => verifyOrganizationLocationResult(
      (await client.query<{ data: unknown }>('SELECT hon.take_organization_template_update($1,$2,$3,$4) AS data',
        [context.externalSubject, templateId, context.requestId, context.correlationId])).rows[0]?.data));
  }

  /** 0753: take the organization's newest version of a Starting point design here. */
  takeDesignUpdate(context: OrganizationCrmContext, designId: string): Promise<OrganizationLocationResult> {
    return this.run(context, false, async client => verifyOrganizationLocationResult(
      (await client.query<{ data: unknown }>('SELECT hon.take_organization_design_update($1,$2,$3,$4) AS data',
        [context.externalSubject, designId, context.requestId, context.correlationId])).rows[0]?.data));
  }

  /** 0754: the AI training cards, AI reply rules and lead forms this location has from the organization. */
  schoolAi(context: OrganizationCrmContext): Promise<SchoolOrganizationAi> {
    return this.run(context, true, async client => verifySchoolOrganizationAi(
      (await client.query<{ data: unknown }>('SELECT hon.read_school_organization_ai($1) AS data', [context.externalSubject])).rows[0]?.data));
  }

  /** 0754: take the organization's newest version of a Starting point AI card or reply rules here. */
  takeAiUpdate(context: OrganizationCrmContext, itemId: string): Promise<OrganizationLocationResult> {
    return this.run(context, false, async client => verifyOrganizationLocationResult(
      (await client.query<{ data: unknown }>('SELECT hon.take_organization_ai_update($1,$2,$3,$4) AS data',
        [context.externalSubject, itemId, context.requestId, context.correlationId])).rows[0]?.data));
  }

  staff(context: OrganizationCrmContext): Promise<OrganizationCrmStaff> {
    return this.run(context, true, async client => verifyOrganizationCrmStaff(
      (await client.query<{ data: unknown }>('SELECT hon.read_organization_crm_staff($1) AS data', [context.externalSubject])).rows[0]?.data));
  }

  staffCommand(context: OrganizationCrmContext, input: OrganizationCrmStaffCommand): Promise<OrganizationCrmStaffResult> {
    return this.run(context, false, async client => verifyOrganizationCrmStaffResult(
      (await client.query<{ data: unknown }>('SELECT hon.manage_organization_crm_staff($1,$2::jsonb,$3,$4,$5) AS data',
        [context.externalSubject, JSON.stringify(input), context.idempotencyKey, context.requestId, context.correlationId])).rows[0]?.data, input.operation));
  }

  /** 0751: the location's SOPs (any staff member), one SOP with its text, and the School CRM SOP command (sop.manage). */
  sops(context: OrganizationCrmContext): Promise<SchoolSopList> {
    return this.run(context, true, async client => verifySchoolSopList(
      (await client.query<{ data: unknown }>('SELECT hon.read_school_sops($1,NULL) AS data', [context.externalSubject])).rows[0]?.data));
  }

  sop(context: OrganizationCrmContext, sopId: string): Promise<SchoolSopRead> {
    return this.run(context, true, async client => verifySchoolSopRead(
      (await client.query<{ data: unknown }>('SELECT hon.read_school_sops($1,$2::uuid) AS data', [context.externalSubject, sopId])).rows[0]?.data));
  }

  sopCommand(context: OrganizationCrmContext, input: SchoolSopCommand): Promise<SchoolSopCommandResult> {
    return this.run(context, false, async client => verifySchoolSopCommandResult(
      (await client.query<{ data: unknown }>('SELECT hon.manage_school_sop($1,$2::jsonb,$3,$4,$5) AS data',
        [context.externalSubject, JSON.stringify(input), context.idempotencyKey, context.requestId, context.correlationId])).rows[0]?.data, input.operation));
  }

  acknowledgeSop(context: OrganizationCrmContext, sopId: string, version: number): Promise<SchoolSopAcknowledgement> {
    return this.run(context, false, async client => verifySchoolSopAcknowledgement(
      (await client.query<{ data: unknown }>('SELECT hon.acknowledge_school_sop($1,$2::uuid,$3,$4,$5) AS data',
        [context.externalSubject, sopId, version, context.requestId, context.correlationId])).rows[0]?.data, sopId, version));
  }

  /** 0751: for live group owners, who has not acknowledged each group SOP at each location. */
  sopProgress(context: OrganizationCrmContext): Promise<OrganizationSopProgress> {
    return this.run(context, true, async client => verifyOrganizationSopProgress(
      (await client.query<{ data: unknown }>('SELECT hon.read_organization_crm_sops($1) AS data', [context.externalSubject])).rows[0]?.data));
  }

  /** 0755: the group owner moves a student to another location; nothing in billing changes. */
  transferStudent(context: OrganizationCrmContext, input: OrganizationStudentTransferInput): Promise<OrganizationStudentTransferResult> {
    return this.run(context, false, async client => verifyOrganizationStudentTransferResult(
      (await client.query<{ data: unknown }>('SELECT hon.transfer_organization_student($1,$2::jsonb,$3,$4,$5) AS data',
        [context.externalSubject, JSON.stringify(input), context.idempotencyKey, context.requestId, context.correlationId])).rows[0]?.data, input));
  }

  searchStudents(context: OrganizationCrmContext, input: OrganizationStudentSearchInput): Promise<OrganizationStudentSearch> {
    return this.run(context, true, async client => verifyOrganizationStudentSearch(
      (await client.query<{ data: unknown }>('SELECT hon.read_organization_crm_students($1,$2::jsonb) AS data', [context.externalSubject, JSON.stringify(input)])).rows[0]?.data, input.schoolId));
  }

  /** 0772: people and open leads at every active location (live group owner only). */
  searchPeople(context: OrganizationCrmContext, input: OrganizationPeopleSearchInput): Promise<OrganizationPeopleSearch> {
    return this.run(context, true, async client => verifyOrganizationPeopleSearch(
      (await client.query<{ data: unknown }>('SELECT hon.read_organization_crm_people($1,$2::jsonb) AS data', [context.externalSubject, JSON.stringify(input)])).rows[0]?.data));
  }

  /** 0773: every active location's sessions for up to 14 days (live group owner only). */
  calendar(context: OrganizationCrmContext, input: OrganizationCalendarInput): Promise<OrganizationCalendar> {
    return this.run(context, true, async client => verifyOrganizationCalendar(
      (await client.query<{ data: unknown }>('SELECT hon.read_organization_crm_calendar($1,$2::jsonb) AS data', [context.externalSubject, JSON.stringify(input)])).rows[0]?.data, input));
  }

  transfers(context: OrganizationCrmContext): Promise<OrganizationStudentTransfers> {
    return this.run(context, true, async client => verifyOrganizationStudentTransfers(
      (await client.query<{ data: unknown }>('SELECT hon.read_organization_crm_transfers($1) AS data', [context.externalSubject])).rows[0]?.data));
  }

  /** 0755 School CRM: transfers into and out of this location (people.read). */
  schoolTransfers(context: OrganizationCrmContext): Promise<SchoolStudentTransfers> {
    return this.run(context, true, async client => verifySchoolStudentTransfers(
      (await client.query<{ data: unknown }>('SELECT hon.read_school_student_transfers($1) AS data', [context.externalSubject])).rows[0]?.data));
  }

  private async run<T>(context: OrganizationCrmContext, readOnly: boolean, work: (client: PoolClient) => Promise<T>): Promise<T> {
    const subject = context.externalSubject;
    if (context.principalType !== 'HUMAN_USER' || context.source !== 'HUMAN_UI' || typeof subject !== 'string' || !subject || subject.trim() !== subject || subject.length > 200) {
      throw new ForbiddenException({ code: 'ORGANIZATION_CRM_FORBIDDEN' });
    }
    const body = async (client: PoolClient) => { await client.query(LIMITS); await client.query(HUMAN_SETTINGS, [subject]); return work(client); };
    try {
      return await (readOnly ? this.database.withTenantReadOnlyTransaction(context, body) : this.database.withTenantTransaction(context, body));
    } catch (error) { return translateOrganizationCrmError(error); }
  }
}

/**
 * Build the context from the verified session. With a school in the route, it must be the one the person is authorized at. Without
 * one (Organization CRM as its own layer, 0785), the database picks the group owner's own location in that organization.
 */
export async function organizationCrmContext(database: Pick<RuntimeDatabaseService, 'resolveAuthorizedScope' | 'resolveOrganizationCrmScope'>,
  externalSubject: string | undefined, organizationId: string, schoolId: string | undefined, idempotencyKey: string,
  permission = 'program.manage'): Promise<OrganizationCrmContext> {
  if (!externalSubject) throw new ForbiddenException('HON identity context is missing.');
  const scope = schoolId === undefined ? await database.resolveOrganizationCrmScope(externalSubject, organizationId, permission)
    : await database.resolveAuthorizedScope(externalSubject, schoolId, permission);
  if (!scope || scope.organizationId.toLowerCase() !== organizationId.toLowerCase()
    || (schoolId !== undefined && scope.schoolId.toLowerCase() !== schoolId.toLowerCase())) {
    throw new ForbiddenException({ code: 'ORGANIZATION_CRM_FORBIDDEN' });
  }
  const requestId = randomUUID();
  return { organizationId: scope.organizationId, schoolId: scope.schoolId, principalId: scope.principalId, principalType: 'HUMAN_USER', requestId,
    correlationId: requestId, idempotencyKey, source: 'HUMAN_UI', externalSubject };
}
