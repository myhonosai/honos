import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import {
  CRM_APPOINTMENT_STATUSES,
  type CommandContext,
  type CrmAppointmentSummary,
  type RescheduleTrialAppointmentInput,
} from '@hon/contracts';
import { assertCurrentCrmAuthority, holdCrmTrialAuthority } from './crm-authority-recheck.js';
import { assertCrmEntitlementInEffect } from './crm-entitlement.js';
import { RuntimeDatabaseService } from '../foundation/runtime-database.service.js';
import {
  APPOINTMENT_COLUMNS,
  assertSchedulingWindow,
  normalizeStructure,
  toSummary,
  type TrialAppointmentRow,
} from './trial-appointment.service.js';

const RESCHEDULE_REFUSAL = 'HON trial rescheduling is no longer authorized for this school.';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

interface IdempotencyRecord {
  request_fingerprint: string;
  status: 'IN_PROGRESS' | 'COMPLETED' | 'FAILED';
  response_body: CrmAppointmentSummary | null;
}

function validationError(detail: string): BadRequestException {
  return new BadRequestException({ code: 'VALIDATION_FAILED', detail });
}

/**
 * Moves one scheduled trial to a new time (contact card, owner 2026-12-15). Same rules as booking: a future start,
 * within the next 90 days, one active trial per lead. Only the times and version change; the lead, type, status,
 * location and notes stay. Staff human-UI command only, never AI, automation, integrations or messaging.
 */
@Injectable()
export class TrialAppointmentRescheduleService {
  constructor(private readonly database: RuntimeDatabaseService) {}

