import { BadRequestException, ConflictException, Controller, ForbiddenException, Get, Header, Headers, Injectable, Param, ParseUUIDPipe, Query, Req, UseGuards } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { HonIdentityGuard } from '../foundation/hon-identity.guard.js';
import type { HonRequest } from '../foundation/hon-identity.service.js';
import { RuntimeDatabaseService } from '../foundation/runtime-database.service.js';
import { MembershipActivationHumanUiGuard } from '../billing/membership-activation-human-ui.guard.js';
import { SchoolReportsService } from './school-reports.service.js';

/** R1 (0331): the school reports read is its own same-origin browser read. */
@Injectable()
export class SchoolReportsHumanUiGuard extends MembershipActivationHumanUiGuard {
  protected override readonly command: string = 'reporting.school-reports';
}

/**
 * R1 (0331): month by month attendance, enrollment, retention and revenue for one school. Route identifiers are never
 * authority: the scope is resolved from the verified session and the database function re-proves reporting.view.
 */
@Controller('organizations/:organizationId/schools/:schoolId/reports/monthly')
@UseGuards(HonIdentityGuard, SchoolReportsHumanUiGuard)
export class SchoolReportsController {
  constructor(private readonly database: RuntimeDatabaseService, private readonly reports: SchoolReportsService) {}

  @Get()
  @Header('Cache-Control', 'private, no-store')
  @Header('Referrer-Policy', 'no-referrer')
  async read(@Param('organizationId', new ParseUUIDPipe()) organizationId: string, @Param('schoolId', new ParseUUIDPipe()) schoolId: string,
    @Headers('idempotency-key') idempotencyKey: string | undefined, @Query() query: Record<string, unknown>, @Req() request: HonRequest) {
    const { context, input } = await this.context(organizationId, schoolId, idempotencyKey, query, request);
    return { data: await this.reports.read(context, input), meta: { requestId: context.requestId, correlationId: context.correlationId } };
  }

  /** R2 (0332): every location of this organization where the same person may see reports, read from the school in use. */
  @Get('locations')
  @Header('Cache-Control', 'private, no-store')
  @Header('Referrer-Policy', 'no-referrer')
  async locations(@Param('organizationId', new ParseUUIDPipe()) organizationId: string, @Param('schoolId', new ParseUUIDPipe()) schoolId: string,
    @Headers('idempotency-key') idempotencyKey: string | undefined, @Query() query: Record<string, unknown>, @Req() request: HonRequest) {
    const { context, input } = await this.context(organizationId, schoolId, idempotencyKey, query, request);
    return { data: await this.reports.readLocations(context, input), meta: { requestId: context.requestId, correlationId: context.correlationId } };
  }

  private async context(organizationId: string, schoolId: string, idempotencyKey: string | undefined, query: Record<string, unknown>, request: HonRequest) {
    if (idempotencyKey !== undefined) throw new ConflictException({ code: 'IDEMPOTENCY_KEY_NOT_ACCEPTED' });
    if (Object.keys(query ?? {}).some(key => key !== 'months') || Object.values(query ?? {}).some(value => typeof value !== 'string')) {
      throw new BadRequestException({ code: 'VALIDATION_FAILED' });
    }
    const identity = request.honIdentity;
    if (!identity) throw new ForbiddenException('HON identity context is missing.');
    const scope = await this.database.resolveAuthorizedScope(identity.externalSubject, schoolId, 'reporting.view');
    if (!scope || scope.organizationId.toLowerCase() !== organizationId.toLowerCase() || scope.schoolId.toLowerCase() !== schoolId.toLowerCase()) {
      throw new ForbiddenException({ code: 'SCHOOL_REPORTS_FORBIDDEN' });
    }
    const requestId = randomUUID();
    const context = { ...scope, principalType: 'HUMAN_USER' as const, requestId, correlationId: requestId, idempotencyKey: '', source: 'HUMAN_UI' as const,
      externalSubject: identity.externalSubject };
    return { context, input: query.months === undefined ? {} : { months: query.months } };
  }
}

/**
 * R3 (0520): the reports dashboard for one school: a range in school time (?range=THIS_MONTH|LAST_MONTH|D30|D90|M12|ALL),
 * KPI counts against the previous equal range, income over time, belts and open leads by stage. The same authority as the
 * monthly reports: the scope comes from the verified session and the database function re-proves reporting.view.
 */
