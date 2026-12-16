import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import {
  COMMUNICATION_DELIVERY_STATUSES,
  COMMUNICATION_EMAIL_SUBJECT_MAX,
  COMMUNICATION_MESSAGE_CHANNELS,
  COMMUNICATION_MESSAGE_LIFECYCLES,
  type CommandContext,
  type CommunicationMessageChannel,
  type CommunicationMessageLifecycle,
  type CommunicationMessageSummary,
  type CommunicationDeliveryView,
  type CreateCommunicationMessageInput,
  type QueueCommunicationMessageInput,
  COMMUNICATION_SCHEDULE_LIMITS,
} from '@hon/contracts';
import { RuntimeDatabaseService } from '../foundation/runtime-database.service.js';
import type { ListCommunicationMessagesDto } from './communication-message.dto.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const ISO_INSTANT = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}:?\d{2})$/i;

interface CommunicationMessageRow {
  id: string;
  recipientPersonId: string;
  channel: CommunicationMessageChannel;
  content: string;
  lifecycle: CommunicationMessageLifecycle;
  scheduledAt: Date | string | null;
  createdByPrincipalId: string;
  queuedByPrincipalId: string | null;
  emailSubject: string | null;
  version: number;
  createdAt: Date | string;
  updatedAt: Date | string;
}

interface IdempotencyRecord {
  request_fingerprint: string;
  status: 'IN_PROGRESS' | 'COMPLETED' | 'FAILED';
  response_body: CommunicationMessageSummary | null;
}

interface NormalizedCreateInput {
  recipientPersonId: string;
  channel: CommunicationMessageChannel;
  content: string;
  scheduledAt: string | null;
  emailSubject: string | null;
}

function validationError(detail: string): BadRequestException {
  return new BadRequestException({ code: 'VALIDATION_FAILED', detail });
}

function asIso(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : value;
}

/** Rejects timezone-free, impossible-calendar, and impossible-clock scheduled instants. */
function normalizeOptionalInstant(value: unknown): string | null {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string') throw validationError('scheduledAt must be an ISO 8601 timestamp with a timezone.');
  const normalized = value.trim();
  const match = ISO_INSTANT.exec(normalized);
  if (!match) throw validationError('scheduledAt must be an ISO 8601 timestamp with a timezone.');
  const [, yearText, monthText, dayText, hourText, minuteText, secondText] = match;
  const year = Number(yearText);
  const month = Number(monthText);
  const day = Number(dayText);
  const hour = Number(hourText);
  const minute = Number(minuteText);
  const second = secondText === undefined ? 0 : Number(secondText);
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  if (month < 1 || month > 12 || day < 1 || day > daysInMonth || hour > 23 || minute > 59 || second > 59) {
    throw validationError('scheduledAt must be a valid ISO 8601 timestamp.');
  }
  const parsed = new Date(normalized);
  if (Number.isNaN(parsed.getTime())) throw validationError('scheduledAt must be a valid ISO 8601 timestamp.');
  return parsed.toISOString();
}

/** Repeats transport validation so direct service callers cannot bypass command boundaries. */
function normalizeCreateInput(input: CreateCommunicationMessageInput): NormalizedCreateInput {
  if (!input || !UUID.test(input.recipientPersonId)) throw validationError('recipientPersonId must be a UUID.');
  if (!COMMUNICATION_MESSAGE_CHANNELS.includes(input.channel)) {
    throw validationError('channel must be SMS, EMAIL, or PUSH.');
  }
  if (typeof input.content !== 'string') throw validationError('content must be a string.');
  const content = input.content.trim();
  if (content.length < 1 || content.length > 4000) {
    throw validationError('content must contain between 1 and 4000 characters.');
  }
  let emailSubject: string | null = null;
  if (input.emailSubject !== undefined) {
    // TE1: a subject only for an email, already trimmed, 1-150 characters, one line (the 0423 column check).
    const subject = input.emailSubject;
    if (input.channel !== 'EMAIL' || typeof subject !== 'string' || subject.trim() !== subject || subject.length < 1
      || subject.length > COMMUNICATION_EMAIL_SUBJECT_MAX || /[\u0000-\u001f\u007f]/.test(subject)) {
      throw validationError('emailSubject must be 1-150 characters on one line, and only for an email.');
    }
    emailSubject = subject;
  }
  return {
    recipientPersonId: input.recipientPersonId,
    channel: input.channel,
    content,
    scheduledAt: normalizeOptionalInstant(input.scheduledAt),
    emailSubject,
  };
}

