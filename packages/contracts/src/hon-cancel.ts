import { SUPPORT_STATUSES } from './school-support.js';

/**
 * 0777 "Cancel or pause HON OS" (owner decision 2026-12-09: paid pause, $29 a month, up to 3 months). A request goes to HQ
 * as a BILLING support case; nothing is charged, refunded, paused or ended by the request itself.
 */
export const HON_CANCEL_KINDS = ['PAUSE', 'CANCEL', 'TALK'] as const;
export const HON_CANCEL_REASONS = ['TOO_EXPENSIVE', 'NOT_USING', 'MISSING_FEATURE', 'SWITCHING', 'CLOSING', 'SEASONAL', 'OTHER'] as const;
export const HON_CANCEL_COMMAND = 'hon.cancel.request';
export const HON_PAUSE_MONTHLY_USD = 29;
export const HON_PAUSE_MAX_MONTHS = 3;
export const HON_CANCEL_NOTE_MAX = 500;
export type HonCancelKind = typeof HON_CANCEL_KINDS[number];
export type HonCancelReason = typeof HON_CANCEL_REASONS[number];
export interface HonCancelInput { kind: HonCancelKind; reason: HonCancelReason; note: string | null; pauseMonths: 1 | 2 | 3 | null }
export interface HonCancelRequest {
  cancelRequestId: string; supportRequestId: string; kind: HonCancelKind; reason: HonCancelReason; pauseMonths: number | null;
  pauseMonthlyUsd: number | null; status: typeof SUPPORT_STATUSES[number]; createdAt: string;
}
export interface HonCancelState { canRequest: boolean; open: HonCancelRequest | null; requests: HonCancelRequest[]; pauseMonthlyUsd: number; asOf: string }

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,6})?Z$/;
const CONTROL = /[\u0001-\u0008\u000B\u000C\u000E-\u001F\u007F]/;
const obj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const keys = (v: Record<string, unknown>) => Object.keys(v).sort().join(',');
const fail = (): never => { throw new Error('HON_CANCEL_INVALID'); };
const drift = (): never => { throw new Error('HON_CANCEL_CONTRACT_DRIFT'); };

export function validateHonCancelInput(value: unknown): HonCancelInput {
  if (!obj(value) || keys(value) !== 'kind,note,pauseMonths,reason') return fail();
  const { kind, reason, note, pauseMonths } = value;
  if (!(HON_CANCEL_KINDS as readonly unknown[]).includes(kind) || !(HON_CANCEL_REASONS as readonly unknown[]).includes(reason)) fail();
  if (!(note === null || (typeof note === 'string' && note.trim() === note && note.length >= 1 && note.length <= HON_CANCEL_NOTE_MAX && !CONTROL.test(note)))) fail();
  if (kind === 'PAUSE' ? !(pauseMonths === 1 || pauseMonths === 2 || pauseMonths === 3) : pauseMonths !== null) fail();
  return value as unknown as HonCancelInput;
}

export function verifyHonCancelRequest(value: unknown): HonCancelRequest {
  if (!obj(value) || keys(value) !== 'cancelRequestId,createdAt,kind,pauseMonthlyUsd,pauseMonths,reason,status,supportRequestId') return drift();
  const v = value;
  if (typeof v.cancelRequestId !== 'string' || !UUID.test(v.cancelRequestId) || typeof v.supportRequestId !== 'string' || !UUID.test(v.supportRequestId)
    || !(HON_CANCEL_KINDS as readonly unknown[]).includes(v.kind) || !(HON_CANCEL_REASONS as readonly unknown[]).includes(v.reason)
    || !(SUPPORT_STATUSES as readonly unknown[]).includes(v.status) || typeof v.createdAt !== 'string' || !TIMESTAMP.test(v.createdAt)) drift();
  const pause = v.kind === 'PAUSE';
  if (pause ? !(v.pauseMonths === 1 || v.pauseMonths === 2 || v.pauseMonths === 3) || typeof v.pauseMonthlyUsd !== 'number' || !(v.pauseMonthlyUsd > 0)
    : v.pauseMonths !== null || v.pauseMonthlyUsd !== null) drift();
  return v as unknown as HonCancelRequest;
}

export function verifyHonCancelState(value: unknown): HonCancelState {
  if (!obj(value) || keys(value) !== 'asOf,canRequest,open,pauseMonthlyUsd,requests' || typeof value.canRequest !== 'boolean'
    || !Array.isArray(value.requests) || value.requests.length > 10 || typeof value.asOf !== 'string' || !TIMESTAMP.test(value.asOf)
    || typeof value.pauseMonthlyUsd !== 'number' || !(value.pauseMonthlyUsd > 0)) return drift();
  const requests = value.requests.map(verifyHonCancelRequest);
  const open = value.open === null ? null : verifyHonCancelRequest(value.open);
  const expected = requests.find((r) => r.status !== 'RESOLVED' && r.status !== 'CLOSED') ?? null;
  if ((open?.cancelRequestId ?? null) !== (expected?.cancelRequestId ?? null)) drift();
  return { canRequest: value.canRequest, open, requests, pauseMonthlyUsd: value.pauseMonthlyUsd, asOf: value.asOf };
}
