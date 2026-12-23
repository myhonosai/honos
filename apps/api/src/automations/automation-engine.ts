import { Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { Pool } from 'pg';
import { runtimePoolOptions } from '../foundation/runtime-pool-options.js';
import { emitTelemetry } from '../observability/telemetry.js';

export interface AutomationEngineCounts {
  consumed: number; runsStarted: number; eventsFailed: number; scanned: number; scheduledRunsStarted: number; scansFailed: number;
  ran: number; failed: number; exited: number; paused: number; startersStarted: number;
}

/**
 * Connects as hon_automation_worker (HON_AUTOMATION_WORKER_DATABASE_URL), never as the runtime, migration or communication
 * worker login. The role can only execute the 0423 engine functions, the 0574 date scan and the 0823 starter start; it is refused if it is a superuser, bypasses RLS,
 * inherits roles or reuses another login's URL. Every action happens inside those database functions.
 */
@Injectable()
export class AutomationWorkerDatabase implements OnModuleDestroy {
  private pool: Pool | undefined;
  private posture: Promise<void> | undefined;

  isConfigured(): boolean { return Boolean(process.env.HON_AUTOMATION_WORKER_DATABASE_URL); }

  async onModuleDestroy(): Promise<void> { await this.pool?.end(); this.pool = undefined; }

  private getPool(): Pool {
    const url = process.env.HON_AUTOMATION_WORKER_DATABASE_URL;
    if (!url) throw new Error('AUTOMATION_WORKER_NOT_CONFIGURED');
    if ([process.env.HON_RUNTIME_DATABASE_URL, process.env.DATABASE_URL, process.env.HON_COMMUNICATION_WORKER_DATABASE_URL].includes(url)) {
      throw new Error('AUTOMATION_WORKER_ROLE_UNSAFE');
    }
    if (!this.pool) {
      const pool = new Pool({ ...runtimePoolOptions(url), max: 1, application_name: 'hon-automation-worker' });
      pool.on('error', () => undefined);
      this.pool = pool;
    }
    return this.pool;
  }

  private async call(fn: 'start_school_starter_automations' | 'consume_automation_events' | 'scan_automation_schedules' | 'run_due_automation_steps', limit: number): Promise<Record<string, unknown>> {
    const pool = this.getPool();
    this.posture ??= (async () => {
      const role = (await pool.query<{ rolsuper: boolean; rolbypassrls: boolean; rolinherit: boolean }>(
        'SELECT rolsuper, rolbypassrls, rolinherit FROM pg_roles WHERE rolname = current_user')).rows[0];
      if (!role || role.rolsuper || role.rolbypassrls || role.rolinherit) throw new Error('AUTOMATION_WORKER_ROLE_UNSAFE');
    })();
    try { await this.posture; } catch (error) { this.posture = undefined; throw error; }
    const rows = (await pool.query<{ data: Record<string, unknown> }>(`SELECT hon.${fn}($1::integer) AS data`, [limit])).rows;
    if (rows.length !== 1 || !rows[0]!.data || typeof rows[0]!.data !== 'object') throw new Error('AUTOMATION_ENGINE_UNVERIFIED');
    return rows[0]!.data;
  }

  async runOnce(limit = 100): Promise<AutomationEngineCounts> {
    const count = (o: Record<string, unknown>, k: string): number => {
      const v = o[k];
      if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < 0) throw new Error('AUTOMATION_ENGINE_UNVERIFIED');
      return v;
    };
    // 0823: new schools' no-show and new-lead starters go on first, so a lead that arrives now already meets them. A failing
    // start (like a failing date scan) never holds back events or due steps: they still run, then the failure is reported.
    let starters: Record<string, unknown> | undefined; let starterError: unknown;
    try { starters = await this.call('start_school_starter_automations', limit); } catch (error) { starterError = error; }
    const events = await this.call('consume_automation_events', limit);
    let scans: Record<string, unknown> | undefined; let scanError: unknown;
    try { scans = await this.call('scan_automation_schedules', limit); } catch (error) { scanError = error; }
    const steps = await this.call('run_due_automation_steps', limit);
    if (scanError !== undefined || !scans) throw scanError ?? new Error('AUTOMATION_ENGINE_UNVERIFIED');
    if (starterError !== undefined || !starters) throw starterError ?? new Error('AUTOMATION_ENGINE_UNVERIFIED');
    for (const k of ['checked', 'workflows', 'expired']) count(starters, k);
    return { consumed: count(events, 'consumed'), runsStarted: count(events, 'runsStarted'), eventsFailed: count(events, 'failed'),
      scanned: count(scans, 'scanned'), scheduledRunsStarted: count(scans, 'runsStarted'), scansFailed: count(scans, 'failed'), ran: count(steps, 'ran'),
      failed: count(steps, 'failed'), exited: count(steps, 'exited'), paused: count(scans, 'paused') + count(steps, 'paused'),
      startersStarted: count(starters, 'started') };
  }
}

/**
 * Optional in-process loop. Off unless HON_AUTOMATION_WORKER_DATABASE_URL and HON_AUTOMATION_ENGINE_INTERVAL_SECONDS (15-3600)
 * are both set. One run at a time; a failed tick is reported by name only and retried on the next tick.
 */
@Injectable()
export class AutomationEngineScheduler implements OnModuleInit, OnModuleDestroy {
  private timer: NodeJS.Timeout | undefined;
  private running = false;
  constructor(private readonly worker: AutomationWorkerDatabase) {}

  onModuleInit(): void {
    const raw = process.env.HON_AUTOMATION_ENGINE_INTERVAL_SECONDS;
    if (!raw || !this.worker.isConfigured()) return;
    const seconds = Number(raw);
    if (!Number.isSafeInteger(seconds) || seconds < 15 || seconds > 3600) {
      emitTelemetry('error', 'automation.engine_interval_invalid', { component: 'automation-engine' });
      return;
    }
    this.timer = setInterval(() => { void this.tick(); }, seconds * 1000);
    this.timer.unref();
  }

  onModuleDestroy(): void { if (this.timer) clearInterval(this.timer); this.timer = undefined; }

  async tick(): Promise<AutomationEngineCounts | undefined> {
    if (this.running) return undefined;
    this.running = true;
    try {
      const counts = await this.worker.runOnce();
      if (counts.consumed || counts.eventsFailed || counts.scanned || counts.scansFailed || counts.ran || counts.failed || counts.exited || counts.paused || counts.startersStarted) {
        emitTelemetry('info', 'automation.engine_completed', { component: 'automation-engine', message: JSON.stringify(counts) });
      }
      return counts;
    } catch {
      emitTelemetry('error', 'automation.engine_failed', { component: 'automation-engine' });
      return undefined;
    } finally { this.running = false; }
  }
}