function normalizeQueueInput(input: QueueCommunicationMessageInput): QueueCommunicationMessageInput {
  if (!input || !Number.isSafeInteger(input.expectedVersion) || input.expectedVersion < 1) {
    throw validationError('expectedVersion must be a positive whole number.');
  }
  return { expectedVersion: input.expectedVersion };
}

function toSummary(row: CommunicationMessageRow): CommunicationMessageSummary {
  if (!COMMUNICATION_MESSAGE_CHANNELS.includes(row.channel)
    || !COMMUNICATION_MESSAGE_LIFECYCLES.includes(row.lifecycle)) {
    throw new Error('HON communication message query returned an invalid enum value.');
  }
  return {
    id: row.id,
    recipientPersonId: row.recipientPersonId,
    channel: row.channel,
    content: row.content,
    lifecycle: row.lifecycle,
    ...(row.scheduledAt === null ? {} : { scheduledAt: asIso(row.scheduledAt) }),
    createdByPrincipalId: row.createdByPrincipalId,
    ...(row.queuedByPrincipalId === null ? {} : { queuedByPrincipalId: row.queuedByPrincipalId }),
    ...(row.emailSubject === null ? {} : { emailSubject: row.emailSubject }),
    version: row.version,
    createdAt: asIso(row.createdAt),
    updatedAt: asIso(row.updatedAt),
  };
}

const MESSAGE_COLUMNS = `
  id,
  recipient_person_id AS "recipientPersonId",
  channel::text AS channel,
  content,
  lifecycle::text AS lifecycle,
  scheduled_at AS "scheduledAt",
  created_by_principal_id AS "createdByPrincipalId",
  queued_by_principal_id AS "queuedByPrincipalId",
  email_subject AS "emailSubject",
  version,
  created_at AS "createdAt",
  updated_at AS "updatedAt"
`;

@Injectable()
export class CommunicationMessageService {
  constructor(private readonly database: RuntimeDatabaseService) {}

  /**
   * Creates a DRAFT only. This intentionally cannot inspect contact data, call
   * a provider, send/deliver a message, alter consent, create CRM work, invoke
   * AI, or invoke the Action Engine.
   */
  async create(
    context: CommandContext,
    input: CreateCommunicationMessageInput,
  ): Promise<{ message: CommunicationMessageSummary; replayed: boolean; created: boolean }> {
    this.assertHumanUi(context, 'creation');
    const normalized = normalizeCreateInput(input);
    const requestFingerprint = createHash('sha256')
      // The subject joins the fingerprint only when given, so a create without one keeps its pre-TE1 fingerprint.
      .update(JSON.stringify({ command: 'communication.message.create', recipientPersonId: normalized.recipientPersonId, channel: normalized.channel,
        content: normalized.content, scheduledAt: normalized.scheduledAt, ...(normalized.emailSubject === null ? {} : { emailSubject: normalized.emailSubject }) }))
      .digest('hex');

    return this.database.withTenantTransaction(context, async (client) => {
      const replay = await this.reserveIdempotency(client, context, requestFingerprint);
      if (replay) return { message: replay, replayed: true, created: false };

      // This RLS-bound lookup makes a foreign-school person indistinguishable from an absent person.
      const recipient = await client.query<{ id: string }>('SELECT id FROM hon.people WHERE id = $1::uuid', [normalized.recipientPersonId]);
      if (!recipient.rowCount) throw new NotFoundException('Recipient person was not found in this school.');

      const inserted = await client.query<CommunicationMessageRow>(
        `INSERT INTO hon.communication_messages (
           organization_id, school_id, recipient_person_id, channel, content, lifecycle,
           scheduled_at, created_by_principal_id, email_subject
         ) VALUES ($1, $2, $3::uuid, $4::hon.communication_message_channel, $5, 'DRAFT', $6::timestamptz, $7::uuid, $8)
         RETURNING ${MESSAGE_COLUMNS}`,
        [
          context.organizationId,
          context.schoolId,
          normalized.recipientPersonId,
          normalized.channel,
          normalized.content,
          normalized.scheduledAt,
          context.principalId,
          normalized.emailSubject,
        ],
      );
      const row = inserted.rows[0];
      if (!row) throw new Error('HON communication message insert did not return a record.');
      const message = toSummary(row);
      await this.recordEvidence(client, context, message, null, 'CREATED', 201, 'communication.message.create', 'communication.message.drafted');
      return { message, replayed: false, created: true };
    });
  }

