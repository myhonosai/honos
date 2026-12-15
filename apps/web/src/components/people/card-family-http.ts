import { AddContactError, command, type ContactErrorKind } from './add-contact-http';

/**
 * Family and student changes made from the contact card (David, 2026-12-15: "i need way to add membership from contact card. also
 * family adding ... from here"). Every step is an existing human command (POST families, POST families/:id/members); the server
 * checks permission (family.create, family.member.manage, student.profile.manage), the plan and the school. A member added with
 * role STUDENT gets their student record in the same command, which is what lets a prospect have a membership.
 */
export type CardFamilyScope = Readonly<{ organizationId: string; schoolId: string }>;
export const FAMILY_ROLES = ['GUARDIAN', 'STUDENT', 'DEPENDENT', 'OTHER'] as const;
export type FamilyRole = typeof FAMILY_ROLES[number];
export type CardFamilyErrorKind = ContactErrorKind;
export class CardFamilyError extends Error {
  /** `familyMade`: a start-family press made the family, then the member step failed (see keysAfterStartFailure). */
  constructor(readonly kind: CardFamilyErrorKind, readonly familyMade = false) { super(`CARD_FAMILY_${kind}`); }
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

export const cardFamilyApi = {
  /** A new family with this person in it, in the given role. Role STUDENT also makes their student record. */
  async startFamily(scope: CardFamilyScope, personId: string, familyName: string, role: FamilyRole, keys: StartFamilyKeys): Promise<{ familyId: string }> {
    return run(async () => {
      const root = base(scope), name = familyName.trim().slice(0, 160);
      if (!name) throw new CardFamilyError('REJECTED');
      const familyId = await command(`${root}/families`, { displayName: name }, id(keys.family), 'family', () => true);
      try {
        await command(`${root}/families/${familyId}/members`, { personId: id(personId), memberRole: role }, id(keys.member), 'adultMember', () => true);
      } catch (error) {
        const kind = error instanceof CardFamilyError || error instanceof AddContactError ? error.kind : 'UNKNOWN';
        throw new CardFamilyError(kind, true);
      }
      return { familyId };
    });
  },
  /** Adds an existing contact to one of this person's families. */
  async addMember(scope: CardFamilyScope, familyId: string, personId: string, role: FamilyRole, billingContact: boolean, key: string): Promise<void> {
    await run(() => command(`${base(scope)}/families/${id(familyId)}/members`,
      { personId: id(personId), memberRole: role, ...(role === 'GUARDIAN' && billingContact ? { isBillingContact: true } : {}) }, id(key), 'adultMember', () => true));
  },
};
export type CardFamilyApi = typeof cardFamilyApi;
