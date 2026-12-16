import { BadRequestException, Body, ConflictException, Controller, ForbiddenException, Get, Header, Headers, HttpCode, Injectable, Param, ParseUUIDPipe, Post, Query, Req, UseGuards } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { HonIdentityGuard } from '../foundation/hon-identity.guard.js';
import type { HonRequest } from '../foundation/hon-identity.service.js';
import { RuntimeDatabaseService } from '../foundation/runtime-database.service.js';
import type { MembershipLifecycleContext } from '../billing/membership.service.js';
import { MembershipActivationHumanUiGuard } from '../billing/membership-activation-human-ui.guard.js';
import { ParentAutoAlertsService } from './parent-auto-alerts.service.js';

const MANAGE = 'family_messages.manage';

/** 0800: reading and saving the automatic parent app alert switches are each their own human command. */
@Injectable()
export class ParentAutoAlertsReadGuard extends MembershipActivationHumanUiGuard {
  protected override readonly command: string = 'parent_alerts.read';
}
@Injectable()
export class ParentAutoAlertsSetGuard extends MembershipActivationHumanUiGuard {
  protected override readonly command: string = 'parent_alerts.set';
}

function noSelectors(request: HonRequest, query: Record<string, unknown>): void {
  if (Object.keys(query ?? {}).length || request.originalUrl?.includes('?')) throw new BadRequestException({ code: 'PARENT_ALERTS_SELECTORS_NOT_ACCEPTED' });
  if (!request.honIdentity) throw new ForbiddenException({ code: 'IDENTITY_REQUIRED' });
}

/**
 * Staff side: the school's automatic parent app alerts (Parent app > Notifications). Route identifiers are never authority:
 * the guarded boundary resolves the scope from the verified session with family_messages.manage.
 */
@Controller('organizations/:organizationId/schools/:schoolId/parent-alerts')
@UseGuards(HonIdentityGuard)
export class ParentAutoAlertsController {
  constructor(private readonly database: RuntimeDatabaseService, private readonly alerts: ParentAutoAlertsService) {}

  @Get()
  @UseGuards(ParentAutoAlertsReadGuard)
  @Header('Cache-Control', 'private, no-store')
  async read(@Param('organizationId', new ParseUUIDPipe()) organizationId: string, @Param('schoolId', new ParseUUIDPipe()) schoolId: string,
    @Query() query: Record<string, unknown>, @Headers('idempotency-key') key: string | undefined, @Req() request: HonRequest) {
    noSelectors(request, query);
    if (key !== undefined) throw new ConflictException({ code: 'IDEMPOTENCY_KEY_NOT_ACCEPTED' });
    const context = await this.context(request, organizationId, schoolId, '');
    return { data: await this.alerts.read(context), meta: { requestId: context.requestId } };
  }

  @Post()
  @HttpCode(200)
  @UseGuards(ParentAutoAlertsSetGuard)
  @Header('Cache-Control', 'private, no-store')
  async set(@Param('organizationId', new ParseUUIDPipe()) organizationId: string, @Param('schoolId', new ParseUUIDPipe()) schoolId: string,
    @Query() query: Record<string, unknown>, @Body() body: unknown, @Headers('idempotency-key') key: string | undefined, @Req() request: HonRequest) {
    noSelectors(request, query);
    if (typeof key !== 'string' || !key || key.trim() !== key || key.length > 200) {
      throw new ConflictException({ code: 'IDEMPOTENCY_KEY_REQUIRED', detail: 'A unique Idempotency-Key header is required.' });
    }
    const context = await this.context(request, organizationId, schoolId, key);
    const result = await this.alerts.set(context, body);
    return { data: result.receipt, meta: { requestId: context.requestId, replayed: result.replayed } };
  }

  private async context(request: HonRequest, organizationId: string, schoolId: string, idempotencyKey: string): Promise<MembershipLifecycleContext> {
    const identity = request.honIdentity!;
    const scope = await this.database.resolveAuthorizedScope(identity.externalSubject, schoolId, MANAGE);
    if (!scope || scope.organizationId.toLowerCase() !== organizationId.toLowerCase() || scope.schoolId.toLowerCase() !== schoolId.toLowerCase()) {
      throw new ForbiddenException({ code: 'PARENT_ALERTS_FORBIDDEN' });
    }
    const requestId = randomUUID();
    return { ...scope, principalType: 'HUMAN_USER', requestId, correlationId: requestId, idempotencyKey, source: 'HUMAN_UI', externalSubject: identity.externalSubject };
  }
}