@Controller('organizations/:organizationId/schools/:schoolId/reports/dashboard')
@UseGuards(HonIdentityGuard, SchoolReportsHumanUiGuard)
export class SchoolReportsDashboardController {
  constructor(private readonly database: RuntimeDatabaseService, private readonly reports: SchoolReportsService) {}

  @Get()
  @Header('Cache-Control', 'private, no-store')
  @Header('Referrer-Policy', 'no-referrer')
  async read(@Param('organizationId', new ParseUUIDPipe()) organizationId: string, @Param('schoolId', new ParseUUIDPipe()) schoolId: string,
    @Headers('idempotency-key') idempotencyKey: string | undefined, @Query() query: Record<string, unknown>, @Req() request: HonRequest) {
    if (idempotencyKey !== undefined) throw new ConflictException({ code: 'IDEMPOTENCY_KEY_NOT_ACCEPTED' });
    if (Object.keys(query ?? {}).some(key => key !== 'range') || Object.values(query ?? {}).some(value => typeof value !== 'string')) {
      throw new BadRequestException({ code: 'VALIDATION_FAILED' });
    }
    const identity = request.honIdentity;
    if (!identity) throw new ForbiddenException('HON identity context is missing.');
    const scope = await this.database.resolveAuthorizedScope(identity.externalSubject, schoolId, 'reporting.view');
    if (!scope || scope.organizationId.toLowerCase() !== organizationId.toLowerCase() || scope.schoolId.toLowerCase() !== schoolId.toLowerCase()) {
      throw new ForbiddenException({ code: 'SCHOOL_REPORTS_FORBIDDEN' });
    }
    const requestId = randomUUID();
    const context = { ...scope, principalType: 'HUMAN_USER' as const, requestId, correlationId: requestId, idempotencyKey: '', source: 'HUMAN_UI' as const,
      externalSubject: identity.externalSubject };
    return { data: await this.reports.readDashboard(context, query.range === undefined ? {} : { range: query.range }),
      meta: { requestId: context.requestId, correlationId: context.correlationId } };
  }
}

/**
 * AR1 (0633): the attendance report for one school (?week=YYYY-MM-DD, ?month=YYYY-MM|ALL). The same authority as the other
 * school reports: the scope comes from the verified session and the database function re-proves reporting.view.
 */
@Controller('organizations/:organizationId/schools/:schoolId/reports/attendance')
@UseGuards(HonIdentityGuard, SchoolReportsHumanUiGuard)
export class AttendanceReportController {
  constructor(private readonly database: RuntimeDatabaseService, private readonly reports: SchoolReportsService) {}

  @Get()
  @Header('Cache-Control', 'private, no-store')
  @Header('Referrer-Policy', 'no-referrer')
  async read(@Param('organizationId', new ParseUUIDPipe()) organizationId: string, @Param('schoolId', new ParseUUIDPipe()) schoolId: string,
    @Headers('idempotency-key') idempotencyKey: string | undefined, @Query() query: Record<string, unknown>, @Req() request: HonRequest) {
    if (idempotencyKey !== undefined) throw new ConflictException({ code: 'IDEMPOTENCY_KEY_NOT_ACCEPTED' });
    if (Object.keys(query ?? {}).some(key => key !== 'week' && key !== 'month') || Object.values(query ?? {}).some(value => typeof value !== 'string')) {
      throw new BadRequestException({ code: 'VALIDATION_FAILED' });
    }
    const identity = request.honIdentity;
    if (!identity) throw new ForbiddenException('HON identity context is missing.');
    const scope = await this.database.resolveAuthorizedScope(identity.externalSubject, schoolId, 'reporting.view');
    if (!scope || scope.organizationId.toLowerCase() !== organizationId.toLowerCase() || scope.schoolId.toLowerCase() !== schoolId.toLowerCase()) {
      throw new ForbiddenException({ code: 'SCHOOL_REPORTS_FORBIDDEN' });
    }
    const requestId = randomUUID();
    const context = { ...scope, principalType: 'HUMAN_USER' as const, requestId, correlationId: requestId, idempotencyKey: '', source: 'HUMAN_UI' as const,
      externalSubject: identity.externalSubject };
    return { data: await this.reports.readAttendance(context, { ...query }), meta: { requestId: context.requestId, correlationId: context.correlationId } };
  }
}

