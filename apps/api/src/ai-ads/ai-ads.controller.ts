import { BadRequestException, Body, ConflictException, Controller, ForbiddenException, Get, Header, Headers, HttpCode, HttpStatus, Injectable, Param, ParseUUIDPipe, Post, Req, UseGuards } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { AI_ADS_ASK_COMMAND, AI_ADS_DISMISS_COMMAND, AI_ADS_LAUNCH_COMMAND, AI_ADS_READ_COMMAND, AI_ADS_SWITCH_COMMAND } from '@hon/contracts';
import { MembershipActivationHumanUiGuard } from '../billing/membership-activation-human-ui.guard.js';
import { HonIdentityGuard } from '../foundation/hon-identity.guard.js';
import type { HonRequest } from '../foundation/hon-identity.service.js';
import { RuntimeDatabaseService } from '../foundation/runtime-database.service.js';
import { AiAdsService, type AiAdsContext } from './ai-ads.service.js';

@Injectable() export class AiAdsReadHumanUiGuard extends MembershipActivationHumanUiGuard { protected override readonly command: string = AI_ADS_READ_COMMAND; }
@Injectable() export class AiAdsSwitchHumanUiGuard extends MembershipActivationHumanUiGuard { protected override readonly command: string = AI_ADS_SWITCH_COMMAND; }
@Injectable() export class AiAdsAskHumanUiGuard extends MembershipActivationHumanUiGuard { protected override readonly command: string = AI_ADS_ASK_COMMAND; }
@Injectable() export class AiAdsLaunchHumanUiGuard extends MembershipActivationHumanUiGuard { protected override readonly command: string = AI_ADS_LAUNCH_COMMAND; }
@Injectable() export class AiAdsDismissHumanUiGuard extends MembershipActivationHumanUiGuard { protected override readonly command: string = AI_ADS_DISMISS_COMMAND; }

const ADS = 'marketing.social.ads';
const CONFIGURE = 'marketing.ads.ai.configure';

/**
 * Marcus runs ads within the owner's cap (0829). Route ids are never authority: scope comes from the verified session and every
 * database call re-proves the person at the session school (ads access to read and ask; the owner-only permission for the cap).
 */
@Controller('organizations/:organizationId/schools/:schoolId/marketing/social/ads/ai')
@UseGuards(HonIdentityGuard)
export class AiAdsController {
  constructor(private readonly database: RuntimeDatabaseService, private readonly service: AiAdsService) {}

  @Get() @Header('Cache-Control', 'private, no-store') @Header('Referrer-Policy', 'no-referrer') @UseGuards(AiAdsReadHumanUiGuard)
  async read(@Param('organizationId', new ParseUUIDPipe()) o: string, @Param('schoolId', new ParseUUIDPipe()) s: string, @Headers('idempotency-key') k: string | undefined, @Req() r: HonRequest) {
    if (k !== undefined) throw new ConflictException({ code: 'IDEMPOTENCY_KEY_NOT_ACCEPTED' });
    const context = await this.context(r, o, s, '', ADS);
    return { data: await this.service.read(context), meta: { requestId: context.requestId } };
  }

  @Post('switch') @HttpCode(HttpStatus.OK) @Header('Cache-Control', 'private, no-store') @Header('Referrer-Policy', 'no-referrer') @UseGuards(AiAdsSwitchHumanUiGuard)
  async setSwitch(@Param('organizationId', new ParseUUIDPipe()) o: string, @Param('schoolId', new ParseUUIDPipe()) s: string, @Headers('idempotency-key') k: string | undefined, @Body() input: unknown, @Req() r: HonRequest) {
    const context = await this.context(r, o, s, this.key(k), CONFIGURE);
    return { data: await this.service.setSwitch(context, input), meta: { requestId: context.requestId } };
  }

  @Post('plans') @HttpCode(HttpStatus.OK) @Header('Cache-Control', 'private, no-store') @Header('Referrer-Policy', 'no-referrer') @UseGuards(AiAdsAskHumanUiGuard)
  async ask(@Param('organizationId', new ParseUUIDPipe()) o: string, @Param('schoolId', new ParseUUIDPipe()) s: string, @Headers('idempotency-key') k: string | undefined, @Body() input: unknown, @Req() r: HonRequest) {
    const context = await this.context(r, o, s, this.key(k), ADS);
    return { data: await this.service.ask(context, input), meta: { requestId: context.requestId } };
  }

  @Post('plans/:planId/launch') @HttpCode(HttpStatus.OK) @Header('Cache-Control', 'private, no-store') @Header('Referrer-Policy', 'no-referrer') @UseGuards(AiAdsLaunchHumanUiGuard)
  async launch(@Param('organizationId', new ParseUUIDPipe()) o: string, @Param('schoolId', new ParseUUIDPipe()) s: string, @Param('planId', new ParseUUIDPipe()) id: string,
    @Headers('idempotency-key') k: string | undefined, @Req() r: HonRequest) {
    const context = await this.context(r, o, s, this.key(k), ADS);
    return { data: await this.service.launch(context, id), meta: { requestId: context.requestId } };
  }

  @Post('plans/:planId/dismiss') @HttpCode(HttpStatus.OK) @Header('Cache-Control', 'private, no-store') @Header('Referrer-Policy', 'no-referrer') @UseGuards(AiAdsDismissHumanUiGuard)
  async dismiss(@Param('organizationId', new ParseUUIDPipe()) o: string, @Param('schoolId', new ParseUUIDPipe()) s: string, @Param('planId', new ParseUUIDPipe()) id: string,
    @Headers('idempotency-key') k: string | undefined, @Req() r: HonRequest) {
    const context = await this.context(r, o, s, this.key(k), ADS);
    return { data: await this.service.dismiss(context, id), meta: { requestId: context.requestId } };
  }

  private key(k: string | undefined): string {
    const key = k?.trim();
    if (!key || key.length > 200) throw new ConflictException({ code: 'IDEMPOTENCY_KEY_REQUIRED', detail: 'A unique Idempotency-Key header is required.' });
    return key;
  }

  private async context(request: HonRequest, organizationId: string, schoolId: string, idempotencyKey: string, permission: string): Promise<AiAdsContext> {
    const identity = request.honIdentity;
    if (!identity) throw new ForbiddenException('HON identity context is missing.');
    if (Object.keys(request.query ?? {}).length) throw new BadRequestException({ code: 'AI_AD_INVALID' });
    const scope = await this.database.resolveAuthorizedScope(identity.externalSubject, schoolId, permission);
    if (!scope || scope.organizationId !== organizationId || scope.schoolId !== schoolId) throw new ForbiddenException({ code: 'AI_ADS_FORBIDDEN' });
    const requestId = randomUUID();
    return { ...scope, principalType: 'HUMAN_USER', requestId, correlationId: requestId, idempotencyKey, source: 'HUMAN_UI', externalSubject: identity.externalSubject };
  }
}
