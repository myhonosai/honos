import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import {
  validateCreateSimpleInvoiceInput,
  validateRecordInvoiceDeliveryInput,
  verifyInvoiceDeliveries,
  verifyInvoiceDeliveryReceipt,
  verifyInvoiceDetail,
  verifySimpleInvoiceReceipt,
  type CreateSimpleInvoiceInput,
  type InvoiceDeliveries,
  type InvoiceDeliveryReceipt,
  type InvoiceDetail,
} from '@hon/contracts';
import { RuntimeDatabaseService } from '../foundation/runtime-database.service.js';
import type { MembershipLifecycleContext } from './membership.service.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const HUMAN_SETTINGS = "SELECT set_config('app.hon_source','HUMAN_UI',true),set_config('app.hon_external_subject',$1,true),set_config('app.hon_action_request_id','',true),set_config('app.hon_delegated_by_principal_id','',true)";
const READ_LIMITS = "SET LOCAL statement_timeout='5s'; SET LOCAL lock_timeout='3s'; SET LOCAL log_parameter_max_length_on_error=0";
const WRITE_LIMITS = "SET LOCAL statement_timeout='10s'; SET LOCAL lock_timeout='5s'; SET LOCAL log_parameter_max_length_on_error=0";

// Exact 0558 (and shared 0240) refusals; every unknown database failure is unavailable, never success.
const KNOWN: Record<string, (code: string) => HttpException> = {
  VALIDATION_FAILED: code => new BadRequestException({ code }),
  TUITION_RECEIVABLES_FORBIDDEN: code => new ForbiddenException({ code }),
  INVOICE_NOT_FOUND: code => new NotFoundException({ code, detail: 'The invoice is not available in this school.' }),
  BILLING_ACCOUNT_NOT_FOUND: code => new NotFoundException({ code, detail: 'The payer is not available in this school.' }),
  IDEMPOTENCY_KEY_REUSED: code => new ConflictException({ code, detail: 'The idempotency key was already used for a different command.' }),
  IDEMPOTENCY_IN_PROGRESS: code => new ConflictException({ code, detail: 'The matching command is being processed.' }),
  INVOICE_DELIVERY_NOT_RECORDABLE: code => new ConflictException({ code, detail: 'That message cannot be recorded for this invoice.' }),
  SCHOOL_TIMEZONE_INVALID: code => new ConflictException({ code, detail: 'The school timezone is not a valid IANA timezone.' }),
};
export function translateSimpleInvoiceError(error: unknown): never {
  if (error instanceof HttpException) throw error;
  const sqlState = (error as { code?: string })?.code ?? '';
  const message = (error as { message?: string })?.message ?? '';
  const known = KNOWN[message];
  if (known && ['22023', '42501', 'P0002', '40001', '23505'].includes(sqlState)) throw known(message);
  if (sqlState === '42501') throw new ForbiddenException({ code: 'TUITION_RECEIVABLES_FORBIDDEN' });
  if (['40001', '40P01', '55P03', '23505'].includes(sqlState)) throw new ConflictException({ code: 'SIMPLE_INVOICE_CONFLICT' });
  if (['22023', '22P02', '22003', '22007', '22008'].includes(sqlState)) throw new BadRequestException({ code: 'VALIDATION_FAILED' });
  throw new ServiceUnavailableException({ code: 'SIMPLE_INVOICES_UNAVAILABLE' });
}

/**
 * SI1 (0558): the simple staff invoice. Each call runs one protected definer function that re-proves the direct human
 * subject and the live school permission (billing.invoice.create, plus .issue to issue at once; the 0280 readers for the
 * detail). The runtime has no privilege on the item or detail tables. Nothing here charges, sends or contacts a provider.
 */
@Injectable()
export class SimpleInvoiceService {
  constructor(private readonly database: RuntimeDatabaseService) {}

  async create(context: MembershipLifecycleContext, value: unknown): Promise<{ invoice: InvoiceDetail; replayed: boolean }> {
    this.assertHuman(context, true);
    let input: CreateSimpleInvoiceInput;
    try { input = validateCreateSimpleInvoiceInput(value); } catch { throw new BadRequestException({ code: 'VALIDATION_FAILED' }); }
    try {
      return await this.database.withTenantTransaction(context, async client => {
        await client.query(WRITE_LIMITS);
        await client.query(HUMAN_SETTINGS, [context.externalSubject]);
        const result = await client.query<{ data: Record<string, unknown> }>('SELECT hon.create_simple_invoice($1,$2::jsonb,$3,$4::uuid,$5::uuid) AS data',
          [context.externalSubject, JSON.stringify(input), context.idempotencyKey, context.requestId, context.correlationId]);
        const data = result.rows[0]?.data;
        if (result.rows.length !== 1 || !data || Object.keys(data).sort().join(',') !== 'receipt,replayed' || typeof data.replayed !== 'boolean') {
          throw new Error('Unverified simple invoice receipt.');
        }
        // A replay reads the invoice as it is now, so it may already be issued or paid; a new one must match exactly.
        const invoice = data.replayed ? verifyInvoiceDetail(data.receipt) : verifySimpleInvoiceReceipt(data.receipt, input);
        return { invoice, replayed: data.replayed };
      });
    } catch (error) { return translateSimpleInvoiceError(error); }
  }

