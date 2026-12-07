/**
 * B-TUI-2 piece 5c-1 (0759): the school's retry policy for failed autopay charges and the failed-payments list, test mode
 * only. Retry state is derived from the cycle's attempts; nothing here charges anyone, and HON takes no fee. The unattended
 * runner that acts on a scheduled retry is a later piece that needs the owner's approval.
 */
import { SCHOOL_PAY_CHARGE_FAILURE_CLASSES, SCHOOL_PAY_CHARGE_STATES, type SchoolPayChargeFailureClass, type SchoolPayChargeState } from './school-pay-charges.js';
import { SCHOOL_PAY_PROVIDER_EVENT_REASONS, type SchoolPayProviderEventReason } from './school-pay-provider-events.js';

/** At most two retries, each 1 to 14 days after the previous failure (the database checks the same bounds). */
export const SCHOOL_PAY_RETRY_MAX = 2;
export const SCHOOL_PAY_RETRY_GAP_MAX_DAYS = 14;
/** With no policy set, a failed charge is retried 3 days after the first failure, then 4 more days later (day 3 and day 7). */
export const SCHOOL_PAY_RETRY_DEFAULT_GAP_DAYS = [3, 4] as const;
/** Failures that need the payer, so they are never retried automatically. */
export const SCHOOL_PAY_RETRY_PAYER_ACTION_CLASSES: readonly SchoolPayChargeFailureClass[] = ['AUTHENTICATION_REQUIRED', 'EXPIRED_CARD'];
export const SCHOOL_PAY_RETRY_REASONS = ['RETRY_SCHEDULED', 'NOT_FAILED', 'PAYER_ACTION_NEEDED', 'RETRIES_USED', 'PLAN_NOT_ACTIVE', 'METHOD_UNUSABLE', 'PROVIDER_REVIEW', 'PAID_AT_PROVIDER'] as const;
export type SchoolPayRetryReason = (typeof SCHOOL_PAY_RETRY_REASONS)[number];

export interface SchoolPayRetryPolicy { version: number; retryCount: number; gapDays: number[]; isDefault: boolean; createdAt: string | null }
export interface SchoolPayRetryPolicyVersion { version: number; retryCount: number; gapDays: number[]; createdAt: string }
export interface SchoolPayRetryPolicyRead { canManage: boolean; policy: SchoolPayRetryPolicy; history: SchoolPayRetryPolicyVersion[] }
export interface SetSchoolPayRetryPolicyInput { basedOnVersion: number; retryCount: number; gapDays: number[] }
export interface SchoolPayCycleRetry { failures: number; nextRetryOn: string | null; reason: SchoolPayRetryReason }
export interface SchoolPayFailedPayment {
  cycleId: string; billingAccountId: string; planId: string; payerName: string; cycleDate: string; totalMinor: number; currency: string;
  lastAttemptId: string; failureClass: SchoolPayChargeFailureClass; failedAt: string; retry: SchoolPayCycleRetry;
}
export interface SchoolPayConflictEvent {
  eventType: string; reason: SchoolPayProviderEventReason; attemptId: string | null; attemptState: SchoolPayChargeState | null; receivedAt: string;
}
export interface SchoolPayFailedPayments {
  canManage: boolean; platformFee: 'NONE'; policy: SchoolPayRetryPolicy; failed: SchoolPayFailedPayment[]; conflicts: SchoolPayConflictEvent[];
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const DATE = /^(20[0-9]{2}|2100)-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])$/;
const CURRENCY = /^[A-Z]{3}$/;
const EVENT_TYPE = /^[a-z][a-z_.]{2,79}$/;
const CONTROL = /[\u0000-\u001f\u007f]/;
const MAX_AMOUNT = 5_000_000_000;

