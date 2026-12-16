import { BadRequestException, Body, ConflictException, Controller, Header, Headers, HttpCode, HttpStatus, Injectable, Param, ParseUUIDPipe, Post, Req, UseGuards } from '@nestjs/common';
import { FAMILY_MEMBER_CHANGE_COMMAND, validateFamilyMemberChange } from '@hon/contracts';
import { HonIdentityGuard } from '../foundation/hon-identity.guard.js';
import type { HonRequest } from '../foundation/hon-identity.service.js';
import { RuntimeDatabaseService } from '../foundation/runtime-database.service.js';
import { MembershipActivationHumanUiGuard } from '../billing/membership-activation-human-ui.guard.js';
import { FamilyMemberChangeService, familyChangeContext } from './family-member-change.service.js';

const KEY = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The family change is its own same-origin browser command. */
@Injectable() export class FamilyMemberChangeHumanUiGuard extends MembershipActivationHumanUiGuard {
  protected override readonly command: string = FAMILY_MEMBER_CHANGE_COMMAND;
}

/** Family edits on the contact card (0787): add, change role, billing contact, remove. HUMAN_UI only. */
@Controller('organizations/:organizationId/schools/:schoolId/families/member-changes')
@UseGuards(HonIdentityGuard)
export class FamilyMemberChangeController {
  constructor(private readonly database: RuntimeDatabaseService, private readonly changes: FamilyMemberChangeService) {}

  @Post() @HttpCode(HttpStatus.OK) @UseGuards(FamilyMemberChangeHumanUiGuard)
  @Header('Cache-Control', 'private, no-store')
  async change(@Param('organizationId', new ParseUUIDPipe()) organizationId: string, @Param('schoolId', new ParseUUIDPipe()) schoolId: string,
    @Headers('idempotency-key') key: string | undefined, @Body() body: unknown, @Req() request: HonRequest) {
    if (Object.keys(request.query ?? {}).length || request.originalUrl?.includes('?')) throw new BadRequestException({ code: 'SELECTORS_NOT_ACCEPTED' });
    if (typeof key !== 'string' || !KEY.test(key)) throw new ConflictException({ code: 'IDEMPOTENCY_KEY_REQUIRED' });
    let input;
    try { input = validateFamilyMemberChange(body); } catch { throw new BadRequestException({ code: 'INVALID_FAMILY_CHANGE' }); }
    const context = await familyChangeContext(this.database, request.honIdentity?.externalSubject, organizationId, schoolId, key.toLowerCase());
    const result = await this.changes.change(context, input);
    return { data: result, meta: { requestId: context.requestId, correlationId: context.correlationId, replayed: result.replayed } };
  }
}
