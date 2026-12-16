import { Inject, Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { Pool } from 'pg';
import { META_DATASET_ID } from '@hon/contracts';
import { runtimePoolOptions } from '../../foundation/runtime-pool-options.js';
import { emitTelemetry } from '../../observability/telemetry.js';
import { META_CAPI_TRANSPORT, type MetaCapiOutcome, type MetaCapiTransport } from './meta-capi-transport.js';
import { metaCapiSending, metaCapiVaultFromEnvironment, type MetaCapiVault } from './meta-capi-vault.js';

/** One leased event as claim_school_meta_capi_events (0801) returns it, with the school's sealed token. */
export interface ClaimedMetaCapiEvent {
  eventId: string; leaseToken: string; schoolId: string; datasetId: string; sealedToken: string; tokenKeyId: string;
  metaLeadId: string; eventName: string; eventTime: Date; attempts: number;
}
export interface MetaCapiWorkerStore {
  isConfigured(): boolean;
  claim(limit: number, leaseSeconds: number): Promise<ClaimedMetaCapiEvent[]>;
  record(eventId: string, leaseToken: string, outcome: MetaCapiOutcome): Promise<{ recorded: boolean }>;
}
export const META_CAPI_WORKER_STORE = Symbol('META_CAPI_WORKER_STORE');
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const META_LEAD = /^[0-9]{15,17}$/;

/**
 * Connects as hon_communication_worker (HON_COMMUNICATION_WORKER_DATABASE_URL), never as the runtime or migration role.
 * It can execute only the two 0801 worker functions for Meta; it is refused if it is a superuser, bypasses RLS or inherits roles.
 */
@Injectable()
export class MetaCapiWorkerDatabase implements MetaCapiWorkerStore, OnModuleDestroy {
  private pool: Pool | undefined;
  private posture: Promise<void> | undefined;
  isConfigured(): boolean { return Boolean(process.env.HON_COMMUNICATION_WORKER_DATABASE_URL); }
  async onModuleDestroy(): Promise<void> { await this.pool?.end(); this.pool = undefined; }

  private async query<T extends object>(sql: string, values: unknown[]): Promise<T[]> {
    const url = process.env.HON_COMMUNICATION_WORKER_DATABASE_URL;
    if (!url) throw new Error('COMMUNICATION_WORKER_NOT_CONFIGURED');
    if (process.env.HON_RUNTIME_DATABASE_URL === url || process.env.DATABASE_URL === url) throw new Error('COMMUNICATION_WORKER_ROLE_UNSAFE');
    if (!this.pool) {
      const pool = new Pool({ ...runtimePoolOptions(url), max: 1, application_name: 'hon-meta-capi-worker' });
      pool.on('error', () => undefined);
      this.pool = pool;
    }
    const pool = this.pool;
    this.posture ??= (async () => {
      const role = (await pool.query<{ rolsuper: boolean; rolbypassrls: boolean; rolinherit: boolean }>(
        'SELECT rolsuper, rolbypassrls, rolinherit FROM pg_roles WHERE rolname = current_user')).rows[0];
      if (!role || role.rolsuper || role.rolbypassrls || role.rolinherit) throw new Error('COMMUNICATION_WORKER_ROLE_UNSAFE');
    })();
    try { await this.posture; } catch (error) { this.posture = undefined; throw error; }
    return (await pool.query<T>(sql, values)).rows;
  }

  async claim(limit: number, leaseSeconds: number): Promise<ClaimedMetaCapiEvent[]> {
    const rows = await this.query<{ event_id: string; lease_token: string; school_id: string; dataset_id: string; sealed_token: string; token_key_id: string;
      meta_lead_id: string; event_name: string; event_time: Date; attempts: number }>('SELECT * FROM hon.claim_school_meta_capi_events($1, $2)', [limit, leaseSeconds]);
    return rows.map(r => ({ eventId: r.event_id, leaseToken: r.lease_token, schoolId: r.school_id, datasetId: r.dataset_id, sealedToken: r.sealed_token,
      tokenKeyId: r.token_key_id, metaLeadId: r.meta_lead_id, eventName: r.event_name, eventTime: r.event_time, attempts: r.attempts }));
  }
  async record(eventId: string, leaseToken: string, outcome: MetaCapiOutcome): Promise<{ recorded: boolean }> {
    const rows = await this.query<{ data: { recorded: boolean } }>('SELECT hon.record_school_meta_capi_send($1::uuid, $2::uuid, $3::jsonb) AS data',
      [eventId, leaseToken, JSON.stringify(outcome)]);
    return { recorded: rows[0]?.data?.recorded === true };
  }
}

export interface MetaCapiRunSummary { claimed: number; sent: number; failed: number; retrying: number; errors: number }

/**
 * 0801 worker: claim -> open the token in memory -> send to Meta -> record. Does nothing (not even claim, so nothing is
 * found or skipped) unless the owner approved sends and the vault and worker login are configured.
 */
@Injectable()
export class MetaCapiWorker {
  constructor(
    @Inject(META_CAPI_WORKER_STORE) private readonly store: MetaCapiWorkerStore,
    @Inject(META_CAPI_TRANSPORT) private readonly meta: MetaCapiTransport,
  ) {}

  async runOnce(limit = 10, leaseSeconds = 150, env: Record<string, string | undefined> = process.env): Promise<MetaCapiRunSummary> {
    const summary: MetaCapiRunSummary = { claimed: 0, sent: 0, failed: 0, retrying: 0, errors: 0 };
    const vault: MetaCapiVault | null = metaCapiVaultFromEnvironment(env);
    if (!this.store.isConfigured() || !metaCapiSending(env) || !vault) return summary;
    const claimed = await this.store.claim(Math.min(limit, 100), leaseSeconds);
    // Sends run one after another (10 s timeout each); one with under 15 s of its lease left is not sent now. Its lease
    // runs out and the claim queues it again, rather than sending after the lease and losing the record.
    const stopAt = Date.now() + (leaseSeconds - 15) * 1000;
    summary.claimed = claimed.length;
    for (const event of claimed) {
      if (Date.now() >= stopAt) { summary.errors += 1; continue; }
      let outcome: MetaCapiOutcome;
      if (!UUID.test(event.eventId) || !UUID.test(event.leaseToken) || !UUID.test(event.schoolId) || !META_DATASET_ID.test(event.datasetId)
        || !META_LEAD.test(event.metaLeadId) || event.eventName !== 'Joined' || !(event.eventTime instanceof Date) || Number.isNaN(event.eventTime.getTime())) {
        outcome = { outcome: 'FAILED', failureCode: 'UNVERIFIED_CLAIM' };
      } else {
        let token: string | null = null;
        try { token = vault.open({ schoolId: event.schoolId, datasetId: event.datasetId }, event.tokenKeyId, event.sealedToken); } catch { token = null; }
        outcome = token === null ? { outcome: 'FAILED', failureCode: 'TOKEN_NOT_OPENED' }
          : await this.meta.send({ eventId: event.eventId, datasetId: event.datasetId, accessToken: token, metaLeadId: event.metaLeadId,
            eventName: event.eventName, eventTime: event.eventTime });
      }
      try {
        const { recorded } = await this.store.record(event.eventId, event.leaseToken, outcome);
        if (!recorded) summary.errors += 1;
        else if (outcome.outcome === 'SENT') summary.sent += 1;
        else if (outcome.outcome === 'FAILED') summary.failed += 1;
        else summary.retrying += 1;
      } catch { summary.errors += 1; }
    }
    return summary;
  }
}

/**
 * Optional in-process loop. Off unless HON_META_CAPI_APPROVED=true, the vault, HON_COMMUNICATION_WORKER_DATABASE_URL and
 * HON_META_CAPI_INTERVAL_SECONDS (30-3600) are all set. One run at a time.
 */
@Injectable()
export class MetaCapiScheduler implements OnModuleInit, OnModuleDestroy {
  private timer: NodeJS.Timeout | undefined;
  private running = false;
  constructor(private readonly worker: MetaCapiWorker) {}

  onModuleInit(): void {
    const raw = process.env.HON_META_CAPI_INTERVAL_SECONDS;
    if (!raw || !metaCapiSending(process.env)) return;
    const seconds = Number(raw);
    if (!Number.isSafeInteger(seconds) || seconds < 30 || seconds > 3600) {
      emitTelemetry('error', 'meta_capi.interval_invalid', { component: 'meta-capi' });
      return;
    }
    this.timer = setInterval(() => { void this.tick(); }, seconds * 1000);
    this.timer.unref();
  }
  onModuleDestroy(): void { if (this.timer) clearInterval(this.timer); this.timer = undefined; }

  async tick(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      const summary = await this.worker.runOnce();
      if (summary.claimed) emitTelemetry('info', 'meta_capi.run', { component: 'meta-capi', message: JSON.stringify(summary) });
    } catch {
      emitTelemetry('error', 'meta_capi.run_failed', { component: 'meta-capi' });
    } finally { this.running = false; }
  }
}