function invalid(): never { throw new Error('Invalid school payment retry data.'); }
function record(value: unknown, keys: readonly string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid();
  const row = value as Record<string, unknown>;
  if (Object.keys(row).length !== keys.length || keys.some(key => !(key in row))) invalid();
  return row;
}
function count(value: unknown, minimum: number, maximum = 999_999_999): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < minimum || value > maximum) invalid();
  return value;
}
function bool(value: unknown): boolean { if (typeof value !== 'boolean') invalid(); return value; }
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
function list(value: unknown, maximum: number): unknown[] { if (!Array.isArray(value) || value.length > maximum) invalid(); return value; }
function gaps(value: unknown, retryCount: number): number[] {
  const items = list(value, SCHOOL_PAY_RETRY_MAX).map(v => count(v, 1, SCHOOL_PAY_RETRY_GAP_MAX_DAYS));
  if (items.length !== retryCount) invalid();
  return items;
}

// Input validator (the database validates the same rules again).
export function validateSetSchoolPayRetryPolicyInput(value: unknown): SetSchoolPayRetryPolicyInput {
  const row = record(value, ['basedOnVersion', 'retryCount', 'gapDays']);
  const retryCount = count(row.retryCount, 0, SCHOOL_PAY_RETRY_MAX);
  return { basedOnVersion: count(row.basedOnVersion, 0), retryCount, gapDays: gaps(row.gapDays, retryCount) };
}

