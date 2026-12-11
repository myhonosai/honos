import { BadRequestException, Body, ConflictException, ForbiddenException, ServiceUnavailableException, Controller, Get, Header, Headers, HttpCode, HttpStatus, Injectable, Param, ParseUUIDPipe, Post, Req, UseGuards } from '@nestjs/common';
import { SCHOOL_SOP_ACKNOWLEDGE_COMMAND, SCHOOL_SOP_COMMAND, SCHOOL_SOP_READ_COMMAND, validateSchoolSopAcknowledgement, validateSchoolSopCommand, ORGANIZATION_AGREEMENT_TAKE_UPDATE_COMMAND, ORGANIZATION_CRM_COMMAND, ORGANIZATION_CRM_STAFF_COMMAND, validateOrganizationCrmStaffCommand, ORGANIZATION_RANK_CHART_TAKE_UPDATE_COMMAND, ORGANIZATION_TEMPLATE_TAKE_UPDATE_COMMAND, ORGANIZATION_DESIGN_TAKE_UPDATE_COMMAND, ORGANIZATION_AI_TAKE_UPDATE_COMMAND, ORGANIZATION_PLAN_TAKE_UPDATE_COMMAND, ORGANIZATION_PROGRAM_TAKE_UPDATE_COMMAND, validateOrganizationCrmCommand,
  ORGANIZATION_CRM_TRANSFER_COMMAND, ORGANIZATION_CRM_STUDENT_SEARCH_COMMAND, SCHOOL_STUDENT_TRANSFERS_READ_COMMAND, validateOrganizationStudentTransfer, validateOrganizationStudentSearch,
  ORGANIZATION_CRM_PEOPLE_SEARCH_COMMAND, validateOrganizationPeopleSearch, ORGANIZATION_CRM_CALENDAR_COMMAND, validateOrganizationCalendar,
  MY_ORGANIZATIONS_READ_COMMAND, verifyMyOrganizations } from '@hon/contracts';
import { HonIdentityGuard } from '../foundation/hon-identity.guard.js';
import type { HonRequest } from '../foundation/hon-identity.service.js';
import { RuntimeDatabaseService } from '../foundation/runtime-database.service.js';
import { MembershipActivationHumanUiGuard } from '../billing/membership-activation-human-ui.guard.js';
import { OrganizationCrmService, organizationCrmContext } from './organization-crm.service.js';

const KEY = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function requireKey(key: unknown): string {
  if (typeof key !== 'string' || !KEY.test(key)) throw new ConflictException({ code: 'IDEMPOTENCY_KEY_REQUIRED' });
  return key.toLowerCase();
}
function noSelectors(request: HonRequest): void {
  if (Object.keys(request.query ?? {}).length || request.originalUrl?.includes('?')) throw new BadRequestException({ code: 'SELECTORS_NOT_ACCEPTED' });
}

/** Organization CRM read and item commands are each their own same-origin browser command. */
@Injectable() export class OrganizationCrmReadHumanUiGuard extends MembershipActivationHumanUiGuard {
  protected override readonly command: string = 'organization-crm.read';
}
@Injectable() export class OrganizationCrmCommandHumanUiGuard extends MembershipActivationHumanUiGuard {
  protected override readonly command: string = ORGANIZATION_CRM_COMMAND;
}
@Injectable() export class OrganizationCrmStaffHumanUiGuard extends MembershipActivationHumanUiGuard {
  protected override readonly command: string = ORGANIZATION_CRM_STAFF_COMMAND;
}
@Injectable() export class SchoolSopReadHumanUiGuard extends MembershipActivationHumanUiGuard {
  protected override readonly command: string = SCHOOL_SOP_READ_COMMAND;
}
@Injectable() export class SchoolSopCommandHumanUiGuard extends MembershipActivationHumanUiGuard {
  protected override readonly command: string = SCHOOL_SOP_COMMAND;
}
@Injectable() export class SchoolSopAcknowledgeHumanUiGuard extends MembershipActivationHumanUiGuard {
  protected override readonly command: string = SCHOOL_SOP_ACKNOWLEDGE_COMMAND;
}
@Injectable() export class OrganizationProgramTakeUpdateHumanUiGuard extends MembershipActivationHumanUiGuard {
  protected override readonly command: string = ORGANIZATION_PROGRAM_TAKE_UPDATE_COMMAND;
}
@Injectable() export class OrganizationAgreementTakeUpdateHumanUiGuard extends MembershipActivationHumanUiGuard {
  protected override readonly command: string = ORGANIZATION_AGREEMENT_TAKE_UPDATE_COMMAND;
}
@Injectable() export class OrganizationRankChartTakeUpdateHumanUiGuard extends MembershipActivationHumanUiGuard {
  protected override readonly command: string = ORGANIZATION_RANK_CHART_TAKE_UPDATE_COMMAND;
}
@Injectable() export class OrganizationTemplateTakeUpdateHumanUiGuard extends MembershipActivationHumanUiGuard {
  protected override readonly command: string = ORGANIZATION_TEMPLATE_TAKE_UPDATE_COMMAND;
}
@Injectable() export class OrganizationDesignTakeUpdateHumanUiGuard extends MembershipActivationHumanUiGuard {
  protected override readonly command: string = ORGANIZATION_DESIGN_TAKE_UPDATE_COMMAND;
}
@Injectable() export class OrganizationAiTakeUpdateHumanUiGuard extends MembershipActivationHumanUiGuard {
  protected override readonly command: string = ORGANIZATION_AI_TAKE_UPDATE_COMMAND;
}
@Injectable() export class OrganizationPlanTakeUpdateHumanUiGuard extends MembershipActivationHumanUiGuard {
  protected override readonly command: string = ORGANIZATION_PLAN_TAKE_UPDATE_COMMAND;
}
@Injectable() export class OrganizationCrmTransferHumanUiGuard extends MembershipActivationHumanUiGuard {
  protected override readonly command: string = ORGANIZATION_CRM_TRANSFER_COMMAND;
}
@Injectable() export class OrganizationCrmStudentSearchHumanUiGuard extends MembershipActivationHumanUiGuard {
  protected override readonly command: string = ORGANIZATION_CRM_STUDENT_SEARCH_COMMAND;
}
@Injectable() export class OrganizationCrmPeopleSearchHumanUiGuard extends MembershipActivationHumanUiGuard {
  protected override readonly command: string = ORGANIZATION_CRM_PEOPLE_SEARCH_COMMAND;
}
@Injectable() export class OrganizationCrmCalendarHumanUiGuard extends MembershipActivationHumanUiGuard {
  protected override readonly command: string = ORGANIZATION_CRM_CALENDAR_COMMAND;
}
@Injectable() export class SchoolStudentTransfersReadHumanUiGuard extends MembershipActivationHumanUiGuard {
  protected override readonly command: string = SCHOOL_STUDENT_TRANSFERS_READ_COMMAND;
}

