import {
  BadRequestException, Body, ConflictException, Controller, ForbiddenException, Get, Header, Headers, HttpCode, HttpStatus, NotFoundException,
  Param, ParseUUIDPipe, Post, Query, Req, ServiceUnavailableException, UseGuards,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { SAAS_COMMANDS, SCHOOL_NUMBER_TRANSFER_STATUSES, type SchoolNumberTransferStatus } from '@hon/contracts';
import { HonIdentityGuard } from '../../foundation/hon-identity.guard.js';
import type { HonRequest } from '../../foundation/hon-identity.service.js';
import { RuntimeDatabaseService } from '../../foundation/runtime-database.service.js';
import { SaasCommandGuard, SaasCommandName, SaasReadGuard, SaasReadQuery } from '../../saas-billing/saas-billing.guards.js';
import {
  SchoolNumberReadHumanUiGuard, SchoolNumberTransferCancelHumanUiGuard, SchoolNumberTransferFiledHumanUiGuard, SchoolNumberTransferRequestHumanUiGuard,
} from './school-number.guard.js';
import type { SchoolNumberContext } from './school-number.service.js';
import { SchoolNumberTransferService } from './school-number-transfer.service.js';

const PERMISSION = 'communication.sender.manage';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/** 0743: the school owner's "bring my number" moves. Route ids are never authority; the database re-proves scope. */
@Controller('organizations/:organizationId/schools/:schoolId/communications/numbers/transfers')
@UseGuards(HonIdentityGuard)
export class SchoolNumberTransferController {
  constructor(private readonly database: RuntimeDatabaseService, private readonly transfers: SchoolNumberTransferService) {}

  @Get()
  @Header('Cache-Control', 'private, no-store')
  @Header('Referrer-Policy', 'no-referrer')
  @UseGuards(SchoolNumberReadHumanUiGuard)
  async list(@Param('organizationId', new ParseUUIDPipe()) organizationId: string, @Param('schoolId', new ParseUUIDPipe()) schoolId: string,
    @Headers('idempotency-key') idempotencyKey: string | undefined, @Req() request: HonRequest) {
    if (idempotencyKey !== undefined) throw new ConflictException({ code: 'IDEMPOTENCY_KEY_NOT_ACCEPTED' });
    if (Object.keys(request.query ?? {}).length) throw new BadRequestException({ code: 'INVALID_NUMBER_TRANSFER' });
    const context = await this.context(request, organizationId, schoolId, '');
    return { data: { transfers: await this.transfers.list(context) }, meta: { requestId: context.requestId } };
  }

  @Post()
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'private, no-store')
  @Header('Referrer-Policy', 'no-referrer')
  @UseGuards(SchoolNumberTransferRequestHumanUiGuard)
  async request(@Param('organizationId', new ParseUUIDPipe()) organizationId: string, @Param('schoolId', new ParseUUIDPipe()) schoolId: string,
    @Headers('idempotency-key') idempotencyKey: string | undefined, @Body() body: unknown, @Req() request: HonRequest) {
    if (Object.keys(request.query ?? {}).length) throw new BadRequestException({ code: 'INVALID_NUMBER_TRANSFER' });
    const context = await this.context(request, organizationId, schoolId, this.key(idempotencyKey));
    return { data: await this.transfers.request(context, body), meta: { requestId: context.requestId } };
  }

  @Post(':transferId/cancel')
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'private, no-store')
  @Header('Referrer-Policy', 'no-referrer')
  @UseGuards(SchoolNumberTransferCancelHumanUiGuard)
  async cancel(@Param('organizationId', new ParseUUIDPipe()) organizationId: string, @Param('schoolId', new ParseUUIDPipe()) schoolId: string,
    @Param('transferId', new ParseUUIDPipe()) transferId: string, @Headers('idempotency-key') idempotencyKey: string | undefined, @Body() body: unknown, @Req() request: HonRequest) {
    if (Object.keys(request.query ?? {}).length) throw new BadRequestException({ code: 'INVALID_NUMBER_TRANSFER' });
    const context = await this.context(request, organizationId, schoolId, this.key(idempotencyKey));
    return { data: await this.transfers.cancel(context, transferId, body), meta: { requestId: context.requestId } };
  }

  @Post(':transferId/filed')
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'private, no-store')
  @Header('Referrer-Policy', 'no-referrer')
  @UseGuards(SchoolNumberTransferFiledHumanUiGuard)
  async filed(@Param('organizationId', new ParseUUIDPipe()) organizationId: string, @Param('schoolId', new ParseUUIDPipe()) schoolId: string,
    @Param('transferId', new ParseUUIDPipe()) transferId: string, @Headers('idempotency-key') idempotencyKey: string | undefined, @Body() body: unknown, @Req() request: HonRequest) {
    if (Object.keys(request.query ?? {}).length) throw new BadRequestException({ code: 'INVALID_NUMBER_TRANSFER' });
    const context = await this.context(request, organizationId, schoolId, this.key(idempotencyKey));
    return { data: await this.transfers.markFiled(context, transferId, body), meta: { requestId: context.requestId } };
  }

  private key(idempotencyKey: string | undefined): string {
    if (!idempotencyKey || !/^[A-Za-z0-9._:-]{8,128}$/.test(idempotencyKey)) throw new BadRequestException({ code: 'IDEMPOTENCY_KEY_REQUIRED' });
    return idempotencyKey;
  }

  private async context(request: HonRequest, organizationId: string, schoolId: string, idempotencyKey: string): Promise<SchoolNumberContext> {
    const identity = request.honIdentity;
    if (!identity) throw new ForbiddenException('HON identity context is missing.');
    const scope = await this.database.resolveAuthorizedScope(identity.externalSubject, schoolId, PERMISSION);
    if (!scope || scope.organizationId !== organizationId || scope.schoolId !== schoolId) throw new ForbiddenException({ code: 'SENDER_MANAGE_FORBIDDEN' });
    const requestId = randomUUID();
    return { ...scope, principalType: 'HUMAN_USER', requestId, correlationId: requestId, idempotencyKey, source: 'HUMAN_UI', externalSubject: identity.externalSubject };
  }
}

