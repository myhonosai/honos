import { BadRequestException, Body, ConflictException, Controller, ForbiddenException, Get, Header, Headers, HttpCode, HttpException, HttpStatus, Injectable, NotFoundException,
  Param, ParseUUIDPipe, Post, Query, Req, ServiceUnavailableException, UseGuards } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { CHECKOUT_PUBLIC_ID, verifySchoolCheckoutContactLink, verifySchoolContactMergeRead, type SchoolCheckoutContactLink, type SchoolContactMergeRead } from '@hon/contracts';
import { MembershipActivationHumanUiGuard } from '../billing/membership-activation-human-ui.guard.js';
import { HonIdentityGuard } from '../foundation/hon-identity.guard.js';
import type { HonRequest } from '../foundation/hon-identity.service.js';
import { RuntimeDatabaseService } from '../foundation/runtime-database.service.js';
import type { MembershipLifecycleContext } from '../billing/membership.service.js';
import { SchoolContactsHumanUiGuard } from './school-contacts.controller.js';

const HUMAN_SETTINGS = "SELECT set_config('app.hon_source','HUMAN_UI',true),set_config('app.hon_external_subject',$1,true),set_config('app.hon_action_request_id','',true),set_config('app.hon_delegated_by_principal_id','',true)";
const READ_LIMITS = "SET LOCAL statement_timeout='10s'; SET LOCAL lock_timeout='3s'; SET LOCAL log_parameter_max_length_on_error=0";
const MINT = 'SELECT hon.create_school_checkout_contact_link($1,$2::jsonb) AS data';

/** MT3 (0738): making a personal checkout link is its own browser command. */
@Injectable()
export class SchoolCheckoutContactLinkGuard extends MembershipActivationHumanUiGuard {
  protected override readonly command: string = 'people.contact.checkout_link';
}

function translate(error: unknown): never {
  if (error instanceof HttpException) throw error;
  const sqlState = (error as { code?: string })?.code ?? '';
  const message = (error as { message?: string })?.message ?? '';
  if (sqlState === '42501') throw new ForbiddenException({ code: 'SCHOOL_CONTACTS_FORBIDDEN' });
  if (sqlState === 'P0002' && message === 'SCHOOL_CONTACT_NOT_FOUND') throw new NotFoundException({ code: 'SCHOOL_CONTACT_NOT_FOUND' });
  if (sqlState === 'P0002' && message === 'CHECKOUT_NOT_LIVE') throw new NotFoundException({ code: 'CHECKOUT_NOT_LIVE' });
  if (sqlState === '22023' && message === 'CONTACT_NO_EMAIL') throw new BadRequestException({ code: 'CONTACT_NO_EMAIL' });
  if (sqlState === '54000' && message === 'RATE_LIMITED') throw new HttpException({ code: 'RATE_LIMITED' }, HttpStatus.TOO_MANY_REQUESTS);
  if (['22023', '22P02'].includes(sqlState)) throw new BadRequestException({ code: 'VALIDATION_FAILED' });
  throw new ServiceUnavailableException({ code: 'SCHOOL_CONTACTS_UNAVAILABLE' });
}

/**
 * MT2 (0732): the contact merge tag values for one contact, so a one-person text or email can fill {{child_name}}, {{belt}},
 * {{next_class}} and {{plan_name}} in the browser and show exactly what is stored and sent. The database re-proves the direct
 * human and live people.read at the session school. Nothing is written, sent or charged.
 */
@Injectable()
export class SchoolMergeValuesService {
  constructor(private readonly database: RuntimeDatabaseService) {}

  async read(context: MembershipLifecycleContext, personId: string): Promise<SchoolContactMergeRead> {
    if (context.principalType !== 'HUMAN_USER' || context.source !== 'HUMAN_UI' || context.actionRequestId || context.delegatedByPrincipalId) {
      throw new ForbiddenException({ code: 'HUMAN_COMMAND_REQUIRED', detail: 'Contacts are for a signed-in staff member only.' });
    }
    const subject = context.externalSubject;
    if (typeof subject !== 'string' || !subject || subject.trim() !== subject || subject.length > 200) throw new ForbiddenException({ code: 'SCHOOL_CONTACTS_FORBIDDEN' });
    try {
      return await this.database.withTenantReadOnlyTransaction(context, async client => {
        await client.query(READ_LIMITS);
        await client.query(HUMAN_SETTINGS, [subject]);
        const result = await client.query<{ data: unknown }>('SELECT hon.read_school_contact_merge_values($1,$2::jsonb) AS data', [subject, JSON.stringify({ personId: personId.toLowerCase() })]);
        if (result.rows.length !== 1) throw new Error('Unverified merge values.');
        const read = verifySchoolContactMergeRead(result.rows[0]!.data);
        if (read.personId !== personId.toLowerCase()) throw new Error('Merge values for another contact.');
        return read;
      });
    } catch (error) { return translate(error); }
  }

