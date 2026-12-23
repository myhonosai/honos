// 0780/0795 staff alerts: a staff member's own "Email me" switches at one school for new leads, new texts or website
// chats, new bookings, failed payments, expiring memberships and promotions. The server decides who may turn each on
// (people.read, conversation.read, schedule.session.read, school_pay.read, billing.membership.read, people.read); a school
// OWNER is on until they turn one off. Nothing here is authority.

export const STAFF_ALERT_SWITCHES = ['newLeads', 'newMessages', 'newBookings', 'paymentFailures', 'expiringMemberships', 'promotions'] as const;
export type StaffAlertSwitch = typeof STAFF_ALERT_SWITCHES[number];
/** The permission flag that goes with each switch. */
export const STAFF_ALERT_PERMISSION_FLAGS: Readonly<Record<StaffAlertSwitch, string>> = {
  newLeads: 'canLeads', newMessages: 'canMessages', newBookings: 'canBookings', paymentFailures: 'canPaymentFailures',
  expiringMemberships: 'canExpiringMemberships', promotions: 'canPromotions',
};

export interface StaffAlertSettings {
  newLeads: boolean;
  newMessages: boolean;
  newBookings: boolean;
  paymentFailures: boolean;
  expiringMemberships: boolean;
  promotions: boolean;
  canLeads: boolean;
  canMessages: boolean;
  canBookings: boolean;
  canPaymentFailures: boolean;
  canExpiringMemberships: boolean;
  canPromotions: boolean;
  version: number;
}
/** All six switches (the database still accepts the 0780 two-switch form, which this client never sends). */
export type StaffAlertSettingsInput = Record<StaffAlertSwitch, boolean>;
export interface StaffAlertReceipt { record: StaffAlertSettings; replayed: boolean }

const invalid = (): never => { throw new Error('INVALID_STAFF_ALERTS'); };
const drift = (): never => { throw new Error('STAFF_ALERTS_DRIFT'); };
function closed(value: unknown, keys: readonly string[], fail: () => never): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail();
  const own = Object.keys(value as object);
  if (own.length !== keys.length || keys.some((key) => !own.includes(key))) fail();
  return value as Record<string, unknown>;
}

export function validateStaffAlertSettingsInput(value: unknown): StaffAlertSettingsInput {
  const r = closed(value, STAFF_ALERT_SWITCHES, invalid);
  if (STAFF_ALERT_SWITCHES.some((key) => typeof r[key] !== 'boolean')) invalid();
  return Object.fromEntries(STAFF_ALERT_SWITCHES.map((key) => [key, r[key]])) as StaffAlertSettingsInput;
}

export function validateStaffAlertSettings(value: unknown): StaffAlertSettings {
  const flags = Object.values(STAFF_ALERT_PERMISSION_FLAGS);
  const r = closed(value, [...STAFF_ALERT_SWITCHES, ...flags, 'version'], drift);
  if ([...STAFF_ALERT_SWITCHES, ...flags].some((key) => typeof r[key] !== 'boolean') || !Number.isSafeInteger(r.version) || (r.version as number) < 0) drift();
  return Object.fromEntries([...STAFF_ALERT_SWITCHES, ...flags, 'version'].map((key) => [key, r[key]])) as unknown as StaffAlertSettings;
}

export function validateStaffAlertReceipt(value: unknown): StaffAlertReceipt {
  const r = closed(value, ['record', 'replayed'], drift);
  if (typeof r.replayed !== 'boolean') drift();
  return { record: validateStaffAlertSettings(r.record), replayed: r.replayed as boolean };
}

// 0820 "Text me about new leads": the staff member's own mobile number (verified with a 6-digit code) and one switch.
// The server checks the number format, the code, the 3-codes-an-hour limit and people.read for the switch.
export interface StaffAlertPhone {
  phoneE164: string | null;
  verified: boolean;
  codePending: boolean;
  leadTexts: boolean;
  canLeads: boolean;
  schoolCanText: boolean;
  version: number;
}
export interface StaffAlertPhoneInput { phoneE164: string | null; leadTexts: boolean }
export interface StaffAlertPhoneVerifyInput { code: string }
export interface StaffAlertPhoneReceipt { record: StaffAlertPhone; codeQueued: boolean; codeAccepted: boolean | null; replayed: boolean }

const E164 = /^\+[1-9][0-9]{7,14}$/;
const PHONE_KEYS = ['phoneE164', 'verified', 'codePending', 'leadTexts', 'canLeads', 'schoolCanText', 'version'] as const;

export function validateStaffAlertPhoneInput(value: unknown): StaffAlertPhoneInput {
  const r = closed(value, ['phoneE164', 'leadTexts'], invalid);
  if (typeof r.leadTexts !== 'boolean' || !(r.phoneE164 === null || (typeof r.phoneE164 === 'string' && E164.test(r.phoneE164)))) invalid();
  return { phoneE164: r.phoneE164 as string | null, leadTexts: r.leadTexts as boolean };
}

export function validateStaffAlertPhoneVerifyInput(value: unknown): StaffAlertPhoneVerifyInput {
  const r = closed(value, ['code'], invalid);
  if (typeof r.code !== 'string' || !/^[0-9]{6}$/.test(r.code)) invalid();
  return { code: r.code as string };
}

export function validateStaffAlertPhone(value: unknown): StaffAlertPhone {
  const r = closed(value, PHONE_KEYS, drift);
  if (!(r.phoneE164 === null || (typeof r.phoneE164 === 'string' && E164.test(r.phoneE164)))
    || (['verified', 'codePending', 'leadTexts', 'canLeads', 'schoolCanText'] as const).some((key) => typeof r[key] !== 'boolean')
    || !Number.isSafeInteger(r.version) || (r.version as number) < 0) drift();
  return Object.fromEntries(PHONE_KEYS.map((key) => [key, r[key]])) as unknown as StaffAlertPhone;
}

export function validateStaffAlertPhoneReceipt(value: unknown): StaffAlertPhoneReceipt {
  const r = closed(value, ['record', 'codeQueued', 'codeAccepted', 'replayed'], drift);
  if (typeof r.codeQueued !== 'boolean' || typeof r.replayed !== 'boolean' || !(r.codeAccepted === null || typeof r.codeAccepted === 'boolean')) drift();
  return { record: validateStaffAlertPhone(r.record), codeQueued: r.codeQueued as boolean, codeAccepted: r.codeAccepted as boolean | null, replayed: r.replayed as boolean };
}
