// 0780 instant staff alerts: a staff member's own "Email me" switches for new leads and new texts or website chats at
// one school. The server decides who may turn each on (people.read for leads, conversation.read for messages); a
// school OWNER is on until they turn it off. Nothing here is authority.

export interface StaffAlertSettings {
  newLeads: boolean;
  newMessages: boolean;
  canLeads: boolean;
  canMessages: boolean;
  version: number;
}
export interface StaffAlertSettingsInput { newLeads: boolean; newMessages: boolean }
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
  const r = closed(value, ['newLeads', 'newMessages'], invalid);
  if (typeof r.newLeads !== 'boolean' || typeof r.newMessages !== 'boolean') invalid();
  return { newLeads: r.newLeads as boolean, newMessages: r.newMessages as boolean };
}

export function validateStaffAlertSettings(value: unknown): StaffAlertSettings {
  const r = closed(value, ['newLeads', 'newMessages', 'canLeads', 'canMessages', 'version'], drift);
  if (typeof r.newLeads !== 'boolean' || typeof r.newMessages !== 'boolean' || typeof r.canLeads !== 'boolean' || typeof r.canMessages !== 'boolean'
    || !Number.isSafeInteger(r.version) || (r.version as number) < 0) drift();
  return { newLeads: r.newLeads as boolean, newMessages: r.newMessages as boolean, canLeads: r.canLeads as boolean, canMessages: r.canMessages as boolean, version: r.version as number };
}

export function validateStaffAlertReceipt(value: unknown): StaffAlertReceipt {
  const r = closed(value, ['record', 'replayed'], drift);
  if (typeof r.replayed !== 'boolean') drift();
  return { record: validateStaffAlertSettings(r.record), replayed: r.replayed as boolean };
}
