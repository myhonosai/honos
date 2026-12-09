import { BadRequestException, Body, ConflictException, Controller, Get, Header, Headers, HttpCode, HttpStatus, Injectable, Param, ParseUUIDPipe, Post, Req, UseGuards } from '@nestjs/common';
import {
  ASSISTANT_CONNECTIONS_READ_COMMAND, ASSISTANT_CONSENT_APPROVE_COMMAND, ASSISTANT_CONSENT_READ_COMMAND, ASSISTANT_MANAGE_COMMAND, ASSISTANT_SECRET_LINK_COMMAND,
  validateApproveAssistantConsent, validateAssistantAuthorizeQuery, validateCreateAssistantSecretLink, validateManageAssistantConnection,
} from '@hon/contracts';
import { HonIdentityGuard } from '../foundation/hon-identity.guard.js';
import type { HonRequest } from '../foundation/hon-identity.service.js';
import { RuntimeDatabaseService } from '../foundation/runtime-database.service.js';
import { MembershipActivationHumanUiGuard } from '../billing/membership-activation-human-ui.guard.js';
import { AssistantOwnerService, assistantOwnerContext } from './assistant-owner.service.js';

const KEY = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function requireKey(key: unknown): string {
  if (typeof key !== 'string' || !KEY.test(key)) throw new ConflictException({ code: 'IDEMPOTENCY_KEY_REQUIRED' });
  return key.toLowerCase();
}
function noSelectors(request: HonRequest): void {
  if (Object.keys(request.query ?? {}).length || request.originalUrl?.includes('?')) throw new BadRequestException({ code: 'SELECTORS_NOT_ACCEPTED' });
}

/** Each owner call is its own same-origin browser command, so none can be replayed as another. */
@Injectable() export class AssistantConnectionsReadHumanUiGuard extends MembershipActivationHumanUiGuard { protected override readonly command: string = ASSISTANT_CONNECTIONS_READ_COMMAND; }
@Injectable() export class AssistantSecretLinkHumanUiGuard extends MembershipActivationHumanUiGuard { protected override readonly command: string = ASSISTANT_SECRET_LINK_COMMAND; }
@Injectable() export class AssistantManageHumanUiGuard extends MembershipActivationHumanUiGuard { protected override readonly command: string = ASSISTANT_MANAGE_COMMAND; }
@Injectable() export class AssistantConsentReadHumanUiGuard extends MembershipActivationHumanUiGuard { protected override readonly command: string = ASSISTANT_CONSENT_READ_COMMAND; }
@Injectable() export class AssistantConsentApproveHumanUiGuard extends MembershipActivationHumanUiGuard { protected override readonly command: string = ASSISTANT_CONSENT_APPROVE_COMMAND; }

/**
 * Settings > AI assistants and the /oauth/authorize consent page (0768). Owners only: the database proves a live OWNER grant at
 * every location named. HUMAN_UI only.
 */
@Controller('organizations/:organizationId/schools/:schoolId/assistants')
@UseGuards(HonIdentityGuard)
export class AssistantOwnerController {
  constructor(private readonly database: RuntimeDatabaseService, private readonly assistants: AssistantOwnerService) {}

  @Get('connections') @UseGuards(AssistantConnectionsReadHumanUiGuard)
  @Header('Cache-Control', 'private, no-store') @Header('Referrer-Policy', 'no-referrer')
  async read(@Param('organizationId', new ParseUUIDPipe()) organizationId: string, @Param('schoolId', new ParseUUIDPipe()) schoolId: string,
    @Headers('idempotency-key') key: string | undefined, @Req() request: HonRequest) {
    if (key !== undefined) throw new ConflictException({ code: 'IDEMPOTENCY_KEY_NOT_ACCEPTED' });
    noSelectors(request);
    const context = await assistantOwnerContext(this.database, request.honIdentity?.externalSubject, organizationId, schoolId, '');
    return { data: await this.assistants.read(context), meta: { requestId: context.requestId } };
  }