/**
 * 0743: HQ sees every school's number moves. A human HQ owner approves or rejects each request, records HON's own
 * support ticket once filed from HON's Twilio account, or gives up a move Twilio will not make (with a reason).
 */
@Controller('hq/saas/school-number-transfers')
@UseGuards(HonIdentityGuard)
export class SchoolNumberTransferHqController {
  constructor(private readonly database: RuntimeDatabaseService) {}

  @Get() @UseGuards(SaasReadGuard) @SaasReadQuery(['status'])
  async list(@Req() req: HonRequest, @Query('status') status?: string) {
    if (!req.honIdentity) throw new ForbiddenException({ code: 'SAAS_FORBIDDEN' });
    if (status !== undefined && !SCHOOL_NUMBER_TRANSFER_STATUSES.includes(status as SchoolNumberTransferStatus)) throw new BadRequestException({ code: 'INVALID_SAAS_INPUT' });
    try {
      return { data: await this.database.callSaasBilling('readHqSchoolNumberTransfers', [req.honIdentity.externalSubject, status ?? null]) };
    } catch (error) { return hqError(error); }
  }

  @Post(':transferId/decision') @HttpCode(200) @UseGuards(SaasCommandGuard) @SaasCommandName(SAAS_COMMANDS.decideSchoolNumberTransfer)
  async decide(@Req() req: HonRequest, @Param('transferId') transferId: string, @Body() body: unknown) {
    if (!req.honIdentity) throw new ForbiddenException({ code: 'SAAS_FORBIDDEN' });
    if (!UUID.test(transferId)) throw new BadRequestException({ code: 'INVALID_SAAS_INPUT' });
    const input = validateTransferDecision(body);
    try {
      return { data: await this.database.callSaasBilling('decideSchoolNumberTransfer', [req.honIdentity.externalSubject, transferId, input.decision,
        input.note ?? null, String(input.expectedVersion)]) };
    } catch (error) { return hqError(error); }
  }

