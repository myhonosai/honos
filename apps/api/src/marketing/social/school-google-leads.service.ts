import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { createHash, randomBytes } from 'node:crypto';
import type { PoolClient } from 'pg';
import {
  googleLeadWebhookUrl, validateGoogleLeadSetInput, verifyGoogleLeadHook, verifyGoogleLeadSetResult, verifyGoogleLeadView,
  type GoogleLeadSetResult, type GoogleLeadView,
} from '@hon/contracts';
import { RuntimeDatabaseService } from '../../foundation/runtime-database.service.js';
import { twilioPublicOrigin } from '../../communication/delivery/twilio-text-provider.js';
import { SOCIAL_HUMAN_SETTINGS, SOCIAL_LIMITS, translateSocialError, type SchoolSocialContext, type SocialErrorTable } from './school-social.service.js';

const ERRORS: SocialErrorTable = {
  SOCIAL_FORBIDDEN: [['42501'], code => new ForbiddenException({ code, detail: 'Connecting Google lead forms needs the social accounts permission.' })],
  GOOGLE_LEADS_INVALID: [['22023'], code => new BadRequestException({ code })],
  GOOGLE_LEADS_STAGE_NOT_FOUND: [['P0002'], code => new NotFoundException({ code, detail: 'Pick an open pipeline stage of this school.' })],
  GOOGLE_LEADS_VERSION_CONFLICT: [['40001'], code => new ConflictException({ code, detail: 'Someone changed these settings. Reload and try again.' })],
  IDEMPOTENCY_KEY_REUSED: [['23505'], code => new ConflictException({ code, detail: 'The idempotency key was already used for a different request.' })],
  SOCIAL_BUSY: [['55P03'], code => new ConflictException({ code: 'GOOGLE_LEADS_BUSY', detail: 'This request is still running. Reload in a moment.' })],
};
function receipt(): never { throw new Error('Unverified Google lead form receipt.'); }
type Data = Record<string, unknown>;
export const googleLeadKeyHash = (key: string): string => createHash('sha256').update(key, 'utf8').digest('hex');

/**
 * Google lead forms (0764). Each call is one protected definer function that re-proves the direct human at the session
 * school (reading: marketing.social.read; saving: marketing.social.manage). A new key is 32 random bytes made here; the
 * database only ever sees its SHA-256 and the key is returned once, in the answer that made it.
 */
@Injectable()
export class SchoolGoogleLeadsService {
  constructor(private readonly database: RuntimeDatabaseService) {}

  private base(): string | null { return twilioPublicOrigin(process.env) ?? null; }

  async read(context: SchoolSocialContext): Promise<GoogleLeadView> {
    this.assertHuman(context, false);
    const data = await this.run(context, true, c => c.query<{ data: Data }>('SELECT hon.read_school_google_lead_hook($1) AS data', [context.externalSubject]));
    if (Object.keys(data).join(',') !== 'hook') receipt();
    const hook = data.hook === null ? null : verifyGoogleLeadHook(data.hook);
    return verifyGoogleLeadView({ hook, webhookUrl: hook ? googleLeadWebhookUrl(this.base(), hook.hookId) : null });
  }

  async save(context: SchoolSocialContext, value: unknown): Promise<{ result: GoogleLeadSetResult; replayed: boolean }> {
    this.assertHuman(context, true);
    let input;
    try { input = validateGoogleLeadSetInput(value); } catch { throw new BadRequestException({ code: 'GOOGLE_LEADS_INVALID' }); }
    const key = input.newKey ? randomBytes(32).toString('base64url') : null;
    const payload = { expectedVersion: input.expectedVersion, pipelineStageId: input.pipelineStageId, status: input.status,
      keySha256: key ? googleLeadKeyHash(key) : null };
    // The database leaves the key hash out of the command fingerprint, so a retry with the same idempotency key replays the
    // first answer without any key (only the first answer ever carries it).
    const data = await this.run(context, false, c => c.query<{ data: Data }>('SELECT hon.set_school_google_lead_hook($1,$2::jsonb,$3,$4::uuid,$5::uuid) AS data',
      [context.externalSubject, JSON.stringify(payload), context.idempotencyKey, context.requestId, context.correlationId]));
    if (Object.keys(data).sort().join(',') !== 'record,replayed' || typeof data.replayed !== 'boolean') receipt();
    const record = data.record as Data;
    if (!record || Object.keys(record).join(',') !== 'hook') receipt();
    const hook = verifyGoogleLeadHook(record.hook);
    return { result: verifyGoogleLeadSetResult({ hook, webhookUrl: googleLeadWebhookUrl(this.base(), hook.hookId), key: data.replayed ? null : key }),
      replayed: data.replayed };
  }

  private async run(context: SchoolSocialContext, readOnly: boolean, call: (client: PoolClient) => Promise<{ rows: { data: Data }[] }>): Promise<Data> {
    try {
      const body = async (client: PoolClient) => {
        await client.query(SOCIAL_LIMITS); await client.query(SOCIAL_HUMAN_SETTINGS, [context.externalSubject]);
        const r = await call(client);
        if (r.rows.length !== 1 || !r.rows[0]?.data || typeof r.rows[0].data !== 'object') receipt();
        return r.rows[0].data;
      };
      return readOnly ? await this.database.withTenantReadOnlyTransaction(context, body) : await this.database.withTenantTransaction(context, body);
    } catch (error) { return translateSocialError(error, ERRORS); }
  }

  private assertHuman(context: SchoolSocialContext, command: boolean): void {
    if (context.principalType !== 'HUMAN_USER' || context.source !== 'HUMAN_UI' || !context.externalSubject || context.actionRequestId || context.delegatedByPrincipalId
      || (command ? !context.idempotencyKey || context.idempotencyKey.length > 200 || context.idempotencyKey.trim() !== context.idempotencyKey
        : context.idempotencyKey !== '')) throw new ForbiddenException({ code: 'SOCIAL_FORBIDDEN' });
  }
}
