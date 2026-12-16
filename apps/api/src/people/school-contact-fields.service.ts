import { BadRequestException, ConflictException, ForbiddenException, HttpException, Injectable, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import {
  validateSaveSchoolContactField, validateSetSchoolContactFieldValues, verifySchoolContactField, verifySchoolContactFieldList,
  verifySchoolContactFieldValues, verifySchoolContactFieldValuesReceipt,
  type SchoolContactField, type SchoolContactFieldList, type SchoolContactFieldValues, type SchoolContactFieldValuesReceipt,
} from '@hon/contracts';
import type { PoolClient } from 'pg';
import { RuntimeDatabaseService } from '../foundation/runtime-database.service.js';
import type { MembershipLifecycleContext } from '../billing/membership.service.js';

const HUMAN_SETTINGS = "SELECT set_config('app.hon_source','HUMAN_UI',true),set_config('app.hon_external_subject',$1,true),set_config('app.hon_action_request_id','',true),set_config('app.hon_delegated_by_principal_id','',true)";
const READ_LIMITS = "SET LOCAL statement_timeout='10s'; SET LOCAL lock_timeout='3s'; SET LOCAL log_parameter_max_length_on_error=0";
const WRITE_LIMITS = "SET LOCAL statement_timeout='15s'; SET LOCAL lock_timeout='5s'; SET LOCAL log_parameter_max_length_on_error=0";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const FIELD_KEY = /^[a-z][a-z0-9_]{0,29}$/;

export function translateContactFieldError(error: unknown): never {
  if (error instanceof HttpException) throw error;
  const sqlState = (error as { code?: string })?.code ?? '';
  const message = (error as { message?: string })?.message ?? '';
  const hint = (error as { hint?: unknown })?.hint;
  if (sqlState === '42501') throw new ForbiddenException({ code: 'SCHOOL_CONTACTS_FORBIDDEN' });
  if (sqlState === 'P0002' && message === 'SCHOOL_CONTACT_NOT_FOUND') throw new NotFoundException({ code: 'SCHOOL_CONTACT_NOT_FOUND' });
  if (sqlState === 'P0002' && message === 'CONTACT_FIELD_NOT_FOUND') throw new NotFoundException({ code: 'CONTACT_FIELD_NOT_FOUND' });
  if (sqlState === '23505' && message === 'CONTACT_FIELD_KEY_TAKEN') throw new ConflictException({ code: 'CONTACT_FIELD_KEY_TAKEN' });
  if (sqlState === '23505' && message.includes('school_contact_fields_label_idx')) throw new ConflictException({ code: 'CONTACT_FIELD_LABEL_TAKEN' });
  if (sqlState === '23505' && message === 'IDEMPOTENCY_KEY_REUSED') throw new ConflictException({ code: 'IDEMPOTENCY_KEY_REUSED' });
  if (sqlState === '40001' && message === 'CONTACT_FIELD_VERSION_CONFLICT') throw new ConflictException({ code: 'CONTACT_FIELD_VERSION_CONFLICT' });
  if (sqlState === '40001' && message === 'SCHOOL_CONTACT_VERSION_CONFLICT') throw new ConflictException({ code: 'SCHOOL_CONTACT_VERSION_CONFLICT' });
  if (sqlState === '55000' && (message === 'CONTACT_FIELD_CHOICE_IN_USE' || message === 'CONTACT_FIELDS_FULL')) throw new ConflictException({ code: message });
  if (sqlState === '22023' && message === 'CONTACT_FIELD_VALUE_INVALID') {
    throw new BadRequestException({ code: 'CONTACT_FIELD_VALUE_INVALID', ...(typeof hint === 'string' && FIELD_KEY.test(hint) ? { key: hint } : {}) });
  }
  if (['40001', '40P01', '55P03', '23505'].includes(sqlState)) throw new ConflictException({ code: 'SCHOOL_CONTACT_CONFLICT' });
  if (['22023', '22P02'].includes(sqlState)) throw new BadRequestException({ code: 'VALIDATION_FAILED' });
  throw new ServiceUnavailableException({ code: 'SCHOOL_CONTACTS_UNAVAILABLE' });
}

/**
 * Contact custom fields (0793). Reads need live people.read; writes need people.update too. Each call re-proves the
 * direct human subject in the database; writes repeat the exact version the screen showed.
 */
@Injectable()
export class SchoolContactFieldsService {
  constructor(private readonly database: RuntimeDatabaseService) {}

  async list(context: MembershipLifecycleContext): Promise<SchoolContactFieldList> {
    const subject = this.subject(context);
    return this.read(context, 'SELECT hon.read_school_contact_fields($1) AS data', [subject], verifySchoolContactFieldList);
  }

  async values(context: MembershipLifecycleContext, personId: string): Promise<SchoolContactFieldValues> {
    const subject = this.subject(context);
    if (!UUID.test(personId)) throw new BadRequestException({ code: 'VALIDATION_FAILED' });
    return this.read(context, 'SELECT hon.read_school_contact_field_values($1,$2::jsonb) AS data', [subject, JSON.stringify({ personId })],
      data => verifySchoolContactFieldValues(data, personId));
  }

  async save(context: MembershipLifecycleContext, body: unknown): Promise<{ receipt: SchoolContactField; replayed: boolean }> {
    const subject = this.subject(context);
    let input;
    try { input = validateSaveSchoolContactField(body); } catch { throw new BadRequestException({ code: 'VALIDATION_FAILED' }); }
    return this.write(context, subject, 'SELECT hon.save_school_contact_field($1,$2::jsonb,$3,$4::uuid,$5::uuid) AS data', input, receipt => {
      const field = verifySchoolContactField(receipt);
      if (field.key !== input.key || field.kind !== input.kind || (input.fieldId !== null && field.fieldId !== input.fieldId)) throw new Error('Unverified contact field.');
      return field;
    });
  }

  async setValues(context: MembershipLifecycleContext, personId: string, body: unknown): Promise<{ receipt: SchoolContactFieldValuesReceipt; replayed: boolean }> {
    const subject = this.subject(context);
    let input;
    try {
      if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).sort().join() !== 'values,version') throw new Error('shape');
      input = validateSetSchoolContactFieldValues({ personId, ...(body as object) });
    } catch { throw new BadRequestException({ code: 'VALIDATION_FAILED' }); }
    return this.write(context, subject, 'SELECT hon.set_school_contact_field_values($1,$2::jsonb,$3,$4::uuid,$5::uuid) AS data', input,
      receipt => verifySchoolContactFieldValuesReceipt(receipt, input));
  }

  private async read<T>(context: MembershipLifecycleContext, statement: string, values: unknown[], verify: (data: unknown) => T): Promise<T> {
    try {
      return await this.database.withTenantReadOnlyTransaction(context, async client => {
        await client.query(READ_LIMITS);
        await client.query(HUMAN_SETTINGS, [values[0]]);
        return verify(await this.one(client, statement, values));
      });
    } catch (error) { return translateContactFieldError(error); }
  }

  private async write<T>(context: MembershipLifecycleContext, subject: string, statement: string, input: object, verify: (receipt: unknown) => T): Promise<{ receipt: T; replayed: boolean }> {
    try {
      return await this.database.withTenantTransaction(context, async client => {
        await client.query(WRITE_LIMITS);
        await client.query(HUMAN_SETTINGS, [subject]);
        const data = await this.one(client, statement, [subject, JSON.stringify(input), context.idempotencyKey, context.requestId, context.correlationId]);
        if (!data || typeof data !== 'object' || Array.isArray(data) || Object.keys(data).sort().join() !== 'receipt,replayed'
          || typeof (data as { replayed?: unknown }).replayed !== 'boolean') throw new Error('Unverified contact field change.');
        const d = data as { receipt: unknown; replayed: boolean };
        return { receipt: verify(d.receipt), replayed: d.replayed };
      });
    } catch (error) { return translateContactFieldError(error); }
  }

  private async one(client: PoolClient, statement: string, values: unknown[]): Promise<unknown> {
    const result = await client.query<{ data: unknown }>(statement, values);
    if (result.rows.length !== 1) throw new Error('Unverified contact field data.');
    return result.rows[0]!.data;
  }

  private subject(context: MembershipLifecycleContext): string {
    if (context.principalType !== 'HUMAN_USER' || context.source !== 'HUMAN_UI' || context.actionRequestId || context.delegatedByPrincipalId) {
      throw new ForbiddenException({ code: 'HUMAN_COMMAND_REQUIRED', detail: 'Contact fields are for a signed-in staff member only.' });
    }
    const subject = context.externalSubject;
    if (typeof subject !== 'string' || !subject || subject.trim() !== subject || subject.length > 200) throw new ForbiddenException({ code: 'SCHOOL_CONTACTS_FORBIDDEN' });
    return subject;
  }
}
