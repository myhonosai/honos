import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import type {
  CommandContext,
  CreateTrialAppointmentInput,
  CrmAppointmentStatus,
  CrmAppointmentSummary,
  CrmAppointmentType,
  CrmPersonAppointments,
} from '@hon/contracts';
import { assertCurrentCrmAuthority, holdCrmTrialAuthority } from './crm-authority-recheck.js';
import { assertCrmEntitlementInEffect, resolveCrmReadAccess, type CrmReadAccess } from './crm-entitlement.js';
import { RuntimeDatabaseService } from '../foundation/runtime-database.service.js';

const MAX_FUTURE_WINDOW_MS = 90 * 24 * 60 * 60 * 1000;
const TIMEZONE_QUALIFIED_ISO_TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/;

export interface TrialAppointmentRow {
  id: string;
  crmLeadId: string;
  appointmentType: CrmAppointmentType;
  status: CrmAppointmentStatus;
  startsAt: Date | string;
  endsAt: Date | string;
  location: string | null;
  notes: string | null;
  createdByPrincipalId: string;
  version: number;
  createdAt: Date | string;
  updatedAt: Date | string;
}

interface IdempotencyRecord {
  request_fingerprint: string;
  status: 'IN_PROGRESS' | 'COMPLETED' | 'FAILED';
  response_body: CrmAppointmentSummary | null;
}

interface NormalizedTrialAppointmentInput {
  startsAt: string;
  endsAt: string;
  location?: string;
  notes?: string;
}

function validationError(detail: string): BadRequestException {
  return new BadRequestException({ code: 'VALIDATION_FAILED', detail });
}

function asIso(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : value;
}

function parseStrictTimestamp(value: unknown, field: 'startsAt' | 'endsAt'): Date {
  if (typeof value !== 'string' || !TIMEZONE_QUALIFIED_ISO_TIMESTAMP.test(value)) {
    throw validationError(`${field} must be a timezone-qualified ISO 8601 timestamp.`);
  }

  // Date accepts normalized invalid calendar dates (for example February 30),
  // so validate the individual UTC-calendar components before parsing.
  const [datePart = '', timePart = ''] = value.split('T');
  const [yearPart = '', monthPart = '', dayPart = ''] = datePart.split('-');
  const [hourPart = '', minutePart = '', secondPart = ''] = timePart.slice(0, 8).split(':');
  const year = Number(yearPart);
  const month = Number(monthPart);
  const day = Number(dayPart);
  const hour = Number(hourPart);
  const minute = Number(minutePart);
  const second = Number(secondPart);
  if (![year, month, day, hour, minute, second].every(Number.isInteger)
    || year < 1 || month < 1 || month > 12 || day < 1 || hour > 23 || minute > 59 || second > 59) {
    throw validationError('Trial appointment timestamps must be valid ISO 8601 values.');
  }
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  if (day > daysInMonth) {
    throw validationError('Trial appointment timestamps must be valid ISO 8601 values.');
  }

  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) {
    throw validationError('Trial appointment timestamps must be valid ISO 8601 values.');
  }
  return parsed;
}

export interface StructuredTrialInput {
  normalized: NormalizedTrialAppointmentInput;
  startsAtMs: number;
  endsAtMs: number;
}

/**
 * Structural validation only: strict timestamps, ordering, maximum length and text limits. It never depends on
 * the clock, so an exact-key replay of an already-committed command is recognised even after its start passed.
 * Repeats transport validation so future adapters cannot bypass command invariants.
 */
export function normalizeStructure(input: CreateTrialAppointmentInput): StructuredTrialInput {
  const startsAt = parseStrictTimestamp(input?.startsAt, 'startsAt');
  const endsAt = parseStrictTimestamp(input?.endsAt, 'endsAt');

  if (endsAt.getTime() <= startsAt.getTime()) {
    throw validationError('Trial appointment end must be strictly later than its start.');
  }
  if (endsAt.getTime() - startsAt.getTime() > MAX_FUTURE_WINDOW_MS) {
    throw validationError('Trial appointments must fit within the next 90 days.');
  }

  const normalizeOptionalText = (
    value: unknown,
    field: 'location' | 'notes',
    maximumLength: number,
  ): string | undefined => {
    if (value === undefined) return undefined;
    if (typeof value !== 'string') throw validationError(`${field} must be a string when provided.`);
    const normalized = value.trim();
    if (!normalized) throw validationError(`${field} cannot be blank when provided.`);
    if (normalized.length > maximumLength) {
      throw validationError(`${field} must be at most ${maximumLength} characters.`);
    }
    return normalized;
  };

  const location = normalizeOptionalText(input.location, 'location', 160);
  const notes = normalizeOptionalText(input.notes, 'notes', 2000);
  return {
    normalized: {
      startsAt: startsAt.toISOString(),
      endsAt: endsAt.toISOString(),
      ...(location ? { location } : {}),
      ...(notes ? { notes } : {}),
    },
    startsAtMs: startsAt.getTime(),
    endsAtMs: endsAt.getTime(),
  };
}

