import { BadRequestException, ConflictException, ForbiddenException, HttpException, Injectable, ServiceUnavailableException } from '@nestjs/common';
import { validateSaveMetaCapiInput, verifyMetaCapiSettings, type MetaCapiPage, type MetaCapiSettings } from '@hon/contracts';
import { RuntimeDatabaseService } from '../../foundation/runtime-database.service.js';
import type { MembershipLifecycleContext } from '../../billing/membership.service.js';
import { metaCapiSending, metaCapiVaultFromEnvironment } from './meta-capi-vault.js';

const HUMAN_SETTINGS = "SELECT set_config('app.hon_source','HUMAN_UI',true),set_config('app.hon_external_subject',$1,true),set_config('app.hon_action_request_id','',true),set_config('app.hon_delegated_by_principal_id','',true)";
const READ_LIMITS = "SET LOCAL statement_timeout='5s'; SET LOCAL lock_timeout='3s'; SET LOCAL log_parameter_max_length_on_error=0";
const WRITE_LIMITS = "SET LOCAL statement_timeout='10s'; SET LOCAL lock_timeout='5s'; SET LOCAL log_parameter_max_length_on_error=0";

const ERRORS: Record<string, (code: string) => HttpException> = {
  VALIDATION_FAILED: code => new BadRequestException({ code }),
  META_CAPI_FORBIDDEN: code => new ForbiddenException({ code }),
  META_CAPI_TOKEN_REQUIRED: code => new BadRequestException({ code, detail: 'Enter the dataset ID and the access token to turn this on.' }),
  VERSION_CONFLICT: code => new ConflictException({ code, detail: 'These settings changed. Refresh to see the latest.' }),
  IDEMPOTENCY_KEY_REUSED: code => new ConflictException({ code, detail: 'The idempotency key was already used for a different command.' }),
  IDEMPOTENCY_IN_PROGRESS: code => new ConflictException({ code, detail: 'The matching command is being processed.' }),
};
export function translateMetaCapiError(error: unknown): never {
  if (error instanceof HttpException) throw error;
  const sqlState = (error as { code?: string })?.code ?? '';
  const message = (error as { message?: string })?.message ?? '';
  const known = ERRORS[message];
  if (known && ['22023', '42501', '40001', '23505'].includes(sqlState)) throw known(message);
  if (sqlState === '42501') throw new ForbiddenException({ code: 'META_CAPI_FORBIDDEN' });
  if (['40001', '40P01', '55P03', '23505'].includes(sqlState)) throw new ConflictException({ code: 'META_CAPI_CONFLICT' });
  if (['22023', '22P02', '23514'].includes(sqlState)) throw new BadRequestException({ code: 'VALIDATION_FAILED' });
  throw new ServiceUnavailableException({ code: 'META_CAPI_UNAVAILABLE', detail: 'No verified result is available.' });
}
function subjectOk(subject: unknown): subject is string {
  return typeof subject === 'string' && subject.length > 0 && subject.length <= 200 && subject.trim() === subject;
}
function keyOk(key: unknown): key is string {
  return typeof key === 'string' && key.length > 0 && key.trim() === key && key.length <= 200 && !/[\u0000-\u001f\u007f]/.test(key);
}

/**
 * 0801 Meta Conversions API settings. Staff with marketing.social.ads, re-proved by every database call. A new access token
 * is sealed here (HON_META_CAPI_VAULT_KEY) before it reaches the database and is never returned; only its last four
 * characters are. Nothing is sent from here: the worker sends only when the owner approved it (HON_META_CAPI_APPROVED).
 */
@Injectable()
export class MetaCapiService {
  constructor(private readonly database: RuntimeDatabaseService) {}

  async read(context: MembershipLifecycleContext): Promise<MetaCapiPage> {
    this.assertStaff(context, false);
    try {
      const settings = await this.database.withTenantReadOnlyTransaction(context, async client => {
        await client.query(READ_LIMITS);
        await client.query(HUMAN_SETTINGS, [context.externalSubject]);
        const result = await client.query<{ data: unknown }>('SELECT hon.read_school_meta_capi($1) AS data', [context.externalSubject]);
        if (result.rows.length !== 1) throw new Error('Unverified Meta conversions read.');
        return verifyMetaCapiSettings(result.rows[0]!.data);
      });
      return { settings, sending: metaCapiSending(process.env) };
    } catch (error) { return translateMetaCapiError(error); }
  }

  async save(context: MembershipLifecycleContext, value: unknown): Promise<{ receipt: MetaCapiSettings; replayed: boolean }> {
    this.assertStaff(context, true);
    let input;
    try { input = validateSaveMetaCapiInput(value); } catch { throw new BadRequestException({ code: 'VALIDATION_FAILED' }); }
    let token: unknown = undefined;
    if (typeof input.accessToken === 'string') {
      const vault = metaCapiVaultFromEnvironment(process.env);
      if (!vault) throw new ServiceUnavailableException({ code: 'META_CAPI_NOT_CONFIGURED', detail: 'This server cannot store a Meta token yet.' });
      token = vault.seal({ schoolId: context.schoolId, datasetId: input.datasetId! }, input.accessToken);
    } else if (input.accessToken === null) token = null;
    const p = { datasetId: input.datasetId, enabled: input.enabled, expectedVersion: input.expectedVersion, ...(token !== undefined ? { token } : {}) };
    try {
      return await this.database.withTenantTransaction(context, async client => {
        await client.query(WRITE_LIMITS);
        await client.query(HUMAN_SETTINGS, [context.externalSubject]);
        const result = await client.query<{ data: Record<string, unknown> }>('SELECT hon.set_school_meta_capi($1,$2::jsonb,$3,$4::uuid,$5::uuid) AS data',
          [context.externalSubject, JSON.stringify(p), context.idempotencyKey, context.requestId, context.correlationId]);
        const data = result.rows[0]?.data;
        if (result.rows.length !== 1 || !data || Object.keys(data).sort().join(',') !== 'receipt,replayed' || typeof data.replayed !== 'boolean') {
          throw new Error('Unverified Meta conversions receipt.');
        }
        return { receipt: verifyMetaCapiSettings(data.receipt, input), replayed: data.replayed };
      });
    } catch (error) { return translateMetaCapiError(error); }
  }

  private assertStaff(context: MembershipLifecycleContext, command: boolean): void {
    if (context.principalType !== 'HUMAN_USER' || context.source !== 'HUMAN_UI' || context.actionRequestId || context.delegatedByPrincipalId) {
      throw new ForbiddenException({ code: 'HUMAN_COMMAND_REQUIRED', detail: 'Meta conversions accept only direct human commands.' });
    }
    if (!subjectOk(context.externalSubject)) throw new ForbiddenException({ code: 'META_CAPI_FORBIDDEN' });
    if (!command) {
      if (context.idempotencyKey !== '') throw new ConflictException({ code: 'IDEMPOTENCY_KEY_NOT_ACCEPTED' });
      return;
    }
    if (!keyOk(context.idempotencyKey)) throw new ConflictException({ code: 'IDEMPOTENCY_KEY_REQUIRED', detail: 'A unique Idempotency-Key header is required.' });
  }
}
