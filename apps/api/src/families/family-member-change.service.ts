import {
  BadRequestException, ConflictException, ForbiddenException, HttpException, Injectable, NotFoundException, ServiceUnavailableException,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import { verifyFamilyMemberChangeResult, type FamilyMemberChange, type FamilyMemberChangeResult } from '@hon/contracts';
import { tierIncludesFeature } from '@hon/config';
import type { HonTier } from '@hon/contracts';
import { RuntimeDatabaseService } from '../foundation/runtime-database.service.js';

/** The verified signed-in human at the school in use; the route ids are never authority. */
export interface FamilyChangeContext {
  organizationId: string; schoolId: string; principalId: string; principalType: 'HUMAN_USER'; requestId: string; correlationId: string;
  idempotencyKey: string; source: 'HUMAN_UI'; externalSubject: string;
}
const HUMAN_SETTINGS = "SELECT set_config('app.hon_source','HUMAN_UI',true),set_config('app.hon_external_subject',$1,true),set_config('app.hon_action_request_id','',true),set_config('app.hon_delegated_by_principal_id','',true)";
const LIMITS = "SET LOCAL statement_timeout='15s'; SET LOCAL lock_timeout='5s'; SET LOCAL log_parameter_max_length_on_error=0";
const CONFLICTS = ['FAMILY_MEMBER_EXISTS', 'STUDENT_FAMILY_CONFLICT', 'STUDENT_ROLE_LOCKED', 'FAMILY_BILLING_GUARDIAN_ONLY', 'FAMILY_ACCESS_ACTIVE'];
const MISSING = ['FAMILY_NOT_FOUND', 'FAMILY_PERSON_NOT_FOUND', 'FAMILY_MEMBER_NOT_FOUND'];

/** Map a database refusal to an HTTP answer without leaking anything else. */
export function translateFamilyChangeError(error: unknown): never {
  if (error instanceof HttpException) throw error;
  const sqlState = (error as { code?: string })?.code ?? '';
  const message = (error as { message?: string })?.message ?? '';
  if (sqlState === '42501') throw new ForbiddenException({ code: 'FAMILY_CHANGE_FORBIDDEN' });
  if (sqlState === '55P03' || sqlState === '40P01') throw new ConflictException({ code: 'FAMILY_CHANGE_BUSY', outcome: 'NOT_SUBMITTED' });
  if (message === 'FAMILY_CHANGE_KEY_REUSED') throw new ConflictException({ code: 'IDEMPOTENCY_KEY_REUSED' });
  // A unique clash with a write made outside this command (for example the family API adding the same student at once):
  // nothing was saved, so the same key can be sent again.
  if (sqlState === '23505') throw new ConflictException({ code: 'FAMILY_CHANGE_BUSY', outcome: 'NOT_SUBMITTED' });
  if (CONFLICTS.includes(message)) throw new ConflictException({ code: message });
  if (MISSING.includes(message)) throw new NotFoundException({ code: message });
  // A link that a guardian/child registration (0134, 0176) points at cannot change role or be removed.
  if (sqlState === '23503') throw new ConflictException({ code: 'FAMILY_MEMBER_IN_USE' });
  if (message === 'FAMILY_CHANGE_INVALID' || ['22023', '22P02'].includes(sqlState)) throw new BadRequestException({ code: 'INVALID_FAMILY_CHANGE' });
  throw new ServiceUnavailableException({ code: 'FAMILY_CHANGE_UNAVAILABLE' });
}

/**
 * Family edits on the contact card (0787): one SECURITY DEFINER command re-proves the signed-in human and the permissions at the
 * exact session school and does the change with its own audit row. Nothing is sent or charged.
 */
@Injectable()
export class FamilyMemberChangeService {
  constructor(private readonly database: RuntimeDatabaseService) {}

  async change(context: FamilyChangeContext, input: FamilyMemberChange): Promise<FamilyMemberChangeResult> {
    const subject = context.externalSubject;
    if (context.principalType !== 'HUMAN_USER' || context.source !== 'HUMAN_UI' || typeof subject !== 'string' || !subject || subject.trim() !== subject || subject.length > 200) {
      throw new ForbiddenException({ code: 'FAMILY_CHANGE_FORBIDDEN' });
    }
    try {
      return await this.database.withTenantTransaction(context, async (client: PoolClient) => {
        await client.query(LIMITS);
        await client.query(HUMAN_SETTINGS, [subject]);
        // Same plan check as the family API: families are part of school management.
        const entitlement = await client.query<{ tier: HonTier }>('SELECT tier FROM hon.read_current_organization_entitlement()');
        if (!entitlement.rows[0] || !tierIncludesFeature(entitlement.rows[0].tier, 'students.families')) {
          throw new ForbiddenException({ code: 'TIER_ENTITLEMENT_REQUIRED' });
        }
        const row = (await client.query<{ data: unknown }>('SELECT hon.change_school_family_member($1,$2::jsonb,$3,$4,$5) AS data',
          [subject, JSON.stringify(input), context.idempotencyKey, context.requestId, context.correlationId])).rows[0];
        return verifyFamilyMemberChangeResult(row?.data, input);
      });
    } catch (error) { return translateFamilyChangeError(error); }
  }
}

/** Build the context from the verified session: family.member.manage at this exact school. */
export async function familyChangeContext(database: RuntimeDatabaseService, externalSubject: string | undefined, organizationId: string,
  schoolId: string, idempotencyKey: string): Promise<FamilyChangeContext> {
  if (!externalSubject) throw new ForbiddenException('HON identity context is missing.');
  const scope = await database.resolveAuthorizedScope(externalSubject, schoolId, 'family.member.manage');
  if (!scope || scope.organizationId.toLowerCase() !== organizationId.toLowerCase() || scope.schoolId.toLowerCase() !== schoolId.toLowerCase()) {
    throw new ForbiddenException({ code: 'FAMILY_CHANGE_FORBIDDEN' });
  }
  const requestId = randomUUID();
  return { organizationId: scope.organizationId, schoolId: scope.schoolId, principalId: scope.principalId, principalType: 'HUMAN_USER', requestId,
    correlationId: requestId, idempotencyKey, source: 'HUMAN_UI', externalSubject };
}
