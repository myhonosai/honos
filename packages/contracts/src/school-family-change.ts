/**
 * Family edits on the contact card (0787, David 2026-12-15: "family adding ... should also be able to edit or add from here").
 * One command, POST .../families/member-changes, with the browser marker below. The database re-proves the signed-in human,
 * family.member.manage (and student.profile.manage for any step that makes, moves or removes a student) and every rule.
 */
export const FAMILY_MEMBER_CHANGE_COMMAND = 'family-member-change';
export const FAMILY_MEMBER_CHANGE_ROLES = ['GUARDIAN', 'STUDENT', 'DEPENDENT', 'OTHER'] as const;
export type FamilyMemberChangeRole = typeof FAMILY_MEMBER_CHANGE_ROLES[number];
export type FamilyMemberChange =
  | { operation: 'ADD'; familyId: string; personId: string; role: FamilyMemberChangeRole; billingContact: boolean }
  | { operation: 'SET_ROLE'; familyId: string; personId: string; role: FamilyMemberChangeRole }
  | { operation: 'SET_BILLING'; familyId: string; personId: string; billingContact: boolean }
  | { operation: 'REMOVE'; familyId: string; personId: string };
export interface FamilyMemberChangeResult {
  operation: FamilyMemberChange['operation'];
  familyId: string;
  personId: string;
  memberId: string;
  /** The link's role after the change; null after REMOVE. */
  role: FamilyMemberChangeRole | null;
  billingContact: boolean;
  replayed: boolean;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const KEYS: Record<FamilyMemberChange['operation'], string> = {
  ADD: 'billingContact,familyId,operation,personId,role', SET_ROLE: 'familyId,operation,personId,role',
  SET_BILLING: 'billingContact,familyId,operation,personId', REMOVE: 'familyId,operation,personId',
};
const fail = (): never => { throw new Error('Invalid family member change.'); };
const record = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : fail());

/** Exact keys for each operation, ids as lower-case UUIDs, a known role, and a boolean billing contact. */
export function validateFamilyMemberChange(value: unknown): FamilyMemberChange {
  const v = record(value);
  const op = v.operation;
  if (typeof op !== 'string' || !Object.hasOwn(KEYS, op) || Object.keys(v).sort().join() !== KEYS[op as FamilyMemberChange['operation']]) fail();
  if (typeof v.familyId !== 'string' || !UUID.test(v.familyId) || typeof v.personId !== 'string' || !UUID.test(v.personId)) fail();
  if ('role' in v && !(FAMILY_MEMBER_CHANGE_ROLES as readonly unknown[]).includes(v.role)) fail();
  if ('billingContact' in v && typeof v.billingContact !== 'boolean') fail();
  if (op === 'ADD' && v.billingContact === true && v.role !== 'GUARDIAN') fail();
  return { ...v, familyId: (v.familyId as string).toLowerCase(), personId: (v.personId as string).toLowerCase() } as FamilyMemberChange;
}

/** The command's answer must be about the change that was asked for. */
export function verifyFamilyMemberChangeResult(value: unknown, input: FamilyMemberChange): FamilyMemberChangeResult {
  const v = record(value);
  if (Object.keys(v).sort().join() !== 'billingContact,familyId,memberId,operation,personId,replayed,role') fail();
  if (v.operation !== input.operation || typeof v.familyId !== 'string' || v.familyId.toLowerCase() !== input.familyId.toLowerCase()
    || typeof v.personId !== 'string' || v.personId.toLowerCase() !== input.personId.toLowerCase()
    || typeof v.memberId !== 'string' || !UUID.test(v.memberId) || typeof v.billingContact !== 'boolean' || typeof v.replayed !== 'boolean') fail();
  if (input.operation === 'REMOVE' ? v.role !== null : !(FAMILY_MEMBER_CHANGE_ROLES as readonly unknown[]).includes(v.role)) fail();
  if ((input.operation === 'ADD' || input.operation === 'SET_ROLE') && v.role !== input.role) fail();
  if ((input.operation === 'ADD' || input.operation === 'SET_BILLING') && v.billingContact !== input.billingContact) fail();
  return v as unknown as FamilyMemberChangeResult;
}