  async reschedule(
    context: CommandContext,
    appointmentId: string,
    input: RescheduleTrialAppointmentInput,
    authority: { externalSubject: string },
  ): Promise<{ appointment: CrmAppointmentSummary; replayed: boolean }> {
    if (context.principalType !== 'HUMAN_USER' || context.source !== 'HUMAN_UI') {
      throw new ForbiddenException('HON trial rescheduling requires an authenticated human UI command.');
    }
    if (context.actionRequestId || context.delegatedByPrincipalId) {
      throw new ForbiddenException('HON trial rescheduling cannot be delegated or action-engine executed.');
    }
    if (!UUID.test(appointmentId)) throw validationError('appointmentId must be a UUID.');
    if (!input || !Number.isSafeInteger(input.expectedVersion) || input.expectedVersion < 1) {
      throw validationError('expectedVersion must be a positive whole number.');
    }
    const structured = normalizeStructure({ startsAt: input.startsAt, endsAt: input.endsAt });
    const { startsAt, endsAt } = structured.normalized;
    const expectedVersion = input.expectedVersion;
    const requestFingerprint = createHash('sha256')
      .update(JSON.stringify({ command: 'crm.trial.reschedule', appointmentId, startsAt, endsAt, expectedVersion }))
      .digest('hex');

    return this.database.withTenantTransaction(context, async (client) => {
      // RLS-scoped: an appointment in another school is indistinguishable from absent.
      const target = await client.query<{ crmLeadId: string }>(
        'SELECT crm_lead_id AS "crmLeadId" FROM hon.crm_appointments WHERE id = $1::uuid',
        [appointmentId],
      );
      const leadId = target.rows[0]?.crmLeadId;
      if (!leadId) throw new NotFoundException('CRM appointment was not found in this school.');

      // Lock order: the lead's trial lock (shared with booking, so a move and a new booking cannot both leave an
      // active trial), then the appointment row (shared with outcomes), then the authority rows, then re-resolve.
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended('hon.crm.trial:' || $1::text, 0))", [leadId]);
      const currentResult = await client.query<TrialAppointmentRow>(
        `SELECT ${APPOINTMENT_COLUMNS} FROM hon.crm_appointments WHERE id = $1::uuid FOR UPDATE`,
        [appointmentId],
      );
      await holdCrmTrialAuthority(client, authority.externalSubject, context, RESCHEDULE_REFUSAL);
      await assertCurrentCrmAuthority(client, authority.externalSubject, context, 'crm.trial.schedule', RESCHEDULE_REFUSAL);
      await assertCrmEntitlementInEffect(client, 'An active HON CRM entitlement is required to move a trial.');
      const current = currentResult.rows[0];
      if (!current) throw new NotFoundException('CRM appointment was not found in this school.');
      if (!CRM_APPOINTMENT_STATUSES.includes(current.status)) {
        throw new Error('HON CRM appointment query returned an invalid status.');
      }
      if (current.appointmentType !== 'TRIAL') {
        throw new ConflictException({ code: 'CRM_APPOINTMENT_NOT_TRIAL', detail: 'Only a TRIAL appointment can be moved here.' });
      }

      const reservation = await client.query<{ id: string }>(
        `INSERT INTO hon.idempotency_records (
           organization_id, school_id, principal_id, idempotency_key, request_fingerprint, status, expires_at
         ) VALUES ($1, $2, $3, $4, $5, 'IN_PROGRESS', now() + interval '24 hours')
         ON CONFLICT (organization_id, school_id, principal_id, idempotency_key) DO NOTHING
         RETURNING id`,
        [context.organizationId, context.schoolId, context.principalId, context.idempotencyKey, requestFingerprint],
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
        if (!record) throw new Error('HON trial reschedule idempotency record unexpectedly missing.');
        if (record.request_fingerprint !== requestFingerprint) {
          throw new ConflictException({
            code: 'IDEMPOTENCY_KEY_REUSED',
            detail: 'The idempotency key was already used for a different trial command.',
          });
        }
        if (record.status === 'COMPLETED' && record.response_body) {
          await assertCurrentCrmAuthority(client, authority.externalSubject, context, 'crm.trial.schedule', RESCHEDULE_REFUSAL);
          return { appointment: record.response_body, replayed: true };
        }
        throw new ConflictException({ code: 'IDEMPOTENCY_IN_PROGRESS', detail: 'The matching trial move is being processed.' });
      }

      if (current.status !== 'SCHEDULED') {
        throw new ConflictException({ code: 'CRM_APPOINTMENT_NOT_SCHEDULED', detail: 'Only a scheduled trial can be moved.' });
      }
      // A trial the walk-in kiosk booked into a class holds that class's seat and copied its times: cancel and book again.
      const inClass = await client.query<{ booked: boolean }>('SELECT hon.crm_trial_booked_in_class($1::uuid) AS booked', [appointmentId]);
      if (inClass.rows[0]?.booked === true) {
        throw new ConflictException({ code: 'CRM_TRIAL_BOOKED_IN_CLASS', detail: 'This trial holds a class seat from the walk-in kiosk. Cancel it and book again.' });
      }
      if (expectedVersion !== current.version) {
        throw new ConflictException({
          code: 'VERSION_CONFLICT',
          detail: 'The trial has changed. Refresh it and retry with its current version and a new Idempotency-Key.',
        });
      }
      // Exact-key replay above never reaches the clock rule; a new move must land in the booking window.
      assertSchedulingWindow(structured);

      // A past, still-SCHEDULED trial moved forward must not become a second active trial for the lead.
      const other = await client.query<TrialAppointmentRow>(
        `SELECT ${APPOINTMENT_COLUMNS}
         FROM hon.crm_appointments
         WHERE crm_lead_id = $1::uuid
           AND id <> $2::uuid
           AND appointment_type = 'TRIAL'::hon.crm_appointment_type
           AND status = 'SCHEDULED'::hon.crm_appointment_status
           AND ends_at > now()
         ORDER BY starts_at, id
         LIMIT 1`,
        [leadId, appointmentId],
      );
      if (other.rows[0]) {
        throw new ConflictException({
          code: 'TRIAL_ALREADY_SCHEDULED',
          detail: 'This lead already has another active scheduled trial. Record its outcome or cancel it first.',
          existingAppointment: toSummary(other.rows[0]),
        });
      }

      const updatedResult = await client.query<TrialAppointmentRow>(
        `UPDATE hon.crm_appointments
         SET starts_at = $2::timestamptz,
             ends_at = $3::timestamptz,
             version = version + 1,
             updated_at = now()
         WHERE id = $1::uuid
           AND status = 'SCHEDULED'::hon.crm_appointment_status
           AND appointment_type = 'TRIAL'::hon.crm_appointment_type
           AND version = $4
         RETURNING ${APPOINTMENT_COLUMNS}`,
        [appointmentId, startsAt, endsAt, expectedVersion],
      );
      const updated = updatedResult.rows[0];
      if (!updated) {
        throw new ConflictException({ code: 'VERSION_CONFLICT', detail: 'The trial changed before it could be moved.' });
      }

      const appointment = toSummary(updated);
      const priorState = {
        status: current.status,
        startsAt: toSummary(current).startsAt,
        endsAt: toSummary(current).endsAt,
        version: current.version,
      };
      const payload = {
        appointmentId: appointment.id,
        crmLeadId: appointment.crmLeadId,
        appointmentType: appointment.appointmentType,
        status: appointment.status,
        startsAt: appointment.startsAt,
        endsAt: appointment.endsAt,
        version: appointment.version,
      };

      // The move, its audit, an inert outbox event (no automation listens for it) and the replay answer commit together.
      await client.query(
        `INSERT INTO hon.audit_events (
           organization_id, school_id, actor_principal_id, source, action_code,
           entity_type, entity_id, prior_state, next_state, result,
           request_id, correlation_id, action_request_id, occurred_at
         ) VALUES (
           $1, $2, $3, 'HUMAN_UI', 'crm.trial.reschedule',
           'CRM_APPOINTMENT', $4::uuid, $5::jsonb, $6::jsonb, 'SUCCEEDED',
           $7::uuid, $8::uuid, NULL, now()
         )`,
        [
          context.organizationId,
          context.schoolId,
          context.principalId,
          appointment.id,
          JSON.stringify(priorState),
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
           $1::uuid, $2, $3, 'crm.trial.rescheduled', 1,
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
         SET status = 'COMPLETED', response_status = 200, response_body = $5::jsonb
         WHERE organization_id = $1 AND school_id = $2 AND principal_id = $3 AND idempotency_key = $4`,
        [context.organizationId, context.schoolId, context.principalId, context.idempotencyKey, JSON.stringify(appointment)],
      );

      await assertCurrentCrmAuthority(client, authority.externalSubject, context, 'crm.trial.schedule', RESCHEDULE_REFUSAL);
      return { appointment, replayed: false };
    });
  }
}