/** Clock-dependent rule, applied only to a new command (never to an exact-key replay). */
export function assertSchedulingWindow({ startsAtMs, endsAtMs }: StructuredTrialInput): void {
  const now = Date.now();
  if (startsAtMs <= now) {
    throw validationError('Trial appointments must start in the future.');
  }
  if (startsAtMs > now + MAX_FUTURE_WINDOW_MS || endsAtMs > now + MAX_FUTURE_WINDOW_MS) {
    throw validationError('Trial appointments must fit within the next 90 days.');
  }
}

export const APPOINTMENT_COLUMNS = `
  id,
  crm_lead_id AS "crmLeadId",
  appointment_type::text AS "appointmentType",
  status::text AS status,
  starts_at AS "startsAt",
  ends_at AS "endsAt",
  location,
  notes,
  created_by_principal_id AS "createdByPrincipalId",
  version,
  created_at AS "createdAt",
  updated_at AS "updatedAt"`;

const MAX_RECONCILIATION_ROWS = 50;
const SCHEDULE_REFUSAL = 'HON trial scheduling is no longer authorized for this school.';

export function toSummary(row: TrialAppointmentRow): CrmAppointmentSummary {
  return {
    id: row.id,
    crmLeadId: row.crmLeadId,
    appointmentType: row.appointmentType,
    status: row.status,
    startsAt: asIso(row.startsAt),
    endsAt: asIso(row.endsAt),
    ...(row.location === null ? {} : { location: row.location }),
    ...(row.notes === null ? {} : { notes: row.notes }),
    createdByPrincipalId: row.createdByPrincipalId,
    version: row.version,
    createdAt: asIso(row.createdAt),
    updatedAt: asIso(row.updatedAt),
  };
}

@Injectable()
export class TrialAppointmentService {
  constructor(private readonly database: RuntimeDatabaseService) {}

