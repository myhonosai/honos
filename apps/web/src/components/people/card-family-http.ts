import { FAMILY_MEMBER_CHANGE_COMMAND, verifyFamilyMemberChangeResult, type FamilyMemberChange, type FamilyMemberChangeResult } from '@hon/contracts';
import { AddContactError, command, type ContactErrorKind } from './add-contact-http';
import { reportConfirmedSessionInvalidation } from '../session-invalidation';

/**
 * Family and student changes made from the contact card (David, 2026-12-15: "i need way to add membership from contact card. also
 * family adding ... should also be able to edit or add from here"). A new family is the existing POST families; every member
 * change (add, role, billing contact, remove) is the 0787 command POST families/member-changes. The server checks permission
 * (family.create, family.member.manage, student.profile.manage), the plan, the school and every rule. A member added with role
 * STUDENT gets their student record in the same command, which is what lets a prospect have a membership.
 */
export type CardFamilyScope = Readonly<{ organizationId: string; schoolId: string }>;
export const FAMILY_ROLES = ['GUARDIAN', 'STUDENT', 'DEPENDENT', 'OTHER'] as const;
export type FamilyRole = typeof FAMILY_ROLES[number];
export type CardFamilyErrorKind = ContactErrorKind;
/** Refusals the card explains in words; any other refusal is shown as a plain "not saved". */
export const FAMILY_REFUSALS = ['FAMILY_MEMBER_EXISTS', 'STUDENT_FAMILY_CONFLICT', 'STUDENT_ROLE_LOCKED', 'FAMILY_BILLING_GUARDIAN_ONLY', 'FAMILY_ACCESS_ACTIVE',
  'FAMILY_MEMBER_IN_USE', 'GONE'] as const;