/**
 * Organization CRM (0746), opened from any location of the organization: the group's locations and its library. Only a live
 * group owner (0745) is answered; the database re-proves it on every call.
 */
// Organization CRM as its own layer (0785): the same group routes also answer without a location; the server picks the group owner's own.
@Controller(['organizations/:organizationId/schools/:schoolId/organization-crm', 'organizations/:organizationId/organization-crm'])
@UseGuards(HonIdentityGuard)
export class OrganizationCrmController {
  constructor(private readonly database: RuntimeDatabaseService, private readonly crm: OrganizationCrmService) {}

  @Get() @UseGuards(OrganizationCrmReadHumanUiGuard)
  @Header('Cache-Control', 'private, no-store') @Header('Referrer-Policy', 'no-referrer')
  async read(@Param('organizationId', new ParseUUIDPipe()) organizationId: string, @Param('schoolId', new ParseUUIDPipe({ optional: true })) schoolId: string | undefined,
    @Headers('idempotency-key') key: string | undefined, @Req() request: HonRequest) {
    if (key !== undefined) throw new ConflictException({ code: 'IDEMPOTENCY_KEY_NOT_ACCEPTED' });
    noSelectors(request);
    const context = await organizationCrmContext(this.database, request.honIdentity?.externalSubject, organizationId, schoolId, '');
    return { data: await this.crm.read(context), meta: { requestId: context.requestId } };
  }

  @Post('items') @HttpCode(HttpStatus.OK) @UseGuards(OrganizationCrmCommandHumanUiGuard)
  @Header('Cache-Control', 'private, no-store')
  async command(@Param('organizationId', new ParseUUIDPipe()) organizationId: string, @Param('schoolId', new ParseUUIDPipe({ optional: true })) schoolId: string | undefined,
    @Headers('idempotency-key') key: string, @Body() body: unknown, @Req() request: HonRequest) {
    noSelectors(request);
    const idempotencyKey = requireKey(key);
    let input;
    try { input = validateOrganizationCrmCommand(body); } catch { throw new BadRequestException({ code: 'INVALID_ORGANIZATION_CRM_INPUT' }); }
    const context = await organizationCrmContext(this.database, request.honIdentity?.externalSubject, organizationId, schoolId, idempotencyKey);
    const result = await this.crm.command(context, input);
    return { data: result, meta: { requestId: context.requestId, correlationId: context.correlationId, replayed: result.replayed } };
  }

  /** Group staff (0750): every location's staff, roles each location offers, and regions with their regional managers. */
  @Get('staff') @UseGuards(OrganizationCrmReadHumanUiGuard)
  @Header('Cache-Control', 'private, no-store') @Header('Referrer-Policy', 'no-referrer')
  async staff(@Param('organizationId', new ParseUUIDPipe()) organizationId: string, @Param('schoolId', new ParseUUIDPipe({ optional: true })) schoolId: string | undefined,
    @Headers('idempotency-key') key: string | undefined, @Req() request: HonRequest) {
    if (key !== undefined) throw new ConflictException({ code: 'IDEMPOTENCY_KEY_NOT_ACCEPTED' });
    noSelectors(request);
    const context = await organizationCrmContext(this.database, request.honIdentity?.externalSubject, organizationId, schoolId, '');
    return { data: await this.crm.staff(context), meta: { requestId: context.requestId } };
  }

