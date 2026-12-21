import { Inject, Injectable, Optional } from '@nestjs/common';
import { SCHOOL_PAY_RUNNER_PRINCIPAL_ID, SCHOOL_PAY_RUNNER_SOURCE, type SchoolPayProviderCode } from '@hon/contracts';
import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import { RuntimeDatabaseService } from '../foundation/runtime-database.service.js';
import type { MembershipLifecycleContext } from '../billing/membership.service.js';
import { SchoolPaymentProviderError, type SchoolPaymentAdapter } from './school-payment-adapter.js';
import { SCHOOL_PAYMENT_VAULT, type SchoolPayCredential, type SchoolPaymentVault } from './school-payment-vault.js';
import { HUMAN_SETTINGS, READ_LIMITS, WRITE_LIMITS } from './school-payment.service.js';

/** The runner's settings (0760), repeated here so this file does not import the runner (which imports the charge service). */
const RUNNER_SETTINGS = "SELECT set_config('app.hon_source',$1,true),set_config('app.hon_external_subject','',true),set_config('app.hon_action_request_id','',true),set_config('app.hon_delegated_by_principal_id','',true)";

/**
 * Who is about to use a school's provider token: a staff member saving or removing a card (METHOD) or charging one
 * (CHARGE), the autopay runner, the family on an open card link (0816), or an open one-time payment (0817). Each renews a
 * token close to expiry through its own audited database entry point.
 */
export type SchoolPayCredentialUse =
  | { kind: 'STAFF'; context: MembershipLifecycleContext; purpose: 'METHOD' | 'CHARGE' }
  | { kind: 'RUNNER'; organizationId: string; schoolId: string }
  | { kind: 'CARD_LINK'; token: string }
  | { kind: 'ONCE'; paymentId: string };

const ONCE_READ = 'SELECT hon.read_school_pay_once_credential($1::uuid) AS data';
const ONCE_ROTATE = 'SELECT hon.rotate_school_pay_once_credential($1::uuid,$2::jsonb) AS data';

interface Stored { connectionId: string; providerCode: string; accountRef: string; keyId: string; sealed: string; credentialVersion: number }

const KEYS = 'accessExpiresAt,accountRef,connectionId,credentialVersion,keyId,mode,providerCode,sealed';
function stored(data: unknown, providerCode: SchoolPayProviderCode, accountRef: string): Stored {
  const row = data as Record<string, unknown> | null;
  if (!row || typeof row !== 'object' || Object.keys(row).sort().join(',') !== KEYS || row.providerCode !== providerCode || row.accountRef !== accountRef
    || typeof row.connectionId !== 'string' || typeof row.keyId !== 'string' || typeof row.sealed !== 'string'
    || !Number.isInteger(row.credentialVersion) || (row.credentialVersion as number) < 1) {
    throw new SchoolPaymentProviderError('PRE_SEND', 'NOT_CONFIGURED');
  }
  return row as unknown as Stored;
}

/**
 * SQ-2 (0816): opens a token provider's sealed per-school credential (Square) for one saved-card or charge call, renewing
 * and re-sealing it first when it is close to expiry. Providers that need no token get undefined.
 * The plaintext lives only in memory for the call; nothing here logs or returns it.
 */
@Injectable()
export class SchoolPayCredentials {
  constructor(private readonly database: RuntimeDatabaseService,
    @Optional() @Inject(SCHOOL_PAYMENT_VAULT) private readonly vault: SchoolPaymentVault | null = null) {}

