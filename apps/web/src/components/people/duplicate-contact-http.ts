import type { SchoolContactCard } from '@hon/contracts';
import { normalizePhone } from '../leads/add-lead-http';
import { AddContactError, command, type ContactScope, type PersonBody } from './add-contact-http';

/**
 * Duplicate a contact (David, 2026-12-11: "it usually is for sibling or family but just label it duplicate"). One press
 * makes a new person with the copied last name, email and phone, and puts them in the same family with the same role the
 * open contact has there (a student's copy is a student, a parent's copy is a parent or guardian). It sends only the
 * school's existing human commands: create person, then add family member. The server derives the staff member, the
 * school and every permission from the signed session; the ids here are selectors. Each step has its own Idempotency-Key
 * made on the button press, so "Try again" replays the same steps and can never add anyone twice.
 */
export const FAMILY_ROLES = ['GUARDIAN', 'STUDENT', 'DEPENDENT', 'OTHER'] as const;
export type FamilyRole = typeof FAMILY_ROLES[number];
export type DuplicateFamily = Readonly<{ familyId: string; name: string; role: FamilyRole }>;
export type DuplicateForm = Readonly<{ givenName: string; familyName: string; email: string; phone: string; familyId: string; consent: boolean }>;
export type DuplicateProblem = 'nameMissing' | 'emailInvalid' | 'phoneInvalid';
export type DuplicatePlan = Readonly<{ person: PersonBody; family: Readonly<{ familyId: string; role: FamilyRole; name: string }> | null; label: string }>;
export type DuplicateCapsule = Readonly<{ organizationId: string; schoolId: string; sourceId: string; plan: DuplicatePlan; keys: Readonly<{ person: string; member: string }>; form: DuplicateForm }>;
export type DuplicateAdded = Readonly<{ personId: string; familyId: string | null }>;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NAME_MAX = 120;

/** The families the open contact belongs to, with the role they have in each. Empty when the viewer cannot read families. */
export function duplicateFamilies(card: SchoolContactCard): readonly DuplicateFamily[] {
  if (!card.family.allowed) return [];
  const self = card.person.personId.toLowerCase(), out: DuplicateFamily[] = [];
  for (const f of card.family.families) {
    const me = f.members.find(m => m.personId.toLowerCase() === self);
    if (me && (FAMILY_ROLES as readonly string[]).includes(me.role)) out.push({ familyId: f.familyId, name: f.name, role: me.role as FamilyRole });
  }
  return out;
}

/** The form as it opens: the first name is left for staff to type; everything else is copied. */
export function duplicateForm(card: SchoolContactCard): DuplicateForm {
  const first = duplicateFamilies(card)[0];
  return { givenName: '', familyName: card.person.familyName, email: card.person.email ?? '', phone: card.person.phoneE164 ?? '', familyId: first?.familyId ?? '', consent: true };
}

/** Turns the typed form into the exact plan. A person with no email and no phone never carries a consent record. */
export function buildDuplicatePlan(form: DuplicateForm, families: readonly DuplicateFamily[]): { ok: true; plan: DuplicatePlan } | { ok: false; problem: DuplicateProblem } {
  const givenName = form.givenName.trim(), familyName = form.familyName.trim(), email = form.email.trim().toLowerCase(), phone = form.phone.trim();
  if (!givenName || !familyName || givenName.length > NAME_MAX || familyName.length > NAME_MAX) return { ok: false, problem: 'nameMissing' };
  if (email && (email.length > 320 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))) return { ok: false, problem: 'emailInvalid' };
  const phoneE164 = phone ? normalizePhone(phone) : null;
  if (phone && !phoneE164) return { ok: false, problem: 'phoneInvalid' };
  const noConsent = !form.consent || (!email && !phoneE164);
  const person: PersonBody = { givenName, familyName, ...(email ? { email } : {}), ...(phoneE164 ? { phoneE164 } : {}), ...(noConsent ? { consentChannels: [] as const } : {}) };
  // Only a family the open contact is really in can be chosen; anything else adds the person on their own.
  const chosen = families.find(f => f.familyId === form.familyId) ?? null;
  return { ok: true, plan: { person, family: chosen ? { familyId: chosen.familyId, role: chosen.role, name: chosen.name } : null, label: `${givenName} ${familyName}` } };
}

export function prepareDuplicate(scope: ContactScope, sourceId: string, plan: DuplicatePlan, form: DuplicateForm, key: () => string): DuplicateCapsule {
  if (!UUID.test(scope.organizationId) || !UUID.test(scope.schoolId) || !UUID.test(sourceId)) throw new Error('A verified school is required.');
  if (plan.family && !UUID.test(plan.family.familyId)) throw new Error('A verified family is required.');
  const keys = { person: key(), member: key() };
  if (!UUID.test(keys.person) || !UUID.test(keys.member) || keys.person === keys.member) throw new Error('Two fresh idempotency keys are required.');
  return Object.freeze({ organizationId: scope.organizationId.toLowerCase(), schoolId: scope.schoolId.toLowerCase(), sourceId: sourceId.toLowerCase(), plan,
    keys: Object.freeze(keys), form: Object.freeze({ ...form }) });
}

/** Runs the capsule's steps in order. A replay sends the same steps with the same keys and continues from the first unfinished one. */
async function add(capsule: DuplicateCapsule, owned: () => boolean = () => true): Promise<DuplicateAdded> {
  const base = `/api/v1/organizations/${capsule.organizationId}/schools/${capsule.schoolId}`;
  const { plan, keys } = capsule;
  const personId = await command(`${base}/people`, plan.person, keys.person, 'adult', owned);
  if (!plan.family) return { personId, familyId: null };
  await command(`${base}/families/${plan.family.familyId.toLowerCase()}/members`, { personId, memberRole: plan.family.role }, keys.member, 'adultMember', owned);
  return { personId, familyId: plan.family.familyId.toLowerCase() };
}

export interface DuplicateContactApi { add(capsule: DuplicateCapsule, owned?: () => boolean): Promise<DuplicateAdded> }
export const duplicateContactApi: DuplicateContactApi = { add };
export { AddContactError };