  /**
   * Queues exactly one DRAFT after checking the recipient's current, RLS-scoped
   * channel consent. It writes queue evidence only; delivery remains absent.
   */
  async queue(
    context: CommandContext,
    messageId: string,
    input: QueueCommunicationMessageInput,
  ): Promise<{ message: CommunicationMessageSummary; replayed: boolean }> {
    this.assertHumanUi(context, 'queueing');
    if (!UUID.test(messageId)) throw validationError('messageId must be a UUID.');
    const normalized = normalizeQueueInput(input);
    const requestFingerprint = createHash('sha256')
      .update(JSON.stringify({ command: 'communication.message.queue', messageId, expectedVersion: normalized.expectedVersion }))
      .digest('hex');

    return this.database.withTenantTransaction(context, async (client) => {
      const replay = await this.reserveIdempotency(client, context, requestFingerprint);
      if (replay) return { message: replay, replayed: true };

      const selected = await client.query<CommunicationMessageRow>(
        `SELECT ${MESSAGE_COLUMNS}
         FROM hon.communication_messages
         WHERE id = $1::uuid
         FOR UPDATE`,
        [messageId],
      );
      const current = selected.rows[0];
      if (!current) throw new NotFoundException('Communication message was not found in this school.');
      const prior = toSummary(current);
      if (current.version !== normalized.expectedVersion) {
        throw new ConflictException({
          code: 'VERSION_CONFLICT',
          detail: 'Communication message version does not match expectedVersion.',
        });
      }
      if (current.lifecycle !== 'DRAFT') {
        throw new ConflictException({
          code: 'MESSAGE_NOT_DRAFT',
          detail: 'Only a DRAFT communication message can be queued.',
        });
      }

      const consent = await client.query<{ status: 'OPTED_IN' | 'OPTED_OUT' }>(
        `SELECT status::text AS status
         FROM hon.communication_consents
         WHERE person_id = $1::uuid
           AND channel = $2::hon.communication_consent_channel`,
        [current.recipientPersonId, current.channel],
      );
      if (consent.rows[0]?.status !== 'OPTED_IN') {
        throw new ForbiddenException({
          code: 'COMMUNICATION_CONSENT_REQUIRED',
          detail: 'The recipient has not currently opted in to this communication channel.',
        });
      }

      const updated = await client.query<CommunicationMessageRow>(
        `UPDATE hon.communication_messages
         SET lifecycle = 'QUEUED',
             queued_by_principal_id = $2::uuid,
             version = version + 1,
             updated_at = now()
         WHERE id = $1::uuid
         RETURNING ${MESSAGE_COLUMNS}`,
        [messageId, context.principalId],
      );
      const row = updated.rows[0];
      if (!row) throw new Error('HON communication message queue transition did not return a record.');
      const message = toSummary(row);
      await this.recordEvidence(client, context, message, prior, 'QUEUED', 200, 'communication.message.queue', 'communication.message.queued');
      return { message, replayed: false };
    });
  }