  @Post('staff') @HttpCode(HttpStatus.OK) @UseGuards(OrganizationCrmStaffHumanUiGuard)
  @Header('Cache-Control', 'private, no-store')
  async staffCommand(@Param('organizationId', new ParseUUIDPipe()) organizationId: string, @Param('schoolId', new ParseUUIDPipe({ optional: true })) schoolId: string | undefined,
    @Headers('idempotency-key') key: string, @Body() body: unknown, @Req() request: HonRequest) {
    noSelectors(request);
    const idempotencyKey = requireKey(key);
    let input;
    try { input = validateOrganizationCrmStaffCommand(body); } catch { throw new BadRequestException({ code: 'INVALID_ORGANIZATION_CRM_INPUT' }); }
    const context = await organizationCrmContext(this.database, request.honIdentity?.externalSubject, organizationId, schoolId, idempotencyKey);
    const result = await this.crm.staffCommand(context, input);
    return { data: result, meta: { requestId: context.requestId, correlationId: context.correlationId, replayed: result.replayed } };
  }

  /** Group SOPs (0751): for each group SOP, each location's staff count, acknowledgements of the current version and who has not. */
  @Get('sops') @UseGuards(OrganizationCrmReadHumanUiGuard)
  @Header('Cache-Control', 'private, no-store') @Header('Referrer-Policy', 'no-referrer')
  async sopProgress(@Param('organizationId', new ParseUUIDPipe()) organizationId: string, @Param('schoolId', new ParseUUIDPipe({ optional: true })) schoolId: string | undefined,
    @Headers('idempotency-key') key: string | undefined, @Req() request: HonRequest) {
    if (key !== undefined) throw new ConflictException({ code: 'IDEMPOTENCY_KEY_NOT_ACCEPTED' });
    noSelectors(request);
    const context = await organizationCrmContext(this.database, request.honIdentity?.externalSubject, organizationId, schoolId, '');
    return { data: await this.crm.sopProgress(context), meta: { requestId: context.requestId } };
  }

  /** 0755: the group's last 100 student transfers. */
  @Get('transfers') @UseGuards(OrganizationCrmReadHumanUiGuard)
  @Header('Cache-Control', 'private, no-store') @Header('Referrer-Policy', 'no-referrer')
  async transfers(@Param('organizationId', new ParseUUIDPipe()) organizationId: string, @Param('schoolId', new ParseUUIDPipe({ optional: true })) schoolId: string | undefined,
    @Headers('idempotency-key') key: string | undefined, @Req() request: HonRequest) {
    if (key !== undefined) throw new ConflictException({ code: 'IDEMPOTENCY_KEY_NOT_ACCEPTED' });
    noSelectors(request);
    const context = await organizationCrmContext(this.database, request.honIdentity?.externalSubject, organizationId, schoolId, '');
    return { data: await this.crm.transfers(context), meta: { requestId: context.requestId } };
  }

  /** 0755: up to 50 active students at one location of the group, by name (a read sent as its own command, never replayable). */
  @Post('transfers/students') @HttpCode(HttpStatus.OK) @UseGuards(OrganizationCrmStudentSearchHumanUiGuard)
  @Header('Cache-Control', 'private, no-store') @Header('Referrer-Policy', 'no-referrer')
  async searchStudents(@Param('organizationId', new ParseUUIDPipe()) organizationId: string, @Param('schoolId', new ParseUUIDPipe({ optional: true })) schoolId: string | undefined,
    @Headers('idempotency-key') key: string | undefined, @Body() body: unknown, @Req() request: HonRequest) {
    if (key !== undefined) throw new ConflictException({ code: 'IDEMPOTENCY_KEY_NOT_ACCEPTED' });
    noSelectors(request);
    let input;
    try { input = validateOrganizationStudentSearch(body); } catch { throw new BadRequestException({ code: 'INVALID_ORGANIZATION_CRM_INPUT' }); }
    const context = await organizationCrmContext(this.database, request.honIdentity?.externalSubject, organizationId, schoolId, '');
    return { data: await this.crm.searchStudents(context, input), meta: { requestId: context.requestId } };
  }

