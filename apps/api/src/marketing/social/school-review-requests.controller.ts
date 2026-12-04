import { BadRequestException, Body, ConflictException, Controller, ForbiddenException, Get, Header, Headers, HttpCode, HttpStatus, Param, ParseUUIDPipe, Post, Put, Req, UseGuards } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { HonIdentityGuard } from '../../foundation/hon-identity.guard.js';
import type { HonRequest } from '../../foundation/hon-identity.service.js';
import { RuntimeDatabaseService } from '../../foundation/runtime-database.service.js';
import { SchoolReviewRequestSendHumanUiGuard, SchoolReviewRequestSettingsHumanUiGuard, SchoolReviewRequestSkipHumanUiGuard, SchoolSocialReadHumanUiGuard } from './school-social.guard.js';
import { SchoolReviewRequestsService } from './school-review-requests.service.js';
import type { SchoolSocialContext } from './school-social.service.js';

const INBOX = 'marketing.social.inbox';

/**
 * Google review requests (0739), under Marketing > Google reviews. Route ids are never authority: scope comes from the
 * verified session and every database call re-proves the person at the session school (settings need
 * marketing.social.manage; sending also needs communication.message.queue).
 */
@Controller('organizations/:organizationId/schools/:schoolId/marketing/review-requests')
@UseGuards(HonIdentityGuard)
export class SchoolReviewRequestsController {
  constructor(private readonly database: RuntimeDatabaseService, private readonly requests: SchoolReviewRequestsService) {}

  @Get()
  @Header('Cache-Control', 'private, no-store')
  @Header('Referrer-Policy', 'no-referrer')
  @UseGuards(SchoolSocialReadHumanUiGuard)
  async read(@Param('organizationId', new ParseUUIDPipe()) organizationId: string, @Param('schoolId', new ParseUUIDPipe()) schoolId: string,
    @Headers('idempotency-key') idempotencyKey: string | undefined, @Req() request: HonRequest) {
    if (Object.keys(request.query ?? {}).length) throw new BadRequestException({ code: 'REVIEW_REQUEST_INVALID' });
    if (idempotencyKey !== undefined) throw new ConflictException({ code: 'IDEMPOTENCY_KEY_NOT_ACCEPTED' });
    const context = await this.context(request, organizationId, schoolId, '');
    return { data: await this.requests.read(context), meta: this.meta(context) };
  }

  @Put('settings')
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'private, no-store')
  @Header('Referrer-Policy', 'no-referrer')
  @UseGuards(SchoolReviewRequestSettingsHumanUiGuard)
  async settings(@Param('organizationId', new ParseUUIDPipe()) organizationId: string, @Param('schoolId', new ParseUUIDPipe()) schoolId: string,
    @Headers('idempotency-key') idempotencyKey: string | undefined, @Body() input: unknown, @Req() request: HonRequest) {
    const context = await this.command(request, organizationId, schoolId, idempotencyKey);
    const { result, replayed } = await this.requests.saveSettings(context, input);
    return { data: result, meta: { ...this.meta(context), replayed } };
  }

  @Post('send')
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'private, no-store')
  @Header('Referrer-Policy', 'no-referrer')
  @UseGuards(SchoolReviewRequestSendHumanUiGuard)
  async send(@Param('organizationId', new ParseUUIDPipe()) organizationId: string, @Param('schoolId', new ParseUUIDPipe()) schoolId: string,
    @Headers('idempotency-key') idempotencyKey: string | undefined, @Body() input: unknown, @Req() request: HonRequest) {
    const context = await this.command(request, organizationId, schoolId, idempotencyKey);
    const { result, replayed } = await this.requests.send(context, input);
    return { data: result, meta: { ...this.meta(context), replayed } };
  }

  @Post('skip')
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'private, no-store')
  @Header('Referrer-Policy', 'no-referrer')
  @UseGuards(SchoolReviewRequestSkipHumanUiGuard)
  async skip(@Param('organizationId', new ParseUUIDPipe()) organizationId: string, @Param('schoolId', new ParseUUIDPipe()) schoolId: string,
    @Headers('idempotency-key') idempotencyKey: string | undefined, @Body() input: unknown, @Req() request: HonRequest) {
    const context = await this.command(request, organizationId, schoolId, idempotencyKey);
    const { result, replayed } = await this.requests.skip(context, input);
    return { data: result, meta: { ...this.meta(context), replayed } };
  }

  private meta(context: SchoolSocialContext) { return { requestId: context.requestId, correlationId: context.correlationId }; }

  private command(request: HonRequest, organizationId: string, schoolId: string, idempotencyKey: string | undefined): Promise<SchoolSocialContext> {
    if (Object.keys(request.query ?? {}).length) throw new BadRequestException({ code: 'REVIEW_REQUEST_INVALID' });
    if (!idempotencyKey || idempotencyKey.length > 200 || idempotencyKey.trim() !== idempotencyKey) throw new BadRequestException({ code: 'IDEMPOTENCY_KEY_REQUIRED' });
    return this.context(request, organizationId, schoolId, idempotencyKey);
  }

  private async context(request: HonRequest, organizationId: string, schoolId: string, idempotencyKey: string): Promise<SchoolSocialContext> {
    const identity = request.honIdentity;
    if (!identity) throw new ForbiddenException('HON identity context is missing.');
    const scope = await this.database.resolveAuthorizedScope(identity.externalSubject, schoolId, INBOX);
    if (!scope || scope.organizationId !== organizationId || scope.schoolId !== schoolId) throw new ForbiddenException({ code: 'SOCIAL_FORBIDDEN' });
    const requestId = randomUUID();
    return { ...scope, principalType: 'HUMAN_USER', requestId, correlationId: requestId, idempotencyKey, source: 'HUMAN_UI', externalSubject: identity.externalSubject };
  }
}
