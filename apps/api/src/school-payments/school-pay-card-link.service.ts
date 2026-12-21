import {
  BadRequestException, ConflictException, ForbiddenException, HttpException, Inject, Injectable, NotFoundException, Optional, ServiceUnavailableException,
  HttpStatus, UnprocessableEntityException,
} from '@nestjs/common';
import {
  SCHOOL_PAY_CARD_LINK_FINISH_RESULTS, SCHOOL_PAY_CARD_LINK_START_RESULTS, SCHOOL_PAY_CARD_LINK_TOKEN,
  validateFinishSchoolPayCardLinkInput, validateSendSchoolPayCardLinkInput, validateStartSchoolPayCardLinkInput, verifySchoolPayCardLinkSendReceipt,
  verifySchoolPayCardLinkSetup, verifySchoolPayCardLinkTarget, verifySchoolPayCardLinkView, verifySchoolPayCardLinks, verifySchoolPayMethodObservation,
  type SchoolPayCardLinkFinishResult, type SchoolPayCardLinkSendReceipt, type SchoolPayCardLinkStartResult, type SchoolPayCardLinkView,
  type SchoolPayCardLinks, type SchoolPayProviderCode,
} from '@hon/contracts';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import { RuntimeDatabaseService } from '../foundation/runtime-database.service.js';
import type { MembershipLifecycleContext } from '../billing/membership.service.js';
import { SCHOOL_PAYMENT_ADAPTERS, SchoolPaymentProviderError, type SchoolPaymentAdapter } from './school-payment-adapter.js';
import { HUMAN_SETTINGS, READ_LIMITS, WRITE_LIMITS, translateSchoolPayError } from './school-payment.service.js';
import { SCHOOL_PAYMENT_VAULT, type SchoolPaymentVault } from './school-payment-vault.js';
import { SchoolPayCredentials } from './school-pay-credential-use.js';
import { squareCardSource } from './school-pay-method.service.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const FORBIDDEN = 'SCHOOL_PAY_METHOD_FORBIDDEN';
/** The family page a link opens; the processor page returns here with ?setup=<id>&state=<one-time state>. */
export const SCHOOL_PAY_CARD_LINK_PATH = '/card/';

// Exact 0788 error codes; every unknown database failure is unavailable, never success.
const ERRORS: Record<string, (code: string) => HttpException> = {
  VALIDATION_FAILED: code => new BadRequestException({ code }),
  SCHOOL_PAY_METHOD_FORBIDDEN: code => new ForbiddenException({ code }),
  SCHOOL_PAY_READ_FORBIDDEN: code => new ForbiddenException({ code }),
  SCHOOL_PAY_PAYER_NOT_FOUND: code => new NotFoundException({ code, detail: 'This payer is not in this school.' }),
  SCHOOL_PAY_METHODS_UNAVAILABLE: code => new UnprocessableEntityException({ code, detail: 'Connect a payment processor that can save cards before sending a card link.' }),
  SCHOOL_PAY_CARD_LINK_RATE_LIMITED: code => new HttpException({ code, detail: 'Twenty card links were made for this payer today. Try again tomorrow.' }, HttpStatus.TOO_MANY_REQUESTS),
  IDEMPOTENCY_KEY_REUSED: code => new ConflictException({ code, detail: 'The idempotency key was already used for a different command.' }),
  IDEMPOTENCY_IN_PROGRESS: code => new ConflictException({ code, detail: 'The matching command is being processed.' }),
};
function translate(error: unknown, forbidden: string): never { return translateSchoolPayError(error, forbidden, ERRORS); }

/**
 * 0788: card-update links. Staff make one for a payer and send it by text or email (or copy it); the family opens it with no
 * account and saves a card on the school processor's own hosted page. HON keeps only the processor reference, brand, last
 * four and expiry, from an authenticated processor retrieval. The token is the only key on the public side and is never
 * stored; nothing here charges anyone and HON takes no fee.
 */
