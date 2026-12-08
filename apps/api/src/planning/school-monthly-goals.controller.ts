import { BadRequestException, Body, ConflictException, Controller, Get, Header, Headers, HttpCode, HttpStatus, Injectable, Param, ParseUUIDPipe, Post, Query, Req, UseGuards } from '@nestjs/common';
import {
  SCHOOL_MONTHLY_GOALS_READ_COMMAND, SCHOOL_MONTHLY_GOALS_SAVE_COMMAND, validateSaveSchoolMonthlyGoal, validateSchoolMonthlyGoalsQuery,
} from '@hon/contracts';
import { HonIdentityGuard } from '../foundation/hon-identity.guard.js';
import type { HonRequest } from '../foundation/hon-identity.service.js';
import { RuntimeDatabaseService } from '../foundation/runtime-database.service.js';
import { MembershipActivationHumanUiGuard } from '../billing/membership-activation-human-ui.guard.js';
import { SchoolMonthlyGoalsService, schoolMonthlyGoalsContext } from './school-monthly-goals.service.js';

const KEY = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function requireKey(key: unknown): string {
  if (typeof key !== 'string' || !KEY.test(key)) throw new ConflictException({ code: 'IDEMPOTENCY_KEY_REQUIRED' });
  return key.toLowerCase();
}

/** The monthly goals read and save are each their own same-origin browser command. */
@Injectable() export class SchoolMonthlyGoalsReadHumanUiGuard extends MembershipActivationHumanUiGuard {
  protected override readonly command: string = SCHOOL_MONTHLY_GOALS_READ_COMMAND;
}
@Injectable() export class SchoolMonthlyGoalsSaveHumanUiGuard extends MembershipActivationHumanUiGuard {
  protected override readonly command: string = SCHOOL_MONTHLY_GOALS_SAVE_COMMAND;
}

/**
 * Monthly goals card on School Home (0767): revenue, appointments, renewals and upgrades goals for a month with pace.
 * reporting.view to read; saving also needs planning.revenue.manage, which the database checks. HUMAN_UI only.
 */
@Controller('organizations/:organizationId/schools/:schoolId/planning/monthly-goals')
@UseGuards(HonIdentityGuard)
export class SchoolMonthlyGoalsController {
  constructor(private readonly database: RuntimeDatabaseService, private readonly goals: SchoolMonthlyGoalsService) {}

  @Get() @UseGuards(SchoolMonthlyGoalsReadHumanUiGuard)
  @Header('Cache-Control', 'private, no-store') @Header('Referrer-Policy', 'no-referrer')
  async read(@Param('organizationId', new ParseUUIDPipe()) organizationId: string, @Param('schoolId', new ParseUUIDPipe()) schoolId: string,
    @Headers('idempotency-key') key: string | undefined, @Query() query: Record<string, unknown>, @Req() request: HonRequest) {
    if (key !== undefined) throw new ConflictException({ code: 'IDEMPOTENCY_KEY_NOT_ACCEPTED' });
    let input: { month?: string };
    try { input = validateSchoolMonthlyGoalsQuery({ ...(query ?? {}) }); } catch { throw new BadRequestException({ code: 'VALIDATION_FAILED' }); }
    const context = await schoolMonthlyGoalsContext(this.database, request.honIdentity?.externalSubject, organizationId, schoolId, '');
    return { data: await this.goals.read(context, input), meta: { requestId: context.requestId } };
  }

  @Post() @HttpCode(HttpStatus.OK) @UseGuards(SchoolMonthlyGoalsSaveHumanUiGuard)
  @Header('Cache-Control', 'private, no-store')
  async save(@Param('organizationId', new ParseUUIDPipe()) organizationId: string, @Param('schoolId', new ParseUUIDPipe()) schoolId: string,
    @Headers('idempotency-key') key: string, @Body() body: unknown, @Req() request: HonRequest) {
    if (Object.keys(request.query ?? {}).length || request.originalUrl?.includes('?')) throw new BadRequestException({ code: 'SELECTORS_NOT_ACCEPTED' });
    const idempotencyKey = requireKey(key);
    let input;
    try { input = validateSaveSchoolMonthlyGoal(body); } catch { throw new BadRequestException({ code: 'VALIDATION_FAILED' }); }
    const context = await schoolMonthlyGoalsContext(this.database, request.honIdentity?.externalSubject, organizationId, schoolId, idempotencyKey);
    const result = await this.goals.save(context, input);
    return { data: result, meta: { requestId: context.requestId, correlationId: context.correlationId, replayed: result.replayed } };
  }
}