export type FamilyRefusal = typeof FAMILY_REFUSALS[number];
export class CardFamilyError extends Error {
  /** `familyMade`: a start-family press made the family, then the member step failed (see keysAfterStartFailure). */
  constructor(readonly kind: CardFamilyErrorKind, readonly familyMade = false, readonly refusal: FamilyRefusal | null = null) { super(`CARD_FAMILY_${kind}`); }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const id = (value: string): string => { if (!UUID.test(value)) throw new CardFamilyError('REJECTED'); return value.toLowerCase(); };
const base = (scope: CardFamilyScope) => `/api/v1/organizations/${id(scope.organizationId)}/schools/${id(scope.schoolId)}`;
async function run<T>(step: () => Promise<T>): Promise<T> {
  try { return await step(); } catch (error) {
    if (error instanceof CardFamilyError) throw error;
    throw new CardFamilyError(error instanceof AddContactError ? error.kind : 'UNKNOWN');
  }
}

/** The family name a new family gets: "Becker family", or the person's full name when they already belong to another family. */
export function newFamilyName(person: Readonly<{ givenName: string; familyName: string }>, inAFamily: boolean): string {
  const name = inAFamily ? `${person.givenName} ${person.familyName}` : `${person.familyName} family`;
  return name.trim().replace(/\s+/g, ' ').slice(0, 160);
}

/**
 * Two keys for one press. While the outcome is unknown the same keys are sent again, so the server answers a finished step
 * with the record it already made and nothing is made twice.
 */
export type StartFamilyKeys = Readonly<{ family: string; member: string }>;
export function startFamilyKeys(newKey: () => string): StartFamilyKeys {
  const keys = { family: newKey(), member: newKey() };
  if (!UUID.test(keys.family) || !UUID.test(keys.member) || keys.family === keys.member) throw new CardFamilyError('REJECTED');
  return Object.freeze(keys);
}

/**
 * The keys for the next press after a start-family press failed. An unknown outcome keeps both (an exact retry). A definite
 * refusal after the family was made keeps the family key, so the server answers step 1 with the family it already made and
 * only the member step is tried again, with a new key: pressing again never makes a second, empty family. A definite refusal
 * before the family was made keeps nothing.
 */
export function keysAfterStartFailure(error: unknown, keys: StartFamilyKeys, newKey: () => string): StartFamilyKeys | null {
  const kind = error instanceof CardFamilyError ? error.kind : 'UNKNOWN';
  if (kind === 'UNKNOWN') return keys;
  if (!(error instanceof CardFamilyError) || !error.familyMade) return null;
  const member = newKey();
  if (!UUID.test(member) || member === keys.family || member === keys.member) return null;
  return Object.freeze({ family: keys.family, member });
}

/** What a member-change answer means for the card. A busy or in-progress answer was not decided: the same key is sent again. */
export function changeErrorOf(status: number, code: unknown): CardFamilyError {
  if (status === 401) return new CardFamilyError('SESSION');
  if (status === 403) return new CardFamilyError('DENIED');
  if (status === 404) return new CardFamilyError('REJECTED', false, 'GONE');
  if (status === 409) {
    if (code === 'IDEMPOTENCY_IN_PROGRESS' || code === 'FAMILY_CHANGE_BUSY') return new CardFamilyError('UNKNOWN');
    return new CardFamilyError('REJECTED', false, (FAMILY_REFUSALS as readonly unknown[]).includes(code) ? code as FamilyRefusal : null);
  }
  if (status >= 400 && status < 500) return new CardFamilyError('REJECTED');
  return new CardFamilyError('UNKNOWN');
}

async function change(scope: CardFamilyScope, input: FamilyMemberChange, key: string): Promise<FamilyMemberChangeResult> {
  const path = `${base(scope)}/families/member-changes`, sentKey = id(key);
  let response: Response;
  try {
    response = await fetch(path, { method: 'POST', credentials: 'same-origin', mode: 'same-origin', cache: 'no-store', redirect: 'error',
      referrerPolicy: 'no-referrer', headers: { Accept: 'application/json', 'Content-Type': 'application/json', 'Idempotency-Key': sentKey, 'X-HON-Human-Command': FAMILY_MEMBER_CHANGE_COMMAND },
      body: JSON.stringify(input) });
  } catch { throw new CardFamilyError('UNKNOWN'); }
  if (!response.ok) {
    if (response.status === 401) reportConfirmedSessionInvalidation();
    let code: unknown;
    try { const body = await response.json() as { code?: unknown; message?: { code?: unknown } }; code = body?.code ?? body?.message?.code; } catch { code = undefined; }
    throw changeErrorOf(response.status, code);
  }
  try {
    const body = await response.json() as { data?: unknown };
    return verifyFamilyMemberChangeResult(body?.data, input);
  } catch { throw new CardFamilyError('UNKNOWN'); }
}

export const cardFamilyApi = {
  /** A new family with this person in it, in the given role. Role STUDENT also makes their student record. */
  async startFamily(scope: CardFamilyScope, personId: string, familyName: string, role: FamilyRole, keys: StartFamilyKeys): Promise<{ familyId: string }> {
    return run(async () => {
      const root = base(scope), name = familyName.trim().slice(0, 160);
      if (!name) throw new CardFamilyError('REJECTED');
      const familyId = await command(`${root}/families`, { displayName: name }, id(keys.family), 'family', () => true);
      try {
        await change(scope, { operation: 'ADD', familyId, personId: id(personId), role, billingContact: false }, keys.member);
      } catch (error) {
        throw error instanceof CardFamilyError ? new CardFamilyError(error.kind, true, error.refusal) : new CardFamilyError('UNKNOWN', true);
      }
      return { familyId };
    });
  },
  /** Adds an existing contact to one of this person's families (an existing student with no family too). */
  async addMember(scope: CardFamilyScope, familyId: string, personId: string, role: FamilyRole, billingContact: boolean, key: string): Promise<void> {
    await change(scope, { operation: 'ADD', familyId: id(familyId), personId: id(personId), role, billingContact: role === 'GUARDIAN' && billingContact }, key);
  },
  /** Changes one member's role. Billing contact is cleared for any role but parent or guardian. */
  async setRole(scope: CardFamilyScope, familyId: string, personId: string, role: FamilyRole, key: string): Promise<void> {
    await change(scope, { operation: 'SET_ROLE', familyId: id(familyId), personId: id(personId), role }, key);
  },
  /** Turns billing contact on or off for a parent or guardian. */
  async setBilling(scope: CardFamilyScope, familyId: string, personId: string, billingContact: boolean, key: string): Promise<void> {
    await change(scope, { operation: 'SET_BILLING', familyId: id(familyId), personId: id(personId), billingContact }, key);
  },
  /** Takes a member out of the family. The contact and their records stay. */
  async removeMember(scope: CardFamilyScope, familyId: string, personId: string, key: string): Promise<void> {
    await change(scope, { operation: 'REMOVE', familyId: id(familyId), personId: id(personId) }, key);
  },
};
export type CardFamilyApi = typeof cardFamilyApi;