  /** 0772: people and open leads at every active location of the group, by name, email or phone (a read sent as its own command, never replayable). */
  @Post('people/search') @HttpCode(HttpStatus.OK) @UseGuards(OrganizationCrmPeopleSearchHumanUiGuard)
  @Header('Cache-Control', 'private, no-store') @Header('Referrer-Policy', 'no-referrer')
  async searchPeople(@Param('organizationId', new ParseUUIDPipe()) organizationId: string, @Param('schoolId', new ParseUUIDPipe({ optional: true })) schoolId: string | undefined,
    @Headers('idempotency-key') key: string | undefined, @Body() body: unknown, @Req() request: HonRequest) {
    if (key !== undefined) throw new ConflictException({ code: 'IDEMPOTENCY_KEY_NOT_ACCEPTED' });
    noSelectors(request);
    let input;
    try { input = validateOrganizationPeopleSearch(body); } catch { throw new BadRequestException({ code: 'INVALID_ORGANIZATION_CRM_INPUT' }); }
    const context = await organizationCrmContext(this.database, request.honIdentity?.externalSubject, organizationId, schoolId, '');
    return { data: await this.crm.searchPeople(context, input), meta: { requestId: context.requestId } };
  }

  /** 0773: every active location's sessions for up to 14 days, each in its own time zone (a read sent as its own command, never replayable). */
  @Post('calendar') @HttpCode(HttpStatus.OK) @UseGuards(OrganizationCrmCalendarHumanUiGuard)
  @Header('Cache-Control', 'private, no-store') @Header('Referrer-Policy', 'no-referrer')
  async calendar(@Param('organizationId', new ParseUUIDPipe()) organizationId: string, @Param('schoolId', new ParseUUIDPipe({ optional: true })) schoolId: string | undefined,
    @Headers('idempotency-key') key: string | undefined, @Body() body: unknown, @Req() request: HonRequest) {
    if (key !== undefined) throw new ConflictException({ code: 'IDEMPOTENCY_KEY_NOT_ACCEPTED' });
    noSelectors(request);
    let input;
    try { input = validateOrganizationCalendar(body); } catch { throw new BadRequestException({ code: 'INVALID_ORGANIZATION_CRM_INPUT' }); }
    const context = await organizationCrmContext(this.database, request.honIdentity?.externalSubject, organizationId, schoolId, '');
    return { data: await this.crm.calendar(context, input), meta: { requestId: context.requestId } };
  }

  /** 0755: move a student to another location of the group. Nothing in billing changes. */
  @Post('transfers') @HttpCode(HttpStatus.OK) @UseGuards(OrganizationCrmTransferHumanUiGuard)
  @Header('Cache-Control', 'private, no-store')
  async transfer(@Param('organizationId', new ParseUUIDPipe()) organizationId: string, @Param('schoolId', new ParseUUIDPipe({ optional: true })) schoolId: string | undefined,
    @Headers('idempotency-key') key: string, @Body() body: unknown, @Req() request: HonRequest) {
    noSelectors(request);
    const idempotencyKey = requireKey(key);
    let input;
    try { input = validateOrganizationStudentTransfer(body); } catch { throw new BadRequestException({ code: 'INVALID_ORGANIZATION_CRM_INPUT' }); }
    const context = await organizationCrmContext(this.database, request.honIdentity?.externalSubject, organizationId, schoolId, idempotencyKey);
    const result = await this.crm.transferStudent(context, input);
    return { data: result, meta: { requestId: context.requestId, correlationId: context.correlationId, replayed: result.replayed } };
  }
}

/** 0785 Organization CRM as its own layer: the organizations this person runs as a live group owner (sign-in landing, picker). */
@Injectable() export class MyOrganizationsHumanUiGuard extends MembershipActivationHumanUiGuard {
  protected override readonly command: string = MY_ORGANIZATIONS_READ_COMMAND;
}
@Controller('staff/my-organizations')
@UseGuards(HonIdentityGuard)
export class MyOrganizationsController {
  constructor(private readonly database: RuntimeDatabaseService) {}

  @Get() @UseGuards(MyOrganizationsHumanUiGuard)
  @Header('Cache-Control', 'private, no-store') @Header('Referrer-Policy', 'no-referrer')
  async read(@Headers('idempotency-key') key: string | undefined, @Req() request: HonRequest) {
    if (key !== undefined) throw new ConflictException({ code: 'IDEMPOTENCY_KEY_NOT_ACCEPTED' });
    noSelectors(request);
    const subject = request.honIdentity?.externalSubject;
    if (!subject) throw new ForbiddenException('HON identity context is missing.');
    let data;
    try { data = verifyMyOrganizations(await this.database.readMyOrganizations(subject)); }
    catch { throw new ServiceUnavailableException({ code: 'MY_ORGANIZATIONS_UNAVAILABLE' }); }
    return { data };
  }
}

/** School CRM (0755): students moved into or out of this location, with the history that moved with them (people.read). */
@Controller('organizations/:organizationId/schools/:schoolId/student-transfers')
@UseGuards(HonIdentityGuard)
export class SchoolStudentTransfersController {
  constructor(private readonly database: RuntimeDatabaseService, private readonly crm: OrganizationCrmService) {}