@Injectable()
export class SchoolPayCardLinkService {
  constructor(private readonly database: RuntimeDatabaseService,
    @Inject(SCHOOL_PAYMENT_ADAPTERS) private readonly adapters: Map<SchoolPayProviderCode, SchoolPaymentAdapter>,
    @Optional() @Inject(SCHOOL_PAYMENT_VAULT) vault: SchoolPaymentVault | null = null) { this.credentials = new SchoolPayCredentials(database, vault); }
  /** 0816: opens a token provider's (Square) sealed per-school credential for one call. */
  private readonly credentials: SchoolPayCredentials;

  // ---------- staff ----------
  async links(context: MembershipLifecycleContext, billingAccountId: string): Promise<SchoolPayCardLinks> {
    this.assertHumanContext(context, 'SCHOOL_PAY_READ_FORBIDDEN', false);
    this.assertId(billingAccountId);
    try {
      return await this.database.withTenantReadOnlyTransaction(context, async (client: PoolClient) => {
        await client.query(READ_LIMITS);
        await client.query(HUMAN_SETTINGS, [context.externalSubject]);
        const result = await client.query<{ data: unknown }>('SELECT hon.read_school_pay_card_links($1,$2::uuid) AS data', [context.externalSubject, billingAccountId]);
        if (result.rows.length !== 1) throw new Error('Unverified card links.');
        return verifySchoolPayCardLinks(result.rows[0]!.data, billingAccountId);
      });
    } catch (error) { return translate(error, 'SCHOOL_PAY_READ_FORBIDDEN'); }
  }

  /** Make the link and queue it on the chosen channels. The browser made the token, so it can show and copy the link itself. */
  async send(context: MembershipLifecycleContext, billingAccountId: string, value: unknown, origin: string): Promise<{ receipt: SchoolPayCardLinkSendReceipt; replayed: boolean }> {
    this.assertHumanContext(context, FORBIDDEN, true);
    this.assertId(billingAccountId);
    let input; try { input = validateSendSchoolPayCardLinkInput(value); } catch { throw new BadRequestException({ code: 'VALIDATION_FAILED' }); }
    try {
      return await this.database.withTenantTransaction(context, async client => {
        await client.query(WRITE_LIMITS);
        await client.query(HUMAN_SETTINGS, [context.externalSubject]);
        const result = await client.query<{ data: Record<string, unknown> }>('SELECT hon.send_school_pay_card_link($1,$2::uuid,$3::jsonb,$4,$5,$6::uuid,$7::uuid) AS data',
          [context.externalSubject, billingAccountId, JSON.stringify(input), new URL(origin).origin, context.idempotencyKey, context.requestId, context.correlationId]);
        const data = result.rows[0]?.data;
        if (result.rows.length !== 1 || !data || Object.keys(data).sort().join(',') !== 'receipt,replayed' || typeof data.replayed !== 'boolean') {
          throw new Error('Unverified card link receipt.');
        }
        return { receipt: verifySchoolPayCardLinkSendReceipt(data.receipt, { billingAccountId, channels: input.channels }), replayed: data.replayed };
      });
    } catch (error) { return translate(error, FORBIDDEN); }
  }

  // ---------- public (the token is the only key) ----------
  /** Null for an unknown or malformed token, or a school that is not in effect. Never propagates database text. */
  async read(token: unknown): Promise<SchoolPayCardLinkView | null> {
    if (typeof token !== 'string' || !SCHOOL_PAY_CARD_LINK_TOKEN.test(token)) return null;
    let data: unknown;
    try { data = await this.database.callSchoolPayCardLink('read', [token]); } catch { throw new ServiceUnavailableException({ result: 'UNAVAILABLE' }); }
    if (data === null) return null;
    try { return verifySchoolPayCardLinkView(data); } catch { throw new ServiceUnavailableException({ result: 'UNAVAILABLE' }); }
  }

