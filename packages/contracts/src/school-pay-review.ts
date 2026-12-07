/**
 * B-TUI-2 piece 5d-2 (0761): one review list for charges that need a person, test mode only. A review opens when a
 * provider event is recorded as CONFLICT or when an invoice a successful charge paid is changed afterwards. Resolving a
 * review records what the person decided; nothing here charges, refunds or pays anyone, and HON takes no fee.
 */
import { SCHOOL_PAY_CHARGE_STATES, type SchoolPayChargeState } from './school-pay-charges.js';

export const SCHOOL_PAY_CHARGE_REVIEW_REASONS = ['LATE_SUCCESS', 'AMOUNT_MISMATCH', 'REF_MISMATCH', 'INVOICES_CHANGED', 'INVOICE_CHANGED_AFTER_PAYMENT'] as const;
export type SchoolPayChargeReviewReason = (typeof SCHOOL_PAY_CHARGE_REVIEW_REASONS)[number];
/** PAYMENT_KEPT: the processor keeps the money, so the cycle is never retried. PAYMENT_RETURNED: refunded at the processor. */
export const SCHOOL_PAY_CHARGE_REVIEW_RESOLUTIONS = ['PAYMENT_KEPT', 'PAYMENT_RETURNED'] as const;
export type SchoolPayChargeReviewResolution = (typeof SCHOOL_PAY_CHARGE_REVIEW_RESOLUTIONS)[number];
export const SCHOOL_PAY_CHARGE_REVIEW_NOTE_MAX = 500;

export interface SchoolPayChargeReview {
  reviewId: string; attemptId: string; cycleId: string; billingAccountId: string; payerName: string; cycleDate: string;
  amountMinor: number; currency: string; attemptState: SchoolPayChargeState; reason: SchoolPayChargeReviewReason; openedAt: string;
  version: 1 | 2; resolution: SchoolPayChargeReviewResolution | null; note: string | null; resolvedAt: string | null;
}
export interface SchoolPayChargeReviews { canManage: boolean; platformFee: 'NONE'; open: SchoolPayChargeReview[]; resolved: SchoolPayChargeReview[] }
export interface ResolveSchoolPayChargeReviewInput { expectedVersion: 1; resolution: SchoolPayChargeReviewResolution; note?: string }

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const DATE = /^(20[0-9]{2}|2100)-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])$/;
const CURRENCY = /^[A-Z]{3}$/;
const CONTROL = /[\u0000-\u001f\u007f]/;
const MAX_AMOUNT = 5_000_000_000;

function invalid(): never { throw new Error('Invalid school payment charge review data.'); }
function record(value: unknown, required: readonly string[], optional: readonly string[] = []): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid();
  const row = value as Record<string, unknown>;
  if (required.some(key => !(key in row)) || Object.keys(row).some(key => !required.includes(key) && !optional.includes(key))) invalid();
  return row;
}
function count(value: unknown, minimum: number, maximum: number): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < minimum || value > maximum) invalid();
  return value;
}
function oneOf<T extends string>(value: unknown, allowed: readonly T[]): T { if (typeof value !== 'string' || !allowed.includes(value as T)) invalid(); return value as T; }
function uuid(value: unknown): string { if (typeof value !== 'string' || !UUID.test(value)) invalid(); return value.toLowerCase(); }
function instant(value: unknown): string {
  if (typeof value !== 'string' || !INSTANT.test(value) || new Date(value).toISOString() !== value) invalid();
  return value;
}
function day(value: unknown): string {
  if (typeof value !== 'string' || !DATE.test(value) || new Date(`${value}T00:00:00.000Z`).toISOString().slice(0, 10) !== value) invalid();
  return value;
}
function note(value: unknown): string {
  if (typeof value !== 'string' || value.length < 1 || value.length > SCHOOL_PAY_CHARGE_REVIEW_NOTE_MAX || value.trim() !== value) invalid();
  return value;
}
function list(value: unknown, maximum: number): unknown[] { if (!Array.isArray(value) || value.length > maximum) invalid(); return value; }

