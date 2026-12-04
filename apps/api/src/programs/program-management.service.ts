import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import {
  PROGRAM_LIST_MAX,
  type CommandContext,
  type ManagedProgram,
  type ProgramList,
  type ProgramVersionInput,
  type UpdateProgramInput,
} from '@hon/contracts';
import { RuntimeDatabaseService } from '../foundation/runtime-database.service.js';

/**
 * Program management for Calendar settings → Programs: list, update details, archive and restore. Archived is the existing
 * CANCELLED status that every program picker, shared calendar and kiosk read already leaves out, so no read changes are needed.
 * Archive records the status it replaced (0728 archived_from_status) and restore puts it back (DRAFT when none was recorded),
 * so a SCHEDULED program stays usable for walk-in ClassPass after a restore.
 * Each command is idempotent per principal and key, checks the expected version, and writes one audit event and one outbox
 * event in the same tenant transaction (forced RLS scopes every statement to the authorized school).
 */
export type ProgramCommand = 'program.update' | 'program.archive' | 'program.restore';

interface Row {
  programId: string; name: string; description: string | null; minimumAgeMonths: number | null; maximumAgeMonths: number | null;
  status: string; version: number;
}
const COLUMNS = `id AS "programId", name, description, minimum_age_months AS "minimumAgeMonths", maximum_age_months AS "maximumAgeMonths",
  status::text AS status, version`;

export function managedProgram(row: Row): ManagedProgram {
  return {
    programId: row.programId, name: row.name, description: row.description, minimumAgeMonths: row.minimumAgeMonths,
    maximumAgeMonths: row.maximumAgeMonths, status: row.status === 'CANCELLED' ? 'ARCHIVED' : 'ACTIVE', version: row.version,
  };
}
function isUniqueViolation(error: unknown): boolean {
  return typeof error === 'object' && error !== null && (error as { code?: unknown }).code === '23505';
}

@Injectable()
export class ProgramManagementService {
  constructor(private readonly database: RuntimeDatabaseService) {}

  async list(context: CommandContext): Promise<ProgramList> {
    return this.database.withTenantTransaction(context, async (client) => {
      const rows = await client.query<Row>(
        `SELECT ${COLUMNS} FROM hon.programs WHERE organization_id = $1 AND school_id = $2
         ORDER BY (status = 'CANCELLED'), lower(name), id LIMIT ${PROGRAM_LIST_MAX}`,
        [context.organizationId, context.schoolId],
      );
      return { programs: rows.rows.map(managedProgram) };
    });
  }

  update(context: CommandContext, programId: string, input: UpdateProgramInput) {
    return this.command(context, 'program.update', programId, input, async (client, prior) => {
      try {
        return await client.query<Row>(
          `UPDATE hon.programs SET name = $4, description = $5, minimum_age_months = $6, maximum_age_months = $7,
             version = version + 1, updated_at = now()
           WHERE organization_id = $1 AND school_id = $2 AND id = $3::uuid AND version = $8 AND status <> 'CANCELLED'
           RETURNING ${COLUMNS}`,
          [context.organizationId, context.schoolId, programId, input.name, input.description, input.minimumAgeMonths,
            input.maximumAgeMonths, prior.version],
        );
      } catch (error) {
        if (isUniqueViolation(error)) throw new ConflictException({ code: 'PROGRAM_NAME_EXISTS', detail: 'A program with this name already exists for the school.' });
        throw error;
      }
    });
  }

  archive(context: CommandContext, programId: string, input: ProgramVersionInput) {
    return this.command(context, 'program.archive', programId, input, (client, prior) => client.query<Row>(
      `UPDATE hon.programs SET archived_from_status = status, status = 'CANCELLED', version = version + 1, updated_at = now()
       WHERE organization_id = $1 AND school_id = $2 AND id = $3::uuid AND version = $4 AND status <> 'CANCELLED'
       RETURNING ${COLUMNS}`,
      [context.organizationId, context.schoolId, programId, prior.version],
    ));
  }

  restore(context: CommandContext, programId: string, input: ProgramVersionInput) {
    return this.command(context, 'program.restore', programId, input, (client, prior) => client.query<Row>(
      `UPDATE hon.programs SET status = coalesce(archived_from_status, 'DRAFT'), archived_from_status = NULL, version = version + 1,
         updated_at = now()
       WHERE organization_id = $1 AND school_id = $2 AND id = $3::uuid AND version = $4 AND status = 'CANCELLED'
       RETURNING ${COLUMNS}`,
      [context.organizationId, context.schoolId, programId, prior.version],
    ));
  }

