/**
 * Automatic AI sending (0813). Spec: docs/architecture/AI_AUTO_SEND.md. Staff approval is the default; a school owner may switch
 * on automatic sending, so a Chad follow-up or a Maya check-in asked with "send automatically" queues as soon as it is written,
 * unedited. The school's delivery checks (consent, STOP, quiet hours) still run at send time.
 */
export const AI_AUTO_SEND_READ_COMMAND = 'ai.auto_send.read';
export const AI_AUTO_SEND_SET_COMMAND = 'ai.auto_send.set';

export interface AiAutoSendSettings { enabled: boolean; version: number; changedAt: string | null; changedBy: string | null; canChange: boolean }
export interface AiAutoSendInput { enabled: boolean; expectedVersion: number }
/** Chad: the lead's contact gets it by text or email, now (null) or at a time up to 30 days ahead. */
export interface ChadAutoSend { channel: 'SMS' | 'EMAIL'; sendAt: string | null }
/** Maya: the student or the billing contact gets it on the channel already asked for. */
export interface MayaAutoSend { recipient: 'STUDENT' | 'BILLING_CONTACT'; sendAt: string | null }

const ISO = /^20\d{2}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const exact = (v: Record<string, unknown>, keys: string[]) => Object.keys(v).sort().join(',') === [...keys].sort().join(',');
const fail = (what: string): never => { throw new Error(`Invalid automatic AI sending ${what}.`); };
const sendAtOk = (v: unknown) => v === null || (typeof v === 'string' && ISO.test(v));

export function verifyAiAutoSendSettings(value: unknown): AiAutoSendSettings {
  if (!isObject(value) || !exact(value, ['enabled', 'version', 'changedAt', 'changedBy', 'canChange'])
    || typeof value.enabled !== 'boolean' || !Number.isSafeInteger(value.version) || (value.version as number) < 0
    || !(value.changedAt === null || (typeof value.changedAt === 'string' && ISO.test(value.changedAt)))
    || !(value.changedBy === null || (typeof value.changedBy === 'string' && value.changedBy.length <= 120))
    || typeof value.canChange !== 'boolean') return fail('settings');
  return value as unknown as AiAutoSendSettings;
}
export function validateAiAutoSendInput(value: unknown): AiAutoSendInput {
  if (!isObject(value) || !exact(value, ['enabled', 'expectedVersion']) || typeof value.enabled !== 'boolean'
    || !Number.isSafeInteger(value.expectedVersion) || (value.expectedVersion as number) < 0 || (value.expectedVersion as number) > 9_999_999) return fail('change');
  return { enabled: value.enabled, expectedVersion: value.expectedVersion as number };
}
export function validateChadAutoSend(value: unknown): ChadAutoSend {
  if (!isObject(value) || !exact(value, ['channel', 'sendAt']) || (value.channel !== 'SMS' && value.channel !== 'EMAIL') || !sendAtOk(value.sendAt)) return fail('choice');
  return { channel: value.channel, sendAt: value.sendAt as string | null };
}
export function validateMayaAutoSend(value: unknown): MayaAutoSend {
  if (!isObject(value) || !exact(value, ['recipient', 'sendAt']) || (value.recipient !== 'STUDENT' && value.recipient !== 'BILLING_CONTACT') || !sendAtOk(value.sendAt)) return fail('choice');
  return { recipient: value.recipient, sendAt: value.sendAt as string | null };
}
/** Splits an optional "autoSend" off a request body; the rest is validated by the agent's own closed validator. */
export function splitAutoSend(value: unknown): { rest: unknown; autoSend: unknown } {
  if (!isObject(value) || !('autoSend' in value)) return { rest: value, autoSend: undefined };
  const { autoSend, ...rest } = value;
  return { rest, autoSend };
}