  async detail(context: MembershipLifecycleContext, invoiceId: string): Promise<InvoiceDetail> {
    this.assertHuman(context, false);
    if (!UUID.test(invoiceId)) throw new BadRequestException({ code: 'VALIDATION_FAILED' });
    try {
      return await this.database.withTenantReadOnlyTransaction(context, async client => {
        await client.query(READ_LIMITS);
        await client.query(HUMAN_SETTINGS, [context.externalSubject]);
        const result = await client.query<{ data: unknown }>('SELECT hon.read_school_invoice_detail($1,$2::uuid) AS data', [context.externalSubject, invoiceId]);
        if (result.rows.length !== 1) throw new Error('Unverified invoice detail.');
        return verifyInvoiceDetail(result.rows[0]!.data, invoiceId);
      });
    } catch (error) { return translateSimpleInvoiceError(error); }
  }

  /** 0789: the recorded deliveries of one invoice (the 0280 readers). */
  async deliveries(context: MembershipLifecycleContext, invoiceId: string): Promise<InvoiceDeliveries> {
    this.assertHuman(context, false);
    if (!UUID.test(invoiceId)) throw new BadRequestException({ code: 'VALIDATION_FAILED' });
    try {
      return await this.database.withTenantReadOnlyTransaction(context, async client => {
        await client.query(READ_LIMITS);
        await client.query(HUMAN_SETTINGS, [context.externalSubject]);
        const result = await client.query<{ data: unknown }>('SELECT hon.read_school_invoice_deliveries($1,$2::uuid) AS data', [context.externalSubject, invoiceId]);
        if (result.rows.length !== 1) throw new Error('Unverified invoice deliveries.');
        return verifyInvoiceDeliveries(result.rows[0]!.data, invoiceId);
      });
    } catch (error) { return translateSimpleInvoiceError(error); }
  }

  /** 0789: record the queued message that carried this invoice; the database checks the message, sender and payer. */
  async recordDelivery(context: MembershipLifecycleContext, invoiceId: string, value: unknown): Promise<InvoiceDeliveryReceipt> {
    this.assertHuman(context, true);
    if (!UUID.test(invoiceId)) throw new BadRequestException({ code: 'VALIDATION_FAILED' });
    let messageId: string;
    try { messageId = validateRecordInvoiceDeliveryInput(value).messageId; } catch { throw new BadRequestException({ code: 'VALIDATION_FAILED' }); }
    try {
      return await this.database.withTenantTransaction(context, async client => {
        await client.query(WRITE_LIMITS);
        await client.query(HUMAN_SETTINGS, [context.externalSubject]);
        const result = await client.query<{ data: unknown }>('SELECT hon.record_invoice_delivery($1,$2::jsonb,$3::uuid,$4::uuid) AS data',
          [context.externalSubject, JSON.stringify({ invoiceId: invoiceId.toLowerCase(), messageId }), context.requestId, context.correlationId]);
        if (result.rows.length !== 1) throw new Error('Unverified invoice delivery receipt.');
        return verifyInvoiceDeliveryReceipt(result.rows[0]!.data, invoiceId, messageId);
      });
    } catch (error) { return translateSimpleInvoiceError(error); }
  }

  private assertHuman(context: MembershipLifecycleContext, command: boolean): void {
    if (context.principalType !== 'HUMAN_USER' || context.source !== 'HUMAN_UI' || context.actionRequestId || context.delegatedByPrincipalId) {
      throw new ForbiddenException({ code: 'HUMAN_COMMAND_REQUIRED', detail: 'Invoices accept only direct human commands.' });
    }
    const subject = context.externalSubject;
    if (typeof subject !== 'string' || !subject || subject.trim() !== subject || subject.length > 200) throw new ForbiddenException({ code: 'TUITION_RECEIVABLES_FORBIDDEN' });
    if (!command) {
      if (context.idempotencyKey !== '') throw new ConflictException({ code: 'IDEMPOTENCY_KEY_NOT_ACCEPTED' });
      return;
    }
    if (!context.idempotencyKey || context.idempotencyKey !== context.idempotencyKey.trim() || context.idempotencyKey.length > 200) {
      throw new ConflictException({ code: 'IDEMPOTENCY_KEY_REQUIRED', detail: 'A unique Idempotency-Key header is required.' });
    }
  }
}