  @Post(':transferId/update') @HttpCode(200) @UseGuards(SaasCommandGuard) @SaasCommandName(SAAS_COMMANDS.updateSchoolNumberTransfer)
  async update(@Req() req: HonRequest, @Param('transferId') transferId: string, @Body() body: unknown) {
    if (!req.honIdentity) throw new ForbiddenException({ code: 'SAAS_FORBIDDEN' });
    if (!UUID.test(transferId)) throw new BadRequestException({ code: 'INVALID_SAAS_INPUT' });
    const input = validateTransferUpdate(body);
    try {
      return { data: await this.database.callSaasBilling('updateSchoolNumberTransfer', [req.honIdentity.externalSubject, transferId, input.action,
        input.value, String(input.expectedVersion)]) };
    } catch (error) { return hqError(error); }
  }
}

export function validateTransferDecision(body: unknown): { decision: 'APPROVE' | 'REJECT'; note?: string; expectedVersion: number } {
  const input = body as Record<string, unknown> | null;
  if (!input || typeof input !== 'object' || Array.isArray(input)
    || Object.keys(input).some((key) => !['decision', 'note', 'expectedVersion'].includes(key))
    || (input.decision !== 'APPROVE' && input.decision !== 'REJECT')
    || (input.note !== undefined && (typeof input.note !== 'string' || input.note.trim().length < 1 || input.note.length > 500))
    || !Number.isSafeInteger(input.expectedVersion) || (input.expectedVersion as number) < 1) {
    throw new BadRequestException({ code: 'INVALID_SAAS_INPUT' });
  }
  if (input.decision === 'REJECT' && input.note === undefined) throw new BadRequestException({ code: 'REJECTION_NOTE_REQUIRED' });
  return { decision: input.decision, expectedVersion: input.expectedVersion as number, ...(input.note === undefined ? {} : { note: (input.note as string).trim() }) };
}

/** FILED: HON's Twilio Support ticket number. GIVE_UP: why the move will not happen, shown to the owner. */
export function validateTransferUpdate(body: unknown): { action: 'FILED' | 'GIVE_UP'; value: string; expectedVersion: number } {
  const input = body as Record<string, unknown> | null;
  if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).sort().join(',') !== 'action,expectedVersion,value'
    || (input.action !== 'FILED' && input.action !== 'GIVE_UP') || typeof input.value !== 'string'
    || (input.action === 'FILED' && !/^[A-Za-z0-9#-]{1,40}$/.test(input.value.trim()))
    || (input.action === 'GIVE_UP' && (input.value.trim().length < 1 || input.value.length > 500))
    || !Number.isSafeInteger(input.expectedVersion) || (input.expectedVersion as number) < 1) {
    throw new BadRequestException({ code: 'INVALID_SAAS_INPUT' });
  }
  return { action: input.action, value: input.value.trim(), expectedVersion: input.expectedVersion as number };
}

function hqError(error: unknown): never {
  const code = (error as { code?: string })?.code, message = (error as { message?: string })?.message;
  if (code === '42501') throw new ForbiddenException({ code: 'SAAS_FORBIDDEN' });
  if (code === 'P0002') throw new NotFoundException({ code: 'NUMBER_TRANSFER_NOT_FOUND' });
  if (code === '40001') throw new ConflictException({ code: 'VERSION_CONFLICT' });
  if (code === '55000') throw new ConflictException({ code: message === 'NUMBER_TRANSFER_NOT_PENDING' || message === 'NUMBER_TRANSFER_NOT_WAITING' ? message : 'NUMBER_TRANSFER_CONFLICT' });
  if (code === '22023') throw new BadRequestException({ code: 'INVALID_SAAS_INPUT' });
  throw new ServiceUnavailableException({ code: 'SAAS_UNAVAILABLE' });
}
