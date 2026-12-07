import { BadRequestException, Body, ConflictException, Controller, Get, Header, Headers, HttpCode, HttpStatus, Injectable, Param, ParseUUIDPipe, Post, Req, UseGuards } from '@nestjs/common';
import { BELT_TEST_COMMAND, BELT_TEST_READ_COMMAND, validateBeltTestCommand } from '@hon/contracts';
import { HonIdentityGuard } from '../foundation/hon-identity.guard.js';
import type { HonRequest } from '../foundation/hon-identity.service.js';
import { RuntimeDatabaseService } from '../foundation/runtime-database.service.js';
import { MembershipActivationHumanUiGuard } from '../billing/membership-activation-human-ui.guard.js';
import { BeltTestsService, beltTestContext } from './belt-tests.service.js';

const KEY = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function requireKey(key: unknown): string {
  if (typeof key !== 'string' || !KEY.test(key)) throw new ConflictException({ code: 'IDEMPOTENCY_KEY_REQUIRED' });
  return key.toLowerCase();
}
function noSelectors(request: HonRequest): void {
  if (Object.keys(request.query ?? {}).length || request.originalUrl?.includes('?')) throw new BadRequestException({ code: 'SELECTORS_NOT_ACCEPTED' });
}

/** The belt test read and command are each their own same-origin browser command. */
@Injectable() export class BeltTestReadHumanUiGuard extends MembershipActivationHumanUiGuard {
  protected override readonly command: string = BELT_TEST_READ_COMMAND;
}
@Injectable() export class BeltTestCommandHumanUiGuard extends MembershipActivationHumanUiGuard {
  protected override readonly command: string = BELT_TEST_COMMAND;
}

/**
 * Belt test page (0757): the school's tests, one test's roster, and the belt test commands. testing.manage at this exact school;
 * promote also needs testing.promotion.decide, which the database checks. HUMAN_UI only.
 */
@Controller('organizations/:organizationId/schools/:schoolId/belt-tests')
@UseGuards(HonIdentityGuard)
export class BeltTestsController {
  constructor(private readonly database: RuntimeDatabaseService, private readonly tests: BeltTestsService) {}

  @Get() @UseGuards(BeltTestReadHumanUiGuard)
  @Header('Cache-Control', 'private, no-store') @Header('Referrer-Policy', 'no-referrer')
  async list(@Param('organizationId', new ParseUUIDPipe()) organizationId: string, @Param('schoolId', new ParseUUIDPipe()) schoolId: string,
    @Headers('idempotency-key') key: string | undefined, @Req() request: HonRequest) {
    if (key !== undefined) throw new ConflictException({ code: 'IDEMPOTENCY_KEY_NOT_ACCEPTED' });
    noSelectors(request);
    const context = await beltTestContext(this.database, request.honIdentity?.externalSubject, organizationId, schoolId, '');
    return { data: await this.tests.read(context, null), meta: { requestId: context.requestId } };
  }

  @Get(':testId') @UseGuards(BeltTestReadHumanUiGuard)
  @Header('Cache-Control', 'private, no-store') @Header('Referrer-Policy', 'no-referrer')
  async read(@Param('organizationId', new ParseUUIDPipe()) organizationId: string, @Param('schoolId', new ParseUUIDPipe()) schoolId: string,
    @Param('testId', new ParseUUIDPipe()) testId: string, @Headers('idempotency-key') key: string | undefined, @Req() request: HonRequest) {
    if (key !== undefined) throw new ConflictException({ code: 'IDEMPOTENCY_KEY_NOT_ACCEPTED' });
    noSelectors(request);
    const context = await beltTestContext(this.database, request.honIdentity?.externalSubject, organizationId, schoolId, '');
    return { data: await this.tests.read(context, testId.toLowerCase()), meta: { requestId: context.requestId } };
  }

  @Post() @HttpCode(HttpStatus.OK) @UseGuards(BeltTestCommandHumanUiGuard)
  @Header('Cache-Control', 'private, no-store')
  async command(@Param('organizationId', new ParseUUIDPipe()) organizationId: string, @Param('schoolId', new ParseUUIDPipe()) schoolId: string,
    @Headers('idempotency-key') key: string, @Body() body: unknown, @Req() request: HonRequest) {
    noSelectors(request);
    const idempotencyKey = requireKey(key);
    let input;
    try { input = validateBeltTestCommand(body); } catch { throw new BadRequestException({ code: 'INVALID_BELT_TEST_INPUT' }); }
    const context = await beltTestContext(this.database, request.honIdentity?.externalSubject, organizationId, schoolId, idempotencyKey);
    const result = await this.tests.command(context, input);
    return { data: result, meta: { requestId: context.requestId, correlationId: context.correlationId, replayed: result.replayed } };
  }
}