  /** Reserve the key, lock the program, check the version, run the write, then audit + outbox + complete the key. */
  private async command(
    context: CommandContext,
    action: ProgramCommand,
    programId: string,
    input: { expectedVersion: number },
    write: (client: PoolClient, prior: Row) => Promise<{ rows: Row[] }>,
  ): Promise<{ program: ManagedProgram; replayed: boolean }> {
    const fingerprint = createHash('sha256').update(JSON.stringify({ action, programId, input })).digest('hex');
    return this.database.withTenantTransaction(context, async (client) => {
      const reserved = await client.query(
        `INSERT INTO hon.idempotency_records (organization_id, school_id, principal_id, idempotency_key, request_fingerprint, status, expires_at)
         VALUES ($1, $2, $3, $4, $5, 'IN_PROGRESS', now() + interval '24 hours')
         ON CONFLICT (organization_id, school_id, principal_id, idempotency_key) DO NOTHING RETURNING id`,
        [context.organizationId, context.schoolId, context.principalId, context.idempotencyKey, fingerprint],
      );
      if (!reserved.rowCount) {
        const existing = await client.query<{ request_fingerprint: string; status: string; response_body: ManagedProgram | null }>(
          `SELECT request_fingerprint, status, response_body FROM hon.idempotency_records
           WHERE organization_id = $1 AND school_id = $2 AND principal_id = $3 AND idempotency_key = $4 FOR UPDATE`,
          [context.organizationId, context.schoolId, context.principalId, context.idempotencyKey],
        );
        const record = existing.rows[0];
        if (!record) throw new Error('HON program idempotency record unexpectedly missing.');
        if (record.request_fingerprint !== fingerprint) {
          throw new ConflictException({ code: 'IDEMPOTENCY_KEY_REUSED', detail: 'The idempotency key was already used for a different program command.' });
        }
        if (record.status === 'COMPLETED' && record.response_body) return { program: record.response_body, replayed: true };
        throw new ConflictException({ code: 'IDEMPOTENCY_IN_PROGRESS', detail: 'The matching program command is being processed.' });
      }

      const found = await client.query<Row>(
        `SELECT ${COLUMNS} FROM hon.programs WHERE organization_id = $1 AND school_id = $2 AND id = $3::uuid FOR UPDATE`,
        [context.organizationId, context.schoolId, programId],
      );
      const prior = found.rows[0];
      if (!prior) throw new NotFoundException({ code: 'PROGRAM_NOT_FOUND', detail: 'That program is not available at this school.' });
      if (prior.version !== input.expectedVersion) {
        throw new ConflictException({ code: 'VERSION_CONFLICT', detail: 'The program changed since it was read.' });
      }
      const archived = prior.status === 'CANCELLED';
      if (action === 'program.restore' ? !archived : archived) {
        throw new ConflictException({ code: 'VERSION_CONFLICT', detail: 'The program is not in a state this command can change.' });
      }
      const result = await write(client, { ...prior, version: input.expectedVersion });
      const row = result.rows[0];
      if (!row) throw new ConflictException({ code: 'VERSION_CONFLICT', detail: 'The program changed since it was read.' });
      const before = managedProgram(prior), program = managedProgram(row);

      await client.query(
        `INSERT INTO hon.audit_events (organization_id, school_id, actor_principal_id, source, action_code, entity_type, entity_id,
           prior_state, next_state, result, request_id, correlation_id, action_request_id, occurred_at)
         VALUES ($1, $2, $3, $4, $5, 'PROGRAM', $6::uuid, $7::jsonb, $8::jsonb, 'SUCCEEDED', $9::uuid, $10::uuid, $11::uuid, now())`,
        [context.organizationId, context.schoolId, context.principalId, context.source, action, program.programId,
          JSON.stringify(before), JSON.stringify(program), context.requestId, context.correlationId, context.actionRequestId ?? null],
      );
      const eventType = action === 'program.update' ? 'program.updated' : action === 'program.archive' ? 'program.archived' : 'program.restored';
      await client.query(
        `INSERT INTO hon.outbox_events (id, organization_id, school_id, event_type, schema_version, aggregate_type, aggregate_id,
           aggregate_version, correlation_id, causation_id, payload)
         VALUES ($1::uuid, $2, $3, $4, 1, 'PROGRAM', $5::uuid, $6, $7::uuid, $8::uuid, $9::jsonb)`,
        [randomUUID(), context.organizationId, context.schoolId, eventType, program.programId, program.version,
          context.correlationId, context.requestId, JSON.stringify(program)],
      );
      await client.query(
        `UPDATE hon.idempotency_records SET status = 'COMPLETED', response_status = 200, response_body = $5::jsonb
         WHERE organization_id = $1 AND school_id = $2 AND principal_id = $3 AND idempotency_key = $4`,
        [context.organizationId, context.schoolId, context.principalId, context.idempotencyKey, JSON.stringify(program)],
      );
      return { program, replayed: false };
    });
  }
}