  @Post('secret-links') @HttpCode(HttpStatus.OK) @UseGuards(AssistantSecretLinkHumanUiGuard)
  @Header('Cache-Control', 'private, no-store') @Header('Referrer-Policy', 'no-referrer')
  async createSecretLink(@Param('organizationId', new ParseUUIDPipe()) organizationId: string, @Param('schoolId', new ParseUUIDPipe()) schoolId: string,
    @Headers('idempotency-key') key: string, @Body() body: unknown, @Req() request: HonRequest) {
    noSelectors(request);
    const idempotencyKey = requireKey(key);
    let input;
    try { input = validateCreateAssistantSecretLink(body); } catch { throw new BadRequestException({ code: 'VALIDATION_FAILED' }); }
    const context = await assistantOwnerContext(this.database, request.honIdentity?.externalSubject, organizationId, schoolId, idempotencyKey);
    const result = await this.assistants.createSecretLink(context, input);
    return { data: result, meta: { requestId: context.requestId, replayed: result.replayed } };
  }

  @Post('connections/manage') @HttpCode(HttpStatus.OK) @UseGuards(AssistantManageHumanUiGuard)
  @Header('Cache-Control', 'private, no-store')
  async manage(@Param('organizationId', new ParseUUIDPipe()) organizationId: string, @Param('schoolId', new ParseUUIDPipe()) schoolId: string,
    @Headers('idempotency-key') key: string, @Body() body: unknown, @Req() request: HonRequest) {
    noSelectors(request);
    const idempotencyKey = requireKey(key);
    let input;
    try { input = validateManageAssistantConnection(body); } catch { throw new BadRequestException({ code: 'VALIDATION_FAILED' }); }
    const context = await assistantOwnerContext(this.database, request.honIdentity?.externalSubject, organizationId, schoolId, idempotencyKey);
    const result = await this.assistants.manage(context, input);
    return { data: result, meta: { requestId: context.requestId, replayed: result.replayed } };
  }

  /** The consent page sends the assistant's authorize query as a JSON body (OAuth parameter names), never in this URL. */
  @Post('consent/read') @HttpCode(HttpStatus.OK) @UseGuards(AssistantConsentReadHumanUiGuard)
  @Header('Cache-Control', 'private, no-store') @Header('Referrer-Policy', 'no-referrer')
  async consent(@Param('organizationId', new ParseUUIDPipe()) organizationId: string, @Param('schoolId', new ParseUUIDPipe()) schoolId: string,
    @Body() body: unknown, @Req() request: HonRequest) {
    noSelectors(request);
    let input;
    try { input = validateAssistantAuthorizeQuery(body); } catch { throw new BadRequestException({ code: 'VALIDATION_FAILED' }); }
    const context = await assistantOwnerContext(this.database, request.honIdentity?.externalSubject, organizationId, schoolId, '');
    return { data: await this.assistants.consent(context, input), meta: { requestId: context.requestId } };
  }

  @Post('consent/approve') @HttpCode(HttpStatus.OK) @UseGuards(AssistantConsentApproveHumanUiGuard)
  @Header('Cache-Control', 'private, no-store') @Header('Referrer-Policy', 'no-referrer')
  async approve(@Param('organizationId', new ParseUUIDPipe()) organizationId: string, @Param('schoolId', new ParseUUIDPipe()) schoolId: string,
    @Headers('idempotency-key') key: string, @Body() body: unknown, @Req() request: HonRequest) {
    noSelectors(request);
    const idempotencyKey = requireKey(key);
    let input;
    try { input = validateApproveAssistantConsent(body); } catch { throw new BadRequestException({ code: 'VALIDATION_FAILED' }); }
    const context = await assistantOwnerContext(this.database, request.honIdentity?.externalSubject, organizationId, schoolId, idempotencyKey);
    return { data: await this.assistants.approve(context, input), meta: { requestId: context.requestId } };
  }
}