  /** Open the processor's hosted card page for this link. */
  async start(token: unknown, body: unknown, returnUrlFor: (token: string, setupId: string) => string): Promise<{ result: SchoolPayCardLinkStartResult; setupUrl?: string }> {
    if (typeof token !== 'string' || !SCHOOL_PAY_CARD_LINK_TOKEN.test(token)) return { result: 'GONE' };
    let input; try { input = validateStartSchoolPayCardLinkInput(body); } catch { return { result: 'INVALID' }; }
    let target;
    try { const raw = await this.database.callSchoolPayCardLink('target', [token]); if (raw === null) return { result: 'GONE' }; target = verifySchoolPayCardLinkTarget(raw); }
    catch { return { result: 'UNAVAILABLE' }; }
    if (!target.available) return { result: target.limit ? 'LIMIT' : 'CHANGED' };
    const adapter = this.adapter(target.providerCode, target.mode);
    if (!adapter) return { result: 'UNAVAILABLE' };
    const setupId = randomUUID(), state = randomBytes(32).toString('base64url');
    let customerRef: string, setup: { setupRef: string; setupUrl: string };
    try {
      const credential = await this.credential(adapter, token, target.accountRef);
      ({ customerRef } = await adapter.ensureCustomer({ accountRef: target.accountRef, billingAccountId: target.billingAccountId, customerRef: target.customerRef, ...credential }));
      if (target.customerRef !== null && customerRef !== target.customerRef) return { result: 'CHANGED' };
      setup = await adapter.beginMethodSetup({ accountRef: target.accountRef, customerRef, setupId, methodKinds: ['CARD'], state, returnUrl: returnUrlFor(token, setupId), ...credential });
    } catch { return { result: 'UNAVAILABLE' }; }
    const record = { connectionId: target.connectionId, consentTextVersion: input.consentTextVersion, customerRef, setupId, setupRef: setup.setupRef,
      setupStateHash: createHash('sha256').update(state, 'utf8').digest('hex') };
    let answer: unknown;
    try { answer = await this.database.callSchoolPayCardLink('start', [token, JSON.stringify(record), randomUUID()]); } catch { return { result: 'UNAVAILABLE' }; }
    const row = answer as { outcome?: unknown; setupId?: unknown } | null;
    if (!row || typeof row !== 'object') return { result: 'UNAVAILABLE' };
    if (row.outcome === 'STARTED') return row.setupId === setupId ? { result: 'STARTED', setupUrl: setup.setupUrl } : { result: 'UNAVAILABLE' };
    return (SCHOOL_PAY_CARD_LINK_START_RESULTS as readonly unknown[]).includes(row.outcome) && Object.keys(row).length === 1
      ? { result: row.outcome as SchoolPayCardLinkStartResult } : { result: 'UNAVAILABLE' };
  }

  /** The family came back from the processor page: retrieve the saved card from the processor, then record it. */
  async finish(token: unknown, body: unknown): Promise<SchoolPayCardLinkFinishResult> {
    if (typeof token !== 'string' || !SCHOOL_PAY_CARD_LINK_TOKEN.test(token)) return 'GONE';
    let input; try { input = validateFinishSchoolPayCardLinkInput(body); } catch { return 'INVALID'; }
    let setup;
    try { const raw = await this.database.callSchoolPayCardLink('setup', [token, input.setupId]); if (raw === null) return 'GONE'; setup = verifySchoolPayCardLinkSetup(raw); }
    catch { return 'UNAVAILABLE'; }
    if (setup.state === 'USED') return 'ALREADY_SAVED';
    if (setup.state !== 'PENDING') return 'GONE';
    const adapter = this.adapter(setup.providerCode, setup.mode);
    if (!adapter) return 'UNAVAILABLE';
    let observation;
    try {
      observation = verifySchoolPayMethodObservation(await adapter.retrieveMethodSetup({ accountRef: setup.accountRef, customerRef: setup.customerRef, setupRef: setup.setupRef,
        ...await this.credential(adapter, token, setup.accountRef) }));
    } catch (error) {
      return error instanceof SchoolPaymentProviderError && error.reason === 'SETUP_INCOMPLETE' ? 'INCOMPLETE' : 'UNAVAILABLE';
    }
    if (observation.kind !== 'CARD') return 'INVALID';
    let result: unknown;
    try { result = await this.database.callSchoolPayCardLink('finish', [token, setup.setupId, JSON.stringify({ observation, setupState: input.setupState }), randomUUID()]); }
    catch { return 'UNAVAILABLE'; }
    return (SCHOOL_PAY_CARD_LINK_FINISH_RESULTS as readonly unknown[]).includes(result) ? result as SchoolPayCardLinkFinishResult : 'UNAVAILABLE';
  }

