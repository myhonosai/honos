import { Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import {
  SCHOOL_PAY_RUNNER_PRINCIPAL_ID,
  SCHOOL_PAY_RUNNER_SOURCE,
  verifySchoolPayAutopayCycle,
  verifySchoolPayChargeContext,
  verifySchoolPayChargeReceipt,
  verifySchoolPayRunnerSchools,
  verifySchoolPayRunnerWork,
  type SchoolPayChargeAttempt,
  type SchoolPayChargeObservation,
  type SchoolPayRunnerItem,
  type SchoolPayRunnerSchool,
} from '@hon/contracts';
import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import { RuntimeDatabaseService } from '../foundation/runtime-database.service.js';
import { emitTelemetry } from '../observability/telemetry.js';
import { SchoolPayChargeService } from './school-pay-charge.service.js';
import { READ_LIMITS, WRITE_LIMITS } from './school-payment.service.js';

/** The runner's own database context (0760 require_school_pay_runner): no human subject, action request or delegation. */
export const SCHOOL_PAY_RUNNER_SETTINGS = "SELECT set_config('app.hon_source',$1,true),set_config('app.hon_external_subject','',true),set_config('app.hon_action_request_id','',true),set_config('app.hon_delegated_by_principal_id','',true)";
const SCHOOLS_PER_PAGE = 50;
const MAX_SCHOOLS_PER_RUN = 1000;

export interface SchoolPayRunnerSummary {
  schools: number; prepared: number; charged: number; retried: number; reconciled: number; skipped: number; refused: number; failed: number;
}

/**
 * B-TUI-2 piece 5c-2 (0760): the unattended autopay runner, test mode only. For each school with work, inside that
 * school's runner context, it reconciles open attempts from the processor's own record, charges cycles whose day has
 * come, retries failures the 0759 policy schedules (never a payer-action failure or a cycle held for review) and prepares
 * today's cycles, charging each one it prepares. A charge is the 0337 path: begin, the processor call with the attempt's
 * idempotency key, finish with the shared settle function. Work whose provider is not set up here is skipped before
 * anything is written, so a missing configuration never uses up a retry. Only TEST connections can be charged; no fee.
 */
@Injectable()
export class SchoolPayAutopayRunner {
  constructor(private readonly database: RuntimeDatabaseService, private readonly charges: SchoolPayChargeService) {}

  async runOnce(): Promise<SchoolPayRunnerSummary> {
    const summary: SchoolPayRunnerSummary = { schools: 0, prepared: 0, charged: 0, retried: 0, reconciled: 0, skipped: 0, refused: 0, failed: 0 };
    let after: string | undefined;
    while (summary.schools < MAX_SCHOOLS_PER_RUN) {
      const payload = JSON.stringify({ limit: SCHOOLS_PER_PAGE, ...(after ? { after } : {}) });
      const schools = verifySchoolPayRunnerSchools(await this.database.callSchoolPayRunnerSchools(payload), SCHOOLS_PER_PAGE, after);
      for (const school of schools) {
        summary.schools += 1;
        try { await this.runSchool(school, summary); }
        catch { summary.failed += 1; emitTelemetry('error', 'school_pay.runner.school_failed', { component: 'school-pay-runner' }); }
      }
      if (schools.length < SCHOOLS_PER_PAGE) break;
      after = schools[schools.length - 1]!.schoolId;
    }
    return summary;
  }

  private async runSchool(school: SchoolPayRunnerSchool, summary: SchoolPayRunnerSummary): Promise<void> {
    const work = await this.call(school, true, 'SELECT hon.read_school_pay_runner_work() AS data', [], verifySchoolPayRunnerWork);
    for (const item of work.items) {
      try { await this.runItem(school, item, summary); }
      catch (error) {
        // A refusal (the work was done meanwhile, the plan paused, invoices changed) is expected; anything else is logged.
        const code = (error as { code?: string } | null)?.code;
        if (code === '40001' || code === '22023' || code === 'P0002') summary.refused += 1;
        else { summary.failed += 1; emitTelemetry('error', 'school_pay.runner.item_failed', { component: 'school-pay-runner' }); }
      }
    }
  }

  private async runItem(school: SchoolPayRunnerSchool, item: SchoolPayRunnerItem, summary: SchoolPayRunnerSummary): Promise<void> {
    if (item.kind === 'RECONCILE') {
      const context = await this.call(school, true, 'SELECT hon.read_school_pay_runner_attempt($1::uuid) AS data', [item.attemptId],
        data => verifySchoolPayChargeContext(data, item.attemptId));
      if (!this.charges.ready(context.provider.providerCode)) { summary.skipped += 1; return; }
      await this.finish(school, context.attempt, await this.charges.observe(context, false, { kind: 'RUNNER', organizationId: school.organizationId, schoolId: school.schoolId }));
      summary.reconciled += 1;
      return;
    }
    if (!this.charges.ready(item.providerCode)) { summary.skipped += 1; return; }
    if (item.kind === 'PREPARE') {
      const cycle = await this.call(school, false, 'SELECT hon.prepare_school_pay_runner_cycle($1::uuid,$2::uuid) AS data', [item.planId, randomUUID()],
        data => verifySchoolPayAutopayCycle((data as { cycle?: unknown } | null)?.cycle, { planId: item.planId }));
      summary.prepared += 1;
      await this.charge(school, cycle.cycleId, 'CHARGE');
      summary.charged += 1;
      return;
    }
    await this.charge(school, item.cycleId, item.kind);
    if (item.kind === 'CHARGE') summary.charged += 1; else summary.retried += 1;
  }

  private async charge(school: SchoolPayRunnerSchool, cycleId: string, kind: 'CHARGE' | 'RETRY'): Promise<SchoolPayChargeAttempt> {
    const context = await this.call(school, false, 'SELECT hon.begin_school_pay_runner_charge($1::uuid,$2,$3::uuid) AS data', [cycleId, kind, randomUUID()],
      data => verifySchoolPayChargeContext(data));
    if (context.attempt.cycleId !== cycleId || context.attempt.state !== 'PENDING') throw new Error('Unverified runner charge.');
    return this.finish(school, context.attempt, await this.charges.observe(context, true, { kind: 'RUNNER', organizationId: school.organizationId, schoolId: school.schoolId }));
  }

  private finish(school: SchoolPayRunnerSchool, attempt: SchoolPayChargeAttempt, observation: SchoolPayChargeObservation): Promise<SchoolPayChargeAttempt> {
    const body = {
      expectedVersion: attempt.version, outcome: observation.outcome, amountMinor: observation.amountMinor, currency: observation.currency,
      ...(observation.chargeRef !== null ? { chargeRef: observation.chargeRef } : {}), ...(observation.failureClass !== null ? { failureClass: observation.failureClass } : {}),
    };
    return this.call(school, false, 'SELECT hon.finish_school_pay_runner_charge($1::uuid,$2::jsonb,$3::uuid) AS data', [attempt.attemptId, JSON.stringify(body), randomUUID()],
      data => verifySchoolPayChargeReceipt(data, { attemptId: attempt.attemptId, cycleId: attempt.cycleId }).attempt);
  }

  /** One statement in the school's runner context; reads run read-only. */
  private async call<T>(school: SchoolPayRunnerSchool, readOnly: boolean, statement: string, values: unknown[], verify: (data: unknown) => T): Promise<T> {
    const context = { organizationId: school.organizationId, schoolId: school.schoolId, principalId: SCHOOL_PAY_RUNNER_PRINCIPAL_ID, principalType: 'INTEGRATION', requestId: randomUUID() };
    const run = async (client: PoolClient) => {
      await client.query(readOnly ? READ_LIMITS : WRITE_LIMITS);
      await client.query(SCHOOL_PAY_RUNNER_SETTINGS, [SCHOOL_PAY_RUNNER_SOURCE]);
      const result = await client.query<{ data: unknown }>(statement, values);
      if (result.rows.length !== 1) throw new Error('Unverified runner result.');
      return verify(result.rows[0]!.data);
    };
    return readOnly ? this.database.withTenantReadOnlyTransaction(context, run) : this.database.withTenantTransaction(context, run);
  }
}

/**
 * Optional in-process loop. Off unless HON_SCHOOL_PAY_RUNNER_INTERVAL_SECONDS (300-86400) is set. One run at a time.
 */
@Injectable()
export class SchoolPayAutopayRunnerScheduler implements OnModuleInit, OnModuleDestroy {
  private timer: NodeJS.Timeout | undefined;
  private running = false;
  constructor(private readonly runner: SchoolPayAutopayRunner) {}

  onModuleInit(): void {
    const raw = process.env.HON_SCHOOL_PAY_RUNNER_INTERVAL_SECONDS;
    if (!raw) return;
    const seconds = Number(raw);
    if (!Number.isSafeInteger(seconds) || seconds < 300 || seconds > 86400) {
      emitTelemetry('error', 'school_pay.runner.interval_invalid', { component: 'school-pay-runner' });
      return;
    }
    this.timer = setInterval(() => { void this.tick(); }, seconds * 1000);
    this.timer.unref();
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }

  async tick(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      const summary = await this.runner.runOnce();
      emitTelemetry('info', 'school_pay.runner.completed', { component: 'school-pay-runner', message: JSON.stringify(summary) });
    } catch {
      emitTelemetry('error', 'school_pay.runner.failed', { component: 'school-pay-runner' });
    } finally { this.running = false; }
  }
}
