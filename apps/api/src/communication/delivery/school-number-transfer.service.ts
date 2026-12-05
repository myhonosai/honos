import {
  BadRequestException, ConflictException, ForbiddenException, HttpException, Injectable, NotFoundException, ServiceUnavailableException,
} from '@nestjs/common';
import {
  validateSchoolNumberTransferRequest, verifySchoolNumberTransfer, verifySchoolNumberTransferList, type SchoolNumberTransfer,
} from '@hon/contracts';
import { RuntimeDatabaseService } from '../../foundation/runtime-database.service.js';
import type { SchoolNumberContext } from './school-number.service.js';

const HUMAN_SETTINGS = "SELECT set_config('app.hon_source','HUMAN_UI',true),set_config('app.hon_external_subject',$1,true),set_config('app.hon_action_request_id','',true),set_config('app.hon_delegated_by_principal_id','',true)";
const LIMITS = "SET LOCAL statement_timeout='5s'; SET LOCAL lock_timeout='2s'; SET LOCAL log_parameter_max_length_on_error=0";
const KEY = /^[A-Za-z0-9._:-]{8,128}$/;

const ERRORS: Record<string, [string[], (code: string) => HttpException]> = {
  SENDER_MANAGE_FORBIDDEN: [['42501'], code => new ForbiddenException({ code, detail: 'Only a school owner with an active HON plan can bring the school number.' })],
  INVALID_NUMBER_TRANSFER: [['22023'], code => new BadRequestException({ code })],
  IDEMPOTENCY_KEY_REUSED: [['22023'], code => new ConflictException({ code, detail: 'This key was already used for a different number.' })],
  SCHOOL_NUMBER_EXISTS: [['55000'], code => new ConflictException({ code, detail: 'This school already has its own HON number.' })],
  NUMBER_ORDER_OPEN: [['55000'], code => new ConflictException({ code, detail: 'This school has a number purchase in progress. Cancel it first.' })],
  NUMBER_TRANSFER_OPEN: [['55000'], code => new ConflictException({ code, detail: 'This school already has a number move in progress.' })],
  NUMBER_ALREADY_IN_HON: [['55000'], code => new ConflictException({ code, detail: 'That number or Twilio account is already in HON.' })],
  NUMBER_TRANSFER_NOT_CANCELLABLE: [['55000'], code => new ConflictException({ code, detail: 'This move can no longer be cancelled.' })],
  NUMBER_TRANSFER_NOT_WAITING: [['55000'], code => new ConflictException({ code, detail: 'HON has not made your school account yet. Check back after HQ approves.' })],
  NUMBER_TRANSFER_NOT_FOUND: [['P0002'], code => new NotFoundException({ code })],
  VERSION_CONFLICT: [['40001'], code => new ConflictException({ code, detail: 'The move changed. Reload and try again.' })],
};
function translate(error: unknown): never {
  if (error instanceof HttpException) throw error;
  const sqlState = (error as { code?: string })?.code ?? '', message = (error as { message?: string })?.message ?? '';
  const known = ERRORS[message];
  if (known && known[0].includes(sqlState)) throw known[1](message);
  if (sqlState === '42501') throw new ForbiddenException({ code: 'SENDER_MANAGE_FORBIDDEN' });
  if (['22023', '22P02', '22003'].includes(sqlState)) throw new BadRequestException({ code: 'INVALID_NUMBER_TRANSFER' });
  throw new ServiceUnavailableException({ code: 'NUMBER_TRANSFER_UNAVAILABLE', detail: 'Nothing changed. Reload, or retry with the same key.' });
}

/**
 * 0743: a school owner asks HON to bring the number it already has on its own Twilio account, cancels before it
 * arrives, and records that they sent the move request to Twilio Support. Every call runs a protected definer
 * function that re-proves the direct human, communication.sender.manage at the session school and an active HON plan.
 * Nothing here calls Twilio: HQ approves, and the transfer worker makes the subaccount and checks for the number.
 */
@Injectable()
export class SchoolNumberTransferService {
  constructor(private readonly database: RuntimeDatabaseService) {}

  /** HON's own parent Twilio account; a school can never name it as the account it moves a number from. Tests replace it. */
  parentAccountSid: () => string | undefined = () => process.env.TWILIO_ACCOUNT_SID;

