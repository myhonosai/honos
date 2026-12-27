import { Injectable, NotFoundException } from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import type { CommandContext, CreateCurriculumRankInput, CurriculumRankSummary } from '@hon/contracts';
import { RuntimeDatabaseService } from '../foundation/runtime-database.service.js';
import { reserveIdempotencyKey } from '../foundation/idempotency-reservation.js';

@Injectable()
export class CurriculumRankService {
  constructor(private readonly database: RuntimeDatabaseService) {}
  async create(context: CommandContext, curriculumId: string, input: CreateCurriculumRankInput): Promise<{ rank: CurriculumRankSummary; replayed: boolean }> {
    const fingerprint=createHash('sha256').update(JSON.stringify({curriculumId,input})).digest('hex');
    return this.database.withTenantTransaction(context,async(client)=>{
      const hasCurriculum=await client.query('SELECT 1 FROM hon.curricula WHERE id=$1::uuid',[curriculumId]); if(!hasCurriculum.rowCount) throw new NotFoundException('Curriculum was not found in this school.');
      const replay = await reserveIdempotencyKey<CurriculumRankSummary>(client, context, fingerprint, { reused: 'The idempotency key was used for a different rank command.', inProgress: 'The matching rank command is being processed.' });
      if (replay) return{rank:replay,replayed:true};
      const inserted=await client.query<CurriculumRankSummary>(`INSERT INTO hon.curriculum_ranks(organization_id,school_id,curriculum_id,name,progression_order,display_color,exposure_requirement,mastery_requirement,promotion_requirement) VALUES($1,$2,$3::uuid,$4,$5,$6,$7::jsonb,$8::jsonb,$9::jsonb) RETURNING id,curriculum_id AS "curriculumId",name,progression_order AS "progressionOrder",display_color AS "displayColor",version,created_at AS "createdAt"`,[context.organizationId,context.schoolId,curriculumId,input.name.trim(),input.progressionOrder,input.displayColor?.trim()??null,JSON.stringify(input.exposureRequirement??{}),JSON.stringify(input.masteryRequirement??{}),JSON.stringify(input.promotionRequirement??{})]);const rank=inserted.rows[0];if(!rank)throw new Error('HON rank insert did not return a record.');
      const payload={curriculumId,rankId:rank.id,name:rank.name,progressionOrder:rank.progressionOrder,version:rank.version};await client.query(`INSERT INTO hon.audit_events(organization_id,school_id,actor_principal_id,source,action_code,entity_type,entity_id,next_state,result,request_id,correlation_id,occurred_at) VALUES($1,$2,$3,$4,'curriculum.rank.create','CURRICULUM_RANK',$5,$6::jsonb,'SUCCEEDED',$7::uuid,$8::uuid,now())`,[context.organizationId,context.schoolId,context.principalId,context.source,rank.id,JSON.stringify(payload),context.requestId,context.correlationId]);await client.query(`INSERT INTO hon.outbox_events(id,organization_id,school_id,event_type,schema_version,aggregate_type,aggregate_id,aggregate_version,correlation_id,causation_id,payload) VALUES($1::uuid,$2,$3,'curriculum.rank.created',1,'CURRICULUM_RANK',$4::uuid,$5,$6::uuid,$7::uuid,$8::jsonb)`,[randomUUID(),context.organizationId,context.schoolId,rank.id,rank.version,context.correlationId,context.requestId,JSON.stringify(payload)]);await client.query(`UPDATE hon.idempotency_records SET status='COMPLETED',response_status=201,response_body=$5::jsonb WHERE organization_id=$1 AND school_id=$2 AND principal_id=$3 AND idempotency_key=$4`,[context.organizationId,context.schoolId,context.principalId,context.idempotencyKey,JSON.stringify(rank)]);return{rank,replayed:false};
    });
  }
}