  @Get() @UseGuards(SchoolStudentTransfersReadHumanUiGuard)
  @Header('Cache-Control', 'private, no-store') @Header('Referrer-Policy', 'no-referrer')
  async list(@Param('organizationId', new ParseUUIDPipe()) organizationId: string, @Param('schoolId', new ParseUUIDPipe()) schoolId: string,
    @Headers('idempotency-key') key: string | undefined, @Req() request: HonRequest) {
    if (key !== undefined) throw new ConflictException({ code: 'IDEMPOTENCY_KEY_NOT_ACCEPTED' });
    noSelectors(request);
    const context = await organizationCrmContext(this.database, request.honIdentity?.externalSubject, organizationId, schoolId, '', 'people.read');
    return { data: await this.crm.schoolTransfers(context), meta: { requestId: context.requestId } };
  }
}

/**
 * Staff SOPs (0751) at one location, for School CRM and the HON Staff app: every staff member reads them and acknowledges the
 * current version; sop.manage writes, edits, archives and restores them. The database re-proves the person on every call.
 */
@Controller('organizations/:organizationId/schools/:schoolId/sops')
@UseGuards(HonIdentityGuard)
export class SchoolSopsController {
  constructor(private readonly database: RuntimeDatabaseService, private readonly crm: OrganizationCrmService) {}

  @Get() @UseGuards(SchoolSopReadHumanUiGuard)
  @Header('Cache-Control', 'private, no-store') @Header('Referrer-Policy', 'no-referrer')
  async list(@Param('organizationId', new ParseUUIDPipe()) organizationId: string, @Param('schoolId', new ParseUUIDPipe()) schoolId: string,
    @Headers('idempotency-key') key: string | undefined, @Req() request: HonRequest) {
    if (key !== undefined) throw new ConflictException({ code: 'IDEMPOTENCY_KEY_NOT_ACCEPTED' });
    noSelectors(request);
    const context = await organizationCrmContext(this.database, request.honIdentity?.externalSubject, organizationId, schoolId, '', 'school.view');
    return { data: await this.crm.sops(context), meta: { requestId: context.requestId } };
  }

  @Get(':sopId') @UseGuards(SchoolSopReadHumanUiGuard)
  @Header('Cache-Control', 'private, no-store') @Header('Referrer-Policy', 'no-referrer')
  async read(@Param('organizationId', new ParseUUIDPipe()) organizationId: string, @Param('schoolId', new ParseUUIDPipe()) schoolId: string,
    @Param('sopId', new ParseUUIDPipe()) sopId: string, @Headers('idempotency-key') key: string | undefined, @Req() request: HonRequest) {
    if (key !== undefined) throw new ConflictException({ code: 'IDEMPOTENCY_KEY_NOT_ACCEPTED' });
    noSelectors(request);
    const context = await organizationCrmContext(this.database, request.honIdentity?.externalSubject, organizationId, schoolId, '', 'school.view');
    return { data: await this.crm.sop(context, sopId.toLowerCase()), meta: { requestId: context.requestId } };
  }

  @Post() @HttpCode(HttpStatus.OK) @UseGuards(SchoolSopCommandHumanUiGuard)
  @Header('Cache-Control', 'private, no-store')
  async command(@Param('organizationId', new ParseUUIDPipe()) organizationId: string, @Param('schoolId', new ParseUUIDPipe()) schoolId: string,
    @Headers('idempotency-key') key: string, @Body() body: unknown, @Req() request: HonRequest) {
    noSelectors(request);
    const idempotencyKey = requireKey(key);
    let input;
    try { input = validateSchoolSopCommand(body); } catch { throw new BadRequestException({ code: 'INVALID_SOP_INPUT' }); }
    const context = await organizationCrmContext(this.database, request.honIdentity?.externalSubject, organizationId, schoolId, idempotencyKey, 'sop.manage');
    const result = await this.crm.sopCommand(context, input);
    return { data: result, meta: { requestId: context.requestId, correlationId: context.correlationId, replayed: result.replayed } };
  }

  @Post(':sopId/acknowledge') @HttpCode(HttpStatus.OK) @UseGuards(SchoolSopAcknowledgeHumanUiGuard)
  @Header('Cache-Control', 'private, no-store')
  async acknowledge(@Param('organizationId', new ParseUUIDPipe()) organizationId: string, @Param('schoolId', new ParseUUIDPipe()) schoolId: string,
    @Param('sopId', new ParseUUIDPipe()) sopId: string, @Headers('idempotency-key') key: string | undefined, @Body() body: unknown, @Req() request: HonRequest) {
    if (key !== undefined) throw new ConflictException({ code: 'IDEMPOTENCY_KEY_NOT_ACCEPTED' });
    noSelectors(request);
    let input;
    try { input = validateSchoolSopAcknowledgement(body); } catch { throw new BadRequestException({ code: 'INVALID_SOP_INPUT' }); }
    const context = await organizationCrmContext(this.database, request.honIdentity?.externalSubject, organizationId, schoolId, '', 'school.view');
    const result = await this.crm.acknowledgeSop(context, sopId.toLowerCase(), input.version);
    return { data: result, meta: { requestId: context.requestId, correlationId: context.correlationId, replayed: result.replayed } };
  }
}