  async forCall(adapter: SchoolPaymentAdapter, use: SchoolPayCredentialUse, accountRef: string): Promise<SchoolPayCredential | undefined> {
    if (adapter.credentialKind !== 'OAUTH_TOKENS') return undefined;
    const vault = this.vault;
    if (!vault) throw new SchoolPaymentProviderError('PRE_SEND', 'NOT_CONFIGURED');
    const row = stored(await this.read(use, adapter.providerCode, accountRef), adapter.providerCode, accountRef);
    const binding = { connectionId: row.connectionId, providerCode: adapter.providerCode, accountRef };
    let credential: SchoolPayCredential;
    try { credential = vault.open(binding, row.keyId, row.sealed); } catch { throw new SchoolPaymentProviderError('PRE_SEND', 'NOT_CONFIGURED'); }
    if (!adapter.needsRenewal?.(credential) || !adapter.renewCredential) return credential;
    const renewed = await adapter.renewCredential({ accountRef, credential });
    const body = { keyId: vault.keyId, accessExpiresAt: renewed.accessExpiresAt, expectedCredentialVersion: row.credentialVersion, sealed: vault.seal(binding, renewed) };
    await this.rotate(use, adapter.providerCode, accountRef, body);
    return renewed;
  }

  private async read(use: SchoolPayCredentialUse, providerCode: string, accountRef: string): Promise<unknown> {
    if (use.kind === 'CARD_LINK') return this.database.callSchoolPayCardLink('credential', [use.token]);
    if (use.kind === 'ONCE') return this.database.runSchoolPayOnceCall(ONCE_READ, [use.paymentId]);
    if (use.kind === 'RUNNER') return this.runner(use, true, 'SELECT hon.read_school_pay_runner_credential($1,$2) AS data', [providerCode, accountRef]);
    return this.staff(use, true, 'SELECT hon.read_school_pay_use_credential($1,$2,$3,$4) AS data', [use.context.externalSubject, providerCode, accountRef, use.purpose]);
  }

  private async rotate(use: SchoolPayCredentialUse, providerCode: string, accountRef: string, body: object): Promise<void> {
    if (use.kind === 'CARD_LINK') { await this.database.callSchoolPayCardLink('rotate_credential', [use.token, JSON.stringify(body)]); return; }
    if (use.kind === 'ONCE') { await this.database.runSchoolPayOnceCall(ONCE_ROTATE, [use.paymentId, JSON.stringify(body)]); return; }
    if (use.kind === 'RUNNER') {
      await this.runner(use, false, 'SELECT hon.rotate_school_pay_runner_credential($1,$2,$3::jsonb,$4::uuid) AS data', [providerCode, accountRef, JSON.stringify(body), randomUUID()]);
      return;
    }
    const { context } = use;
    await this.staff(use, false, 'SELECT hon.rotate_school_pay_use_credential($1,$2,$3,$4,$5::jsonb,$6::uuid,$7::uuid) AS data',
      [context.externalSubject, providerCode, accountRef, use.purpose, JSON.stringify(body), context.requestId, context.correlationId]);
  }

  private staff(use: { context: MembershipLifecycleContext }, readOnly: boolean, statement: string, values: unknown[]): Promise<unknown> {
    const run = async (client: PoolClient) => {
      await client.query(readOnly ? READ_LIMITS : WRITE_LIMITS);
      await client.query(HUMAN_SETTINGS, [use.context.externalSubject]);
      const result = await client.query<{ data: unknown }>(statement, values);
      return result.rows.length === 1 ? result.rows[0]!.data : null;
    };
    return readOnly ? this.database.withTenantReadOnlyTransaction(use.context, run) : this.database.withTenantTransaction(use.context, run);
  }

  private runner(use: { organizationId: string; schoolId: string }, readOnly: boolean, statement: string, values: unknown[]): Promise<unknown> {
    const context = { organizationId: use.organizationId, schoolId: use.schoolId, principalId: SCHOOL_PAY_RUNNER_PRINCIPAL_ID, principalType: 'INTEGRATION', requestId: randomUUID() };
    const run = async (client: PoolClient) => {
      await client.query(readOnly ? READ_LIMITS : WRITE_LIMITS);
      await client.query(RUNNER_SETTINGS, [SCHOOL_PAY_RUNNER_SOURCE]);
      const result = await client.query<{ data: unknown }>(statement, values);
      return result.rows.length === 1 ? result.rows[0]!.data : null;
    };
    return readOnly ? this.database.withTenantReadOnlyTransaction(context, run) : this.database.withTenantTransaction(context, run);
  }
}