  /**
   * SQ-2 (0816): Square's card form runs on HON's /card/ page; the family's browser sends the one-time card token, which HON
   * saves to the payer's customer tagged with this pending setup. The token link stays the only key; Square's one-time
   * idempotency key per setup means one card try per setup (a refused card starts a new setup).
   */
  async attachSquareCard(token: unknown, body: unknown): Promise<'ATTACHED' | 'DECLINED' | 'GONE' | 'INVALID' | 'UNAVAILABLE'> {
    if (typeof token !== 'string' || !SCHOOL_PAY_CARD_LINK_TOKEN.test(token)) return 'GONE';
    const row = body as Record<string, unknown> | null;
    let setupId: string, sourceId: string;
    try {
      if (!row || typeof row !== 'object' || Array.isArray(row) || Object.keys(row).sort().join(',') !== 'setupId,sourceId' || typeof row.setupId !== 'string' || !UUID.test(row.setupId)) return 'INVALID';
      setupId = row.setupId; sourceId = squareCardSource({ sourceId: row.sourceId });
    } catch { return 'INVALID'; }
    let setup;
    try { const raw = await this.database.callSchoolPayCardLink('setup', [token, setupId]); if (raw === null) return 'GONE'; setup = verifySchoolPayCardLinkSetup(raw); }
    catch { return 'UNAVAILABLE'; }
    if (setup.state !== 'PENDING') return 'GONE';
    const adapter = this.adapter(setup.providerCode, setup.mode);
    if (!adapter?.attachCard) return 'UNAVAILABLE';
    try {
      await adapter.attachCard({ accountRef: setup.accountRef, customerRef: setup.customerRef, setupRef: setup.setupRef, sourceId, ...await this.credential(adapter, token, setup.accountRef) });
      return 'ATTACHED';
    } catch (error) {
      return error instanceof SchoolPaymentProviderError && error.outcome === 'FAILED' && error.reason === 'PROVIDER_REJECTED' ? 'DECLINED' : 'UNAVAILABLE';
    }
  }

  private async credential(adapter: SchoolPaymentAdapter, token: string, accountRef: string) {
    const credential = await this.credentials.forCall(adapter, { kind: 'CARD_LINK', token }, accountRef);
    return credential ? { credential } : {};
  }

  /** A ready adapter of the connection's own mode (0784), or null. */
  private adapter(code: string, mode: 'TEST' | 'LIVE'): SchoolPaymentAdapter | null {
    const adapter = this.adapters.get(code as SchoolPayProviderCode);
    return adapter && adapter.providerCode === code && adapter.mode === mode && adapter.readiness() === 'READY' ? adapter : null;
  }

  private assertId(id: string): void {
    if (!UUID.test(id)) throw new BadRequestException({ code: 'VALIDATION_FAILED' });
  }

  private assertHumanContext(context: MembershipLifecycleContext, forbidden: string, command: boolean): void {
    if (context.principalType !== 'HUMAN_USER' || context.source !== 'HUMAN_UI' || context.actionRequestId || context.delegatedByPrincipalId) {
      throw new ForbiddenException({ code: 'HUMAN_COMMAND_REQUIRED', detail: 'Card links accept only direct human commands.' });
    }
    const subject = context.externalSubject;
    if (typeof subject !== 'string' || !subject || subject.trim() !== subject || subject.length > 200) throw new ForbiddenException({ code: forbidden });
    if (!command) {
      if (context.idempotencyKey !== '') throw new ConflictException({ code: 'IDEMPOTENCY_KEY_NOT_ACCEPTED' });
      return;
    }
    if (!context.idempotencyKey || context.idempotencyKey !== context.idempotencyKey.trim() || context.idempotencyKey.length > 200) {
      throw new ConflictException({ code: 'IDEMPOTENCY_KEY_REQUIRED', detail: 'A unique Idempotency-Key header is required.' });
    }
  }
}

