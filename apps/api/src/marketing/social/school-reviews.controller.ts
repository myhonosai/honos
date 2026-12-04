import { BadRequestException, Body, ConflictException, Controller, ForbiddenException, Get, Header, Headers, HttpCode, HttpStatus, Param, ParseUUIDPipe, Post, Query, Req, UseGuards } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { HonIdentityGuard } from '../../foundation/hon-identity.guard.js';
import type { HonRequest } from '../../foundation/hon-identity.service.js';
import { RuntimeDatabaseService } from '../../foundation/runtime-database.service.js';
import {
  SchoolReviewDraftHumanUiGuard, SchoolReviewReplyHumanUiGuard, SchoolReviewResolveHumanUiGuard, SchoolReviewSyncHumanUiGuard, SchoolSocialReadHumanUiGuard,
} from './school-social.guard.js';
import { SchoolReviewsService } from './school-reviews.service.js';
import type { SchoolSocialContext } from './school-social.service.js';

const INBOX = 'marketing.social.inbox';

/**
 * Google reviews (0734), under Marketing. Route ids are never authority: scope comes from the verified session and every
 * database call re-proves the person with marketing.social.inbox at the session school.
 */
@Controller('organizations/:organizationId/schools/:schoolId/marketing/reviews')
@UseGuards(HonIdentityGuard)
export class SchoolReviewsController {
  constructor(private readonly database: RuntimeDatabaseService, private readonly reviews: SchoolReviewsService) {}

  @Get()
  @Header('Cache-Control', 'private, no-store')
  @Header('Referrer-Policy', 'no-referrer')
  @UseGuards(SchoolSocialReadHumanUiGuard)
  async list(@Param('organizationId', new ParseUUIDPipe()) organizationId: string, @Param('schoolId', new ParseUUIDPipe()) schoolId: string,
    @Query() query: Record<string, unknown>, @Headers('idempotency-key') idempotencyKey: string | undefined, @Req() request: HonRequest) {
    const context = await this.read(request, organizationId, schoolId, idempotencyKey);
    return { data: await this.reviews.list(context, { ...query }), meta: this.meta(context) };
  }