/** School CRM: which programs at this location came from the organization, and taking a newer Starting point version. */
@Controller('organizations/:organizationId/schools/:schoolId/programs')
@UseGuards(HonIdentityGuard)
export class SchoolOrganizationProgramsController {
  constructor(private readonly database: RuntimeDatabaseService, private readonly crm: OrganizationCrmService) {}

  @Get('organization') @UseGuards(OrganizationCrmReadHumanUiGuard)
  @Header('Cache-Control', 'private, no-store') @Header('Referrer-Policy', 'no-referrer')
  async read(@Param('organizationId', new ParseUUIDPipe()) organizationId: string, @Param('schoolId', new ParseUUIDPipe()) schoolId: string,
    @Headers('idempotency-key') key: string | undefined, @Req() request: HonRequest) {
    if (key !== undefined) throw new ConflictException({ code: 'IDEMPOTENCY_KEY_NOT_ACCEPTED' });
    noSelectors(request);
    const context = await organizationCrmContext(this.database, request.honIdentity?.externalSubject, organizationId, schoolId, '');
    return { data: await this.crm.schoolPrograms(context), meta: { requestId: context.requestId } };
  }

  @Post(':programId/take-organization-update') @HttpCode(HttpStatus.OK) @UseGuards(OrganizationProgramTakeUpdateHumanUiGuard)
  @Header('Cache-Control', 'private, no-store')
  async take(@Param('organizationId', new ParseUUIDPipe()) organizationId: string, @Param('schoolId', new ParseUUIDPipe()) schoolId: string,
    @Param('programId', new ParseUUIDPipe()) programId: string, @Headers('idempotency-key') key: string, @Body() body: unknown, @Req() request: HonRequest) {
    noSelectors(request);
    const idempotencyKey = requireKey(key);
    if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).length) throw new BadRequestException({ code: 'INVALID_ORGANIZATION_CRM_INPUT' });
    const context = await organizationCrmContext(this.database, request.honIdentity?.externalSubject, organizationId, schoolId, idempotencyKey);
    return { data: await this.crm.takeUpdate(context, programId.toLowerCase()), meta: { requestId: context.requestId, correlationId: context.correlationId } };
  }
}

/** School CRM: which membership plans at this location came from the organization, and taking a newer Starting point version. */
@Controller('organizations/:organizationId/schools/:schoolId/billing/membership-plans')
@UseGuards(HonIdentityGuard)
export class SchoolOrganizationMembershipPlansController {
  constructor(private readonly database: RuntimeDatabaseService, private readonly crm: OrganizationCrmService) {}

  @Get('organization') @UseGuards(OrganizationCrmReadHumanUiGuard)
  @Header('Cache-Control', 'private, no-store') @Header('Referrer-Policy', 'no-referrer')
  async read(@Param('organizationId', new ParseUUIDPipe()) organizationId: string, @Param('schoolId', new ParseUUIDPipe()) schoolId: string,
    @Headers('idempotency-key') key: string | undefined, @Req() request: HonRequest) {
    if (key !== undefined) throw new ConflictException({ code: 'IDEMPOTENCY_KEY_NOT_ACCEPTED' });
    noSelectors(request);
    const context = await organizationCrmContext(this.database, request.honIdentity?.externalSubject, organizationId, schoolId, '', 'billing.membership_plan.manage');
    return { data: await this.crm.schoolPlans(context), meta: { requestId: context.requestId } };
  }

  @Post(':planId/take-organization-update') @HttpCode(HttpStatus.OK) @UseGuards(OrganizationPlanTakeUpdateHumanUiGuard)
  @Header('Cache-Control', 'private, no-store')
  async take(@Param('organizationId', new ParseUUIDPipe()) organizationId: string, @Param('schoolId', new ParseUUIDPipe()) schoolId: string,
    @Param('planId', new ParseUUIDPipe()) planId: string, @Headers('idempotency-key') key: string, @Body() body: unknown, @Req() request: HonRequest) {
    noSelectors(request);
    const idempotencyKey = requireKey(key);
    if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).length) throw new BadRequestException({ code: 'INVALID_ORGANIZATION_CRM_INPUT' });
    const context = await organizationCrmContext(this.database, request.honIdentity?.externalSubject, organizationId, schoolId, idempotencyKey,
      'billing.membership_plan.manage');
    return { data: await this.crm.takePlanUpdate(context, planId.toLowerCase()), meta: { requestId: context.requestId, correlationId: context.correlationId } };
  }
}

/** School CRM: whether this location's membership agreement came from the organization, and taking a newer Starting point version. */
@Controller('organizations/:organizationId/schools/:schoolId/membership-agreement')
@UseGuards(HonIdentityGuard)
export class SchoolOrganizationAgreementController {
  constructor(private readonly database: RuntimeDatabaseService, private readonly crm: OrganizationCrmService) {}