// Input validator (the database validates the same rules again). Only an open review (version 1) can be resolved.
export function validateResolveSchoolPayChargeReviewInput(value: unknown): ResolveSchoolPayChargeReviewInput {
  const row = record(value, ['expectedVersion', 'resolution'], ['note']);
  if (row.expectedVersion !== 1) invalid();
  const input: ResolveSchoolPayChargeReviewInput = { expectedVersion: 1, resolution: oneOf(row.resolution, SCHOOL_PAY_CHARGE_REVIEW_RESOLUTIONS) };
  if ('note' in row) input.note = note(row.note);
  return input;
}

// Output verifiers: every database response is checked strictly before it is used or reaches a client.
export function verifySchoolPayChargeReview(value: unknown): SchoolPayChargeReview {
  const row = record(value, ['reviewId', 'attemptId', 'cycleId', 'billingAccountId', 'payerName', 'cycleDate', 'amountMinor', 'currency', 'attemptState',
    'reason', 'openedAt', 'version', 'resolution', 'note', 'resolvedAt']);
  if (typeof row.payerName !== 'string' || row.payerName.length > 200 || CONTROL.test(row.payerName)) invalid();
  if (typeof row.currency !== 'string' || !CURRENCY.test(row.currency)) invalid();
  const version = count(row.version, 1, 2) as 1 | 2;
  const review: SchoolPayChargeReview = {
    reviewId: uuid(row.reviewId), attemptId: uuid(row.attemptId), cycleId: uuid(row.cycleId), billingAccountId: uuid(row.billingAccountId),
    payerName: row.payerName, cycleDate: day(row.cycleDate), amountMinor: count(row.amountMinor, 1, MAX_AMOUNT), currency: row.currency,
    attemptState: oneOf(row.attemptState, SCHOOL_PAY_CHARGE_STATES), reason: oneOf(row.reason, SCHOOL_PAY_CHARGE_REVIEW_REASONS), openedAt: instant(row.openedAt),
    version, resolution: row.resolution === null ? null : oneOf(row.resolution, SCHOOL_PAY_CHARGE_REVIEW_RESOLUTIONS),
    note: row.note === null ? null : note(row.note), resolvedAt: row.resolvedAt === null ? null : instant(row.resolvedAt),
  };
  const resolved = version === 2;
  if (resolved !== (review.resolution !== null) || resolved !== (review.resolvedAt !== null) || (!resolved && review.note !== null)) invalid();
  if (review.resolvedAt !== null && review.resolvedAt < review.openedAt) invalid();
  // A changed paid invoice is reviewed on the charge that paid it; every other reason comes from a provider event.
  if (review.reason === 'INVOICE_CHANGED_AFTER_PAYMENT' && review.attemptState !== 'SUCCEEDED') invalid();
  return review;
}
export function verifySchoolPayChargeReviews(value: unknown): SchoolPayChargeReviews {
  const row = record(value, ['canManage', 'platformFee', 'open', 'resolved']);
  if (typeof row.canManage !== 'boolean' || row.platformFee !== 'NONE') invalid();
  const open = list(row.open, 100).map(verifySchoolPayChargeReview), resolved = list(row.resolved, 50).map(verifySchoolPayChargeReview);
  if (open.some(r => r.version !== 1) || resolved.some(r => r.version !== 2)) invalid();
  if (new Set([...open, ...resolved].map(r => r.reviewId)).size !== open.length + resolved.length) invalid();
  if (new Set(open.map(r => r.attemptId)).size !== open.length) invalid();
  if (open.some((r, i) => i > 0 && r.openedAt < open[i - 1]!.openedAt) || resolved.some((r, i) => i > 0 && r.resolvedAt! > resolved[i - 1]!.resolvedAt!)) invalid();
  return { canManage: row.canManage, platformFee: 'NONE', open, resolved };
}
export function verifySchoolPayChargeReviewReceipt(value: unknown, expect: { reviewId: string; resolution: SchoolPayChargeReviewResolution }): { review: SchoolPayChargeReview } {
  const row = record(value, ['review']);
  const review = verifySchoolPayChargeReview(row.review);
  if (review.version !== 2 || review.reviewId !== expect.reviewId.toLowerCase() || review.resolution !== expect.resolution) invalid();
  return { review };
}
