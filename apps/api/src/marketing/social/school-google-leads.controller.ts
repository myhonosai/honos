import { BadRequestException, Body, ConflictException, Controller, ForbiddenException, Get, Header, Headers, HttpCode, HttpStatus, Param, ParseUUIDPipe, Post, Req, UseGuards } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { HonIdentityGuard } from '../../foundation/hon-identity.guard.js';
import type { HonRequest } from '../../foundation/hon-identity.service.js';
import { RuntimeDatabaseService } from '../../foundation/runtime-database.service.js';
import { SchoolGoogleLeadsSetHumanUiGuard, SchoolSocialReadHumanUiGuard } from './school-social.guard.js';
import { SchoolGoogleLeadsService } from './school-google-leads.service.js';
import type { SchoolSocialContext } from './school-social.service.js';

const READ = 'marketing.social.read';

/**
 * Google lead forms (0764), under Marketing > Social accounts. Route ids are never authority: scope comes from the verified
 * session and every database call re-proves the person at the session school.
 */
@Controller('organizations/:organizationId/schools/:schoolId/marketing/google-lead-forms')
@UseGuards(HonIdentityGuard)
export class SchoolGoogleLeadsController {
  constructor(private readonly database: RuntimeDatabaseService, private readonly leads: SchoolGoogleLeadsService) {}

  @Get()
  @Header('Cache-Control', 'private, no-store')
  @Header('Referrer-Policy', 'no-referrer')
  @UseGuards(SchoolSocialReadHumanUiGuard)
  async read(@Param('organizationId', new ParseUUIDPipe()) organizationId: string, @Param('schoolId', new ParseUUIDPipe()) schoolId: string,
    @Headers('idempotency-key') idempotencyKey: string | undefined, @Req() request: HonRequest) {
    if (Object.keys(request.query ?? {}).length) throw new BadRequestException({ code: 'GOOGLE_LEADS_INVALID' });
    if (idempotencyKey !== undefined) throw new ConflictException({ code: 'IDEMPOTENCY_KEY_NOT_ACCEPTED' });
    const context = await this.context(request, organizationId, schoolId, '');
    return { data: await this.leads.read(context), meta: this.meta(context) };
  }

  @Post()
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'private, no-store')
  @Header('Referrer-Policy', 'no-referrer')
  @UseGuards(SchoolGoogleLeadsSetHumanUiGuard)
  async save(@Param('organizationId', new ParseUUIDPipe()) organizationId: string, @Param('schoolId', new ParseUUIDPipe()) schoolId: string,
    @Headers('idempotency-key') idempotencyKey: string | undefined, @Body() input: unknown, @Req() request: HonRequest) {
    if (Object.keys(request.query ?? {}).length) throw new BadRequestException({ code: 'GOOGLE_LEADS_INVALID' });
    if (!idempotencyKey || idempotencyKey.length > 200 || idempotencyKey.trim() !== idempotencyKey) throw new BadRequestException({ code: 'IDEMPOTENCY_KEY_REQUIRED' });
    const context = await this.context(request, organizationId, schoolId, idempotencyKey);
    const { result, replayed } = await this.leads.save(context, input);
    return { data: result, meta: { ...this.meta(context), replayed } };
  }

  private meta(context: SchoolSocialContext) { return { requestId: context.requestId, correlationId: context.correlationId }; }

  private async context(request: HonRequest, organizationId: string, schoolId: string, idempotencyKey: string): Promise<SchoolSocialContext> {
    const identity = request.honIdentity;
    if (!identity) throw new ForbiddenException('HON identity context is missing.');
    const scope = await this.database.resolveAuthorizedScope(identity.externalSubject, schoolId, READ);
    if (!scope || scope.organizationId !== organizationId || scope.schoolId !== schoolId) throw new ForbiddenException({ code: 'SOCIAL_FORBIDDEN' });
    const requestId = randomUUID();
    return { ...scope, principalType: 'HUMAN_USER', requestId, correlationId: requestId, idempotencyKey, source: 'HUMAN_UI', externalSubject: identity.externalSubject };
  }
}
