import {
  BadRequestException, Body, ConflictException, Controller, ForbiddenException, Get, Header, Headers, HttpCode, HttpException, Injectable,
  Param, ParseUUIDPipe, Post, Query, Req, ServiceUnavailableException, UseGuards,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import {
  validateStaffAlertPhone, validateStaffAlertPhoneInput, validateStaffAlertPhoneReceipt, validateStaffAlertPhoneVerifyInput, validateStaffAlertReceipt,
  validateStaffAlertSettings, validateStaffAlertSettingsInput, type StaffAlertPhone, type StaffAlertPhoneReceipt, type StaffAlertReceipt, type StaffAlertSettings,
} from '@hon/contracts';
import { HonIdentityGuard } from '../foundation/hon-identity.guard.js';
import type { HonRequest } from '../foundation/hon-identity.service.js';
import { RuntimeDatabaseService, type ResolvedPrincipalScope } from '../foundation/runtime-database.service.js';
import { CampaignHumanUiGuard } from '../marketing/campaign-human-ui.guard.js';

export const STAFF_ALERTS_COMMAND = 'staff-alerts';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
type Scope = ResolvedPrincipalScope & { externalSubject: string };

/** Maps a database refusal. Nothing is ever reported as saved unless the database said so. */
export function staffAlertError(error: unknown): never {
  if (error instanceof HttpException) throw error;
  const code = (error as { code?: string }).code;
  if (code === '42501') throw new ForbiddenException({ code: 'STAFF_ALERT_FORBIDDEN' });
  if (code === '22023' || code === '22P02') throw new BadRequestException({ code: 'INVALID_STAFF_ALERTS' });
  // 0820: three codes an hour, or a code that is used up, expired or never sent.
  if (code === 'P0001') {
    const message = (error as { message?: string }).message;
    if (message === 'STAFF_ALERT_CODE_LIMIT') throw new HttpException({ code: 'STAFF_ALERT_CODE_LIMIT', detail: 'Three codes were sent in the last hour. Try again later.' }, 429);
    if (message === 'STAFF_ALERT_CODE_EXPIRED') throw new ConflictException({ code: 'STAFF_ALERT_CODE_EXPIRED', detail: 'This code has expired. Send a new one.' });
  }
  if (code === '23505') throw new ConflictException({ code: 'STAFF_ALERT_IDEMPOTENCY_CONFLICT', detail: 'This Idempotency-Key was already used with a different request.' });
  if (code === '40001' || code === '57014' || code === '55P03') throw new ServiceUnavailableException({ code: 'STAFF_ALERTS_TIMEOUT', detail: 'No success assumed. Read your alerts before resending.' });
  throw new ServiceUnavailableException({ code: 'STAFF_ALERTS_UNAVAILABLE' });
}

@Injectable()
export class StaffAlertsService {
  constructor(private readonly database: RuntimeDatabaseService) {}

  /** The path is not authority: the live resolver derives principal and school from the verified identity. */
  async scope(externalSubject: string, organizationId: string, schoolId: string): Promise<Scope> {
    let scope: ResolvedPrincipalScope | undefined;
    // Anyone who can see at least one kind of alert at this school; the database re-checks each switch's own permission.
    for (const permission of ['conversation.read', 'people.read', 'schedule.session.read', 'school_pay.read', 'billing.membership.read']) {
      scope = await this.database.resolveAuthorizedScope(externalSubject, schoolId, permission);
      if (scope) break;
    }
    if (!scope || scope.organizationId !== organizationId || scope.schoolId !== schoolId) throw new ForbiddenException({ code: 'STAFF_ALERT_FORBIDDEN' });
    return { ...scope, externalSubject };
  }

  private async transaction<T>(scope: Scope, work: (client: PoolClient) => Promise<T>, readOnly: boolean): Promise<T> {
    try {
      const run = async (client: PoolClient) => {
        await client.query("SELECT set_config('app.hon_source','HUMAN_UI',true),set_config('app.hon_external_subject',$1,true),set_config('app.hon_action_request_id','',true),set_config('app.hon_delegated_by_principal_id','',true)", [scope.externalSubject]);
        await client.query("SET LOCAL statement_timeout='5s'; SET LOCAL lock_timeout='3s'; SET LOCAL log_parameter_max_length_on_error=0");
        return work(client);
      };
      const context = { organizationId: scope.organizationId, schoolId: scope.schoolId, principalId: scope.principalId, principalType: 'HUMAN_USER' as const, requestId: randomUUID() };
      // read_my_staff_alerts is VOLATILE only because it checks the actor; it writes nothing.
      return readOnly ? await this.database.withTenantReadOnlyTransaction(context, run) : await this.database.withTenantTransaction(context, run);
    } catch (error) { return staffAlertError(error); }
  }

  async read(scope: Scope): Promise<StaffAlertSettings> {
    const data = await this.transaction(scope, async (client) => (await client.query<{ data: unknown }>('SELECT hon.read_my_staff_alerts($1) data', [scope.externalSubject])).rows[0]!.data, true);
    try { return validateStaffAlertSettings(data); } catch { throw new ServiceUnavailableException({ code: 'STAFF_ALERTS_UNAVAILABLE' }); }
  }

  async set(scope: Scope, input: unknown, key: string | undefined): Promise<StaffAlertReceipt> {
    if (typeof key !== 'string' || !UUID.test(key)) throw new BadRequestException({ code: 'IDEMPOTENCY_KEY_REQUIRED' });
    let body: unknown;
    try { body = validateStaffAlertSettingsInput(input); } catch { throw new BadRequestException({ code: 'INVALID_STAFF_ALERTS', detail: 'Send newLeads, newMessages, newBookings, paymentFailures, expiringMemberships and promotions (true or false).' }); }
    const data = await this.transaction(scope, async (client) => (await client.query<{ data: unknown }>(
      "SELECT hon.set_my_staff_alerts($1,$2::jsonb,$3,current_setting('app.hon_request_id')::uuid,current_setting('app.hon_request_id')::uuid) data",
      [scope.externalSubject, JSON.stringify(body), key])).rows[0]!.data, false);
    try { return validateStaffAlertReceipt(data); } catch { throw new ServiceUnavailableException({ code: 'STAFF_ALERTS_UNAVAILABLE' }); }
  }

  /** 0820: the staff member's own mobile number for "Text me about new leads". */
  async readPhone(scope: Scope): Promise<StaffAlertPhone> {
    const data = await this.transaction(scope, async (client) => (await client.query<{ data: unknown }>('SELECT hon.read_my_staff_alert_phone($1) data', [scope.externalSubject])).rows[0]!.data, true);
    try { return validateStaffAlertPhone(data); } catch { throw new ServiceUnavailableException({ code: 'STAFF_ALERTS_UNAVAILABLE' }); }
  }

  /** SET saves the number and switch (a new or unverified number queues a code); VERIFY checks the code. */
  async phoneCommand(scope: Scope, action: 'SET' | 'VERIFY', input: unknown, key: string | undefined): Promise<StaffAlertPhoneReceipt> {
    if (typeof key !== 'string' || !UUID.test(key)) throw new BadRequestException({ code: 'IDEMPOTENCY_KEY_REQUIRED' });
    let body: unknown;
    try { body = action === 'SET' ? validateStaffAlertPhoneInput(input) : validateStaffAlertPhoneVerifyInput(input); } catch {
      throw new BadRequestException({ code: 'INVALID_STAFF_ALERTS', detail: action === 'SET' ? 'Send phoneE164 (+ and country code, or null) and leadTexts (true or false).' : 'Send the 6-digit code.' });
    }
    const fn = action === 'SET' ? 'hon.set_my_staff_alert_phone' : 'hon.verify_my_staff_alert_phone';
    const data = await this.transaction(scope, async (client) => (await client.query<{ data: unknown }>(
      `SELECT ${fn}($1,$2::jsonb,$3,current_setting('app.hon_request_id')::uuid,current_setting('app.hon_request_id')::uuid) data`,
      [scope.externalSubject, JSON.stringify(body), key])).rows[0]!.data, false);
    try { return validateStaffAlertPhoneReceipt(data); } catch { throw new ServiceUnavailableException({ code: 'STAFF_ALERTS_UNAVAILABLE' }); }
  }
}

@Injectable()
export class StaffAlertsHumanUiGuard extends CampaignHumanUiGuard { protected readonly command: string = STAFF_ALERTS_COMMAND; }

@Controller('organizations/:organizationId/schools/:schoolId/staff-alerts')
@UseGuards(HonIdentityGuard, StaffAlertsHumanUiGuard)
export class StaffAlertsController {
  constructor(private readonly alerts: StaffAlertsService) {}

  private subject(request: HonRequest): string {
    const subject = request.honIdentity?.externalSubject;
    if (!subject) throw new ForbiddenException({ code: 'STAFF_ALERT_FORBIDDEN' });
    return subject;
  }
  private noQuery(query: Record<string, unknown>) { if (Object.keys(query).length) throw new BadRequestException({ code: 'INVALID_STAFF_ALERTS' }); }

  @Header('Cache-Control', 'private, no-store') @Get('me')
  async read(@Req() req: HonRequest, @Param('organizationId', new ParseUUIDPipe()) org: string, @Param('schoolId', new ParseUUIDPipe()) school: string, @Query() query: Record<string, unknown>) {
    this.noQuery(query); return { data: await this.alerts.read(await this.alerts.scope(this.subject(req), org, school)) };
  }
  @Header('Cache-Control', 'private, no-store') @Post('me') @HttpCode(200)
  async set(@Req() req: HonRequest, @Param('organizationId', new ParseUUIDPipe()) org: string, @Param('schoolId', new ParseUUIDPipe()) school: string, @Body() input: unknown, @Headers('idempotency-key') key: string | undefined, @Query() query: Record<string, unknown>) {
    this.noQuery(query); return { data: await this.alerts.set(await this.alerts.scope(this.subject(req), org, school), input, key) };
  }
  @Header('Cache-Control', 'private, no-store') @Get('me/phone')
  async readPhone(@Req() req: HonRequest, @Param('organizationId', new ParseUUIDPipe()) org: string, @Param('schoolId', new ParseUUIDPipe()) school: string, @Query() query: Record<string, unknown>) {
    this.noQuery(query); return { data: await this.alerts.readPhone(await this.alerts.scope(this.subject(req), org, school)) };
  }
  @Header('Cache-Control', 'private, no-store') @Post('me/phone') @HttpCode(200)
  async setPhone(@Req() req: HonRequest, @Param('organizationId', new ParseUUIDPipe()) org: string, @Param('schoolId', new ParseUUIDPipe()) school: string, @Body() input: unknown, @Headers('idempotency-key') key: string | undefined, @Query() query: Record<string, unknown>) {
    this.noQuery(query); return { data: await this.alerts.phoneCommand(await this.alerts.scope(this.subject(req), org, school), 'SET', input, key) };
  }
  @Header('Cache-Control', 'private, no-store') @Post('me/phone/verify') @HttpCode(200)
  async verifyPhone(@Req() req: HonRequest, @Param('organizationId', new ParseUUIDPipe()) org: string, @Param('schoolId', new ParseUUIDPipe()) school: string, @Body() input: unknown, @Headers('idempotency-key') key: string | undefined, @Query() query: Record<string, unknown>) {
    this.noQuery(query); return { data: await this.alerts.phoneCommand(await this.alerts.scope(this.subject(req), org, school), 'VERIFY', input, key) };
  }
}