  /**
   * MT3 (0738): a new personal checkout link token for one contact and one live checkout page of the school, for a one-person
   * text or email. The token is returned once (the database keeps only its SHA-256), so this is not replayable: each call
   * makes a new token. The database re-proves the direct human, live people.read and communication.message.create.
   */
  async checkoutLink(context: MembershipLifecycleContext, personId: string, body: unknown): Promise<SchoolCheckoutContactLink> {
    if (context.principalType !== 'HUMAN_USER' || context.source !== 'HUMAN_UI' || context.actionRequestId || context.delegatedByPrincipalId) {
      throw new ForbiddenException({ code: 'HUMAN_COMMAND_REQUIRED', detail: 'Contacts are for a signed-in staff member only.' });
    }
    const subject = context.externalSubject;
    if (typeof subject !== 'string' || !subject || subject.trim() !== subject || subject.length > 200) throw new ForbiddenException({ code: 'SCHOOL_CONTACTS_FORBIDDEN' });
    if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).join() !== 'publicId'
      || typeof (body as { publicId?: unknown }).publicId !== 'string' || !CHECKOUT_PUBLIC_ID.test((body as { publicId: string }).publicId)) {
      throw new BadRequestException({ code: 'VALIDATION_FAILED' });
    }
    try {
      return await this.database.withTenantTransaction(context, async client => {
        await client.query(READ_LIMITS);
        await client.query(HUMAN_SETTINGS, [subject]);
        const result = await client.query<{ data: unknown }>(MINT, [subject, JSON.stringify({ personId: personId.toLowerCase(), publicId: (body as { publicId: string }).publicId })]);
        if (result.rows.length !== 1) throw new Error('Unverified checkout link.');
        return verifySchoolCheckoutContactLink(result.rows[0]!.data);
      });
    } catch (error) { return translate(error); }
  }
}

@Controller('organizations/:organizationId/schools/:schoolId/contacts')
@UseGuards(HonIdentityGuard)
export class SchoolMergeValuesController {
  constructor(private readonly database: RuntimeDatabaseService, private readonly values: SchoolMergeValuesService) {}

  @Get(':personId/merge-values')
  @UseGuards(SchoolContactsHumanUiGuard)
  @Header('Cache-Control', 'private, no-store')
  @Header('Referrer-Policy', 'no-referrer')
  async read(@Param('organizationId', new ParseUUIDPipe()) organizationId: string, @Param('schoolId', new ParseUUIDPipe()) schoolId: string,
    @Param('personId', new ParseUUIDPipe()) personId: string, @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Query() query: Record<string, unknown>, @Req() request: HonRequest) {
    if (idempotencyKey !== undefined) throw new ConflictException({ code: 'IDEMPOTENCY_KEY_NOT_ACCEPTED' });
    if (Object.keys(query ?? {}).length) throw new BadRequestException({ code: 'VALIDATION_FAILED' });
    const identity = request.honIdentity;
    if (!identity) throw new ForbiddenException('HON identity context is missing.');
    const scope = await this.database.resolveAuthorizedScope(identity.externalSubject, schoolId, 'people.read');
    if (!scope || scope.organizationId.toLowerCase() !== organizationId.toLowerCase() || scope.schoolId.toLowerCase() !== schoolId.toLowerCase()) {
      throw new ForbiddenException({ code: 'SCHOOL_CONTACTS_FORBIDDEN' });
    }
    const requestId = randomUUID();
    const context = { ...scope, principalType: 'HUMAN_USER' as const, requestId, correlationId: requestId, idempotencyKey: '', source: 'HUMAN_UI' as const,
      externalSubject: identity.externalSubject };
    return { data: await this.values.read(context, personId), meta: { requestId, correlationId: requestId } };
  }

  @Post(':personId/checkout-link')
  @HttpCode(201)
  @UseGuards(SchoolCheckoutContactLinkGuard)
  @Header('Cache-Control', 'private, no-store')
  @Header('Referrer-Policy', 'no-referrer')
  async checkoutLink(@Param('organizationId', new ParseUUIDPipe()) organizationId: string, @Param('schoolId', new ParseUUIDPipe()) schoolId: string,
    @Param('personId', new ParseUUIDPipe()) personId: string, @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Query() query: Record<string, unknown>, @Body() body: unknown, @Req() request: HonRequest) {
    if (idempotencyKey !== undefined) throw new ConflictException({ code: 'IDEMPOTENCY_KEY_NOT_ACCEPTED' });
    if (Object.keys(query ?? {}).length) throw new BadRequestException({ code: 'VALIDATION_FAILED' });
    const identity = request.honIdentity;
    if (!identity) throw new ForbiddenException('HON identity context is missing.');
    const scope = await this.database.resolveAuthorizedScope(identity.externalSubject, schoolId, 'communication.message.create');
    if (!scope || scope.organizationId.toLowerCase() !== organizationId.toLowerCase() || scope.schoolId.toLowerCase() !== schoolId.toLowerCase()) {
      throw new ForbiddenException({ code: 'SCHOOL_CONTACTS_FORBIDDEN' });
    }
    const requestId = randomUUID();
    const context = { ...scope, principalType: 'HUMAN_USER' as const, requestId, correlationId: requestId, idempotencyKey: '', source: 'HUMAN_UI' as const,
      externalSubject: identity.externalSubject };
    return { data: await this.values.checkoutLink(context, personId, body), meta: { requestId, correlationId: requestId } };
  }
}
