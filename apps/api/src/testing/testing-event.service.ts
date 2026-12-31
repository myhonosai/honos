import { Injectable, NotFoundException } from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import type { CommandContext } from '@hon/contracts';
import { RuntimeDatabaseService } from '../foundation/runtime-database.service.js';
import type { CreateTestingEventDto } from './create-testing-event.dto.js';
import { reserveIdempotencyKey } from '../foundation/idempotency-reservation.js';

interface TestingEventSummary {
  id: string; curriculumId: string; name: string; startsAt: string; endsAt?: string;
  status: 'DRAFT' | 'OPEN' | 'CLOSED' | 'COMPLETED' | 'CANCELLED'; version: number; createdAt: string;
}
@Injectable()
export class TestingEventService {
  constructor(private readonly database: RuntimeDatabaseService) {}
  async create(context: CommandContext, input: CreateTestingEventDto): Promise<{ testingEvent: TestingEventSummary; replayed: boolean }> {
    const fingerprint = createHash('sha256').update(JSON.stringify(input)).digest('hex');
    return this.database.withTenantTransaction(context, async (client) => {
      const curriculum = await client.query('SELECT 1 FROM hon.curricula WHERE id=$1::uuid', [input.curriculumId]);
      if (!curriculum.rowCount) throw new NotFoundException('Curriculum was not found in this school.');
      const replay = await reserveIdempotencyKey<TestingEventSummary>(client, context, fingerprint, {
        reused: 'The idempotency key was used for a different testing-event command.',
        inProgress: 'The matching testing-event command is being processed.',
      });
      if (replay) return { testingEvent: replay, replayed: true };

      const insert = await client.query<TestingEventSummary>(
        `INSERT INTO hon.testing_events(organization_id,school_id,curriculum_id,name,starts_at,ends_at,registration_opens_at,registration_closes_at) VALUES($1,$2,$3::uuid,$4,$5::timestamptz,$6::timestamptz,$7::timestamptz,$8::timestamptz) RETURNING id,curriculum_id AS "curriculumId",name,starts_at AS "startsAt",ends_at AS "endsAt",status::text AS status,version,created_at AS "createdAt"`,
        [context.organizationId, context.schoolId, input.curriculumId, input.name.trim(), input.startsAt, input.endsAt ?? null,
          input.registrationOpensAt ?? null, input.registrationClosesAt ?? null]);
      const testingEvent = insert.rows[0];
      if (!testingEvent) throw new Error('HON testing event insert did not return a record.');
      const payload = { testingEventId: testingEvent.id, curriculumId: testingEvent.curriculumId, name: testingEvent.name, version: testingEvent.version };

      await client.query(
        `INSERT INTO hon.audit_events(organization_id,school_id,actor_principal_id,source,action_code,entity_type,entity_id,next_state,result,request_id,correlation_id,occurred_at) VALUES($1,$2,$3,$4,'testing.event.create','TESTING_EVENT',$5,$6::jsonb,'SUCCEEDED',$7::uuid,$8::uuid,now())`,
        [context.organizationId, context.schoolId, context.principalId, context.source, testingEvent.id, JSON.stringify(payload), context.requestId, context.correlationId]);
      await client.query(
        `INSERT INTO hon.outbox_events(id,organization_id,school_id,event_type,schema_version,aggregate_type,aggregate_id,aggregate_version,correlation_id,causation_id,payload) VALUES($1::uuid,$2,$3,'testing.event.created',1,'TESTING_EVENT',$4::uuid,$5,$6::uuid,$7::uuid,$8::jsonb)`,
        [randomUUID(), context.organizationId, context.schoolId, testingEvent.id, testingEvent.version, context.correlationId, context.requestId, JSON.stringify(payload)]);
      await client.query(
        `UPDATE hon.idempotency_records SET status='COMPLETED',response_status=201,response_body=$5::jsonb WHERE organization_id=$1 AND school_id=$2 AND principal_id=$3 AND idempotency_key=$4`,
        [context.organizationId, context.schoolId, context.principalId, context.idempotencyKey, JSON.stringify(testingEvent)]);
      return { testingEvent, replayed: false };
    });
  }
}
