import { BadRequestException, ConflictException, Controller, ForbiddenException, Get, Header, Headers, Injectable, Param, ParseUUIDPipe, Query, Req, UseGuards } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { HonIdentityGuard } from '../foundation/hon-identity.guard.js';
import type { HonRequest } from '../foundation/hon-identity.service.js';
import { RuntimeDatabaseService } from '../foundation/runtime-database.service.js';
import { MembershipActivationHumanUiGuard } from '../billing/membership-activation-human-ui.guard.js';
import { FindMoneyService } from './find-money.service.js';

/** Browser reads only: no delegated, automated or Action Engine selectors. */
@Injectable()
export class FindMoneyReadHumanUiGuard extends MembershipActivationHumanUiGuard {
  protected override readonly command: string = 'school.find_money.read';
}

/** Any one section's permission resolves the session scope; the database decides each section itself. */
export const FIND_MONEY_SCOPE_PERMISSIONS = ['billing.invoice.payment.record', 'billing.invoice.issue', 'billing.invoice.create',
  'billing.membership.read', 'crm.lead.read', 'retention.review.read'] as const;

/**
 * Find money and Power hour (0810): GET the school's past-due accounts, renewals, trials not joined, students at risk and
 * today's call list. Route identifiers are never authority: the scope comes from the verified session and the database
 * re-proves it.
 */
@Controller('organizations/:organizationId/schools/:schoolId/find-money')
@UseGuards(HonIdentityGuard)
export class FindMoneyController {
  constructor(private readonly database: RuntimeDatabaseService, private readonly findMoney: FindMoneyService) {}

  @Get()
  @Header('Cache-Control', 'private, no-store')
  @Header('Referrer-Policy', 'no-referrer')
  @UseGuards(FindMoneyReadHumanUiGuard)
  async read(
    @Param('organizationId', new ParseUUIDPipe()) organizationId: string,
    @Param('schoolId', new ParseUUIDPipe()) schoolId: string,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Query() query: Record<string, unknown>,
    @Req() request: HonRequest,
  ) {
    if (idempotencyKey !== undefined) throw new ConflictException({ code: 'IDEMPOTENCY_KEY_NOT_ACCEPTED' });
    if (Object.keys(query ?? {}).length > 0) throw new BadRequestException({ code: 'VALIDATION_FAILED' });
    const identity = request.honIdentity;
    if (!identity) throw new ForbiddenException({ code: 'IDENTITY_REQUIRED' });
    let scope;
    for (const permission of FIND_MONEY_SCOPE_PERMISSIONS) {
      scope = await this.database.resolveAuthorizedScope(identity.externalSubject, schoolId, permission);
      if (scope) break;
    }
    if (!scope || scope.organizationId.toLowerCase() !== organizationId.toLowerCase() || scope.schoolId.toLowerCase() !== schoolId.toLowerCase()) {
      throw new ForbiddenException({ code: 'FIND_MONEY_FORBIDDEN' });
    }
    const requestId = randomUUID();
    const context = { ...scope, principalType: 'HUMAN_USER' as const, requestId, correlationId: requestId, idempotencyKey: '', source: 'HUMAN_UI' as const, externalSubject: identity.externalSubject };
    const data = await this.findMoney.read(context);
    return { data, meta: { requestId, correlationId: requestId } };
  }
}
