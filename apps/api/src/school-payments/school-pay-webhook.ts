import { createHmac, timingSafeEqual } from 'node:crypto';
import { raw, type NextFunction, type Request, type Response } from 'express';
import { schoolPayLiveApproved } from './school-payment-adapter.js';

/** B-TUI-2 piece 5b (0758): the one school-payment provider webhook path (Stripe Connect, test mode only). */
export const SCHOOL_PAY_STRIPE_WEBHOOK_PATH = '/v1/school-pay-webhooks/stripe';
const PREFIX = /^\/v1\/school-pay-webhooks(?:\/|$)/i;
const TOLERANCE_SECONDS = 300;
const SECRET = /^whsec_[A-Za-z0-9]{8,200}$/;

/**
 * Mounted before the JSON parser: the Stripe signature covers the exact raw bytes. POST only, no query string, cookies or
 * credentials, JSON only, bounded size, no compression.
 */
export function schoolPayWebhookTransport() {
  const parser = raw({ type: () => true, limit: 262144, inflate: false });
  return (req: Request, res: Response, next: NextFunction): void => {
    if (!PREFIX.test(req.path)) { next(); return; }
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    if (req.method !== 'POST' || req.path !== SCHOOL_PAY_STRIPE_WEBHOOK_PATH || req.originalUrl.includes('?')
      || req.headers.cookie !== undefined || req.headers.authorization !== undefined
      || !/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(req.headers['content-type'] ?? '')
      || (req.headers['content-encoding'] !== undefined && req.headers['content-encoding'] !== 'identity')) {
      res.status(400).json({ received: false }); return;
    }
    parser(req, res, error => {
      if (error || !Buffer.isBuffer(req.body) || req.body.length === 0) { res.status(400).json({ received: false }); return; }
      next();
    });
  };
}

/** The tuition Connect endpoint's signing secret (HON_TUITION_STRIPE_WEBHOOK_SECRET), never HON's SaaS webhook secret. */
export const SCHOOL_PAY_STRIPE_WEBHOOK_SECRET = Symbol('SCHOOL_PAY_STRIPE_WEBHOOK_SECRET');
export function schoolPayStripeWebhookSecretFromEnvironment(env: NodeJS.ProcessEnv = process.env): string | null {
  // 0783: live tuition uses its own live Connect endpoint secret.
  const secret = schoolPayLiveApproved(env) ? env.HON_TUITION_STRIPE_LIVE_WEBHOOK_SECRET : env.HON_TUITION_STRIPE_WEBHOOK_SECRET;
  if (!secret || !SECRET.test(secret) || (env.STRIPE_WEBHOOK_SECRET !== undefined && secret === env.STRIPE_WEBHOOK_SECRET)) return null;
  return secret;
}

/** Stripe signature scheme: header `t=<unix>,v1=<hex>[,v1=...]`, HMAC-SHA256 over `${t}.${rawBody}`. True only when valid. */
export function schoolPayStripeSignatureValid(rawBody: Buffer, header: string | undefined, secret: string, nowSeconds: number): boolean {
  if (!header || header.length > 2048) return false;
  const parts = header.split(',').map(p => p.split('=', 2) as [string, string | undefined]);
  const t = parts.find(([k]) => k === 't')?.[1];
  const signatures = parts.filter(([k, v]) => k === 'v1' && typeof v === 'string' && /^[0-9a-f]{64}$/.test(v)).map(([, v]) => Buffer.from(v!, 'hex'));
  if (!t || !/^[0-9]{1,12}$/.test(t) || signatures.length === 0) return false;
  if (Math.abs(nowSeconds - Number(t)) > TOLERANCE_SECONDS) return false;
  const expected = createHmac('sha256', secret).update(`${t}.`).update(rawBody).digest();
  return signatures.some(s => s.length === expected.length && timingSafeEqual(s, expected));
}

export interface SchoolPayStripeEventHints {
  eventId: string; eventType: string; livemode: boolean; accountRef: string; attemptId: string | null;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function object(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

/**
 * The routing hints of one verified Connect event. Nothing here is trusted as an outcome: the processor is asked again.
 * Throws when the body is not a Connect event this endpoint can record.
 */
export function schoolPayStripeEventHints(rawBody: Buffer): SchoolPayStripeEventHints {
  let body: unknown;
  try { body = JSON.parse(rawBody.toString('utf8')); } catch { throw new Error('INVALID_EVENT'); }
  const event = object(body);
  if (!event || event.object !== 'event' || typeof event.id !== 'string' || !/^evt_[A-Za-z0-9]{1,100}$/.test(event.id)
    || typeof event.type !== 'string' || !/^[a-z][a-z_.]{2,79}$/.test(event.type) || typeof event.livemode !== 'boolean'
    || typeof event.account !== 'string' || !/^[A-Za-z0-9_-]{3,100}$/.test(event.account)) throw new Error('INVALID_EVENT');
  const data = object(event.data);
  const target = object(data?.object);
  const metadata = target?.object === 'payment_intent' ? object(target.metadata) : null;
  const attempt = metadata?.hon_attempt_id;
  return { eventId: event.id, eventType: event.type, livemode: event.livemode, accountRef: event.account,
    attemptId: typeof attempt === 'string' && UUID.test(attempt) ? attempt.toLowerCase() : null };
}