/**
 * CR1 (0765): the campaign-to-revenue report for one school (?days=30|90|180|365). The same authority as the other school
 * reports: the scope comes from the verified session and the database function re-proves reporting.view.
 */
@Controller('organizations/:organizationId/schools/:schoolId/reports/campaign-revenue')
@UseGuards(HonIdentityGuard, SchoolReportsHumanUiGuard)
export class CampaignRevenueReportController {
  constructor(private readonly database: RuntimeDatabaseService, private readonly reports: SchoolReportsService) {}

  @Get()
  @Header('Cache-Control', 'private, no-store')
  @Header('Referrer-Policy', 'no-referrer')
  async read(@Param('organizationId', new ParseUUIDPipe()) organizationId: string, @Param('schoolId', new ParseUUIDPipe()) schoolId: string,
    @Headers('idempotency-key') idempotencyKey: string | undefined, @Query() query: Record<string, unknown>, @Req() request: HonRequest) {
    if (idempotencyKey !== undefined) throw new ConflictException({ code: 'IDEMPOTENCY_KEY_NOT_ACCEPTED' });
    if (Object.keys(query ?? {}).some(key => key !== 'days') || Object.values(query ?? {}).some(value => typeof value !== 'string')) {
      throw new BadRequestException({ code: 'VALIDATION_FAILED' });
    }
    const identity = request.honIdentity;
    if (!identity) throw new ForbiddenException('HON identity context is missing.');
    const scope = await this.database.resolveAuthorizedScope(identity.externalSubject, schoolId, 'reporting.view');
    if (!scope || scope.organizationId.toLowerCase() !== organizationId.toLowerCase() || scope.schoolId.toLowerCase() !== schoolId.toLowerCase()) {
      throw new ForbiddenException({ code: 'SCHOOL_REPORTS_FORBIDDEN' });
    }
    const requestId = randomUUID();
    const context = { ...scope, principalType: 'HUMAN_USER' as const, requestId, correlationId: requestId, idempotencyKey: '', source: 'HUMAN_UI' as const,
      externalSubject: identity.externalSubject };
    return { data: await this.reports.readCampaignRevenue(context, { ...query }), meta: { requestId: context.requestId, correlationId: context.correlationId } };
  }
}

/**
 * 0822: the lead funnel report for one school (?days=30|90|180|365). The same authority as the other school
 * reports: the scope comes from the verified session and the database function re-proves reporting.view.
 */
@Controller('organizations/:organizationId/schools/:schoolId/reports/lead-funnel')
@UseGuards(HonIdentityGuard, SchoolReportsHumanUiGuard)
export class LeadFunnelReportController {
  constructor(private readonly database: RuntimeDatabaseService, private readonly reports: SchoolReportsService) {}

  @Get()
  @Header('Cache-Control', 'private, no-store')
  @Header('Referrer-Policy', 'no-referrer')
  async read(@Param('organizationId', new ParseUUIDPipe()) organizationId: string, @Param('schoolId', new ParseUUIDPipe()) schoolId: string,
    @Headers('idempotency-key') idempotencyKey: string | undefined, @Query() query: Record<string, unknown>, @Req() request: HonRequest) {
    if (idempotencyKey !== undefined) throw new ConflictException({ code: 'IDEMPOTENCY_KEY_NOT_ACCEPTED' });
    if (Object.keys(query ?? {}).some(key => key !== 'days') || Object.values(query ?? {}).some(value => typeof value !== 'string')) {
      throw new BadRequestException({ code: 'VALIDATION_FAILED' });
    }
    const identity = request.honIdentity;
    if (!identity) throw new ForbiddenException('HON identity context is missing.');
    const scope = await this.database.resolveAuthorizedScope(identity.externalSubject, schoolId, 'reporting.view');
    if (!scope || scope.organizationId.toLowerCase() !== organizationId.toLowerCase() || scope.schoolId.toLowerCase() !== schoolId.toLowerCase()) {
      throw new ForbiddenException({ code: 'SCHOOL_REPORTS_FORBIDDEN' });
    }
    const requestId = randomUUID();
    const context = { ...scope, principalType: 'HUMAN_USER' as const, requestId, correlationId: requestId, idempotencyKey: '', source: 'HUMAN_UI' as const,
      externalSubject: identity.externalSubject };
    return { data: await this.reports.readLeadFunnel(context, { ...query }), meta: { requestId: context.requestId, correlationId: context.correlationId } };
  }
}
