import {
  BadRequestException, Controller, ForbiddenException, Header, Headers, HttpCode, HttpException, Inject, Logger, Optional, Param, Post, Req, ServiceUnavailableException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { createHash } from 'node:crypto';
import { parseGoogleLeadWebhook } from '@hon/contracts';
import { raw, type NextFunction, type Request, type Response } from 'express';
import { COMMUNICATION_WORKER_STORE, type CommunicationWorkerStore, type VerifiedProviderReceipt } from './communication-worker-database.js';
import { SendGridEventWebhookVerifier, SendGridWebhookError, type HqEmailEngagement } from './sendgrid-email-provider.js';
import {
  TWILIO_HQ_STATUS_PATH, TWILIO_INBOUND_PATH, TWILIO_STATUS_PATH, TWILIO_VOICE_PATH, TWILIO_VOICE_RESULT_PATH, TwilioWebhookError, TwilioWebhookVerifier, twilioPublicOrigin,
} from './twilio-text-provider.js';
import { ZERNIO_LEAD_PATH, ZernioLeadWebhookVerifier, ZernioWebhookError } from './zernio-lead-webhook.js';
import { HQ_MESSAGE_WORKER_STORE, type HqMessageWorkerStore } from '../../hq-communications/hq-message-dispatcher.js';
import { EMPTY_VOICE_TWIML, REJECT_VOICE_TWIML, voiceForwardTwiml } from './missed-call-text-back.js';
import { TWILIO_SUBACCOUNT_DIRECTORY, type TwilioSubaccountCredential, type TwilioSubaccountDirectory } from './twilio-subaccounts.js';

import { HQ_CALL_WEBHOOK_PATHS, SCHOOL_CALL_WEBHOOK_PATHS, REJECT_CALL_TWIML, incomingRingTwiml, voiceCallsApproved } from '../../calls/twilio-voice.js';

const inboundLog = new Logger('CommunicationInboundText');

export const COMMUNICATION_WEBHOOK_PREFIX = /^\/v1\/communications\/webhooks(?:\/|$)/i;
const JSON_PATHS = new Set(['/v1/communications/webhooks/sendgrid', ZERNIO_LEAD_PATH]);
const FORM_PATHS = new Set([TWILIO_STATUS_PATH, TWILIO_HQ_STATUS_PATH, TWILIO_INBOUND_PATH, TWILIO_VOICE_PATH, TWILIO_VOICE_RESULT_PATH, ...SCHOOL_CALL_WEBHOOK_PATHS, ...HQ_CALL_WEBHOOK_PATHS]);
export const COMMUNICATION_WEBHOOK_PATHS = new Set([...JSON_PATHS, ...FORM_PATHS]);
/** 0764: one Google Ads lead form webhook per school; the hook id is in the path, the key in Google's body. */
export const GOOGLE_LEAD_WEBHOOK_PATH = /^\/v1\/communications\/webhooks\/google-leads\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const GOOGLE_LEAD_MAX_BYTES = 65_536;
export const SENDGRID_EVENT_VERIFIER = Symbol('SENDGRID_EVENT_VERIFIER');
export const TWILIO_WEBHOOK_VERIFIER = Symbol('TWILIO_WEBHOOK_VERIFIER');
export const ZERNIO_LEAD_VERIFIER = Symbol('ZERNIO_LEAD_VERIFIER');
const EMPTY_TWIML = '<?xml version="1.0" encoding="UTF-8"?><Response></Response>';

/**
 * Mounted before the JSON parser: provider signatures cover the exact raw bytes. POST only, no query
 * string, cookies or credentials, JSON only, bounded size, no compression.
 */
export function communicationWebhookTransport() {
  const parser = raw({ type: () => true, limit: 1_048_576, inflate: false });
  return (req: Request, res: Response, next: NextFunction): void => {
    if (!COMMUNICATION_WEBHOOK_PREFIX.test(req.path)) { next(); return; }
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    const google = GOOGLE_LEAD_WEBHOOK_PATH.test(req.path);
    if (req.method !== 'POST' || !(COMMUNICATION_WEBHOOK_PATHS.has(req.path) || google) || req.originalUrl.includes('?')
      || req.headers.cookie !== undefined || req.headers.authorization !== undefined
      || (google && (!/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(req.headers['content-type'] ?? '') || Number(req.headers['content-length'] ?? 0) > GOOGLE_LEAD_MAX_BYTES))
      || (JSON_PATHS.has(req.path) && !/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(req.headers['content-type'] ?? ''))
      || (FORM_PATHS.has(req.path) && !/^application\/x-www-form-urlencoded(?:\s*;\s*charset=utf-8)?$/i.test(req.headers['content-type'] ?? ''))
      || (req.headers['content-encoding'] !== undefined && req.headers['content-encoding'] !== 'identity')) {
      res.status(400).json({ received: false }); return;
    }
    parser(req, res, (error) => {
      if (error || !Buffer.isBuffer(req.body) || req.body.length === 0) { res.status(400).json({ received: false }); return; }
      next();
    });
  };
}

export interface WebhookIngestSummary { received: true; recorded: number; replayed: number; ignored: number }

/** Anything that records verified receipts: the school worker store (0243) or the HQ worker store (0281). */
export type ReceiptRecorder = Pick<CommunicationWorkerStore, 'isConfigured' | 'recordReceipt'>;

/** The HQ worker store as a receipt recorder, or one that is never configured when HQ receipts are unavailable. */
export function hqReceiptRecorder(store: HqMessageWorkerStore | undefined): ReceiptRecorder {
  const record = store?.recordReceipt?.bind(store);
  return {
    isConfigured: () => Boolean(record && store?.isConfigured()),
    recordReceipt: (receipt) => { if (!record) throw new Error('HQ_RECEIPTS_NOT_CONFIGURED'); return record(receipt); },
  };
}

/**
 * 0712: blast email opens and clicks. Without an HQ store they are acknowledged and dropped (an open never makes SendGrid retry
 * mail receipts); a database failure asks for redelivery, which replays harmlessly.
 */
export async function recordEngagements(store: HqMessageWorkerStore | undefined, engagements: HqEmailEngagement[]): Promise<Omit<WebhookIngestSummary, 'received'>> {
  const out = { recorded: 0, replayed: 0, ignored: 0 };
  if (!engagements.length) return out;
  if (!store?.recordEngagement || !store.isConfigured()) { out.ignored = engagements.length; return out; }
  for (const e of engagements) {
    let outcome: 'RECORDED' | 'REPLAYED' | 'IGNORED';
    try { outcome = await store.recordEngagement(e); }
    catch (error) {
      if ((error as { code?: string })?.code === '22023') { out.ignored += 1; continue; }
      throw new ServiceUnavailableException({ code: 'COMMUNICATION_WEBHOOK_RETRY' });
    }
    if (outcome === 'RECORDED') out.recorded += 1; else if (outcome === 'REPLAYED') out.replayed += 1; else out.ignored += 1;
  }
  return out;
}

/**
 * 0792: first opens of school emails go to the school worker store. Without it they are acknowledged and dropped (an open
 * never makes SendGrid retry mail receipts); a database failure asks for redelivery, which replays harmlessly.
 */
export async function recordSchoolOpens(store: CommunicationWorkerStore, opens: HqEmailEngagement[]): Promise<Omit<WebhookIngestSummary, 'received'>> {
  const out = { recorded: 0, replayed: 0, ignored: 0 };
  if (!opens.length) return out;
  if (!store.recordEmailOpen || !store.isConfigured()) { out.ignored = opens.length; return out; }
  for (const open of opens) {
    let outcome: 'RECORDED' | 'REPLAYED' | 'IGNORED';
    try { outcome = await store.recordEmailOpen(open); }
    catch (error) {
      if ((error as { code?: string })?.code === '22023') { out.ignored += 1; continue; }
      throw new ServiceUnavailableException({ code: 'COMMUNICATION_WEBHOOK_RETRY' });
    }
    if (outcome === 'RECORDED') out.recorded += 1; else if (outcome === 'REPLAYED') out.replayed += 1; else out.ignored += 1;
  }
  return out;
}

/** Records verified receipts one by one. An UNMATCHED receipt (send result not committed yet) asks the provider to retry. */
export async function ingestReceipts(store: ReceiptRecorder, receipts: VerifiedProviderReceipt[], ignored: number): Promise<WebhookIngestSummary> {
  if (!store.isConfigured()) throw new ServiceUnavailableException({ code: 'COMMUNICATION_WEBHOOK_NOT_CONFIGURED' });
  const summary: WebhookIngestSummary = { received: true, recorded: 0, replayed: 0, ignored };
  let unmatched = 0;
  for (const receipt of receipts) {
    let result: Awaited<ReturnType<CommunicationWorkerStore['recordReceipt']>>;
    try { result = await store.recordReceipt(receipt); }
    catch (error) {
      // An out-of-range or invalid single event is dropped; database or connection trouble asks for redelivery.
      if ((error as { code?: string })?.code === '22023') { summary.ignored += 1; continue; }
      throw new ServiceUnavailableException({ code: 'COMMUNICATION_WEBHOOK_RETRY' });
    }
    if (result.outcome === 'RECORDED') summary.recorded += 1;
    else if (result.outcome === 'REPLAYED') summary.replayed += 1;
    else unmatched += 1;
  }
  if (unmatched) throw new ServiceUnavailableException({ code: 'COMMUNICATION_WEBHOOK_RETRY' });
  return summary;
}

/** Provider receipts. No HON identity: authenticity is the provider signature over the raw body. */
@Controller('communications/webhooks')
export class CommunicationWebhookController {
  constructor(
    @Inject(COMMUNICATION_WORKER_STORE) private readonly store: CommunicationWorkerStore,
    @Inject(SENDGRID_EVENT_VERIFIER) private readonly sendgrid: SendGridEventWebhookVerifier,
    @Inject(TWILIO_WEBHOOK_VERIFIER) private readonly twilio: TwilioWebhookVerifier,
    @Optional() @Inject(ZERNIO_LEAD_VERIFIER) private readonly zernio: ZernioLeadWebhookVerifier = new ZernioLeadWebhookVerifier(() => ({})),
    @Optional() @Inject(HQ_MESSAGE_WORKER_STORE) private readonly hqStore?: HqMessageWorkerStore,
    @Optional() @Inject(TWILIO_SUBACCOUNT_DIRECTORY) private readonly subaccounts?: TwilioSubaccountDirectory,
  ) {}

  /**
   * T1 (0351): the credential for a school-subaccount webhook. The body's AccountSid only chooses which token to try;
   * the signature decides. Parent-account events (HQ, hand-entered 0248 senders) return undefined and verify as before.
   * An unknown or inactive subaccount is refused like a bad signature; directory trouble is a retry.
   */
  private async subaccountFor(body: Buffer): Promise<TwilioSubaccountCredential | undefined> {
    return resolveTwilioSubaccount(this.twilio, this.subaccounts, body);
  }

  /** A verified subaccount event must be about a number of that subaccount's school (never another school's). */
  private async requireNumberInSubaccount(subaccount: TwilioSubaccountCredential | undefined, phone: string | null | undefined): Promise<void> {
    return requireTwilioNumberInSubaccount(this.subaccounts, subaccount, phone);
  }

  /** 0281: status callbacks for HQ texts, signed over their own path and resolved only against HQ deliveries. */
  @Post('twilio/hq-status') @HttpCode(200)
  async twilioHqStatus(@Req() req: Request, @Headers('x-twilio-signature') signature: string | undefined): Promise<WebhookIngestSummary> {
    if (!Buffer.isBuffer(req.body)) throw new BadRequestException({ code: 'INVALID_WEBHOOK' });
    // HQ texts go only from the parent account; a subaccount event fails the parent-only signature check.
    let receipt;
    try { receipt = this.twilio.hqStatus(req.body, signature); }
    catch (error) { throw twilioError(error); }
    return ingestReceipts(hqReceiptRecorder(this.hqStore), receipt ? [receipt] : [], receipt ? 0 : 1);
  }

  /**
   * 0250 Zernio `lead.received`: a signed Meta Lead Gen lead becomes a CRM lead only through an HQ-mapped form.
   * 0348 adds signed `post.published`, `post.failed` and `account.disconnected` receipts on the same endpoint, and
   * 0435 signed `message.received` / `comment.received` inbox events. Zernio API v2 webhooks (Standard Webhooks
   * signature, ZERNIO_WEBHOOK_V2_SECRET) arrive here too and map to the same events.
   * An unmapped form answers 422 (Zernio does not retry; the event waits in its dead-letter queue for redelivery
   * once HQ maps the form). A rate limit answers 429 and database trouble 503, which Zernio retries.
   */
  @Post('zernio') @HttpCode(200)
  async zernioLead(@Req() req: Request, @Headers('x-zernio-signature') signature: string | undefined,
    @Headers('webhook-id') webhookId?: string, @Headers('webhook-timestamp') webhookTimestamp?: string, @Headers('webhook-signature') webhookSignature?: string): Promise<{ received: true }> {
    if (!Buffer.isBuffer(req.body)) throw new BadRequestException({ code: 'INVALID_WEBHOOK' });
    let delivery;
    // ZERNIO_API_V2.md P4: a v2 webhook signs with Standard Webhooks headers; a v1 webhook with X-Zernio-Signature.
    try { delivery = this.zernio.receive(req.body, signature, { id: webhookId, timestamp: webhookTimestamp, signature: webhookSignature }); }
    catch (error) {
      if (error instanceof ZernioWebhookError && error.reason === 'NOT_CONFIGURED') throw new ServiceUnavailableException({ code: 'COMMUNICATION_WEBHOOK_NOT_CONFIGURED' });
      throw new BadRequestException({ code: 'INVALID_WEBHOOK' });
    }
    if (!delivery) return { received: true };
    if (delivery.kind === 'SOCIAL') {
      // 0348: a post or account receipt. Unmatched receipts are acknowledged (they are not HON's posts); database
      // trouble answers 503 so Zernio retries.
      if (!this.store.isConfigured() || !this.store.recordSocialPostEvent) throw new ServiceUnavailableException({ code: 'COMMUNICATION_WEBHOOK_NOT_CONFIGURED' });
      try { await this.store.recordSocialPostEvent(delivery.event); }
      catch (error) {
        if ((error as { code?: string })?.code === '22023') throw new UnprocessableEntityException({ code: 'ZERNIO_EVENT_INVALID' });
        throw new ServiceUnavailableException({ code: 'COMMUNICATION_WEBHOOK_RETRY' });
      }
      return { received: true };
    }
    if (delivery.kind === 'INBOX') {
      // 0435: an inbound DM or comment. Unmatched or switched-off accounts are acknowledged; database trouble answers
      // 503 so Zernio retries, and a retried event id is recorded once.
      if (!this.store.isConfigured() || !this.store.recordSocialInboxEvent) throw new ServiceUnavailableException({ code: 'COMMUNICATION_WEBHOOK_NOT_CONFIGURED' });
      try { await this.store.recordSocialInboxEvent(delivery.event); }
      catch (error) {
        if ((error as { code?: string })?.code === '22023') throw new UnprocessableEntityException({ code: 'ZERNIO_EVENT_INVALID' });
        throw new ServiceUnavailableException({ code: 'COMMUNICATION_WEBHOOK_RETRY' });
      }
      return { received: true };
    }
    const lead = delivery.lead;
    if (!this.store.isConfigured() || !this.store.recordZernioLead) throw new ServiceUnavailableException({ code: 'COMMUNICATION_WEBHOOK_NOT_CONFIGURED' });
    let result;
    try { result = await this.store.recordZernioLead(lead); }
    catch (error) {
      if ((error as { code?: string })?.code === '22023') throw new UnprocessableEntityException({ code: 'ZERNIO_LEAD_INVALID' });
      throw new ServiceUnavailableException({ code: 'COMMUNICATION_WEBHOOK_RETRY' });
    }
    if (result.outcome === 'UNROUTED') throw new UnprocessableEntityException({ code: 'ZERNIO_FORM_NOT_MAPPED' });
    if (result.outcome === 'RATE_LIMITED') throw new HttpException({ code: 'ZERNIO_LEAD_RATE_LIMITED' }, 429);
    return { received: true };
  }

  /**
   * 0764 Google Ads lead forms. No HON identity and no signature: Google puts the school's key in the body. The key is
   * hashed here and compared by the database; an unknown hook or a wrong key stores nothing (403, so Google reports it to
   * the school), a turned-off hook is acknowledged with nothing stored, too many leads an hour is 429 (Google retries),
   * database trouble is 503 (Google retries) and a lead id already recorded is acknowledged again.
   */
  @Post('google-leads/:hookId') @HttpCode(200)
  async googleLead(@Req() req: Request, @Param('hookId') hookId: string): Promise<{ received: true }> {
    if (!Buffer.isBuffer(req.body) || req.body.length > GOOGLE_LEAD_MAX_BYTES || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(hookId)) {
      throw new BadRequestException({ code: 'INVALID_WEBHOOK' }); }
    let parsed;
    try { parsed = parseGoogleLeadWebhook(JSON.parse(req.body.toString('utf8'))); }
    catch { throw new BadRequestException({ code: 'GOOGLE_LEAD_INVALID' }); }
    if (!this.store.isConfigured() || !this.store.recordGoogleLead) throw new ServiceUnavailableException({ code: 'COMMUNICATION_WEBHOOK_NOT_CONFIGURED' });
    let result;
    try { result = await this.store.recordGoogleLead(hookId, createHash('sha256').update(parsed.key, 'utf8').digest('hex'), parsed.lead); }
    catch (error) {
      if ((error as { code?: string })?.code === '22023') throw new UnprocessableEntityException({ code: 'GOOGLE_LEAD_INVALID' });
      throw new ServiceUnavailableException({ code: 'COMMUNICATION_WEBHOOK_RETRY' });
    }
    if (result.outcome === 'NOT_FOUND') throw new ForbiddenException({ code: 'GOOGLE_LEAD_KEY_REFUSED' });
    if (result.outcome === 'RATE_LIMITED') throw new HttpException({ code: 'GOOGLE_LEAD_RATE_LIMITED' }, 429);
    return { received: true };
  }

  @Post('twilio/status') @HttpCode(200)
  async twilioStatus(@Req() req: Request, @Headers('x-twilio-signature') signature: string | undefined): Promise<WebhookIngestSummary> {
    if (!Buffer.isBuffer(req.body)) throw new BadRequestException({ code: 'INVALID_WEBHOOK' });
    const subaccount = await this.subaccountFor(req.body);
    let receipt;
    try { receipt = this.twilio.status(req.body, signature, subaccount); }
    catch (error) { throw twilioError(error); }
    // The school number a status callback is about is the sender (From).
    await this.requireNumberInSubaccount(subaccount, formValue(req.body, 'From'));
    return ingestReceipts(this.store, receipt ? [receipt] : [], receipt ? 0 : 1);
  }

  /**
   * Inbound texts. A text to the active HQ Messaging Service (0282) is HQ's: STOP/START/HELP and HON OS phone
   * confirmation codes are recorded there, and only a code result is answered here (keywords are answered by the
   * Messaging Service's own opt-out handling, which must stay on, so a person never gets two replies). Anything else is
   * a school text: only STOP/START/HELP keywords are recorded, and the reply is empty (Twilio Advanced Opt-Out answers).
   */
  @Post('twilio/inbound') @HttpCode(200) @Header('content-type', 'text/xml; charset=utf-8')
  async twilioInbound(@Req() req: Request, @Headers('x-twilio-signature') signature: string | undefined): Promise<string> {
    if (!Buffer.isBuffer(req.body)) throw new BadRequestException({ code: 'INVALID_WEBHOOK' });
    const subaccount = await this.subaccountFor(req.body);
    let keyword;
    let text;
    try { keyword = this.twilio.inbound(req.body, signature, subaccount); text = this.twilio.inboundText(req.body, signature, subaccount); }
    catch (error) { throw twilioError(error); }
    await this.requireNumberInSubaccount(subaccount, formValue(req.body, 'To'));
    // HQ's Messaging Service is on the parent account, so a school subaccount text is never offered to HQ.
    if (!subaccount && text && this.hqStore?.recordInbound && this.hqStore.isConfigured()) {
      let result;
      try { result = await this.hqStore.recordInbound({ provider: 'TWILIO', ...text }); }
      catch {
        inboundLog.warn(`Inbound HQ text not recorded; reconcile Twilio message ${text.eventId}.`);
        throw new ServiceUnavailableException({ code: 'COMMUNICATION_WEBHOOK_RETRY' });
      }
      if (result.outcome !== 'NOT_HQ') return hqInboundTwiml(result);
    }
    if (!keyword) return this.recordConversationText(req.body, signature, subaccount);
    if (!this.store.isConfigured() || !this.store.recordInboundKeyword) throw new ServiceUnavailableException({ code: 'COMMUNICATION_WEBHOOK_NOT_CONFIGURED' });
    try { await this.store.recordInboundKeyword(keyword); }
    catch {
      // Twilio does not retry inbound webhooks: log the message id (never the phone numbers) so an operator can
      // reconcile a lost STOP from the Twilio message log.
      inboundLog.warn(`Inbound ${keyword.keyword} not recorded; reconcile Twilio message ${keyword.providerMessageId}.`);
      throw new ServiceUnavailableException({ code: 'COMMUNICATION_WEBHOOK_RETRY' });
    }
    return EMPTY_TWIML;
  }

  /**
   * 0364: any other text to a school number is a message in that school's conversations inbox (unknown, disabled or
   * lapsed schools are UNROUTED and nothing is stored). Nothing is answered here: replies go through the delivery queue.
   */
  private async recordConversationText(body: Buffer, signature: string | undefined, subaccount: TwilioSubaccountCredential | undefined): Promise<string> {
    if (!this.store.recordInboundConversationText) return EMPTY_TWIML;
    if (!this.store.isConfigured()) throw new ServiceUnavailableException({ code: 'COMMUNICATION_WEBHOOK_NOT_CONFIGURED' });
    let text;
    try { text = this.twilio.inboundMessage(body, signature, subaccount); }
    catch (error) { throw twilioError(error); }
    try { await this.store.recordInboundConversationText(text); }
    catch {
      // Twilio does not retry inbound webhooks: log the message id only (never numbers or text) for reconciliation.
      inboundLog.warn(`Inbound conversation text not recorded; reconcile Twilio message ${text.providerMessageId}.`);
      throw new ServiceUnavailableException({ code: 'COMMUNICATION_WEBHOOK_RETRY' });
    }
    return EMPTY_TWIML;
  }

  /**
   * 0249 incoming call to a school number: forward to the school's own phone, or, with no forwarding phone,
   * record the call as missed and hang up. A number that is not an ACTIVE school sender is rejected.
   */
  @Post('twilio/voice') @HttpCode(200) @Header('content-type', 'text/xml; charset=utf-8')
  async twilioVoice(@Req() req: Request, @Headers('x-twilio-signature') signature: string | undefined): Promise<string> {
    if (!Buffer.isBuffer(req.body)) throw new BadRequestException({ code: 'INVALID_WEBHOOK' });
    const subaccount = await this.subaccountFor(req.body);
    let call;
    try { call = this.twilio.voice(req.body, signature, subaccount); }
    catch (error) { throw twilioError(error); }
    await this.requireNumberInSubaccount(subaccount, call.to);
    const origin = twilioPublicOrigin(process.env);
    if (!this.store.isConfigured() || !this.store.readMissedCallRoute || !this.store.recordMissedCall || !origin) {
      throw new ServiceUnavailableException({ code: 'COMMUNICATION_WEBHOOK_NOT_CONFIGURED' });
    }
    try {
      // CL3b (0547): with paid calling approved and calling on at a live school, ring the school's browsers and
      // forwarding phone at once (voicemail when nobody answers); otherwise the 0249 forward / missed-call path.
      if (voiceCallsApproved() && this.store.routeSchoolIncomingCall) {
        const ring = await this.store.routeSchoolIncomingCall(call.to, call.from, call.callSid);
        if (ring.outcome === 'UNROUTED') return REJECT_CALL_TWIML;
        if (ring.outcome === 'RING' || ring.outcome === 'REPLAYED') {
          return incomingRingTwiml({ identities: ring.identities, forwardPhoneE164: ring.forwardPhoneE164, recorded: ring.recorded,
            voicemailGreeting: ring.voicemailGreeting, language: ring.language, schoolName: ring.schoolName, publicBase: origin });
        }
      }
      const route = await this.store.readMissedCallRoute(call.to);
      if (!route.routed) return REJECT_VOICE_TWIML;
      if (route.forwardPhoneE164) return voiceForwardTwiml(route.forwardPhoneE164, origin);
      if (call.from) {
        await this.store.recordMissedCall({ to: call.to, from: call.from, callSid: call.callSid, dialStatus: 'no-forward', receivedAt: new Date().toISOString() });
      }
      return EMPTY_VOICE_TWIML;
    } catch {
      throw new ServiceUnavailableException({ code: 'COMMUNICATION_WEBHOOK_RETRY' });
    }
  }

  /** 0249 forwarded-leg outcome: an unanswered, busy, failed or canceled call is recorded as missed. */
  @Post('twilio/voice-result') @HttpCode(200) @Header('content-type', 'text/xml; charset=utf-8')
  async twilioVoiceResult(@Req() req: Request, @Headers('x-twilio-signature') signature: string | undefined): Promise<string> {
    if (!Buffer.isBuffer(req.body)) throw new BadRequestException({ code: 'INVALID_WEBHOOK' });
    const subaccount = await this.subaccountFor(req.body);
    let missed;
    try { missed = this.twilio.voiceResult(req.body, signature, subaccount); }
    catch (error) { throw twilioError(error); }
    await this.requireNumberInSubaccount(subaccount, formValue(req.body, 'To'));
    if (!missed) return EMPTY_VOICE_TWIML;
    if (!this.store.isConfigured() || !this.store.recordMissedCall) throw new ServiceUnavailableException({ code: 'COMMUNICATION_WEBHOOK_NOT_CONFIGURED' });
    try { await this.store.recordMissedCall(missed); }
    catch { throw new ServiceUnavailableException({ code: 'COMMUNICATION_WEBHOOK_RETRY' }); }
    return EMPTY_VOICE_TWIML;
  }

  @Post('sendgrid') @HttpCode(200)
  async sendgridEvents(
    @Req() req: Request,
    @Headers('x-twilio-email-event-webhook-signature') signature: string | undefined,
    @Headers('x-twilio-email-event-webhook-timestamp') timestamp: string | undefined,
  ): Promise<WebhookIngestSummary> {
    if (!Buffer.isBuffer(req.body)) throw new BadRequestException({ code: 'INVALID_WEBHOOK' });
    let receipts: VerifiedProviderReceipt[];
    let engagements: HqEmailEngagement[] = [];
    let total = 0;
    try {
      if (typeof this.sendgrid.verifyEvents === 'function') ({ receipts, engagements } = this.sendgrid.verifyEvents(req.body, signature, timestamp));
      else receipts = this.sendgrid.verify(req.body, signature, timestamp);
      total = (JSON.parse(req.body.toString('utf8')) as unknown[]).length;
    } catch (error) {
      if (error instanceof SendGridWebhookError && error.reason === 'NOT_CONFIGURED') throw new ServiceUnavailableException({ code: 'COMMUNICATION_WEBHOOK_NOT_CONFIGURED' });
      throw new BadRequestException({ code: 'INVALID_WEBHOOK' });
    }
    // One SendGrid account carries school and HQ mail: HQ receipts go to HQ deliveries, the rest to school deliveries.
    // Both are idempotent, so a batch retried for one side replays harmlessly on the other.
    const hq = receipts.filter((receipt) => receipt.scope === 'HQ');
    const school = receipts.filter((receipt) => receipt.scope !== 'HQ');
    const ignored = total - receipts.length - engagements.length;
    const summary = school.length || (!hq.length && !engagements.length) ? await ingestReceipts(this.store, school, ignored)
      : { received: true as const, recorded: 0, replayed: 0, ignored };
    const hqSummary = hq.length ? await ingestReceipts(hqReceiptRecorder(this.hqStore), hq, 0) : { received: true as const, recorded: 0, replayed: 0, ignored: 0 };
    const seen = await recordEngagements(this.hqStore, engagements.filter((e) => e.scope !== 'SCHOOL'));
    const opened = await recordSchoolOpens(this.store, engagements.filter((e) => e.scope === 'SCHOOL'));
    return { received: true, recorded: summary.recorded + hqSummary.recorded + seen.recorded + opened.recorded,
      replayed: summary.replayed + hqSummary.replayed + seen.replayed + opened.replayed, ignored: summary.ignored + hqSummary.ignored + seen.ignored + opened.ignored };
  }
}

/** Replies HON sends itself: only phone-code results. Keyword replies come from the Messaging Service; a replay is never answered twice. */
const HQ_TWIML_REPLY_KINDS = new Set(['CONFIRMED', 'CODE_WRONG']);
export function hqInboundTwiml(result: { reply: string | null; replyText: string | null; replayed: boolean }): string {
  if (result.replayed || !result.reply || !result.replyText || !HQ_TWIML_REPLY_KINDS.has(result.reply)) return EMPTY_TWIML;
  const body = result.replyText.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[c]!);
  return `<?xml version="1.0" encoding="UTF-8"?><Response><Message>${body}</Message></Response>`;
}

