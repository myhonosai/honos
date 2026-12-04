// 0726: Creative Studio (images, videos, avatars) on schools HQ gives free access (an HQ access exception). Owner decision
// 2026-12-03: HON's own school (Ideal Martial Arts) has no credit limit; any other free school spends only creative credits
// HQ grants it with no payment. HQ only. The database decides authority: only a human HQ owner may set a mode; HQ owner and
// billing operators may read. A mode applies only while the school's exception is live.
import { championsDrift as drift, championsExactKeys as exactKeys, championsInvalid as invalid, championsIsTimestamp as isTimestamp,
  championsIsUuid as isUuid, championsRecord as record } from './champions-club.js';

/** OFF = refused (as before). HQ_CREDITS = spend only credits HQ grants. HON_OWN = HON's own school, no credit limit. */
export const CREATIVE_FREE_SCHOOL_MODES = ['OFF', 'HQ_CREDITS', 'HON_OWN'] as const;
export type CreativeFreeSchoolMode = (typeof CREATIVE_FREE_SCHOOL_MODES)[number];

/** expectedVersion 0 = never set. */
export interface CreativeFreeSchoolInput { schoolId: string; mode: CreativeFreeSchoolMode; reason: string; expectedVersion: number }
export interface CreativeFreeSchoolReceipt { schoolId: string; organizationId: string; mode: CreativeFreeSchoolMode; version: number; replayed: boolean }
export interface CreativeFreeSchoolStatus {
  organizationId: string; schoolId: string; exceptionId: string; schoolName: string; exceptionStartsAt: string; exceptionExpiresAt: string;
  /** The owner's chosen mode for this school (OFF if never set). */
  mode: CreativeFreeSchoolMode;
  /** Whether the mode applies right now (not OFF and the exception has started, is live and owns the entitlement). */
  modeLive: boolean;
  /** The creative program switch; while INACTIVE nothing can be made anywhere. */
  programActive: boolean;
  /** Spendable credits HQ granted this school (promotional and adjustment lots). */
  grantedCreditsAvailable: number;
  version: number; reason: string | null; updatedAt: string | null;
}
/** Every granted, unexpired exception school (at most 500), soonest to end first. */
export interface CreativeFreeSchoolList { schools: CreativeFreeSchoolStatus[]; asOf: string }

const isMode = (v: unknown): v is CreativeFreeSchoolMode => (CREATIVE_FREE_SCHOOL_MODES as readonly unknown[]).includes(v);
const isReason = (v: unknown): v is string => typeof v === 'string' && v === v.trim() && v.length >= 10 && v.length <= 500;
const isCount = (v: unknown, max = Number.MAX_SAFE_INTEGER): v is number => Number.isSafeInteger(v) && (v as number) >= 0 && (v as number) <= max;

export function validateCreativeFreeSchoolInput(value: unknown): CreativeFreeSchoolInput {
  const r = record(value, invalid); exactKeys(r, ['schoolId', 'mode', 'reason', 'expectedVersion'], invalid);
  if (!isUuid(r.schoolId) || !isMode(r.mode) || !isReason(r.reason) || !isCount(r.expectedVersion, 999_999_999)) invalid();
  return { schoolId: r.schoolId, mode: r.mode, reason: r.reason, expectedVersion: r.expectedVersion };
}

export function validateCreativeFreeSchoolReceipt(value: unknown): CreativeFreeSchoolReceipt {
  const r = record(value, drift); exactKeys(r, ['schoolId', 'organizationId', 'mode', 'version', 'replayed'], drift);
  if (!isUuid(r.schoolId) || !isUuid(r.organizationId) || !isMode(r.mode) || !Number.isSafeInteger(r.version) || (r.version as number) < 1
    || typeof r.replayed !== 'boolean') drift();
  return r as unknown as CreativeFreeSchoolReceipt;
}

function validateStatus(value: unknown): CreativeFreeSchoolStatus {
  const r = record(value, drift);
  exactKeys(r, ['organizationId', 'schoolId', 'exceptionId', 'schoolName', 'exceptionStartsAt', 'exceptionExpiresAt', 'mode', 'modeLive', 'programActive',
    'grantedCreditsAvailable', 'version', 'reason', 'updatedAt'], drift);
  if (!isUuid(r.organizationId) || !isUuid(r.schoolId) || !isUuid(r.exceptionId) || typeof r.schoolName !== 'string' || r.schoolName.length < 1 || r.schoolName.length > 300
    || !isTimestamp(r.exceptionStartsAt) || !isTimestamp(r.exceptionExpiresAt) || Date.parse(r.exceptionStartsAt) >= Date.parse(r.exceptionExpiresAt)
    || !isMode(r.mode) || typeof r.modeLive !== 'boolean' || typeof r.programActive !== 'boolean' || !isCount(r.grantedCreditsAvailable)
    || !isCount(r.version)) drift();
  // Never set: OFF with no reason or time. Set at least once: both. A live mode is never OFF.
  if (r.version === 0 ? !(r.mode === 'OFF' && r.reason === null && r.updatedAt === null) : !(isReason(r.reason) && isTimestamp(r.updatedAt))) drift();
  if (r.modeLive && r.mode === 'OFF') drift();
  return r as unknown as CreativeFreeSchoolStatus;
}

export function validateCreativeFreeSchoolList(value: unknown): CreativeFreeSchoolList {
  const r = record(value, drift); exactKeys(r, ['schools', 'asOf'], drift);
  if (!Array.isArray(r.schools) || r.schools.length > 500 || !isTimestamp(r.asOf)) drift();
  const schools = r.schools.map(validateStatus);
  if (new Set(schools.map((s) => s.exceptionId)).size !== schools.length) drift();
  return { schools, asOf: r.asOf };
}
