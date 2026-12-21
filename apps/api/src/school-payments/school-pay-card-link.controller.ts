import {
  BadRequestException, Body, ConflictException, Controller, ForbiddenException, Get, Header, Headers, HttpCode, HttpStatus, NotFoundException, Param,
  ParseUUIDPipe, Post, Req, Res, ServiceUnavailableException, UseGuards,
} from '@nestjs/common';
import { configuredPublicOrigin } from '@hon/auth';
import { randomUUID } from 'node:crypto';
import type { Response } from 'express';
import { HonIdentityGuard } from '../foundation/hon-identity.guard.js';
import type { HonRequest } from '../foundation/hon-identity.service.js';
import { RuntimeDatabaseService } from '../foundation/runtime-database.service.js';
import type { MembershipLifecycleContext } from '../billing/membership.service.js';
import { SchoolPayCardLinkSendHumanUiGuard, SchoolPayCardLinksReadHumanUiGuard } from './school-payment-human-ui.guard.js';
import { SCHOOL_PAY_CARD_LINK_PATH, SchoolPayCardLinkService } from './school-pay-card-link.service.js';

const MANAGE = 'school_pay.method.manage';
const READ = [MANAGE, 'school_pay.read'] as const;

function publicOrigin(): string {
  let origin: string | undefined;
  try { origin = configuredPublicOrigin(process.env); } catch { origin = undefined; }
  if (!origin) throw new ServiceUnavailableException({ code: 'HUMAN_UI_ORIGIN_NOT_CONFIGURED' });
  return new URL(origin).origin;
}

/**
 * 0788: a payer's card-update links (staff). Route identifiers are never authority: the guarded boundary resolves the route
 * scope from the verified session, and each protected database function re-proves the direct human subject and the live
 * school-scoped permission (plus communication.message.queue when a text or email is queued).
 */
@Controller('organizations/:organizationId/schools/:schoolId/payments')
@UseGuards(HonIdentityGuard)
export class SchoolPayCardLinkController {
  constructor(private readonly database: RuntimeDatabaseService, private readonly links: SchoolPayCardLinkService) {}

  @Get('payers/:billingAccountId/card-links')
  @Header('Cache-Control', 'private, no-store')
  @UseGuards(SchoolPayCardLinksReadHumanUiGuard)
  async read(
    @Param('organizationId', new ParseUUIDPipe()) organizationId: string,
    @Param('schoolId', new ParseUUIDPipe()) schoolId: string,
    @Param('billingAccountId', new ParseUUIDPipe()) billingAccountId: string,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Req() request: HonRequest,
  ) {
    if (idempotencyKey !== undefined) throw new ConflictException({ code: 'IDEMPOTENCY_KEY_NOT_ACCEPTED' });
    this.noQuery(request);
    const context = await this.context(request, organizationId, schoolId, READ, '');
    const data = await this.links.links(context, billingAccountId);
    return { data, meta: { requestId: context.requestId, correlationId: context.correlationId } };
  }