  async list(context: SchoolNumberContext): Promise<SchoolNumberTransfer[]> {
    this.assertHuman(context, false);
    const data = await this.call<{ transfers?: unknown }>(context, 'SELECT hon.read_school_number_transfers($1) AS data', [context.externalSubject]);
    if (!data || Object.keys(data).join(',') !== 'transfers') throw new ServiceUnavailableException({ code: 'NUMBER_TRANSFER_UNAVAILABLE' });
    try { return verifySchoolNumberTransferList(data.transfers); } catch { throw new ServiceUnavailableException({ code: 'NUMBER_TRANSFER_UNAVAILABLE' }); }
  }

  async request(context: SchoolNumberContext, body: unknown): Promise<SchoolNumberTransfer> {
    this.assertHuman(context, true);
    let input;
    try { input = validateSchoolNumberTransferRequest(body); } catch { throw new BadRequestException({ code: 'INVALID_NUMBER_TRANSFER' }); }
    if (!KEY.test(context.idempotencyKey)) throw new BadRequestException({ code: 'IDEMPOTENCY_KEY_REQUIRED' });
    if (input.losingAccountSid === this.parentAccountSid()?.trim()) throw ERRORS.NUMBER_ALREADY_IN_HON![1]('NUMBER_ALREADY_IN_HON');
    const transfer = this.verify(await this.call(context, 'SELECT hon.request_school_number_transfer($1,$2::jsonb,$3) AS data',
      [context.externalSubject, JSON.stringify(input), context.idempotencyKey]));
    if (transfer.phoneE164 !== input.phoneE164 || transfer.schoolId !== context.schoolId) throw new ServiceUnavailableException({ code: 'NUMBER_TRANSFER_UNAVAILABLE' });
    return transfer;
  }

  async cancel(context: SchoolNumberContext, transferId: string, body: unknown): Promise<SchoolNumberTransfer> {
    return this.versioned(context, transferId, body, 'SELECT hon.cancel_school_number_transfer($1,$2::uuid,$3::integer) AS data');
  }

  async markFiled(context: SchoolNumberContext, transferId: string, body: unknown): Promise<SchoolNumberTransfer> {
    return this.versioned(context, transferId, body, 'SELECT hon.mark_school_number_transfer_filed($1,$2::uuid,$3::integer) AS data');
  }

  private async versioned(context: SchoolNumberContext, transferId: string, body: unknown, sql: string): Promise<SchoolNumberTransfer> {
    this.assertHuman(context, true);
    const input = body as Record<string, unknown> | null;
    if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).join(',') !== 'expectedVersion'
      || !Number.isSafeInteger(input.expectedVersion) || (input.expectedVersion as number) < 1) throw new BadRequestException({ code: 'INVALID_NUMBER_TRANSFER' });
    const transfer = this.verify(await this.call(context, sql, [context.externalSubject, transferId, input.expectedVersion]));
    if (transfer.transferId.toLowerCase() !== transferId.toLowerCase()) throw new ServiceUnavailableException({ code: 'NUMBER_TRANSFER_UNAVAILABLE' });
    return transfer;
  }

  private verify(data: unknown): SchoolNumberTransfer {
    try { return verifySchoolNumberTransfer(data); } catch { throw new ServiceUnavailableException({ code: 'NUMBER_TRANSFER_UNAVAILABLE' }); }
  }

  private async call<T>(context: SchoolNumberContext, sql: string, args: unknown[]): Promise<T | undefined> {
    try {
      return await this.database.withTenantTransaction(context, async client => {
        await client.query(LIMITS); await client.query(HUMAN_SETTINGS, [context.externalSubject]);
        return (await client.query<{ data: T }>(sql, args)).rows[0]?.data;
      });
    } catch (error) { return translate(error); }
  }

  private assertHuman(context: SchoolNumberContext, command: boolean): void {
    if (context.principalType !== 'HUMAN_USER' || context.source !== 'HUMAN_UI' || !context.externalSubject
      || (command ? !context.idempotencyKey || context.idempotencyKey.length > 128 : context.idempotencyKey !== '')) throw new ForbiddenException({ code: 'SENDER_MANAGE_FORBIDDEN' });
  }
}
