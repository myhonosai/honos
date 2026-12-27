import { ConflictException } from '@nestjs/common';
import type { CommandContext } from '@hon/contracts';

/** The wording one command uses when its Idempotency-Key was already taken. */
export interface IdempotencyKeyMessages {
  /**
   * Error text when the conflicting row cannot be read back. Leave it out for the commands
   * that have always answered that case as IDEMPOTENCY_KEY_REUSED instead.
   */
  missing?: string;
  /** IDEMPOTENCY_KEY_REUSED detail: the key belongs to a different request. */
  reused: string;
  /** IDEMPOTENCY_IN_PROGRESS detail: the same request has not finished (or left no answer). */
  inProgress: string;
}

/** Any open transaction client (pg's PoolClient, or a narrower test double). */
interface QueryClient {
  query<R>(sql: string, values?: unknown[]): Promise<{ rows: R[]; rowCount: number | null }>;
}

interface IdempotencyRecordRow<T> {
  request_fingerprint: string;
  status: 'IN_PROGRESS' | 'COMPLETED' | 'FAILED';
  response_body: T | null;
}

/**
 * Claims the caller's Idempotency-Key for this command inside the open transaction.
 *
 * Returns null when the key was free: the row is now IN_PROGRESS and the caller does the work,
 * then marks it COMPLETED. Returns the stored answer when the same request already completed,
 * so the caller can replay it. Otherwise throws: IDEMPOTENCY_KEY_REUSED when the key was used
 * for another request, IDEMPOTENCY_IN_PROGRESS when the same request is unfinished or left no
 * answer. The existing row is read FOR UPDATE, so a concurrent first attempt is waited on.
 *
 * `options.alsoMatches` lists older fingerprints of the same request that must still replay.
 * `options.afterRecordLocked` runs once the existing row is read (and found), before it is
 * judged: for commands whose lock order puts another lock there.
 */
export async function reserveIdempotencyKey<T>(
  client: QueryClient,
  context: Pick<CommandContext, 'organizationId' | 'schoolId' | 'principalId' | 'idempotencyKey'>,
  fingerprint: string,
  messages: IdempotencyKeyMessages,
  options: { alsoMatches?: ReadonlySet<string>; afterRecordLocked?: () => Promise<void> } = {},
): Promise<T | null> {
  const key = [context.organizationId, context.schoolId, context.principalId, context.idempotencyKey];
  const reservation = await client.query<{ id: string }>(
    `INSERT INTO hon.idempotency_records (
       organization_id, school_id, principal_id, idempotency_key, request_fingerprint, status, expires_at
     ) VALUES ($1, $2, $3, $4, $5, 'IN_PROGRESS', now() + interval '24 hours')
     ON CONFLICT (organization_id, school_id, principal_id, idempotency_key) DO NOTHING
     RETURNING id`,
    [...key, fingerprint],
  );
  if (reservation.rowCount) return null;

  const existing = await client.query<IdempotencyRecordRow<T>>(
    `SELECT request_fingerprint, status, response_body
     FROM hon.idempotency_records
     WHERE organization_id = $1 AND school_id = $2 AND principal_id = $3 AND idempotency_key = $4
     FOR UPDATE`,
    key,
  );
  const record = existing.rows[0];
  if (!record && messages.missing !== undefined) throw new Error(messages.missing);
  if (record) await options.afterRecordLocked?.();
  if (!record || (record.request_fingerprint !== fingerprint && !options.alsoMatches?.has(record.request_fingerprint))) {
    throw new ConflictException({ code: 'IDEMPOTENCY_KEY_REUSED', detail: messages.reused });
  }
  if (record.status === 'COMPLETED' && record.response_body) return record.response_body;
  throw new ConflictException({ code: 'IDEMPOTENCY_IN_PROGRESS', detail: messages.inProgress });
}