  @Post('payers/:billingAccountId/card-links')
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'private, no-store')
  @UseGuards(SchoolPayCardLinkSendHumanUiGuard)
  async send(
    @Param('organizationId', new ParseUUIDPipe()) organizationId: string,
    @Param('schoolId', new ParseUUIDPipe()) schoolId: string,
    @Param('billingAccountId', new ParseUUIDPipe()) billingAccountId: string,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Body() input: unknown,
    @Req() request: HonRequest,
  ) {
    this.noQuery(request);
    const origin = publicOrigin();
    const context = await this.context(request, organizationId, schoolId, [MANAGE], this.key(idempotencyKey));
    const result = await this.links.send(context, billingAccountId, input, origin);
    return { data: result.receipt, meta: { requestId: context.requestId, correlationId: context.correlationId, replayed: result.replayed } };
  }

  private noQuery(request: HonRequest): void {
    if (Object.keys(request.query ?? {}).length) throw new BadRequestException({ code: 'VALIDATION_FAILED' });
  }

  private key(idempotencyKey: string | undefined): string {
    const key = idempotencyKey?.trim();
    if (!key || key.length > 200) throw new ConflictException({ code: 'IDEMPOTENCY_KEY_REQUIRED', detail: 'A unique Idempotency-Key header is required.' });
    return key;
  }

  private async context(request: HonRequest, organizationId: string, schoolId: string, permissions: readonly string[], idempotencyKey: string): Promise<MembershipLifecycleContext> {
    const identity = request.honIdentity;
    if (!identity) throw new ForbiddenException('HON identity context is missing.');
    for (const permission of permissions) {
      const scope = await this.database.resolveAuthorizedScope(identity.externalSubject, schoolId, permission);
      if (scope && scope.organizationId.toLowerCase() === organizationId.toLowerCase() && scope.schoolId.toLowerCase() === schoolId.toLowerCase()) {
        const requestId = randomUUID();
        return { ...scope, principalType: 'HUMAN_USER', requestId, correlationId: requestId, idempotencyKey, source: 'HUMAN_UI', externalSubject: identity.externalSubject };
      }
    }
    throw new ForbiddenException({ code: permissions.length === 1 ? 'SCHOOL_PAY_METHOD_FORBIDDEN' : 'SCHOOL_PAY_READ_FORBIDDEN' });
  }
}

/** 0788: the family's card-update link. No account, cookie or tenant id is read: the random token in the link is the only key. */
@Controller('public/card-links')
export class PublicSchoolPayCardLinkController {
  constructor(private readonly links: SchoolPayCardLinkService) {}

  @Get(':token')
  @Header('Cache-Control', 'no-store') @Header('Referrer-Policy', 'no-referrer') @Header('X-Robots-Tag', 'noindex')
  async read(@Param('token') token: string) {
    const data = await this.links.read(token);
    if (!data) throw new NotFoundException({ result: 'GONE' });
    return { data };
  }

  @Post(':token/setup')
  @Header('Cache-Control', 'no-store') @Header('Referrer-Policy', 'no-referrer')
  async setup(@Param('token') token: string, @Body() body: unknown, @Res() res: Response) {
    let origin: string;
    try { origin = publicOrigin(); } catch { return res.status(503).json({ result: 'UNAVAILABLE' }); }
    const answer = await this.links.start(token, body, (t, setupId) => {
      const url = new URL(SCHOOL_PAY_CARD_LINK_PATH + t, origin);
      url.searchParams.set('setup', setupId);
      return url.toString();
    });
    const status = { STARTED: 200, GONE: 410, LIMIT: 429, CHANGED: 409, INVALID: 400, UNAVAILABLE: 503 }[answer.result];
    return res.status(status).json(answer.result === 'STARTED' ? { result: 'STARTED', setupUrl: answer.setupUrl } : { result: answer.result });
  }

  /** SQ-2 (0816): the Square card form's one-time card token for a pending setup of this link. */
  @Post(':token/square-card')
  @Header('Cache-Control', 'no-store') @Header('Referrer-Policy', 'no-referrer')
  async squareCard(@Param('token') token: string, @Body() body: unknown, @Res() res: Response) {
    const result = await this.links.attachSquareCard(token, body);
    const status = { ATTACHED: 200, DECLINED: 422, GONE: 410, INVALID: 400, UNAVAILABLE: 503 }[result];
    return res.status(status).json({ result });
  }

  @Post(':token/finish')
  @Header('Cache-Control', 'no-store') @Header('Referrer-Policy', 'no-referrer')
  async finish(@Param('token') token: string, @Body() body: unknown, @Res() res: Response) {
    const result = await this.links.finish(token, body);
    const status = { SAVED: 201, ALREADY_SAVED: 200, GONE: 410, EXPIRED: 409, CHANGED: 409, INCOMPLETE: 409, INVALID: 400, UNAVAILABLE: 503 }[result];
    return res.status(status).json({ result });
  }
}
