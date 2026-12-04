// School number transfers (0743, docs/architecture/SCHOOL_NUMBER_TRANSFER.md): "bring my number". A school owner asks to
// move the number it already has on its own Twilio account into its HON subaccount; a human HON HQ owner approves; HON
// makes the subaccount and shows the owner what to send Twilio Support; HON checks until the number arrives. Nothing is
// bought and HON never contacts Twilio Support itself.

export const SCHOOL_NUMBER_TRANSFER_STATUSES = ['REQUESTED', 'APPROVED', 'WORKING', 'WAITING', 'CONNECTED', 'FAILED', 'REJECTED', 'CANCELLED'] as const;
export type SchoolNumberTransferStatus = typeof SCHOOL_NUMBER_TRANSFER_STATUSES[number];
export const SCHOOL_NUMBER_TRANSFER_REQUEST_COMMAND = 'communication.number_transfer.request';
export const SCHOOL_NUMBER_TRANSFER_CANCEL_COMMAND = 'communication.number_transfer.cancel';
export const SCHOOL_NUMBER_TRANSFER_FILED_COMMAND = 'communication.number_transfer.filed';

export interface SchoolNumberTransfer {
  transferId: string; schoolId: string; phoneE164: string;
  /** The school's own Twilio account the number is on today. */
  losingAccountSid: string;
  /** The school's HON subaccount the number moves to; set once HQ approved and HON made it. */
  gainingAccountSid: string | null;
  status: SchoolNumberTransferStatus; decisionNote: string | null; decidedAt: string | null;
  ownerFiledAt: string | null; hqFiledAt: string | null; hqTicket: string | null; failureCode: string | null;
  numberArrived: boolean; version: number; createdAt: string; updatedAt: string;
}
export interface SchoolNumberTransferRequest { phoneE164: string; losingAccountSid: string; confirmed: true }

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const NANP = /^\+1[2-9][0-9]{9}$/;
const ACCOUNT = /^AC[0-9a-f]{32}$/;
const KEYS = ['transferId', 'schoolId', 'phoneE164', 'losingAccountSid', 'gainingAccountSid', 'status', 'decisionNote', 'decidedAt', 'ownerFiledAt',
  'hqFiledAt', 'hqTicket', 'failureCode', 'numberArrived', 'version', 'createdAt', 'updatedAt'].sort().join(',');
const nullableString = (value: unknown) => value === null || typeof value === 'string';

/** The owner's request body: a US number in E.164 and the Twilio Account SID (AC + 32 hex) it is on, confirmed. */
export function validateSchoolNumberTransferRequest(value: unknown): SchoolNumberTransferRequest {
  const o = value as Record<string, unknown> | null;
  if (!o || typeof o !== 'object' || Array.isArray(o) || Object.keys(o).sort().join(',') !== 'confirmed,losingAccountSid,phoneE164'
    || typeof o.phoneE164 !== 'string' || !NANP.test(o.phoneE164) || typeof o.losingAccountSid !== 'string' || !ACCOUNT.test(o.losingAccountSid)
    || o.confirmed !== true) throw new Error('INVALID_NUMBER_TRANSFER');
  return { phoneE164: o.phoneE164, losingAccountSid: o.losingAccountSid, confirmed: true };
}

/** Strict shape check of one transfer as the database returns it; anything else is refused. */
export function verifySchoolNumberTransfer(value: unknown): SchoolNumberTransfer {
  const o = value as Record<string, unknown> | null;
  if (!o || typeof o !== 'object' || Array.isArray(o) || Object.keys(o).sort().join(',') !== KEYS
    || typeof o.transferId !== 'string' || !UUID.test(o.transferId) || typeof o.schoolId !== 'string' || !UUID.test(o.schoolId)
    || typeof o.phoneE164 !== 'string' || !NANP.test(o.phoneE164) || typeof o.losingAccountSid !== 'string' || !ACCOUNT.test(o.losingAccountSid)
    || (o.gainingAccountSid !== null && (typeof o.gainingAccountSid !== 'string' || !ACCOUNT.test(o.gainingAccountSid)))
    || !SCHOOL_NUMBER_TRANSFER_STATUSES.includes(o.status as SchoolNumberTransferStatus)
    || !nullableString(o.decisionNote) || !nullableString(o.decidedAt) || !nullableString(o.ownerFiledAt) || !nullableString(o.hqFiledAt)
    || !nullableString(o.hqTicket) || !nullableString(o.failureCode) || typeof o.numberArrived !== 'boolean'
    || !Number.isSafeInteger(o.version) || (o.version as number) < 1 || typeof o.createdAt !== 'string' || typeof o.updatedAt !== 'string') {
    throw new Error('Unverified school number transfer.');
  }
  return o as unknown as SchoolNumberTransfer;
}
export function verifySchoolNumberTransferList(value: unknown): SchoolNumberTransfer[] {
  if (!Array.isArray(value) || value.length > 200) throw new Error('Unverified school number transfer list.');
  return value.map(verifySchoolNumberTransfer);
}

/** HQ list rows (0743 read_hq_school_number_transfers): one transfer plus the school's display name. */
export interface HqSchoolNumberTransfer extends SchoolNumberTransfer { schoolName: string }
export function verifyHqSchoolNumberTransfer(value: unknown): HqSchoolNumberTransfer {
  const o = value as Record<string, unknown> | null;
  if (!o || typeof o !== 'object' || Array.isArray(o) || typeof o.schoolName !== 'string' || o.schoolName.length < 1 || o.schoolName.length > 200) {
    throw new Error('Unverified HQ school number transfer.');
  }
  const { schoolName, ...transfer } = o;
  return { ...verifySchoolNumberTransfer(transfer), schoolName };
}
export function verifyHqSchoolNumberTransferList(value: unknown): HqSchoolNumberTransfer[] {
  if (!Array.isArray(value) || value.length > 200) throw new Error('Unverified HQ school number transfer list.');
  return value.map(verifyHqSchoolNumberTransfer);
}

/**
 * The words the owner sends Twilio Support from their own Twilio account (Help > Create a ticket). Twilio moves a number
 * between two accounts only when both owners ask; HQ files the same request from HON's account.
 */
export function schoolNumberTransferSupportText(t: Pick<SchoolNumberTransfer, 'phoneE164' | 'losingAccountSid' | 'gainingAccountSid'>): string | null {
  if (!t.gainingAccountSid) return null;
  return [
    'Please move this phone number from my Twilio account to another account.',
    `Phone number: ${t.phoneE164}`,
    `From (my account, losing): ${t.losingAccountSid}`,
    `To (gaining account, a HON OS subaccount for my school): ${t.gainingAccountSid}`,
    'I authorize this transfer. The owner of the gaining account (HON OS) is filing the same request from their account.',
  ].join('\n');
}
