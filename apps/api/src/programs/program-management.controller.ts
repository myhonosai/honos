import { Body, Controller, ForbiddenException, Get, Headers, HttpCode, HttpStatus, Param, ParseUUIDPipe, Post, Req, Res, UseGuards } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { Response } from 'express';
import { validateProgramVersionInput, validateReorderProgramsInput, validateUpdateProgramInput, type CommandContext } from '@hon/contracts';
import { HonIdentityGuard } from '../foundation/hon-identity.guard.js';
import type { HonRequest } from '../foundation/hon-identity.service.js';
import { RuntimeDatabaseService } from '../foundation/runtime-database.service.js';
import { ProgramArchiveGuard, ProgramReorderGuard, ProgramRestoreGuard, ProgramUpdateGuard } from './program-human-ui.guard.js';
import { ProgramManagementService } from './program-management.service.js';

/** Calendar settings → Programs. Every route needs program.manage at the school in the path; nothing else grants it. */
@Controller('organizations/:organizationId/schools/:schoolId/programs')
@UseGuards(HonIdentityGuard)
export class ProgramManagementController {
  constructor(private readonly database: RuntimeDatabaseService, private readonly programs: ProgramManagementService) {}

  @Get()
  async list(
    @Param('organizationId', new ParseUUIDPipe()) organizationId: string,
    @Param('schoolId', new ParseUUIDPipe()) schoolId: string,
    @Req() request: HonRequest,
    @Res({ passthrough: true }) response: Response,
  ) {
    response.setHeader('Cache-Control', 'private, no-store');
    const context = await this.context(request, organizationId, schoolId, randomUUID());
    return { data: await this.programs.list(context), meta: { requestId: context.requestId } };
  }

  /** The school's active programs in their new order; every program list and picker follows it. */
  @Post('reorder') @HttpCode(HttpStatus.OK) @UseGuards(ProgramReorderGuard)
  async reorder(
    @Param('organizationId', new ParseUUIDPipe()) organizationId: string, @Param('schoolId', new ParseUUIDPipe()) schoolId: string,
    @Headers('idempotency-key') key: string, @Body() body: unknown, @Req() request: HonRequest,
  ) {
    const context = await this.context(request, organizationId, schoolId, key);
    const result = await this.programs.reorder(context, validateReorderProgramsInput(body));
    return { data: result.list, meta: { requestId: context.requestId, correlationId: context.correlationId, replayed: result.replayed } };
  }

  @Post(':programId/update') @HttpCode(HttpStatus.OK) @UseGuards(ProgramUpdateGuard)
  async update(
    @Param('organizationId', new ParseUUIDPipe()) organizationId: string, @Param('schoolId', new ParseUUIDPipe()) schoolId: string,
    @Param('programId', new ParseUUIDPipe()) programId: string, @Headers('idempotency-key') key: string, @Body() body: unknown, @Req() request: HonRequest,
  ) {
    const context = await this.context(request, organizationId, schoolId, key);
    return this.answer(context, await this.programs.update(context, programId.toLowerCase(), validateUpdateProgramInput(body)));
  }

  @Post(':programId/archive') @HttpCode(HttpStatus.OK) @UseGuards(ProgramArchiveGuard)
  async archive(
    @Param('organizationId', new ParseUUIDPipe()) organizationId: string, @Param('schoolId', new ParseUUIDPipe()) schoolId: string,
    @Param('programId', new ParseUUIDPipe()) programId: string, @Headers('idempotency-key') key: string, @Body() body: unknown, @Req() request: HonRequest,
  ) {
    const context = await this.context(request, organizationId, schoolId, key);
    return this.answer(context, await this.programs.archive(context, programId.toLowerCase(), validateProgramVersionInput(body)));
  }

  @Post(':programId/restore') @HttpCode(HttpStatus.OK) @UseGuards(ProgramRestoreGuard)
  async restore(
    @Param('organizationId', new ParseUUIDPipe()) organizationId: string, @Param('schoolId', new ParseUUIDPipe()) schoolId: string,
    @Param('programId', new ParseUUIDPipe()) programId: string, @Headers('idempotency-key') key: string, @Body() body: unknown, @Req() request: HonRequest,
  ) {
    const context = await this.context(request, organizationId, schoolId, key);
    return this.answer(context, await this.programs.restore(context, programId.toLowerCase(), validateProgramVersionInput(body)));
  }

  private answer(context: CommandContext, result: { program: unknown; replayed: boolean }) {
    return { data: result.program, meta: { requestId: context.requestId, correlationId: context.correlationId, replayed: result.replayed } };
  }

  private async context(request: HonRequest, organizationId: string, schoolId: string, idempotencyKey: string): Promise<CommandContext> {
    const identity = request.honIdentity;
    if (!identity) throw new ForbiddenException('HON identity context is missing.');
    const scope = await this.database.resolveAuthorizedScope(identity.externalSubject, schoolId, 'program.manage');
    if (!scope || scope.organizationId !== organizationId || scope.schoolId !== schoolId) {
      throw new ForbiddenException('HON program management is not authorized for this school.');
    }
    const requestId = randomUUID();
    return {
      organizationId: scope.organizationId, schoolId: scope.schoolId, principalId: scope.principalId, principalType: 'HUMAN_USER',
      requestId, correlationId: requestId, idempotencyKey, source: 'HUMAN_UI',
    };
  }
}