  /**
   * Send later (Manus gap 8, owner 2026-12-15): moves a waiting scheduled message to another time, or cancels it.
   * Only a QUEUED message whose scheduled time is still at least a minute away and whose delivery has not started
   * (no 0243 delivery row) can change; the row lock serializes this with the delivery claim, which takes the same
   * row FOR UPDATE and skips anything no longer QUEUED. Nothing is sent; audit and outbox carry ids and times only.
   */
  async changeSchedule(
    context: CommandContext,
    messageId: string,
    input: { expectedVersion: number; scheduledAt?: string | undefined },
    operation: 'RESCHEDULED' | 'CANCELLED',
  ): Promise<{ message: CommunicationMessageSummary; replayed: boolean }> {
    this.assertHumanUi(context, operation === 'CANCELLED' ? 'cancelling' : 'rescheduling');
    if (!UUID.test(messageId)) throw validationError('messageId must be a UUID.');
    const { expectedVersion } = normalizeQueueInput(input);
    let scheduledAt: string | null = null;
    if (operation === 'RESCHEDULED') {
      scheduledAt = normalizeOptionalInstant(input.scheduledAt);
      if (scheduledAt === null) throw validationError('scheduledAt is required.');
    } else if (input.scheduledAt !== undefined) {
      throw validationError('scheduledAt is not accepted when cancelling.');
    }
    const command = operation === 'CANCELLED' ? 'communication.message.cancel' : 'communication.message.reschedule';
    const requestFingerprint = createHash('sha256')
      .update(JSON.stringify({ command, messageId, expectedVersion, scheduledAt }))
      .digest('hex');

    return this.database.withTenantTransaction(context, async (client) => {
      const replay = await this.reserveIdempotency(client, context, requestFingerprint);
      if (replay) return { message: replay, replayed: true };
      const selected = await client.query<CommunicationMessageRow & { waiting: boolean }>(
        `SELECT ${MESSAGE_COLUMNS},
           (lifecycle = 'QUEUED' AND origin_kind = 'STAFF' AND scheduled_at IS NOT NULL
             AND scheduled_at >= now() + make_interval(secs => $2)
             AND NOT EXISTS (SELECT 1 FROM hon.communication_deliveries d WHERE d.message_id = m.id)) AS waiting
         FROM hon.communication_messages m
         WHERE id = $1::uuid
         FOR UPDATE`,
        [messageId, COMMUNICATION_SCHEDULE_LIMITS.minLeadSeconds],
      );
      const current = selected.rows[0];
      if (!current) throw new NotFoundException('Communication message was not found in this school.');
      if (current.version !== expectedVersion) {
        throw new ConflictException({ code: 'VERSION_CONFLICT', detail: 'Communication message version does not match expectedVersion.' });
      }
      if (!current.waiting) {
        throw new ConflictException({ code: 'MESSAGE_NOT_SCHEDULED', detail: 'Only a scheduled message that has not started sending can be changed.' });
      }
      if (scheduledAt !== null) {
        const window = await client.query<{ ok: boolean }>(
          `SELECT ($1::timestamptz >= now() + make_interval(secs => $2) AND $1::timestamptz <= now() + make_interval(days => $3)) AS ok`,
          [scheduledAt, COMMUNICATION_SCHEDULE_LIMITS.minLeadSeconds, COMMUNICATION_SCHEDULE_LIMITS.maxDays],
        );
        if (!window.rows[0]?.ok) throw validationError('scheduledAt must be at least a minute and at most 60 days from now.');
      }
      const prior = toSummary(current);
      const updated = await client.query<CommunicationMessageRow>(
        operation === 'CANCELLED'
          ? `UPDATE hon.communication_messages SET lifecycle = 'CANCELLED', version = version + 1, updated_at = now()
             WHERE id = $1::uuid RETURNING ${MESSAGE_COLUMNS}`
          : `UPDATE hon.communication_messages SET scheduled_at = $2::timestamptz, version = version + 1, updated_at = now()
             WHERE id = $1::uuid RETURNING ${MESSAGE_COLUMNS}`,
        operation === 'CANCELLED' ? [messageId] : [messageId, scheduledAt],
      );
      const row = updated.rows[0];
      if (!row) throw new Error('HON communication message schedule change did not return a record.');
      const message = toSummary(row);
      await this.recordEvidence(client, context, message, prior, operation, 200, command,
        operation === 'CANCELLED' ? 'communication.message.cancelled' : 'communication.message.rescheduled');
      return { message, replayed: false };
    });
  }