// Output verifiers: every database response is checked strictly before it is used or reaches a client.
export function verifySchoolPayRetryPolicy(value: unknown): SchoolPayRetryPolicy {
  const row = record(value, ['version', 'retryCount', 'gapDays', 'isDefault', 'createdAt']);
  const isDefault = bool(row.isDefault), version = count(row.version, 0), retryCount = count(row.retryCount, 0, SCHOOL_PAY_RETRY_MAX);
  const policy: SchoolPayRetryPolicy = { version, retryCount, gapDays: gaps(row.gapDays, retryCount), isDefault, createdAt: row.createdAt === null ? null : instant(row.createdAt) };
  if (isDefault !== (version === 0) || isDefault !== (policy.createdAt === null)) invalid();
  if (isDefault && (retryCount !== SCHOOL_PAY_RETRY_DEFAULT_GAP_DAYS.length || policy.gapDays.some((g, i) => g !== SCHOOL_PAY_RETRY_DEFAULT_GAP_DAYS[i]))) invalid();
  return policy;
}
function verifyVersion(value: unknown): SchoolPayRetryPolicyVersion {
  const row = record(value, ['version', 'retryCount', 'gapDays', 'createdAt']);
  const retryCount = count(row.retryCount, 0, SCHOOL_PAY_RETRY_MAX);
  return { version: count(row.version, 1), retryCount, gapDays: gaps(row.gapDays, retryCount), createdAt: instant(row.createdAt) };
}
export function verifySchoolPayRetryPolicyRead(value: unknown): SchoolPayRetryPolicyRead {
  const row = record(value, ['canManage', 'policy', 'history']);
  const policy = verifySchoolPayRetryPolicy(row.policy), history = list(row.history, 10).map(verifyVersion);
  if (policy.isDefault !== (history.length === 0) || history.some((r, i) => i > 0 && r.version >= history[i - 1]!.version)) invalid();
  if (!policy.isDefault && (history[0]!.version !== policy.version || history[0]!.createdAt !== policy.createdAt)) invalid();
  return { canManage: bool(row.canManage), policy, history };
}
export function verifySchoolPayRetryPolicyReceipt(value: unknown): { policy: SchoolPayRetryPolicy } {
  const row = record(value, ['policy']);
  const policy = verifySchoolPayRetryPolicy(row.policy);
  if (policy.isDefault) invalid();
  return { policy };
}
function verifyRetry(value: unknown, policy: SchoolPayRetryPolicy): SchoolPayCycleRetry {
  const row = record(value, ['failures', 'nextRetryOn', 'reason']);
  const retry: SchoolPayCycleRetry = { failures: count(row.failures, 0, 10_000), nextRetryOn: row.nextRetryOn === null ? null : day(row.nextRetryOn), reason: oneOf(row.reason, SCHOOL_PAY_RETRY_REASONS) };
  if ((retry.reason === 'RETRY_SCHEDULED') !== (retry.nextRetryOn !== null)) invalid();
  if (retry.reason === 'RETRY_SCHEDULED' && (retry.failures < 1 || retry.failures > policy.retryCount)) invalid();
  if (retry.reason === 'RETRIES_USED' && retry.failures <= policy.retryCount) invalid();
  return retry;
}
function verifyFailed(value: unknown, policy: SchoolPayRetryPolicy): SchoolPayFailedPayment {
  const row = record(value, ['cycleId', 'billingAccountId', 'planId', 'payerName', 'cycleDate', 'totalMinor', 'currency', 'lastAttemptId', 'failureClass', 'failedAt', 'retry']);
  if (typeof row.payerName !== 'string' || row.payerName.length > 200 || CONTROL.test(row.payerName)) invalid();
  if (typeof row.currency !== 'string' || !CURRENCY.test(row.currency)) invalid();
  const item: SchoolPayFailedPayment = {
    cycleId: uuid(row.cycleId), billingAccountId: uuid(row.billingAccountId), planId: uuid(row.planId), payerName: row.payerName, cycleDate: day(row.cycleDate),
    totalMinor: count(row.totalMinor, 1, MAX_AMOUNT), currency: row.currency, lastAttemptId: uuid(row.lastAttemptId),
    failureClass: oneOf(row.failureClass, SCHOOL_PAY_CHARGE_FAILURE_CLASSES), failedAt: instant(row.failedAt), retry: verifyRetry(row.retry, policy),
  };
  if (item.retry.failures < 1 || item.retry.reason === 'NOT_FAILED') invalid();
  const payerAction = SCHOOL_PAY_RETRY_PAYER_ACTION_CLASSES.includes(item.failureClass);
  // 0761: an open review (PROVIDER_REVIEW) or a payment the processor kept (PAID_AT_PROVIDER) comes before payer action.
  if ((item.retry.reason === 'PAYER_ACTION_NEEDED') !== (payerAction && item.retry.reason !== 'PROVIDER_REVIEW' && item.retry.reason !== 'PAID_AT_PROVIDER')) invalid();
  return item;
}
function verifyConflict(value: unknown): SchoolPayConflictEvent {
  const row = record(value, ['eventType', 'reason', 'attemptId', 'attemptState', 'receivedAt']);
  if (typeof row.eventType !== 'string' || !EVENT_TYPE.test(row.eventType)) invalid();
  const event: SchoolPayConflictEvent = {
    eventType: row.eventType, reason: oneOf(row.reason, SCHOOL_PAY_PROVIDER_EVENT_REASONS), attemptId: row.attemptId === null ? null : uuid(row.attemptId),
    attemptState: row.attemptState === null ? null : oneOf(row.attemptState, SCHOOL_PAY_CHARGE_STATES), receivedAt: instant(row.receivedAt),
  };
  if ((event.attemptId === null) !== (event.attemptState === null)) invalid();
  return event;
}
export function verifySchoolPayFailedPayments(value: unknown): SchoolPayFailedPayments {
  const row = record(value, ['canManage', 'platformFee', 'policy', 'failed', 'conflicts']);
  if (row.platformFee !== 'NONE') invalid();
  const policy = verifySchoolPayRetryPolicy(row.policy);
  const failed = list(row.failed, 100).map(v => verifyFailed(v, policy)), conflicts = list(row.conflicts, 50).map(verifyConflict);
  if (new Set(failed.map(f => f.cycleId)).size !== failed.length) invalid();
  if (failed.some((f, i) => i > 0 && f.failedAt > failed[i - 1]!.failedAt) || conflicts.some((c, i) => i > 0 && c.receivedAt > conflicts[i - 1]!.receivedAt)) invalid();
  return { canManage: bool(row.canManage), platformFee: 'NONE', policy, failed, conflicts };
}