  @Get('organization') @UseGuards(OrganizationCrmReadHumanUiGuard)
  @Header('Cache-Control', 'private, no-store') @Header('Referrer-Policy', 'no-referrer')
  async read(@Param('organizationId', new ParseUUIDPipe()) organizationId: string, @Param('schoolId', new ParseUUIDPipe()) schoolId: string,
    @Headers('idempotency-key') key: string | undefined, @Req() request: HonRequest) {
    if (key !== undefined) throw new ConflictException({ code: 'IDEMPOTENCY_KEY_NOT_ACCEPTED' });
    noSelectors(request);
    const context = await organizationCrmContext(this.database, request.honIdentity?.externalSubject, organizationId, schoolId, '', 'membership.agreement.manage');
    return { data: await this.crm.schoolAgreement(context), meta: { requestId: context.requestId } };
  }

  @Post('organization/:itemId/take-update') @HttpCode(HttpStatus.OK) @UseGuards(OrganizationAgreementTakeUpdateHumanUiGuard)
  @Header('Cache-Control', 'private, no-store')
  async take(@Param('organizationId', new ParseUUIDPipe()) organizationId: string, @Param('schoolId', new ParseUUIDPipe()) schoolId: string,
    @Param('itemId', new ParseUUIDPipe()) itemId: string, @Headers('idempotency-key') key: string, @Body() body: unknown, @Req() request: HonRequest) {
    noSelectors(request);
    const idempotencyKey = requireKey(key);
    if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).length) throw new BadRequestException({ code: 'INVALID_ORGANIZATION_CRM_INPUT' });
    const context = await organizationCrmContext(this.database, request.honIdentity?.externalSubject, organizationId, schoolId, idempotencyKey,
      'membership.agreement.manage');
    return { data: await this.crm.takeAgreementUpdate(context, itemId.toLowerCase()), meta: { requestId: context.requestId, correlationId: context.correlationId } };
  }
}

/** School CRM: which rank setup programs (belt charts) here came from the organization, and taking a newer Starting point version. */
@Controller('organizations/:organizationId/schools/:schoolId/rank-setup')
@UseGuards(HonIdentityGuard)
export class SchoolOrganizationRankChartsController {
  constructor(private readonly database: RuntimeDatabaseService, private readonly crm: OrganizationCrmService) {}

  @Get('organization') @UseGuards(OrganizationCrmReadHumanUiGuard)
  @Header('Cache-Control', 'private, no-store') @Header('Referrer-Policy', 'no-referrer')
  async read(@Param('organizationId', new ParseUUIDPipe()) organizationId: string, @Param('schoolId', new ParseUUIDPipe()) schoolId: string,
    @Headers('idempotency-key') key: string | undefined, @Req() request: HonRequest) {
    if (key !== undefined) throw new ConflictException({ code: 'IDEMPOTENCY_KEY_NOT_ACCEPTED' });
    noSelectors(request);
    const context = await organizationCrmContext(this.database, request.honIdentity?.externalSubject, organizationId, schoolId, '', 'curriculum.manage');
    return { data: await this.crm.schoolRankCharts(context), meta: { requestId: context.requestId } };
  }

  @Post('programs/:curriculumId/take-organization-update') @HttpCode(HttpStatus.OK) @UseGuards(OrganizationRankChartTakeUpdateHumanUiGuard)
  @Header('Cache-Control', 'private, no-store')
  async take(@Param('organizationId', new ParseUUIDPipe()) organizationId: string, @Param('schoolId', new ParseUUIDPipe()) schoolId: string,
    @Param('curriculumId', new ParseUUIDPipe()) curriculumId: string, @Headers('idempotency-key') key: string, @Body() body: unknown, @Req() request: HonRequest) {
    noSelectors(request);
    const idempotencyKey = requireKey(key);
    if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).length) throw new BadRequestException({ code: 'INVALID_ORGANIZATION_CRM_INPUT' });
    const context = await organizationCrmContext(this.database, request.honIdentity?.externalSubject, organizationId, schoolId, idempotencyKey, 'curriculum.manage');
    return { data: await this.crm.takeRankChartUpdate(context, curriculumId.toLowerCase()), meta: { requestId: context.requestId, correlationId: context.correlationId } };
  }
}

/**
 * School CRM (0752, 0753): what the organization sends to this location (its brand kit, text and email templates, announcements,
 * social posts with any suggested boost, and designs), for the "From your organization" badges, and taking a newer Starting point
 * template or design version.
 */
@Controller('organizations/:organizationId/schools/:schoolId/organization-marketing')
@UseGuards(HonIdentityGuard)
export class SchoolOrganizationMarketingController {
  constructor(private readonly database: RuntimeDatabaseService, private readonly crm: OrganizationCrmService) {}

  @Get() @UseGuards(OrganizationCrmReadHumanUiGuard)
  @Header('Cache-Control', 'private, no-store') @Header('Referrer-Policy', 'no-referrer')
  async read(@Param('organizationId', new ParseUUIDPipe()) organizationId: string, @Param('schoolId', new ParseUUIDPipe()) schoolId: string,
    @Headers('idempotency-key') key: string | undefined, @Req() request: HonRequest) {
    if (key !== undefined) throw new ConflictException({ code: 'IDEMPOTENCY_KEY_NOT_ACCEPTED' });
    noSelectors(request);
    const context = await organizationCrmContext(this.database, request.honIdentity?.externalSubject, organizationId, schoolId, '', 'school.view');
    return { data: await this.crm.schoolMarketing(context), meta: { requestId: context.requestId } };
  }

