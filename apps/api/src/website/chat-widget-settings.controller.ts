import {
  BadRequestException, Body, ConflictException, Controller, ForbiddenException, Get, Header, Headers, HttpCode, HttpException, Injectable,
  Param, ParseUUIDPipe, Post, Query, Req, ServiceUnavailableException, UseGuards,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import { validateChatWidgetReceipt, validateChatWidgetSettings, validateChatWidgetSettingsInput, type ChatWidgetReceipt, type ChatWidgetSettings } from '@hon/contracts';
import { HonIdentityGuard } from '../foundation/hon-identity.guard.js';
import type { HonRequest } from '../foundation/hon-identity.service.js';
import { RuntimeDatabaseService, type ResolvedPrincipalScope } from '../foundation/runtime-database.service.js';
import { CampaignHumanUiGuard } from '../marketing/campaign-human-ui.guard.js';

/**
 * 0781 Texts > chat bubble for the school's own website: read it (conversation.read) and turn it on or off, set its words or
 * replace its code (conversation.manage). The database decides; the path is never authority.
 */
export const CHAT_WIDGET_COMMAND = 'chat-widget';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
type Scope = ResolvedPrincipalScope & { externalSubject: string };

export function chatWidgetError(error: unknown): never {
  if (error instanceof HttpException) throw error;
  const code = (error as { code?: string }).code, message = (error as { message?: string }).message ?? '';
  if (code === '42501') throw new ForbiddenException({ code: 'CHAT_WIDGET_FORBIDDEN' });
  if (code === '22023' || code === '22P02') throw new BadRequestException({ code: 'INVALID_CHAT_WIDGET' });
  if (code === '23505') throw new ConflictException({ code: 'CHAT_WIDGET_IDEMPOTENCY_CONFLICT', detail: 'This Idempotency-Key was already used with a different request.' });
  if (code === '40001' && message === 'CHAT_WIDGET_STALE') throw new ConflictException({ code: 'CHAT_WIDGET_STALE', detail: 'Someone changed the chat bubble. Refresh and try again.' });
  if (code === '40001' || code === '57014' || code === '55P03') throw new ServiceUnavailableException({ code: 'CHAT_WIDGET_TIMEOUT', detail: 'No success assumed. Read the setting before resending.' });
  throw new ServiceUnavailableException({ code: 'CHAT_WIDGET_UNAVAILABLE' });
}

@Injectable()
export class ChatWidgetSettingsService {
  constructor(private readonly database: RuntimeDatabaseService) {}
  async scope(externalSubject: string, organizationId: string, schoolId: string): Promise<Scope> {
    const scope = await this.database.resolveAuthorizedScope(externalSubject, schoolId, 'conversation.read');
    if (!scope || scope.organizationId !== organizationId || scope.schoolId !== schoolId) throw new ForbiddenException({ code: 'CHAT_WIDGET_FORBIDDEN' });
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
      return readOnly ? await this.database.withTenantReadOnlyTransaction(context, run) : await this.database.withTenantTransaction(context, run);
    } catch (error) { return chatWidgetError(error); }
  }
  async read(scope: Scope): Promise<ChatWidgetSettings> {
    const data = await this.transaction(scope, async (client) => (await client.query<{ data: unknown }>('SELECT hon.read_school_chat_widget($1) data', [scope.externalSubject])).rows[0]!.data, true);
    try { return validateChatWidgetSettings(data); } catch { throw new ServiceUnavailableException({ code: 'CHAT_WIDGET_UNAVAILABLE' }); }
  }
  async set(scope: Scope, input: unknown, key: string | undefined): Promise<ChatWidgetReceipt> {
    if (typeof key !== 'string' || !UUID.test(key)) throw new BadRequestException({ code: 'IDEMPOTENCY_KEY_REQUIRED' });
    let body: unknown;
    try { body = validateChatWidgetSettingsInput(input); }
    catch { throw new BadRequestException({ code: 'INVALID_CHAT_WIDGET', detail: 'Send enabled, heading (up to 80 characters), greeting (up to 300), newCode and expectedVersion.' }); }
    const data = await this.transaction(scope, async (client) => (await client.query<{ data: unknown }>(
      "SELECT hon.set_school_chat_widget($1,$2::jsonb,$3,current_setting('app.hon_request_id')::uuid,current_setting('app.hon_request_id')::uuid) data",
      [scope.externalSubject, JSON.stringify(body), key])).rows[0]!.data, false);
    try { return validateChatWidgetReceipt(data); } catch { throw new ServiceUnavailableException({ code: 'CHAT_WIDGET_UNAVAILABLE' }); }
  }
}

@Injectable()
export class ChatWidgetHumanUiGuard extends CampaignHumanUiGuard { protected readonly command: string = CHAT_WIDGET_COMMAND; }

@Controller('organizations/:organizationId/schools/:schoolId/chat-widget')
@UseGuards(HonIdentityGuard, ChatWidgetHumanUiGuard)
export class ChatWidgetSettingsController {
  constructor(private readonly widgets: ChatWidgetSettingsService) {}
  private subject(request: HonRequest): string {
    const subject = request.honIdentity?.externalSubject;
    if (!subject) throw new ForbiddenException({ code: 'CHAT_WIDGET_FORBIDDEN' });
    return subject;
  }
  private noQuery(query: Record<string, unknown>) { if (Object.keys(query).length) throw new BadRequestException({ code: 'INVALID_CHAT_WIDGET' }); }
  @Header('Cache-Control', 'private, no-store') @Get()
  async read(@Req() req: HonRequest, @Param('organizationId', new ParseUUIDPipe()) org: string, @Param('schoolId', new ParseUUIDPipe()) school: string, @Query() query: Record<string, unknown>) {
    this.noQuery(query); return { data: await this.widgets.read(await this.widgets.scope(this.subject(req), org, school)) };
  }
  @Header('Cache-Control', 'private, no-store') @Post() @HttpCode(200)
  async set(@Req() req: HonRequest, @Param('organizationId', new ParseUUIDPipe()) org: string, @Param('schoolId', new ParseUUIDPipe()) school: string, @Body() input: unknown, @Headers('idempotency-key') key: string | undefined, @Query() query: Record<string, unknown>) {
    this.noQuery(query); return { data: await this.widgets.set(await this.widgets.scope(this.subject(req), org, school), input, key) };
  }
}