  @Post('sync')
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'private, no-store')
  @Header('Referrer-Policy', 'no-referrer')
  @UseGuards(SchoolReviewSyncHumanUiGuard)
  async sync(@Param('organizationId', new ParseUUIDPipe()) organizationId: string, @Param('schoolId', new ParseUUIDPipe()) schoolId: string,
    @Headers('idempotency-key') idempotencyKey: string | undefined, @Body() input: unknown, @Req() request: HonRequest) {
    if (input !== undefined && input !== null && (typeof input !== 'object' || Array.isArray(input) || Object.keys(input).length)) throw new BadRequestException({ code: 'REVIEW_INVALID' });
    const context = await this.command(request, organizationId, schoolId, idempotencyKey);
    return { data: await this.reviews.sync(context), meta: this.meta(context) };
  }

  @Post(':reviewId/reply')
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'private, no-store')
  @Header('Referrer-Policy', 'no-referrer')
  @UseGuards(SchoolReviewReplyHumanUiGuard)
  async reply(@Param('organizationId', new ParseUUIDPipe()) organizationId: string, @Param('schoolId', new ParseUUIDPipe()) schoolId: string,
    @Param('reviewId', new ParseUUIDPipe()) reviewId: string, @Headers('idempotency-key') idempotencyKey: string | undefined, @Body() input: unknown, @Req() request: HonRequest) {
    const context = await this.command(request, organizationId, schoolId, idempotencyKey);
    const { result, replayed } = await this.reviews.reply(context, reviewId, input);
    return { data: result, meta: { ...this.meta(context), replayed } };
  }

  @Post('replies/:replyId/resolve')
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'private, no-store')
  @Header('Referrer-Policy', 'no-referrer')
  @UseGuards(SchoolReviewResolveHumanUiGuard)
  async resolve(@Param('organizationId', new ParseUUIDPipe()) organizationId: string, @Param('schoolId', new ParseUUIDPipe()) schoolId: string,
    @Param('replyId', new ParseUUIDPipe()) replyId: string, @Headers('idempotency-key') idempotencyKey: string | undefined, @Body() input: unknown, @Req() request: HonRequest) {
    const context = await this.command(request, organizationId, schoolId, idempotencyKey);
    const { result, replayed } = await this.reviews.resolve(context, replyId, input);
    return { data: result, meta: { ...this.meta(context), replayed } };
  }

  @Post(':reviewId/draft')
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'private, no-store')
  @Header('Referrer-Policy', 'no-referrer')
  @UseGuards(SchoolReviewDraftHumanUiGuard)
  async draft(@Param('organizationId', new ParseUUIDPipe()) organizationId: string, @Param('schoolId', new ParseUUIDPipe()) schoolId: string,
    @Param('reviewId', new ParseUUIDPipe()) reviewId: string, @Headers('idempotency-key') idempotencyKey: string | undefined, @Body() input: unknown, @Req() request: HonRequest) {
    const context = await this.command(request, organizationId, schoolId, idempotencyKey);
    return { data: await this.reviews.draft(context, reviewId, input ?? {}), meta: this.meta(context) };
  }

  @Get('drafts/:draftId')
  @Header('Cache-Control', 'private, no-store')
  @Header('Referrer-Policy', 'no-referrer')
  @UseGuards(SchoolSocialReadHumanUiGuard)
  async readDraft(@Param('organizationId', new ParseUUIDPipe()) organizationId: string, @Param('schoolId', new ParseUUIDPipe()) schoolId: string,
    @Param('draftId', new ParseUUIDPipe()) draftId: string, @Headers('idempotency-key') idempotencyKey: string | undefined, @Req() request: HonRequest) {
    if (Object.keys(request.query ?? {}).length) throw new BadRequestException({ code: 'REVIEW_INVALID' });
    const context = await this.read(request, organizationId, schoolId, idempotencyKey);
    return { data: await this.reviews.readDraft(context, draftId.toLowerCase()), meta: this.meta(context) };
  }

  @Post('drafts/:draftId/close')
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'private, no-store')
  @Header('Referrer-Policy', 'no-referrer')
  @UseGuards(SchoolReviewDraftHumanUiGuard)
  async closeDraft(@Param('organizationId', new ParseUUIDPipe()) organizationId: string, @Param('schoolId', new ParseUUIDPipe()) schoolId: string,
    @Param('draftId', new ParseUUIDPipe()) draftId: string, @Headers('idempotency-key') idempotencyKey: string | undefined, @Body() input: unknown, @Req() request: HonRequest) {
    const status = input && typeof input === 'object' && !Array.isArray(input) && Object.keys(input).join(',') === 'status' ? (input as { status: unknown }).status : null;
    if (status !== 'APPLIED' && status !== 'DISMISSED') throw new BadRequestException({ code: 'REVIEW_DRAFT_INVALID' });
    const context = await this.command(request, organizationId, schoolId, idempotencyKey);
    return { data: await this.reviews.closeDraft(context, draftId.toLowerCase(), status), meta: this.meta(context) };
  }

  private meta(context: SchoolSocialContext) { return { requestId: context.requestId, correlationId: context.correlationId }; }

  private read(request: HonRequest, organizationId: string, schoolId: string, idempotencyKey: string | undefined): Promise<SchoolSocialContext> {
    if (idempotencyKey !== undefined) throw new ConflictException({ code: 'IDEMPOTENCY_KEY_NOT_ACCEPTED' });
    return this.context(request, organizationId, schoolId, '');
  }

  private command(request: HonRequest, organizationId: string, schoolId: string, idempotencyKey: string | undefined): Promise<SchoolSocialContext> {
    if (Object.keys(request.query ?? {}).length) throw new BadRequestException({ code: 'REVIEW_INVALID' });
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
