import { BadRequestException, Body, ConflictException, Controller, ForbiddenException, Get, Header, Headers, HttpCode, Injectable, Param, ParseUUIDPipe, Post, Query, Req, UseGuards } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { HonIdentityGuard } from '../../foundation/hon-identity.guard.js';
import type { HonRequest } from '../../foundation/hon-identity.service.js';
import { RuntimeDatabaseService } from '../../foundation/runtime-database.service.js';
import type { MembershipLifecycleContext } from '../../billing/membership.service.js';
import { MembershipActivationHumanUiGuard } from '../../billing/membership-activation-human-ui.guard.js';
import { MetaCapiService } from './meta-capi.service.js';

const MANAGE = 'marketing.social.ads';

/** 0801: reading and saving the Meta conversions settings are each their own human command. */
@Injectable()
export class MetaCapiReadGuard extends MembershipActivationHumanUiGuard {
  protected override readonly command: string = 'marketing.meta_capi.read';
}
@Injectable()
export class MetaCapiSaveGuard extends MembershipActivationHumanUiGuard {
  protected override readonly command: string = 'marketing.meta_capi.save';
}

function noSelectors(request: HonRequest, query: Record<string, unknown>): void {
  if (Object.keys(query ?? {}).length || request.originalUrl?.includes('?')) throw new BadRequestException({ code: 'META_CAPI_SELECTORS_NOT_ACCEPTED' });
  if (!request.honIdentity) throw new ForbiddenException({ code: 'IDENTITY_REQUIRED' });
}

/**
 * Staff side: the school's Meta Conversions API connection (Marketing > Meta conversions). Route identifiers are never authority:
 * the guarded boundary resolves the scope from the verified session with marketing.social.ads.
 */
@Controller('organizations/:organizationId/schools/:schoolId/meta-conversions')
@UseGuards(HonIdentityGuard)
export class MetaCapiController {
  constructor(private readonly database: RuntimeDatabaseService, private readonly meta: MetaCapiService) {}

  @Get()
  @UseGuards(MetaCapiReadGuard)
  @Header('Cache-Control', 'private, no-store')
  async read(@Param('organizationId', new ParseUUIDPipe()) organizationId: string, @Param('schoolId', new ParseUUIDPipe()) schoolId: string,
    @Query() query: Record<string, unknown>, @Headers('idempotency-key') key: string | undefined, @Req() request: HonRequest) {
    noSelectors(request, query);
    if (key !== undefined) throw new ConflictException({ code: 'IDEMPOTENCY_KEY_NOT_ACCEPTED' });
    const context = await this.context(request, organizationId, schoolId, '');
    return { data: await this.meta.read(context), meta: { requestId: context.requestId } };
  }

  @Post()
  @HttpCode(200)
  @UseGuards(MetaCapiSaveGuard)
  @Header('Cache-Control', 'private, no-store')
  async set(@Param('organizationId', new ParseUUIDPipe()) organizationId: string, @Param('schoolId', new ParseUUIDPipe()) schoolId: string,
    @Query() query: Record<string, unknown>, @Body() body: unknown, @Headers('idempotency-key') key: string | undefined, @Req() request: HonRequest) {
    noSelectors(request, query);
    if (typeof key !== 'string' || !key || key.trim() !== key || key.length > 200) {
      throw new ConflictException({ code: 'IDEMPOTENCY_KEY_REQUIRED', detail: 'A unique Idempotency-Key header is required.' });
    }
    const context = await this.context(request, organizationId, schoolId, key);
    const result = await this.meta.save(context, body);
    return { data: result.receipt, meta: { requestId: context.requestId, replayed: result.replayed } };
  }

  private async context(request: HonRequest, organizationId: string, schoolId: string, idempotencyKey: string): Promise<MembershipLifecycleContext> {
    const identity = request.honIdentity!;
    const scope = await this.database.resolveAuthorizedScope(identity.externalSubject, schoolId, MANAGE);
    if (!scope || scope.organizationId.toLowerCase() !== organizationId.toLowerCase() || scope.schoolId.toLowerCase() !== schoolId.toLowerCase()) {
      throw new ForbiddenException({ code: 'META_CAPI_FORBIDDEN' });
    }
    const requestId = randomUUID();
    return { ...scope, principalType: 'HUMAN_USER', requestId, correlationId: requestId, idempotencyKey, source: 'HUMAN_UI', externalSubject: identity.externalSubject };
  }
}
