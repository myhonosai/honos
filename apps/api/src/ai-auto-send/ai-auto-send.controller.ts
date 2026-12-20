import { BadRequestException, Body, ConflictException, Controller, ForbiddenException, Get, Header, Headers, HttpCode, HttpStatus, Injectable, Param, ParseUUIDPipe, Post, Req, UseGuards } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { AI_AUTO_SEND_READ_COMMAND, AI_AUTO_SEND_SET_COMMAND } from '@hon/contracts';
import { MembershipActivationHumanUiGuard } from '../billing/membership-activation-human-ui.guard.js';
import type { MembershipLifecycleContext } from '../billing/membership.service.js';
import { HonIdentityGuard } from '../foundation/hon-identity.guard.js';
import type { HonRequest } from '../foundation/hon-identity.service.js';
import { RuntimeDatabaseService } from '../foundation/runtime-database.service.js';
import { AiAutoSendService } from './ai-auto-send.service.js';

@Injectable() export class AiAutoSendReadHumanUiGuard extends MembershipActivationHumanUiGuard { protected override readonly command: string = AI_AUTO_SEND_READ_COMMAND; }
@Injectable() export class AiAutoSendSetHumanUiGuard extends MembershipActivationHumanUiGuard { protected override readonly command: string = AI_AUTO_SEND_SET_COMMAND; }

/** Staff who use Chad or Maya may read whether automatic AI sending is on; only the owner (ai.auto_send.configure) changes it. */
const READ_PERMISSIONS = ['ai.auto_send.configure', 'crm.assistant.follow_up_draft', 'retention.review.read'] as const;

@Controller('organizations/:organizationId/schools/:schoolId/ai-auto-send')
@UseGuards(HonIdentityGuard)
export class AiAutoSendController {
  constructor(private readonly database: RuntimeDatabaseService, private readonly service: AiAutoSendService) {}

  @Get() @Header('Cache-Control', 'private, no-store') @Header('Referrer-Policy', 'no-referrer') @UseGuards(AiAutoSendReadHumanUiGuard)
  async read(@Param('organizationId', new ParseUUIDPipe()) o: string, @Param('schoolId', new ParseUUIDPipe()) s: string, @Headers('idempotency-key') k: string | undefined, @Req() r: HonRequest) {
    if (k !== undefined) throw new ConflictException({ code: 'IDEMPOTENCY_KEY_NOT_ACCEPTED' });
    const context = await this.context(r, o, s, '', READ_PERMISSIONS);
    return { data: await this.service.read(context), meta: { requestId: context.requestId } };
  }

  @Post() @HttpCode(HttpStatus.OK) @Header('Cache-Control', 'private, no-store') @Header('Referrer-Policy', 'no-referrer') @UseGuards(AiAutoSendSetHumanUiGuard)
  async set(@Param('organizationId', new ParseUUIDPipe()) o: string, @Param('schoolId', new ParseUUIDPipe()) s: string, @Headers('idempotency-key') k: string | undefined, @Body() input: unknown, @Req() r: HonRequest) {
    const key = k?.trim();
    if (!key || key.length > 200) throw new ConflictException({ code: 'IDEMPOTENCY_KEY_REQUIRED', detail: 'A unique Idempotency-Key header is required.' });
    const context = await this.context(r, o, s, key, ['ai.auto_send.configure']);
    return { data: await this.service.set(context, input), meta: { requestId: context.requestId } };
  }

  private async context(request: HonRequest, organizationId: string, schoolId: string, idempotencyKey: string, permissions: readonly string[]): Promise<MembershipLifecycleContext> {
    const identity = request.honIdentity;
    if (!identity) throw new ForbiddenException('HON identity context is missing.');
    if (Object.keys(request.query ?? {}).length) throw new BadRequestException({ code: 'AI_AUTO_SEND_INVALID' });
    for (const permission of permissions) {
      const scope = await this.database.resolveAuthorizedScope(identity.externalSubject, schoolId, permission);
      if (scope && scope.organizationId === organizationId && scope.schoolId === schoolId) {
        const requestId = randomUUID();
        return { ...scope, principalType: 'HUMAN_USER', requestId, correlationId: requestId, idempotencyKey, source: 'HUMAN_UI', externalSubject: identity.externalSubject };
      }
    }
    throw new ForbiddenException({ code: 'AI_AUTO_SEND_FORBIDDEN', detail: 'Automatic AI sending is not available to you at this school.' });
  }
}