  /** Bounded school-scoped list without contact addresses, provider data, or delivery state. */
  async list(
    context: Pick<CommandContext, 'organizationId' | 'schoolId' | 'principalId' | 'principalType' | 'requestId'>,
    input: ListCommunicationMessagesDto,
  ): Promise<CommunicationMessageSummary[]> {
    const limit = input.limit === undefined ? 50 : Number(input.limit);
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) {
      throw validationError('limit must be a whole number between 1 and 100.');
    }
    if (input.recipientPersonId !== undefined && !UUID.test(input.recipientPersonId)) {
      throw validationError('recipientPersonId must be a UUID.');
    }
    if (input.channel !== undefined && !COMMUNICATION_MESSAGE_CHANNELS.includes(input.channel)) {
      throw validationError('channel must be SMS, EMAIL, or PUSH.');
    }
    if (input.lifecycle !== undefined && !COMMUNICATION_MESSAGE_LIFECYCLES.includes(input.lifecycle)) {
      throw validationError('lifecycle must be DRAFT, QUEUED, or CANCELLED.');
    }
    if (input.scheduled !== undefined && input.scheduled !== 'WAITING') {
      throw validationError('scheduled must be WAITING.');
    }
    return this.database.withTenantTransaction(context, async (client) => {
      if (input.recipientPersonId) {
        const recipient = await client.query<{ id: string }>('SELECT id FROM hon.people WHERE id = $1::uuid', [input.recipientPersonId]);
        if (!recipient.rowCount) throw new NotFoundException('Recipient person was not found in this school.');
      }
      const waiting = input.scheduled === 'WAITING';
      const records = await client.query<CommunicationMessageRow>(
        `SELECT ${MESSAGE_COLUMNS}
         FROM hon.communication_messages m
         WHERE ($1::uuid IS NULL OR recipient_person_id = $1::uuid)
           AND ($2::hon.communication_message_channel IS NULL OR channel = $2::hon.communication_message_channel)
           AND ($3::hon.communication_message_lifecycle IS NULL OR lifecycle = $3::hon.communication_message_lifecycle)
           AND (NOT $5::boolean OR (lifecycle = 'QUEUED' AND origin_kind = 'STAFF' AND scheduled_at IS NOT NULL AND scheduled_at > now()
             AND NOT EXISTS (SELECT 1 FROM hon.communication_deliveries d WHERE d.message_id = m.id)))
         ORDER BY ${waiting ? 'scheduled_at ASC, id ASC' : 'created_at DESC, id DESC'}
         LIMIT $4`,
        [input.recipientPersonId ?? null, input.channel ?? null, input.lifecycle ?? null, limit, waiting],
      );
      return records.rows.map(toSummary);
    });
  }

  /** 0792: when each of up to 50 of this school's emails was first opened (only opened ones are listed). Tenant RLS scopes the read. */
  async listOpens(
    context: Pick<CommandContext, 'organizationId' | 'schoolId' | 'principalId' | 'principalType' | 'requestId'>,
    messageIds: string,
  ): Promise<Array<{ messageId: string; openedAt: string }>> {
    const ids = typeof messageIds === 'string' ? messageIds.split(',') : [];
    if (ids.length < 1 || ids.length > 50 || ids.some((id) => !UUID.test(id)) || new Set(ids.map((id) => id.toLowerCase())).size !== ids.length) {
      throw validationError('messageIds must be 1-50 different UUIDs, comma-separated.');
    }
    return this.database.withTenantTransaction(context, async (client) => {
      const rows = await client.query<{ messageId: string; openedAt: Date }>(
        `SELECT message_id AS "messageId", first_at AS "openedAt" FROM hon.communication_email_opens
         WHERE message_id = ANY($1::uuid[]) ORDER BY first_at, message_id`,
        [ids.map((id) => id.toLowerCase())],
      );
      return rows.rows.map((row) => ({ messageId: row.messageId, openedAt: asIso(row.openedAt) }));
    });
  }

  /** 0243: the delivery status and receipt timeline of one message in this school. No address, provider IDs or cost. */
  async readDelivery(
    context: Pick<CommandContext, 'organizationId' | 'schoolId' | 'principalId' | 'principalType' | 'requestId'>,
    messageId: string,
  ): Promise<CommunicationDeliveryView> {
    if (!UUID.test(messageId)) throw validationError('messageId must be a UUID.');
    return this.database.withTenantTransaction(context, async (client) => {
      const found = await client.query<{ channel: CommunicationMessageChannel; lifecycle: CommunicationMessageLifecycle }>(
        'SELECT channel::text AS channel, lifecycle::text AS lifecycle FROM hon.communication_messages WHERE id = $1::uuid', [messageId]);
      const message = found.rows[0];
      if (!message) throw new NotFoundException('Communication message was not found in this school.');
      const rows = await client.query<{
        id: string; status: string; holdReason: string | null; nextAttemptAt: Date | string; attempts: number; sentAs: string | null;
        segments: number | null; failureCode: string | null; acceptedAt: Date | string | null; finalAt: Date | string | null; updatedAt: Date | string;
      }>(
        `SELECT id, status::text AS status, hold_reason AS "holdReason", next_attempt_at AS "nextAttemptAt", attempt_count AS attempts,
                sent_as AS "sentAs", segments, failure_code AS "failureCode", accepted_at AS "acceptedAt", final_at AS "finalAt",
                updated_at AS "updatedAt"
         FROM hon.communication_deliveries WHERE message_id = $1::uuid`, [messageId]);
      const row = rows.rows[0];
      if (!row) return { messageId, channel: message.channel, status: 'NOT_STARTED', attempts: 0, receipts: [] };
      const receipts = await client.query<{ type: string; occurredAt: Date | string }>(
        `SELECT event_type::text AS type, occurred_at AS "occurredAt" FROM hon.communication_delivery_events
         WHERE delivery_id = $1::uuid ORDER BY occurred_at, id LIMIT 50`, [row.id]);
      if (!(COMMUNICATION_DELIVERY_STATUSES as readonly string[]).includes(row.status)) {
        throw new Error('HON communication delivery query returned an invalid status.');
      }
      return {
        messageId,
        channel: message.channel,
        status: row.status as CommunicationDeliveryView['status'],
        ...(row.holdReason === null ? {} : { holdReason: row.holdReason as NonNullable<CommunicationDeliveryView['holdReason']>, nextAttemptAt: asIso(row.nextAttemptAt) }),
        attempts: row.attempts,
        ...(row.sentAs === null ? {} : { sentAs: row.sentAs as NonNullable<CommunicationDeliveryView['sentAs']> }),
        ...(row.segments === null ? {} : { segments: row.segments }),
        ...(row.failureCode === null ? {} : { failureCode: row.failureCode as NonNullable<CommunicationDeliveryView['failureCode']> }),
        ...(row.acceptedAt === null ? {} : { acceptedAt: asIso(row.acceptedAt) }),
        ...(row.finalAt === null ? {} : { finalAt: asIso(row.finalAt) }),
        updatedAt: asIso(row.updatedAt),
        receipts: receipts.rows.map((event) => ({ type: event.type as CommunicationDeliveryView['receipts'][number]['type'], occurredAt: asIso(event.occurredAt) })),
      };
    });
  }

  private assertHumanUi(context: CommandContext, operation: string): void {
    if (context.principalType !== 'HUMAN_USER' || context.source !== 'HUMAN_UI') {
      throw new ForbiddenException(`HON communication message ${operation} requires an authenticated human UI command.`);
    }
    if (context.actionRequestId || context.delegatedByPrincipalId) {
      throw new ForbiddenException(`HON communication message ${operation} cannot be delegated or action-engine executed.`);
    }
  }

  private async reserveIdempotency(
    client: PoolClient,
    context: CommandContext,
    requestFingerprint: string,
  ): Promise<CommunicationMessageSummary | null> {
    const reservation = await client.query<{ id: string }>(
      `INSERT INTO hon.idempotency_records (
         organization_id, school_id, principal_id, idempotency_key, request_fingerprint, status, expires_at
       ) VALUES ($1, $2, $3, $4, $5, 'IN_PROGRESS', now() + interval '24 hours')
       ON CONFLICT (organization_id, school_id, principal_id, idempotency_key) DO NOTHING
       RETURNING id`,
      [context.organizationId, context.schoolId, context.principalId, context.idempotencyKey, requestFingerprint],
    );
    if (reservation.rowCount) return null;
    const existing = await client.query<IdempotencyRecord>(
      `SELECT request_fingerprint, status, response_body
       FROM hon.idempotency_records
       WHERE organization_id = $1 AND school_id = $2 AND principal_id = $3 AND idempotency_key = $4
       FOR UPDATE`,
      [context.organizationId, context.schoolId, context.principalId, context.idempotencyKey],
    );
    const record = existing.rows[0];
    if (!record) throw new Error('HON communication message idempotency record unexpectedly missing.');
    if (record.request_fingerprint !== requestFingerprint) {
      throw new ConflictException({
        code: 'IDEMPOTENCY_KEY_REUSED',
        detail: 'The idempotency key was already used for a different communication message command.',
      });
    }
    if (record.status === 'COMPLETED' && record.response_body) return record.response_body;
    throw new ConflictException({
      code: 'IDEMPOTENCY_IN_PROGRESS',
      detail: 'The matching communication message command is being processed.',
    });
  }

  private async recordEvidence(
    client: PoolClient,
    context: CommandContext,
    message: CommunicationMessageSummary,
    priorMessage: CommunicationMessageSummary | null,
    operation: 'CREATED' | 'QUEUED' | 'RESCHEDULED' | 'CANCELLED',
    responseStatus: 200 | 201,
    actionCode: 'communication.message.create' | 'communication.message.queue' | 'communication.message.cancel' | 'communication.message.reschedule',
    eventType: 'communication.message.drafted' | 'communication.message.queued' | 'communication.message.cancelled' | 'communication.message.rescheduled',
  ): Promise<void> {
    const payload = {
      communicationMessageId: message.id,
      recipientPersonId: message.recipientPersonId,
      channel: message.channel,
      lifecycle: message.lifecycle,
      scheduledAt: message.scheduledAt ?? null,
      version: message.version,
      operation,
    };
    await client.query(
      `INSERT INTO hon.audit_events (
         organization_id, school_id, actor_principal_id, source, action_code,
         entity_type, entity_id, prior_state, next_state, result,
         request_id, correlation_id, action_request_id, occurred_at
       ) VALUES (
         $1, $2, $3, 'HUMAN_UI', $4, 'COMMUNICATION_MESSAGE', $5::uuid,
         $6::jsonb, $7::jsonb, 'SUCCEEDED', $8::uuid, $9::uuid, NULL, now()
       )`,
      [
        context.organizationId,
        context.schoolId,
        context.principalId,
        actionCode,
        message.id,
        priorMessage === null ? null : JSON.stringify(priorMessage),
        JSON.stringify(payload),
        context.requestId,
        context.correlationId,
      ],
    );
    await client.query(
      `INSERT INTO hon.outbox_events (
         id, organization_id, school_id, event_type, schema_version,
         aggregate_type, aggregate_id, aggregate_version, correlation_id,
         causation_id, payload
       ) VALUES (
         $1::uuid, $2, $3, $4, 1, 'COMMUNICATION_MESSAGE', $5::uuid,
         $6, $7::uuid, $8::uuid, $9::jsonb
       )`,
      [
        randomUUID(),
        context.organizationId,
        context.schoolId,
        eventType,
        message.id,
        message.version,
        context.correlationId,
        context.requestId,
        JSON.stringify(payload),
      ],
    );
    await client.query(
      `UPDATE hon.idempotency_records
       SET status = 'COMPLETED', response_status = $5, response_body = $6::jsonb
       WHERE organization_id = $1 AND school_id = $2 AND principal_id = $3 AND idempotency_key = $4`,
      [
        context.organizationId,
        context.schoolId,
        context.principalId,
        context.idempotencyKey,
        responseStatus,
        JSON.stringify(message),
      ],
    );
  }
}
