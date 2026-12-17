import {
  Body,
  ConflictException,
  Controller,
  ForbiddenException,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { CommandContext } from '@hon/contracts';
import { HonIdentityGuard } from '../foundation/hon-identity.guard.js';
import type { HonRequest } from '../foundation/hon-identity.service.js';
import { RuntimeDatabaseService } from '../foundation/runtime-database.service.js';
import { TrialAppointmentHumanUiGuard, TrialAppointmentReadGuard } from './trial-appointment-human-ui.guard.js';
import { resolveTrialReadContext } from './trial-appointment.controller.js';
import { TrialAppointmentService } from './trial-appointment.service.js';
import { TrialAppointmentRescheduleService } from './trial-appointment-reschedule.service.js';
import { RescheduleTrialAppointmentDto } from './reschedule-trial-appointment.dto.js';
import { crmAccessMeta } from './crm-entitlement.js';

/** Contact card (owner 2026-12-15): move a scheduled trial to a new time. */
@Controller('organizations/:organizationId/schools/:schoolId/crm/appointments')
@UseGuards(TrialAppointmentHumanUiGuard, HonIdentityGuard)
export class TrialAppointmentRescheduleController {
  constructor(
    private readonly database: RuntimeDatabaseService,
    private readonly moves: TrialAppointmentRescheduleService,
  ) {}

  @Post(':appointmentId/reschedule')
  @HttpCode(HttpStatus.OK)
  async reschedule(
    @Param('organizationId', new ParseUUIDPipe()) organizationId: string,
    @Param('schoolId', new ParseUUIDPipe()) schoolId: string,
    @Param('appointmentId', new ParseUUIDPipe()) appointmentId: string,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Body() input: RescheduleTrialAppointmentDto,
    @Req() request: HonRequest,
  ) {
    const key = idempotencyKey?.trim();
    if (!key || key.length > 200) {
      throw new ConflictException({
        code: 'IDEMPOTENCY_KEY_REQUIRED',
        detail: 'A unique Idempotency-Key header of at most 200 characters is required for moving a trial.',
      });
    }
    const identity = request.honIdentity;
    if (!identity) throw new ForbiddenException('HON identity context is missing.');
    // Permission, tenant, school and principal are resolved server-side; route values never grant scope.
    const scope = await this.database.resolveAuthorizedScope(identity.externalSubject, schoolId, 'crm.trial.schedule');
    if (!scope || scope.organizationId !== organizationId || scope.schoolId !== schoolId) {
      throw new ForbiddenException('HON trial rescheduling is not authorized for this school.');
    }
    const requestId = randomUUID();
    const context: CommandContext = {
      organizationId: scope.organizationId,
      schoolId: scope.schoolId,
      principalId: scope.principalId,
      principalType: 'HUMAN_USER',
      requestId,
      correlationId: requestId,
      idempotencyKey: key,
      source: 'HUMAN_UI',
    };
    const result = await this.moves.reschedule(context, appointmentId, input, { externalSubject: identity.externalSubject });
    return { data: result.appointment, meta: { requestId, correlationId: requestId, replayed: result.replayed } };
  }
}

/** Contact card (owner 2026-12-15): one person's appointments with ids and versions, and the lead to book on. */
@Controller('organizations/:organizationId/schools/:schoolId/crm/people')
export class TrialAppointmentPersonController {
  constructor(
    private readonly database: RuntimeDatabaseService,
    private readonly trials: TrialAppointmentService,
  ) {}

  @Get(':personId/trials')
  @UseGuards(TrialAppointmentReadGuard, HonIdentityGuard)
  async listForPerson(
    @Param('organizationId', new ParseUUIDPipe()) organizationId: string,
    @Param('schoolId', new ParseUUIDPipe()) schoolId: string,
    @Param('personId', new ParseUUIDPipe()) personId: string,
    @Req() request: HonRequest,
  ) {
    const context = await resolveTrialReadContext(this.database, request, organizationId, schoolId);
    const { result, access } = await this.trials.listForPerson(context, personId, { externalSubject: request.honIdentity!.externalSubject });
    return { data: result, meta: { requestId: context.requestId, correlationId: context.correlationId, ...crmAccessMeta(access) } };
  }
}
