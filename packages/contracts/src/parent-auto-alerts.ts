/**
 * 0800 automatic parent app alerts: four per-school switches staff with family_messages.manage turn on or off. All are off
 * until turned on. The phone text never carries an amount, a name or a result (see claim_parent_push_deliveries).
 */
export const PARENT_AUTO_ALERT_KINDS = ['invoiceIssued', 'paymentReceived', 'beltResult', 'classReminder'] as const;
export type ParentAutoAlertKind = typeof PARENT_AUTO_ALERT_KINDS[number];
export type ParentAutoAlertSwitches = Record<ParentAutoAlertKind, boolean>;
export interface ParentAutoAlertSettings extends ParentAutoAlertSwitches {
  /** 0 until the school first saves its switches. */
  version: number;
  updatedAt: string | null;
  /** Alerts sent to phones in the last 7 days, by kind. */
  sentLast7Days: Record<ParentAutoAlertKind, number>;
}
export interface SetParentAutoAlertSettingsInput extends ParentAutoAlertSwitches { expectedVersion: number }

const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,6})?Z$/;
function invalid(): never { throw new Error('Invalid parent alert settings.'); }
function exact(value: unknown, keys: readonly string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid();
  const row = value as Record<string, unknown>;
  if (Object.keys(row).length !== keys.length || keys.some(key => !Object.hasOwn(row, key))) invalid();
  return row;
}
function count(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) invalid();
  return value;
}
function version(value: unknown, min: number): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min || value > 999_999_999) invalid();
  return value;
}

export function validateSetParentAutoAlertSettingsInput(value: unknown): SetParentAutoAlertSettingsInput {
  const row = exact(value, [...PARENT_AUTO_ALERT_KINDS, 'expectedVersion']);
  if (PARENT_AUTO_ALERT_KINDS.some(k => typeof row[k] !== 'boolean')) invalid();
  return { invoiceIssued: row.invoiceIssued as boolean, paymentReceived: row.paymentReceived as boolean, beltResult: row.beltResult as boolean,
    classReminder: row.classReminder as boolean, expectedVersion: version(row.expectedVersion, 0) };
}

/** The settings as the school's read and command return them; `expected` (after a save) must match exactly. */
export function verifyParentAutoAlertSettings(value: unknown, expected?: SetParentAutoAlertSettingsInput): ParentAutoAlertSettings {
  const row = exact(value, [...PARENT_AUTO_ALERT_KINDS, 'version', 'updatedAt', 'sentLast7Days']);
  if (PARENT_AUTO_ALERT_KINDS.some(k => typeof row[k] !== 'boolean')) invalid();
  const v = version(row.version, 0);
  if (row.updatedAt !== null && (typeof row.updatedAt !== 'string' || !ISO.test(row.updatedAt))) invalid();
  if ((v === 0) !== (row.updatedAt === null) || (v === 0 && PARENT_AUTO_ALERT_KINDS.some(k => row[k]))) invalid();
  const sentRow = exact(row.sentLast7Days, PARENT_AUTO_ALERT_KINDS);
  const sentLast7Days = { invoiceIssued: count(sentRow.invoiceIssued), paymentReceived: count(sentRow.paymentReceived),
    beltResult: count(sentRow.beltResult), classReminder: count(sentRow.classReminder) };
  const settings: ParentAutoAlertSettings = { invoiceIssued: row.invoiceIssued as boolean, paymentReceived: row.paymentReceived as boolean,
    beltResult: row.beltResult as boolean, classReminder: row.classReminder as boolean, version: v, updatedAt: row.updatedAt as string | null, sentLast7Days };
  if (expected && (v !== expected.expectedVersion + 1 || PARENT_AUTO_ALERT_KINDS.some(k => settings[k] !== expected[k]))) invalid();
  return settings;
}