  async schedule(
    context: CommandContext,
    leadId: string,
    input: CreateTrialAppointmentInput,
    authority: { externalSubject: string },
  ): Promise<{ appointment: CrmAppointmentSummary; replayed: boolean }> {
    // This is a staff human-UI command only. It is deliberately not exposed to
    // the AI Action Engine, integrations, automation, providers, or messaging.
    if (context.principalType !== 'HUMAN_USER' || context.source !== 'HUMAN_UI') {
      throw new ForbiddenException('HON trial scheduling requires an authenticated human UI command.');
    }

    const structured = normalizeStructure(input);
    const { normalized } = structured;
    const requestFingerprint = createHash('sha256')
      .update(JSON.stringify({ leadId, ...normalized }))
      .digest('hex');

    return this.database.withTenantTransaction(context, async (client) => {
      // The query relies on the transaction's RLS scope, not a caller-supplied
      // tenant predicate. A foreign lead is indistinguishable from a missing one.
      const lead = await client.query<{ id: string }>(
        'SELECT id FROM hon.crm_leads WHERE id = $1::uuid',
        [leadId],
      );
      if (!lead.rowCount) {
        throw new NotFoundException('CRM lead was not found in this school.');
      }

      // One active trial per lead: every scheduling command for this lead serializes here, so two tabs, two
      // devices or a lost response retried with a new key cannot each create a SCHEDULED trial.
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended('hon.crm.trial:' || $1::text, 0))", [leadId]);

      // The controller's authorization ran before this lock, and the wait can be long. Hold the authority rows first
      // (lead lock, then IAM rows, the reviewed order), then re-resolve: a revocation or suspension that committed
      // during the wait is refused here, and one that arrives later waits for this transaction to end, so the
      // idempotency waits below cannot let the trial commit on withdrawn authority.
      await holdCrmTrialAuthority(client, authority.externalSubject, context, SCHEDULE_REFUSAL);
      await assertCurrentCrmAuthority(client, authority.externalSubject, context, 'crm.trial.schedule', SCHEDULE_REFUSAL);
      await assertCrmEntitlementInEffect(client, 'An active HON CRM entitlement is required for trial scheduling.');

      const reservation = await client.query<{ id: string }>(
        `INSERT INTO hon.idempotency_records (
           organization_id, school_id, principal_id, idempotency_key, request_fingerprint, status, expires_at
         ) VALUES ($1, $2, $3, $4, $5, 'IN_PROGRESS', now() + interval '24 hours')
         ON CONFLICT (organization_id, school_id, principal_id, idempotency_key) DO NOTHING
         RETURNING id`,
        [
          context.organizationId,
          context.schoolId,
          context.principalId,
          context.idempotencyKey,
          requestFingerprint,
        ],
      );
      if (!reservation.rowCount) {
        const existing = await client.query<IdempotencyRecord>(
          `SELECT request_fingerprint, status, response_body
           FROM hon.idempotency_records
           WHERE organization_id = $1 AND school_id = $2 AND principal_id = $3 AND idempotency_key = $4
           FOR UPDATE`,
          [context.organizationId, context.schoolId, context.principalId, context.idempotencyKey],
        );
        const record = existing.rows[0];
        if (!record) throw new Error('HON trial idempotency record unexpectedly missing.');
        if (record.request_fingerprint !== requestFingerprint) {
          throw new ConflictException({
            code: 'IDEMPOTENCY_KEY_REUSED',
            detail: 'The idempotency key was already used for a different trial scheduling command.',
          });
        }
        if (record.status === 'COMPLETED' && record.response_body) {
          // Final check after the idempotency row-lock wait; the hold makes it stable until commit.
          await assertCurrentCrmAuthority(client, authority.externalSubject, context, 'crm.trial.schedule', SCHEDULE_REFUSAL);
          return { appointment: record.response_body, replayed: true };
        }
        throw new ConflictException({
          code: 'IDEMPOTENCY_IN_PROGRESS',
          detail: 'The matching trial scheduling command is being processed.',
        });
      }

      // Exact-key replay above never reaches the clock rule; a new command must still be in the window.
      assertSchedulingWindow(structured);

      const active = await client.query<TrialAppointmentRow>(
        `SELECT ${APPOINTMENT_COLUMNS}
         FROM hon.crm_appointments
         WHERE crm_lead_id = $1::uuid
           AND appointment_type = 'TRIAL'::hon.crm_appointment_type
           AND status = 'SCHEDULED'::hon.crm_appointment_status
           AND ends_at > now()
         ORDER BY starts_at, id
         LIMIT 1`,
        [leadId],
      );
      const existingActive = active.rows[0];
      if (existingActive) {
        // The transaction rolls back, releasing this key's reservation; the existing trial is returned so the
        // caller reconciles instead of creating a duplicate. Cancel or record its outcome to schedule another.
        throw new ConflictException({
          code: 'TRIAL_ALREADY_SCHEDULED',
          detail: 'This lead already has an active scheduled trial. Record its outcome or cancel it before scheduling another.',
          existingAppointment: toSummary(existingActive),
        });
      }

      const inserted = await client.query<TrialAppointmentRow>(
        `INSERT INTO hon.crm_appointments (
           organization_id, school_id, crm_lead_id, appointment_type, status,
           starts_at, ends_at, location, notes, created_by_principal_id
         ) VALUES (
           $1, $2, $3::uuid, 'TRIAL'::hon.crm_appointment_type, 'SCHEDULED'::hon.crm_appointment_status,
           $4::timestamptz, $5::timestamptz, $6, $7, $8::uuid
         )
         RETURNING ${APPOINTMENT_COLUMNS}`,
        [
          context.organizationId,
          context.schoolId,
          leadId,
          normalized.startsAt,
          normalized.endsAt,
          normalized.location ?? null,
          normalized.notes ?? null,
          context.principalId,
        ],
      );
      const row = inserted.rows[0];
      if (!row) throw new Error('HON trial appointment insert did not return a record.');
      const appointment = toSummary(row);
      const payload = {
        appointmentId: appointment.id,
        crmLeadId: appointment.crmLeadId,
        appointmentType: appointment.appointmentType,
        status: appointment.status,
        startsAt: appointment.startsAt,
        endsAt: appointment.endsAt,
        location: appointment.location ?? null,
        notes: appointment.notes ?? null,
        createdByPrincipalId: appointment.createdByPrincipalId,
        version: appointment.version,
      };

      // Appointment, audit evidence, durable event, and completed idempotency
      // response commit together; this command mutates no booking or membership.
      await client.query(
        `INSERT INTO hon.audit_events (
           organization_id, school_id, actor_principal_id, source, action_code,
           entity_type, entity_id, prior_state, next_state, result,
           request_id, correlation_id, action_request_id, occurred_at
         ) VALUES (
           $1, $2, $3, $4, 'crm.trial.schedule',
           'CRM_APPOINTMENT', $5::uuid, NULL, $6::jsonb, 'SUCCEEDED',
           $7::uuid, $8::uuid, $9::uuid, now()
         )`,
        [
          context.organizationId,
          context.schoolId,
          context.principalId,
          context.source,
          appointment.id,
          JSON.stringify(payload),
          context.requestId,
          context.correlationId,
          context.actionRequestId ?? null,
        ],
      );
      await client.query(
        `INSERT INTO hon.outbox_events (
           id, organization_id, school_id, event_type, schema_version,
           aggregate_type, aggregate_id, aggregate_version, correlation_id,
           causation_id, payload
         ) VALUES (
           $1::uuid, $2, $3, 'crm.trial.scheduled', 1,
           'CRM_APPOINTMENT', $4::uuid, $5, $6::uuid, $7::uuid, $8::jsonb
         )`,
        [
          randomUUID(),
          context.organizationId,
          context.schoolId,
          appointment.id,
          appointment.version,
          context.correlationId,
          context.requestId,
          JSON.stringify(payload),
        ],
      );
      await client.query(
        `UPDATE hon.idempotency_records
         SET status = 'COMPLETED', response_status = 201, response_body = $5::jsonb
         WHERE organization_id = $1 AND school_id = $2 AND principal_id = $3 AND idempotency_key = $4`,
        [
          context.organizationId,
          context.schoolId,
          context.principalId,
          context.idempotencyKey,
          JSON.stringify(appointment),
        ],
      );

      // Final authority check before the commit that publishes the trial (TA2).
      await assertCurrentCrmAuthority(client, authority.externalSubject, context, 'crm.trial.schedule', SCHEDULE_REFUSAL);
      return { appointment, replayed: false };
    });
  }

  /**
   * Direct-human reconciliation read: this lead's trial appointments in the exact authorized school (RLS scope),
   * newest first, with the active trial identified. A caller that lost a scheduling response reads this instead
   * of retrying with a new key. Read-only; never exposed to AI, automation or integrations.
   */
  async listForLead(
    context: CommandContext,
    leadId: string,
    authority: { externalSubject: string },
  ): Promise<{ result: { activeTrial: CrmAppointmentSummary | null; trials: CrmAppointmentSummary[] }; access: CrmReadAccess }> {
    if (context.principalType !== 'HUMAN_USER' || context.source !== 'HUMAN_UI') {
      throw new ForbiddenException('HON trial reconciliation requires an authenticated human UI request.');
    }
    return this.database.withTenantTransaction(context, async (client) => {
      await assertCurrentCrmAuthority(client, authority.externalSubject, context, ['crm.trial.schedule', 'crm.trial.manage'],
        'HON trial read access is no longer authorized for this school.');
      // Writable only so a verified owner's read-only access can be audited atomically; this path runs SELECTs only.
      const access = await resolveCrmReadAccess(client, authority.externalSubject, context, 'TRIAL_LIST',
        'An active HON CRM entitlement is required to read trials.');
      const lead = await client.query<{ id: string }>('SELECT id FROM hon.crm_leads WHERE id = $1::uuid', [leadId]);
      if (!lead.rowCount) throw new NotFoundException('CRM lead was not found in this school.');
      // The active trial is derived from ALL of this lead's trial rows, independently of the bounded history window,
      // with the same predicate and order as the scheduling guard. A preserved pre-upgrade history can hold an
      // active appointment older than the newest rows; the read must still report the trial the guard would name.
      // One statement, so the active row and the history come from one snapshot.
      const result = await client.query<TrialAppointmentRow & { part: 'ACTIVE' | 'HISTORY' }>(
        `WITH active AS (
           SELECT ${APPOINTMENT_COLUMNS} FROM hon.crm_appointments
           WHERE crm_lead_id = $1::uuid
             AND appointment_type = 'TRIAL'::hon.crm_appointment_type
             AND status = 'SCHEDULED'::hon.crm_appointment_status
             AND ends_at > now()
           ORDER BY starts_at, id
           LIMIT 1
         ), history AS (
           SELECT ${APPOINTMENT_COLUMNS}, created_at AS sort_created, id AS sort_id FROM hon.crm_appointments
           WHERE crm_lead_id = $1::uuid AND appointment_type = 'TRIAL'::hon.crm_appointment_type
           ORDER BY created_at DESC, id DESC
           LIMIT ${MAX_RECONCILIATION_ROWS}
         )
         SELECT active.*, NULL::timestamptz AS sort_created, NULL::uuid AS sort_id, 'ACTIVE' AS part FROM active
         UNION ALL
         SELECT history.*, 'HISTORY' FROM history
         ORDER BY part, sort_created DESC, sort_id DESC`,
        [leadId],
      );
      const activeRow = result.rows.find((row) => row.part === 'ACTIVE');
      const trials = result.rows.filter((row) => row.part === 'HISTORY').map(toSummary);
      return { result: { activeTrial: activeRow ? toSummary(activeRow) : null, trials }, access };
    });
  }

  /**
   * Contact card read (owner 2026-12-15): this person's CRM appointments across every lead they are the main person
   * of, newest start first (at most 50), with ids and versions so staff can move or close a trial, plus the lead a
   * new trial would be booked on (newest OPEN lead, else newest lead, else null). Read-only, RLS-scoped, human UI only.
   */
  async listForPerson(
    context: CommandContext,
    personId: string,
    authority: { externalSubject: string },
  ): Promise<{ result: CrmPersonAppointments; access: CrmReadAccess }> {
    if (context.principalType !== 'HUMAN_USER' || context.source !== 'HUMAN_UI') {
      throw new ForbiddenException('HON trial reads require an authenticated human UI request.');
    }
    return this.database.withTenantTransaction(context, async (client) => {
      await assertCurrentCrmAuthority(client, authority.externalSubject, context, ['crm.trial.schedule', 'crm.trial.manage'],
        'HON trial read access is no longer authorized for this school.');
      const access = await resolveCrmReadAccess(client, authority.externalSubject, context, 'TRIAL_LIST',
        'An active HON CRM entitlement is required to read trials.');
      const person = await client.query<{ id: string }>('SELECT id FROM hon.people WHERE id = $1::uuid', [personId]);
      if (!person.rowCount) throw new NotFoundException('Person was not found in this school.');
      const booking = await client.query<{ id: string }>(
        `SELECT id FROM hon.crm_leads WHERE primary_person_id = $1::uuid
         ORDER BY (status = 'OPEN'::hon.lead_status) DESC, created_at DESC, id DESC LIMIT 1`,
        [personId],
      );
      const items = await client.query<TrialAppointmentRow>(
        `SELECT ${APPOINTMENT_COLUMNS} FROM hon.crm_appointments
         WHERE crm_lead_id IN (SELECT id FROM hon.crm_leads WHERE primary_person_id = $1::uuid)
         ORDER BY starts_at DESC, id DESC
         LIMIT ${MAX_RECONCILIATION_ROWS}`,
        [personId],
      );
      const bookingLeadId = booking.rows[0]?.id ?? null;
      const appointments = items.rows.map(toSummary);
      // The runtime cannot read walk-in visits; the 0787 predicate says which trials the kiosk booked into a class.
      const ids = appointments.filter(a => a.appointmentType === 'TRIAL').map(a => a.id);
      const inClass = ids.length ? await client.query<{ id: string }>(
        'SELECT id FROM unnest($1::uuid[]) AS t(id) WHERE hon.crm_trial_booked_in_class(id) ORDER BY id', [ids]) : { rows: [] };
      return { result: { bookingLeadId, appointments, inClassAppointmentIds: inClass.rows.map(r => r.id) }, access };
    });
  }

  /** Direct-human detail read of one trial appointment in the exact authorized school; foreign rows are 404. */
  async readOne(context: CommandContext, appointmentId: string, authority: { externalSubject: string }): Promise<{ result: CrmAppointmentSummary; access: CrmReadAccess }> {
    if (context.principalType !== 'HUMAN_USER' || context.source !== 'HUMAN_UI') {
      throw new ForbiddenException('HON trial reconciliation requires an authenticated human UI request.');
    }
    return this.database.withTenantTransaction(context, async (client) => {
      await assertCurrentCrmAuthority(client, authority.externalSubject, context, ['crm.trial.schedule', 'crm.trial.manage'],
        'HON trial read access is no longer authorized for this school.');
      const access = await resolveCrmReadAccess(client, authority.externalSubject, context, 'TRIAL_DETAIL',
        'An active HON CRM entitlement is required to read trials.');
      const row = await client.query<TrialAppointmentRow>(
        `SELECT ${APPOINTMENT_COLUMNS} FROM hon.crm_appointments
         WHERE id = $1::uuid AND appointment_type = 'TRIAL'::hon.crm_appointment_type`,
        [appointmentId],
      );
      if (!row.rows[0]) throw new NotFoundException('CRM trial appointment was not found in this school.');
      return { result: toSummary(row.rows[0]), access };
    });
  }
}
