/**
 * 0243 provider boundary for consent-gated message delivery. An adapter gets exactly one leased send: the
 * address, the body and the school name. It has no database, tenant authority or consent access.
 */
import type { EmailPicture } from './email-pictures.js';

export const COMMUNICATION_PROVIDER_ADAPTERS = Symbol('COMMUNICATION_PROVIDER_ADAPTERS');

export type CommunicationProviderName = 'FAKE' | 'SENDGRID' | 'TWILIO';
export type DeliverableChannel = 'EMAIL' | 'SMS';
export type CommunicationProviderReadiness = 'READY' | 'CONFIGURATION_REQUIRED';

export interface CommunicationSendRequest {
  deliveryId: string;
  messageId: string;
  organizationId: string;
  schoolId: string;
  channel: DeliverableChannel;
  recipientAddress: string;
  content: string;
  schoolName: string;
  attempt: number;
  /** 0424: a school email's subject as its author wrote it; absent, the adapter's standard subject. */
  subject?: string | undefined;
  /**
   * 0653: the READY pictures of a blast email (absent: no pictures, text only). The email adapter adds an HTML part with
   * each picture line as an image and puts the picture links in the text part.
   */
  pictures?: readonly EmailPicture[] | undefined;
  /**
   * 0731 email designer: the saved body of a sent school email blast (before merge tags were filled). Only then, and only
   * on the lines the author wrote as heading, button or divider lines, is the email drawn as designed HTML; any other school
   * email stays plain text, and a filled value or outside text can never become a styled button.
   */
  designTemplate?: string | undefined;
  /**
   * Who the mail is for. Omitted or SCHOOL: a 0243 school delivery. INTERNAL (staff notices such as the weekly
   * briefing) and HQ (HQ messages) are tagged so the school receipt webhooks acknowledge and ignore them.
   */
  purpose?: 'SCHOOL' | 'INTERNAL' | 'HQ' | 'ACCOUNT';
  /**
   * 0714: a finished HTML part for an ACCOUNT email (the family app invitation and its button), or a 0756 INTERNAL staff
   * briefing card. `content` stays the text part. Used only with purpose ACCOUNT or INTERNAL; the receipt webhooks
   * acknowledge and ignore those purposes.
   */
  html?: string | undefined;
  /** SMS (0248): the school's ACTIVE sender number and Messaging Service. */
  senderAddress?: string | undefined;
  senderServiceId?: string | undefined;
  /** 0249: false for a missed-call text-back, which has no delivery row for a status callback to resolve. */
  statusCallback?: boolean | undefined;
  /**
   * 0281 HQ send (HqMessageDispatcher): the delivery is an HQ delivery, sent from the HQ sender, never a school's.
   * EMAIL uses `senderEmail` and `senderName`; SMS uses `senderServiceId` (the HQ Messaging Service). `hqPurpose`
   * BILLING and ACCOUNT are required notices that still reach owners who opted out of HQ email.
   */
  origin?: 'HQ' | undefined;
  senderEmail?: string | undefined;
  senderName?: string | undefined;
  hqPurpose?: 'SUPPORT' | 'BILLING' | 'ONBOARDING' | 'ACCOUNT' | 'ANNOUNCEMENT' | undefined;
  /**
   * 0712: an HQ blast to school owners. Email gets the fixed footer (why, HON_MAILING_ADDRESS, SendGrid unsubscribe) and
   * never bypasses unsubscribe handling; without HON_MAILING_ADDRESS the send waits and retries.
   */
  hqBlast?: boolean | undefined;
  /**
   * 0722: an HQ blast to a lead (a prospect who opted in to HON marketing), never a school owner. It is also an
   * `hqBlast`; the email footer says why the lead gets it. There is no school: `organizationId` and `schoolId` are empty.
   */
  hqLead?: boolean | undefined;
}

export interface CommunicationSendAccepted {
  providerMessageId: string;
  sentAs: 'EMAIL' | 'SMS' | 'MMS';
  segments?: number | undefined;
  encoding?: 'GSM7' | 'UCS2' | undefined;
}

export type CommunicationSendFailureCode = 'PROVIDER_REJECTED' | 'INVALID_ADDRESS' | 'PROVIDER_FAILED';

/**
 * RETRYABLE: the provider certainly did not take the message (connection refused, 429, missing
 * credentials). FAILED: permanently refused. UNKNOWN: the provider may have taken it (timeout, lost
 * response, or a 5xx, which can follow acceptance); never retried automatically.
 */
export class CommunicationProviderError extends Error {
  constructor(
    readonly outcome: 'RETRYABLE' | 'FAILED' | 'UNKNOWN',
    readonly failureCode: CommunicationSendFailureCode | 'PROVIDER_UNKNOWN' = outcome === 'UNKNOWN' ? 'PROVIDER_UNKNOWN' : 'PROVIDER_FAILED',
    readonly retryAfterSeconds?: number,
  ) { super(`${outcome}:${failureCode}`); }
}

export interface CommunicationProviderAdapter {
  readonly provider: CommunicationProviderName;
  readonly channel: DeliverableChannel;
  readiness(): CommunicationProviderReadiness;
  send(request: CommunicationSendRequest): Promise<CommunicationSendAccepted>;
  /** True when the adapter honors `origin: 'HQ'` (sends from the HQ sender and routes receipts to HQ deliveries). */
  readonly hqSender?: boolean;
}

/** The deployment flag value that enables the deterministic fake provider outside production and staging. */
export function fakeProviderEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  if (env.HON_COMMUNICATION_FAKE_PROVIDER !== '1') return false;
  const deployment = env.HON_DEPLOYMENT_ENVIRONMENT;
  if (deployment === 'production' || deployment === 'staging') return false;
  return !(deployment === undefined && env.NODE_ENV === 'production');
}