  @Post('templates/:templateId/take-update') @HttpCode(HttpStatus.OK) @UseGuards(OrganizationTemplateTakeUpdateHumanUiGuard)
  @Header('Cache-Control', 'private, no-store')
  async take(@Param('organizationId', new ParseUUIDPipe()) organizationId: string, @Param('schoolId', new ParseUUIDPipe()) schoolId: string,
    @Param('templateId', new ParseUUIDPipe()) templateId: string, @Headers('idempotency-key') key: string, @Body() body: unknown, @Req() request: HonRequest) {
    noSelectors(request);
    const idempotencyKey = requireKey(key);
    if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).length) throw new BadRequestException({ code: 'INVALID_ORGANIZATION_CRM_INPUT' });
    const context = await organizationCrmContext(this.database, request.honIdentity?.externalSubject, organizationId, schoolId, idempotencyKey,
      'communication.template.manage');
    return { data: await this.crm.takeTemplateUpdate(context, templateId.toLowerCase()), meta: { requestId: context.requestId, correlationId: context.correlationId } };
  }

  /** 0753: take the organization's newest version of a Starting point design (needs creative.design.manage here). */
  @Post('designs/:designId/take-update') @HttpCode(HttpStatus.OK) @UseGuards(OrganizationDesignTakeUpdateHumanUiGuard)
  @Header('Cache-Control', 'private, no-store')
  async takeDesign(@Param('organizationId', new ParseUUIDPipe()) organizationId: string, @Param('schoolId', new ParseUUIDPipe()) schoolId: string,
    @Param('designId', new ParseUUIDPipe()) designId: string, @Headers('idempotency-key') key: string, @Body() body: unknown, @Req() request: HonRequest) {
    noSelectors(request);
    const idempotencyKey = requireKey(key);
    if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).length) throw new BadRequestException({ code: 'INVALID_ORGANIZATION_CRM_INPUT' });
    const context = await organizationCrmContext(this.database, request.honIdentity?.externalSubject, organizationId, schoolId, idempotencyKey,
      'creative.design.manage');
    return { data: await this.crm.takeDesignUpdate(context, designId.toLowerCase()), meta: { requestId: context.requestId, correlationId: context.correlationId } };
  }
}

/**
 * School CRM (0754): what the organization sends to this location's AI team (training cards and reply rules) and its lead forms,
 * for the "From your organization" badges, and taking a newer Starting point card or set of reply rules.
 */
@Controller('organizations/:organizationId/schools/:schoolId/organization-ai')
@UseGuards(HonIdentityGuard)
export class SchoolOrganizationAiController {
  constructor(private readonly database: RuntimeDatabaseService, private readonly crm: OrganizationCrmService) {}

  @Get() @UseGuards(OrganizationCrmReadHumanUiGuard)
  @Header('Cache-Control', 'private, no-store') @Header('Referrer-Policy', 'no-referrer')
  async read(@Param('organizationId', new ParseUUIDPipe()) organizationId: string, @Param('schoolId', new ParseUUIDPipe()) schoolId: string,
    @Headers('idempotency-key') key: string | undefined, @Req() request: HonRequest) {
    if (key !== undefined) throw new ConflictException({ code: 'IDEMPOTENCY_KEY_NOT_ACCEPTED' });
    noSelectors(request);
    const context = await organizationCrmContext(this.database, request.honIdentity?.externalSubject, organizationId, schoolId, '', 'school.view');
    return { data: await this.crm.schoolAi(context), meta: { requestId: context.requestId } };
  }

  /** Take the organization's newest version of a Starting point AI card or reply rules (needs conversation.ai.configure here). */
  @Post('items/:itemId/take-update') @HttpCode(HttpStatus.OK) @UseGuards(OrganizationAiTakeUpdateHumanUiGuard)
  @Header('Cache-Control', 'private, no-store')
  async take(@Param('organizationId', new ParseUUIDPipe()) organizationId: string, @Param('schoolId', new ParseUUIDPipe()) schoolId: string,
    @Param('itemId', new ParseUUIDPipe()) itemId: string, @Headers('idempotency-key') key: string, @Body() body: unknown, @Req() request: HonRequest) {
    noSelectors(request);
    const idempotencyKey = requireKey(key);
    if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).length) throw new BadRequestException({ code: 'INVALID_ORGANIZATION_CRM_INPUT' });
    const context = await organizationCrmContext(this.database, request.honIdentity?.externalSubject, organizationId, schoolId, idempotencyKey,
      'conversation.ai.configure');
    return { data: await this.crm.takeAiUpdate(context, itemId.toLowerCase()), meta: { requestId: context.requestId, correlationId: context.correlationId } };
  }
}
