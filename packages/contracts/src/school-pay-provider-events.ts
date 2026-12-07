/**
 * B-TUI-2 piece 5b (0758): verified Stripe Connect events (test mode only) that settle open autopay charges (0337). An
 * event is only a hint: the API asks the processor again and records that answer. Every verified event is recorded once.
 */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

export const SCHOOL_PAY_PROVIDER_EVENT_OUTCOMES = ['APPLIED', 'NO_CHANGE', 'IGNORED', 'CONFLICT'] as const;
export type SchoolPayProviderEventOutcome = (typeof SCHOOL_PAY_PROVIDER_EVENT_OUTCOMES)[number];
export const SCHOOL_PAY_PROVIDER_EVENT_REASONS = ['UNSUPPORTED_TYPE', 'NO_ATTEMPT', 'UNMATCHED_ATTEMPT', 'NOT_FOUND_AT_PROVIDER', 'NOT_FINAL', 'ALREADY_SETTLED',
  'INVOICES_CHANGED', 'AMOUNT_MISMATCH', 'REF_MISMATCH', 'LATE_SUCCESS'] as const;
export type SchoolPayProviderEventReason = (typeof SCHOOL_PAY_PROVIDER_EVENT_REASONS)[number];
/** The PaymentIntent events that can settle a charge. Every other verified event is recorded as IGNORED. */
export const SCHOOL_PAY_STRIPE_CHARGE_EVENTS = ['payment_intent.succeeded', 'payment_intent.processing', 'payment_intent.payment_failed',
  'payment_intent.canceled', 'payment_intent.requires_action'] as const;

export interface SchoolPayProviderEvent {
  eventId: string; eventType: string; outcome: SchoolPayProviderEventOutcome; reason: SchoolPayProviderEventReason | null;
  attemptId: string | null; attemptState: string | null; receivedAt: string;
}
export interface SchoolPayProviderEventReceipt { event: SchoolPayProviderEvent; replayed: boolean }

function invalid(): never { throw new Error('Invalid school provider event data.'); }
function record(value: unknown, keys: readonly string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid();
  const row = value as Record<string, unknown>;
  if (Object.keys(row).length !== keys.length || keys.some(key => !(key in row))) invalid();
  return row;
}
function oneOf<T extends string>(value: unknown, allowed: readonly T[]): T { if (typeof value !== 'string' || !allowed.includes(value as T)) invalid(); return value as T; }

export function verifySchoolPayProviderEventReceipt(value: unknown, expect: { eventId?: string } = {}): SchoolPayProviderEventReceipt {
  const row = record(value, ['event', 'replayed']);
  if (typeof row.replayed !== 'boolean') invalid();
  const e = record(row.event, ['eventId', 'eventType', 'outcome', 'reason', 'attemptId', 'attemptState', 'receivedAt']);
  if (typeof e.eventId !== 'string' || !/^evt_[A-Za-z0-9]{1,100}$/.test(e.eventId) || typeof e.eventType !== 'string' || !/^[a-z][a-z_.]{2,79}$/.test(e.eventType)) invalid();
  if (typeof e.receivedAt !== 'string' || !INSTANT.test(e.receivedAt) || new Date(e.receivedAt).toISOString() !== e.receivedAt) invalid();
  const outcome = oneOf(e.outcome, SCHOOL_PAY_PROVIDER_EVENT_OUTCOMES);
  const reason = e.reason === null ? null : oneOf(e.reason, SCHOOL_PAY_PROVIDER_EVENT_REASONS);
  const attemptId = e.attemptId === null ? null : (typeof e.attemptId === 'string' && UUID.test(e.attemptId) ? e.attemptId.toLowerCase() : invalid());
  const attemptState = e.attemptState === null ? null : oneOf(e.attemptState, ['PENDING', 'PROCESSING', 'SUCCEEDED', 'FAILED', 'UNKNOWN'] as const);
  if ((outcome === 'APPLIED') !== (reason === null) || (attemptId === null) !== (attemptState === null)) invalid();
  if ((outcome === 'IGNORED') === (attemptId !== null)) invalid();
  if (expect.eventId !== undefined && e.eventId !== expect.eventId) invalid();
  return { event: { eventId: e.eventId, eventType: e.eventType, outcome, reason, attemptId, attemptState, receivedAt: e.receivedAt }, replayed: row.replayed };
}