/** One form field of an already verified Twilio body. */
/**
 * T1 (0351): the credential for a school-subaccount webhook. The body's AccountSid only chooses which token to try;
 * the signature decides. Parent-account events (HQ, hand-entered 0248 senders) return undefined and verify as before.
 * An unknown or inactive subaccount is refused like a bad signature; directory trouble is a retry.
 */
export async function resolveTwilioSubaccount(twilio: TwilioWebhookVerifier, subaccounts: TwilioSubaccountDirectory | undefined, body: Buffer):
  Promise<TwilioSubaccountCredential | undefined> {
  const sid = twilio.accountSidOf(body);
  if (!sid || twilio.isParentAccount(sid)) return undefined;
  if (!subaccounts) throw new BadRequestException({ code: 'INVALID_WEBHOOK' });
  let credential;
  try { credential = await subaccounts.webhookCredential(sid); }
  catch { throw new ServiceUnavailableException({ code: 'COMMUNICATION_WEBHOOK_RETRY' }); }
  if (!credential) throw new BadRequestException({ code: 'INVALID_WEBHOOK' });
  return { accountSid: credential.accountSid, authToken: credential.authToken };
}

/** A verified subaccount event must be about a number of that subaccount's school (never another school's). */
export async function requireTwilioNumberInSubaccount(subaccounts: TwilioSubaccountDirectory | undefined, subaccount: TwilioSubaccountCredential | undefined,
  phone: string | null | undefined): Promise<void> {
  if (!subaccount) return;
  let owned = false;
  try { owned = Boolean(phone) && await subaccounts!.numberInAccount(subaccount.accountSid, phone!); }
  catch { throw new ServiceUnavailableException({ code: 'COMMUNICATION_WEBHOOK_RETRY' }); }
  if (!owned) throw new BadRequestException({ code: 'INVALID_WEBHOOK' });
}

export function formValue(body: Buffer, name: string): string | null {
  const values = new URLSearchParams(body.toString('utf8')).getAll(name);
  return values.length === 1 ? values[0]! : null;
}

export function twilioError(error: unknown): Error {
  if (error instanceof TwilioWebhookError && error.reason === 'NOT_CONFIGURED') return new ServiceUnavailableException({ code: 'COMMUNICATION_WEBHOOK_NOT_CONFIGURED' });
  return new BadRequestException({ code: 'INVALID_WEBHOOK' });
}
