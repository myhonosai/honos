import { BadRequestException, Body, ConflictException, Controller, ForbiddenException, Get, Header, Headers, HttpCode, Injectable, Param, ParseUUIDPipe, Post, Query, Req,
  Res, UseGuards } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { Response } from 'express';
import { HonIdentityGuard } from '../foundation/hon-identity.guard.js';
import type { HonRequest } from '../foundation/hon-identity.service.js';
import { RuntimeDatabaseService } from '../foundation/runtime-database.service.js';
import { MembershipActivationHumanUiGuard } from '../billing/membership-activation-human-ui.guard.js';
import type { MembershipLifecycleContext } from '../billing/membership.service.js';
import { SchoolContactFieldsService } from './school-contact-fields.service.js';

/** 0793: each contact field call is its own browser command, so none replays as another. */
@Injectable()
export class SchoolContactFieldsReadGuard extends MembershipActivationHumanUiGuard {
  protected override readonly command: string = 'people.contact_field.read';
}
@Injectable()
export class SchoolContactFieldSaveGuard extends MembershipActivationHumanUiGuard {
  protected override readonly command: string = 'people.contact_field.save';
}
@Injectable()
export class SchoolContactFieldValuesGuard extends MembershipActivationHumanUiGuard {
  protected override readonly command: string = 'people.contact_field.values';
}

function idempotencyKey(key: string | undefined): string {
  if (typeof key !== 'string' || !key || key.trim() !== key || key.length > 200 || /[\u0000-\u001f\u007f]/.test(key)) {
    throw new ConflictException({ code: 'IDEMPOTENCY_KEY_REQUIRED', detail: 'A unique Idempotency-Key header is required.' });
  }
  return key;
}

/**
 * Contact custom fields (0793): the school's fields (Settings) and one contact's values (contact card). Route identifiers are
 * never authority: the scope comes from the verified session for the permission the call needs, and the database re-proves it.
 */
@Controller('organizations/:organizationId/schools/:schoolId')
@UseGuards(HonIdentityGuard)
export class SchoolContactFieldsController {
  constructor(private readonly database: RuntimeDatabaseService, private readonly fields: SchoolContactFieldsService) {}

  @Get('contact-fields')
  @UseGuards(SchoolContactFieldsReadGuard)
  @Header('Cache-Control', 'private, no-store')
  @Header('Referrer-Policy', 'no-referrer')
  async list(@Param('organizationId', new ParseUUIDPipe()) organizationId: string, @Param('schoolId', new ParseUUIDPipe()) schoolId: string,
    @Headers('idempotency-key') key: string | undefined, @Query() query: Record<string, unknown>, @Req() request: HonRequest) {
    if (key !== undefined) throw new ConflictException({ code: 'IDEMPOTENCY_KEY_NOT_ACCEPTED' });
    if (Object.keys(query ?? {}).length) throw new BadRequestException({ code: 'VALIDATION_FAILED' });
    const context = await this.context(request, organizationId, schoolId, 'people.read', '');
    return { data: await this.fields.list(context), meta: { requestId: context.requestId } };
  }

  @Post('contact-fields')
  @HttpCode(201)
  @UseGuards(SchoolContactFieldSaveGuard)
  @Header('Cache-Control', 'private, no-store')
  async save(@Param('organizationId', new ParseUUIDPipe()) organizationId: string, @Param('schoolId', new ParseUUIDPipe()) schoolId: string,
    @Headers('idempotency-key') key: string | undefined, @Query() query: Record<string, unknown>, @Body() body: unknown, @Req() request: HonRequest,
    @Res({ passthrough: true }) response: Response) {
    if (Object.keys(query ?? {}).length) throw new BadRequestException({ code: 'VALIDATION_FAILED' });
    const context = await this.context(request, organizationId, schoolId, 'people.update', idempotencyKey(key));
    const result = await this.fields.save(context, body);
    response.status(result.replayed ? 200 : 201);
    return { data: result.receipt, meta: { requestId: context.requestId, replayed: result.replayed } };
  }

  @Get('contacts/:personId/field-values')
  @UseGuards(SchoolContactFieldsReadGuard)
  @Header('Cache-Control', 'private, no-store')
  @Header('Referrer-Policy', 'no-referrer')
  async values(@Param('organizationId', new ParseUUIDPipe()) organizationId: string, @Param('schoolId', new ParseUUIDPipe()) schoolId: string,
    @Param('personId', new ParseUUIDPipe()) personId: string, @Headers('idempotency-key') key: string | undefined, @Query() query: Record<string, unknown>,
    @Req() request: HonRequest) {
    if (key !== undefined) throw new ConflictException({ code: 'IDEMPOTENCY_KEY_NOT_ACCEPTED' });
    if (Object.keys(query ?? {}).length) throw new BadRequestException({ code: 'VALIDATION_FAILED' });
    const context = await this.context(request, organizationId, schoolId, 'people.read', '');
    return { data: await this.fields.values(context, personId.toLowerCase()), meta: { requestId: context.requestId } };
  }

  @Post('contacts/:personId/field-values')
  @HttpCode(201)
  @UseGuards(SchoolContactFieldValuesGuard)
  @Header('Cache-Control', 'private, no-store')
  async setValues(@Param('organizationId', new ParseUUIDPipe()) organizationId: string, @Param('schoolId', new ParseUUIDPipe()) schoolId: string,
    @Param('personId', new ParseUUIDPipe()) personId: string, @Headers('idempotency-key') key: string | undefined, @Query() query: Record<string, unknown>,
    @Body() body: unknown, @Req() request: HonRequest, @Res({ passthrough: true }) response: Response) {
    if (Object.keys(query ?? {}).length) throw new BadRequestException({ code: 'VALIDATION_FAILED' });
    const context = await this.context(request, organizationId, schoolId, 'people.update', idempotencyKey(key));
    const result = await this.fields.setValues(context, personId.toLowerCase(), body);
    response.status(result.replayed ? 200 : 201);
    return { data: result.receipt, meta: { requestId: context.requestId, replayed: result.replayed } };
  }

  private async context(request: HonRequest, organizationId: string, schoolId: string, permission: string, idempotencyKey: string): Promise<MembershipLifecycleContext> {
    const identity = request.honIdentity;
    if (!identity) throw new ForbiddenException('HON identity context is missing.');
    const scope = await this.database.resolveAuthorizedScope(identity.externalSubject, schoolId, permission);
    if (!scope || scope.organizationId.toLowerCase() !== organizationId.toLowerCase() || scope.schoolId.toLowerCase() !== schoolId.toLowerCase()) {
      throw new ForbiddenException({ code: 'SCHOOL_CONTACTS_FORBIDDEN' });
    }
    const requestId = randomUUID();
    return { ...scope, principalType: 'HUMAN_USER', requestId, correlationId: requestId, idempotencyKey, source: 'HUMAN_UI', externalSubject: identity.externalSubject };
  }
}
