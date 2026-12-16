import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { verifyPersonMembershipStartOptions, verifySchoolContactCard } from '@hon/contracts';
import { ContactCard } from '../src/components/people/contact-card';
import { NewMembershipToolsView, canMakeStudent } from '../src/components/people/new-membership';
import { CardFamilyError, cardFamilyApi, keysAfterStartFailure, newFamilyName, startFamilyKeys } from '../src/components/people/card-family-http';
import { FAMILY_COPY } from '../src/components/people/card-family-copy';
import { NEW_COPY } from '../src/components/people/new-membership-copy';
import { FamilyToolsView, firstForm, membersOf, startRoles, type FamilyToolsViewProps } from '../src/components/people/card-family-tools';
import { CardQuickSend, blastHref } from '../src/components/people/card-quick-send';
import { id } from './account-status-fixtures';

// David, 2026-12-15: add a membership (prospects too), add family, and send a quick text or email from the contact card.
beforeEach(() => { vi.stubGlobal('window', new EventTarget()); });
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

const org = id(1), school = id(2), person = id(410), parent = id(411), sibling = id(412), family = id(420), member = id(421);
const scope = { organizationId: org, schoolId: school };
const keys = { family: id(901), member: id(902) };
const json = (status: number, payload: unknown) => new Response(JSON.stringify(payload), { status, headers: { 'content-type': 'application/json' } });
const changes = `/api/v1/organizations/${org}/schools/${school}/families/member-changes`;
/** The 0787 member-change answer for the body that was sent. */
const changed = (init: RequestInit) => {
  const b = JSON.parse(init.body as string) as Record<string, unknown>;
  return json(200, { data: { operation: b.operation, familyId: b.familyId, personId: b.personId, memberId: member, role: b.operation === 'REMOVE' ? null : b.role ?? 'GUARDIAN',
    billingContact: b.operation === 'REMOVE' ? false : b.billingContact ?? false, replayed: false }, meta: {} });
};

type Fam = { familyId: string; name: string; members: { personId: string; givenName: string; familyName: string; role: string; billingContact: boolean }[] };
const card = (segment: string, families: Fam[] | null = [], over: Record<string, unknown> = {}) => verifySchoolContactCard({ generatedAt: '2026-12-15T10:00:00.000Z',
  person: { personId: person, version: 1, givenName: 'Paul', familyName: 'Becker', email: 'paul@example.com', phoneE164: '+12015550140', createdAt: '2026-12-01T10:00:00.000Z' },
  overview: { segment, planName: null, programName: null, membershipEndsAt: null, ranks: [], openLead: true },
  family: families === null ? { allowed: false } : { allowed: true, families }, appointments: { allowed: false }, tasks: { allowed: false },
  membership: { allowed: true, items: [] }, billing: { allowed: false }, messages: { allowed: true, direct: 0, family: null }, timeline: [], ...over }, person);
const beckers: Fam = { familyId: family, name: 'Becker family', members: [
  { personId: person, givenName: 'Paul', familyName: 'Becker', role: 'STUDENT', billingContact: false },
  { personId: parent, givenName: 'Ann', familyName: 'Becker', role: 'GUARDIAN', billingContact: true }] };

it('every new wording exists in English, Korean and Spanish', () => {
  for (const table of [FAMILY_COPY.ko, FAMILY_COPY.es]) expect(Object.keys(table).sort()).toEqual(Object.keys(FAMILY_COPY.en).sort());
  for (const key of ['ms_lead', 'ms_button', 'ms_DENIED', 'ms_UNKNOWN'] as const) for (const t of [NEW_COPY.en, NEW_COPY.ko, NEW_COPY.es]) expect(t[key]).toBeTruthy();
});

it('a prospect is offered "Make … a student" instead of a dead end; a deleted contact still has to be restored first', () => {
  const options = (blockers: string[]) => verifyPersonMembershipStartOptions({ personId: person, schoolToday: '2026-12-15', schoolTimezone: 'America/Los_Angeles', minor: false,
    blockers, payers: [], defaultPayerPersonId: null, payerProblem: null, memberships: [] }, person);
  expect(canMakeStudent(['NO_STUDENT_RECORD'])).toBe(true);
  expect(canMakeStudent(['NO_STUDENT_RECORD', 'CONTACT_ARCHIVED'])).toBe(false);
  const who = { givenName: 'Paul', familyName: 'Becker', inAFamily: false };
  const html = renderToStaticMarkup(<NewMembershipToolsView language="en" state={{ kind: 'READY', options: options(['NO_STUDENT_RECORD']) }} items={[]} opened={false}
    person={who} onMakeStudent={() => undefined}/>);
  expect(html).toContain('data-testid="make-student"');
  expect(html).toContain('Make Paul a student');
  expect(html).toContain('Nothing is charged or sent');
  const busy = renderToStaticMarkup(<NewMembershipToolsView language="en" state={{ kind: 'READY', options: options(['NO_STUDENT_RECORD']) }} items={[]} opened={false}
    person={who} makeStudent={{ busy: true, notice: null }} onMakeStudent={() => undefined}/>);
  expect(busy).toContain('Making a student…'); expect(busy).toContain('disabled');
  const denied = renderToStaticMarkup(<NewMembershipToolsView language="es" state={{ kind: 'READY', options: options(['NO_STUDENT_RECORD']) }} items={[]} opened={false}
    person={who} makeStudent={{ busy: false, notice: 'ms_DENIED' }} onMakeStudent={() => undefined}/>);
  expect(denied).toContain('data-testid="make-student-problem"'); expect(denied).toContain('Tu rol no puede crear estudiantes');
  const archived = renderToStaticMarkup(<NewMembershipToolsView language="en" state={{ kind: 'READY', options: options(['NO_STUDENT_RECORD', 'CONTACT_ARCHIVED']) }} items={[]}
    opened={false} person={who} onMakeStudent={() => undefined}/>);
  expect(archived).not.toContain('make-student'); expect(archived).toContain('Restore it first');
});

it('making a student is a new family with the person as its student: two human commands with their own keys, nothing else', async () => {
  expect(newFamilyName({ givenName: 'Paul', familyName: ' Becker ' }, false)).toBe('Becker family');
  expect(newFamilyName({ givenName: 'Paul', familyName: 'Becker' }, true)).toBe('Paul Becker');
  expect(() => startFamilyKeys(() => id(9))).toThrow(CardFamilyError);
  let n = 0; const made = startFamilyKeys(() => id(900 + ++n));
  expect(made).toEqual({ family: id(901), member: id(902) });
  const fetch = vi.fn(async (path: string, init: RequestInit) => path.endsWith('/families') ? json(201, { data: { id: family } }) : changed(init));
  vi.stubGlobal('fetch', fetch);
  expect(await cardFamilyApi.startFamily(scope, person, 'Becker family', 'STUDENT', keys)).toEqual({ familyId: family });
  const calls = fetch.mock.calls as unknown as [string, RequestInit][];
  expect(calls.map(c => c[0])).toEqual([`/api/v1/organizations/${org}/schools/${school}/families`, changes]);
  expect(JSON.parse(calls[0]![1].body as string)).toEqual({ displayName: 'Becker family' });
  // The member step is the 0787 command, so an existing student with no family can start one too.
  expect(JSON.parse(calls[1]![1].body as string)).toEqual({ operation: 'ADD', familyId: family, personId: person, role: 'STUDENT', billingContact: false });
  expect((calls[1]![1].headers as Record<string, string>)['X-HON-Human-Command']).toBe('family-member-change');
  expect(calls.map(c => (c[1].headers as Record<string, string>)['Idempotency-Key'])).toEqual([keys.family, keys.member]);
  for (const c of calls) expect(c[1]).toMatchObject({ method: 'POST', credentials: 'same-origin', redirect: 'error' });

  fetch.mockImplementationOnce(async () => json(403, {}));
  await expect(cardFamilyApi.startFamily(scope, person, 'Becker family', 'STUDENT', keys)).rejects.toMatchObject({ kind: 'DENIED' });
  fetch.mockImplementationOnce(async () => { throw new TypeError('network'); });
  await expect(cardFamilyApi.startFamily(scope, person, 'Becker family', 'STUDENT', keys)).rejects.toMatchObject({ kind: 'UNKNOWN' });
  fetch.mockImplementationOnce(async () => json(409, { code: 'IDEMPOTENCY_IN_PROGRESS' }));
  await expect(cardFamilyApi.startFamily(scope, person, 'Becker family', 'STUDENT', keys)).rejects.toMatchObject({ kind: 'UNKNOWN' });
  fetch.mockImplementationOnce(async () => json(409, { code: 'STUDENT_FAMILY_CONFLICT' }));
  await expect(cardFamilyApi.startFamily(scope, person, 'Becker family', 'STUDENT', keys)).rejects.toMatchObject({ kind: 'REJECTED' });
  fetch.mockImplementationOnce(async () => json(201, { data: { id: family } })).mockImplementationOnce(async () => json(409, { code: 'STUDENT_FAMILY_CONFLICT' }));
  await expect(cardFamilyApi.startFamily(scope, person, 'Becker family', 'STUDENT', keys)).rejects.toMatchObject({ kind: 'REJECTED', familyMade: true, refusal: 'STUDENT_FAMILY_CONFLICT' });
  await expect(cardFamilyApi.startFamily({ organizationId: 'x', schoolId: school }, person, 'Becker family', 'STUDENT', keys)).rejects.toMatchObject({ kind: 'REJECTED' });
});

it('family made, member step refused, press again: the same family key (no second, empty family) and a new member key', async () => {
  const sent: { path: string; key: string }[] = [];
  let memberAnswer = 403;
  const fetch = vi.fn(async (path: string, init: RequestInit) => {
    sent.push({ path, key: (init.headers as Record<string, string>)['Idempotency-Key']! });
    return path.endsWith('/families') ? json(201, { data: { id: family } }) : memberAnswer === 201 ? changed(init) : json(memberAnswer, {});
  });
  vi.stubGlobal('fetch', fetch);
  const failed = await cardFamilyApi.startFamily(scope, person, 'Becker family', 'STUDENT', keys).catch((e: unknown) => e);
  expect(failed).toBeInstanceOf(CardFamilyError);
  expect(failed).toMatchObject({ kind: 'DENIED', familyMade: true });
  let n = 0; const next = keysAfterStartFailure(failed, keys, () => id(950 + ++n));
  expect(next).toEqual({ family: keys.family, member: id(951) });
  memberAnswer = 201;
  expect(await cardFamilyApi.startFamily(scope, person, 'Becker family', 'STUDENT', next!)).toEqual({ familyId: family });
  const familyKeys = sent.filter(x => x.path.endsWith('/families')).map(x => x.key);
  expect(new Set(familyKeys)).toEqual(new Set([keys.family]));
  expect(sent.filter(x => x.path === changes).map(x => x.key)).toEqual([keys.member, id(951)]);
  // An unknown outcome keeps both keys; a refusal before the family was made keeps none.
  expect(keysAfterStartFailure(new CardFamilyError('UNKNOWN', true), keys, () => id(960))).toBe(keys);
  expect(keysAfterStartFailure(new CardFamilyError('DENIED'), keys, () => id(961))).toBeNull();
  expect(keysAfterStartFailure(new CardFamilyError('REJECTED', true), keys, () => keys.family)).toBeNull();
  // The family step itself refused: nothing was made.
  fetch.mockImplementationOnce(async () => json(403, {}));
  await expect(cardFamilyApi.startFamily(scope, person, 'Becker family', 'STUDENT', keys)).rejects.toMatchObject({ kind: 'DENIED', familyMade: false });
});

it('add, role, billing contact and remove are each one 0787 member-change command; billing contact only goes with a parent or guardian', async () => {
  const fetch = vi.fn(async (_path: string, init: RequestInit) => changed(init));
  vi.stubGlobal('fetch', fetch);
  await cardFamilyApi.addMember(scope, family, sibling, 'GUARDIAN', true, id(903));
  await cardFamilyApi.addMember(scope, family, sibling, 'STUDENT', true, id(904));
  await cardFamilyApi.setRole(scope, family, parent, 'OTHER', id(905));
  await cardFamilyApi.setBilling(scope, family, parent, false, id(906));
  await cardFamilyApi.removeMember(scope, family, parent, id(907));
  const calls = fetch.mock.calls as unknown as [string, RequestInit][];
  expect(new Set(calls.map(c => c[0]))).toEqual(new Set([changes]));
  expect(calls.map(c => JSON.parse(c[1].body as string))).toEqual([
    { operation: 'ADD', familyId: family, personId: sibling, role: 'GUARDIAN', billingContact: true },
    { operation: 'ADD', familyId: family, personId: sibling, role: 'STUDENT', billingContact: false },
    { operation: 'SET_ROLE', familyId: family, personId: parent, role: 'OTHER' },
    { operation: 'SET_BILLING', familyId: family, personId: parent, billingContact: false },
    { operation: 'REMOVE', familyId: family, personId: parent }]);
  for (const [i, c] of calls.entries()) expect(c[1].headers).toMatchObject({ 'Idempotency-Key': id(903 + i), 'X-HON-Human-Command': 'family-member-change' });

  // Refusals the card explains; busy and in-progress keep the key (unknown); an answer about another change is not trusted.
  const refuse = (status: number, code?: string) => fetch.mockImplementationOnce(async () => json(status, code ? { code } : {}));
  for (const [status, code, want] of [[409, 'FAMILY_ACCESS_ACTIVE', { kind: 'REJECTED', refusal: 'FAMILY_ACCESS_ACTIVE' }], [409, 'FAMILY_MEMBER_IN_USE', { kind: 'REJECTED', refusal: 'FAMILY_MEMBER_IN_USE' }],
    [409, 'STUDENT_ROLE_LOCKED', { kind: 'REJECTED', refusal: 'STUDENT_ROLE_LOCKED' }], [409, 'SOMETHING_ELSE', { kind: 'REJECTED', refusal: null }], [404, 'FAMILY_NOT_FOUND', { kind: 'REJECTED', refusal: 'GONE' }],
    [409, 'FAMILY_CHANGE_BUSY', { kind: 'UNKNOWN' }], [409, 'IDEMPOTENCY_IN_PROGRESS', { kind: 'UNKNOWN' }], [403, undefined, { kind: 'DENIED' }], [503, undefined, { kind: 'UNKNOWN' }]] as const) {
    refuse(status, code);
    await expect(cardFamilyApi.removeMember(scope, family, parent, id(908))).rejects.toMatchObject(want);
  }
  fetch.mockImplementationOnce(async () => json(200, { data: { operation: 'REMOVE', familyId: family, personId: sibling, memberId: member, role: null, billingContact: false, replayed: false } }));
  await expect(cardFamilyApi.removeMember(scope, family, parent, id(909))).rejects.toMatchObject({ kind: 'UNKNOWN' });
  await expect(cardFamilyApi.removeMember(scope, family, parent, 'not-a-key')).rejects.toMatchObject({ kind: 'REJECTED' });
});

const view = (c: ReturnType<typeof card>, over: Partial<FamilyToolsViewProps> = {}) => renderToStaticMarkup(<FamilyToolsView language="en" card={c} form={firstForm(c)}
  query="" search={{ state: 'IDLE' }} busy={false} notice={null} onNewPerson={() => undefined} {...over}/>);

it('Family tab tools: start a family, or find a contact, pick a role and add them; people already in the family cannot be picked again', () => {
  const lead = card('PROSPECT', []);
  expect(startRoles(lead)).toContain('GUARDIAN');
  const start = view(lead);
  expect(start).toContain('data-testid="family-start"'); expect(start).toContain('Paul isn’t in a family yet'); expect(start).toContain('Parent or guardian');
  expect(start).not.toMatch(/disabled=""[^>]*data-testid="family-role"/);
  // While an unknown start outcome is held, Try again resends the same role, so the role cannot change.
  expect(view(lead, { roleLocked: true })).toMatch(/disabled=""[^>]*data-testid="family-role"/);
  // A student with no family can start one now (they stay the student), then add a parent.
  const student = card('STUDENT', []);
  expect(startRoles(student)).toEqual(['STUDENT']);
  const noted = view(student, { form: { ...firstForm(student), role: 'STUDENT' } });
  expect(noted).toContain('data-testid="family-start"'); expect(noted).toContain('they stay the student'); expect(noted).not.toContain('data-testid="family-role"');
  expect(noted).not.toContain('next update');
  expect(view(card('PROSPECT', null))).toBe('');

  const inFamily = card('STUDENT', [beckers]);
  expect(membersOf(inFamily, family).has(parent)).toBe(true);
  const found = view(inFamily, { query: 'Becker', search: { state: 'READY', items: [
    { personId: parent, givenName: 'Ann', familyName: 'Becker', email: null, phoneE164: null },
    { personId: sibling, givenName: 'Sam', familyName: 'Becker', email: 'sam@example.com', phoneE164: null }] } });
  expect(found).toContain('data-testid="family-find"');
  expect(found).toMatch(new RegExp(`disabled="" data-person="${parent}"`));
  expect(found).toContain('already in this family');
  expect(found).not.toMatch(new RegExp(`disabled="" data-person="${sibling}"`));
  expect(found).toContain('data-testid="family-new-person"');
  expect(found).toMatch(/data-testid="family-add"[^>]*disabled|disabled=""[^>]*data-testid="family-add"/);
  const picked = view(inFamily, { form: { familyId: family, personId: sibling, role: 'GUARDIAN', billing: true }, search: { state: 'READY', items: [
    { personId: sibling, givenName: 'Sam', familyName: 'Becker', email: null, phoneE164: null }] } });
  expect(picked).toContain('data-testid="family-picked"'); expect(picked).toContain('Add Sam'); expect(picked).toContain('data-testid="family-billing"');
  expect(view(inFamily, { notice: { tone: 'blocked', text: 'nope' } })).toContain('role="alert"');
});

it('Family tab: each member can have their role or billing contact changed, or be taken out after a confirm; a student’s role is fixed', () => {
  const inFamily = card('STUDENT', [beckers]);
  const html = view(inFamily);
  expect(html).toContain('Members of Becker family');
  expect(html.match(/data-testid="family-member"/g)).toHaveLength(2);
  // Paul is the student: no role select for him (the server keeps a student a student). Ann has one, with billing contact ticked.
  expect(html.match(/data-testid="family-member-role"/g)).toHaveLength(1);
  expect(html).toContain('aria-label="Role of Ann Becker"');
  expect(html).not.toContain('aria-label="Role of Paul Becker"');
  expect(html).toContain(`data-testid="family-member-billing" checked=""`);
  expect(html.match(/data-testid="family-member-remove"/g)).toHaveLength(2);
  expect(html).not.toContain('family-remove-confirm');
  const asking = view(inFamily, { confirmRemove: parent });
  expect(asking).toContain('data-testid="family-remove-confirm"');
  expect(asking).toContain('Take Ann Becker out of Becker family? The contact and their records stay.');
  expect(asking).toContain('data-testid="family-remove-yes"');
  expect(asking.match(/data-testid="family-member"/g)).toHaveLength(1);
  const busy = view(inFamily, { busy: true });
  expect(busy).toMatch(/disabled=""[^>]*data-testid="family-member-role"/);
  // Refusal wording exists for every refusal the server can give, in every language.
  for (const t of [FAMILY_COPY.en, FAMILY_COPY.ko, FAMILY_COPY.es]) for (const k of ['r_FAMILY_ACCESS_ACTIVE', 'r_FAMILY_MEMBER_IN_USE', 'r_STUDENT_ROLE_LOCKED', 'r_GONE'] as const) expect(t[k]).toBeTruthy();
});

it('the card lists other family members as links to their own cards, and puts the tools on the Family tab even before a family exists', () => {
  const tools = () => <span data-testid="tools"/>;
  const html = renderToStaticMarkup(<ContactCard language="en" card={{ state: 'READY', card: card('STUDENT', [beckers]) }} initialTab="family" familyTools={tools}
    onOpenPerson={() => undefined}/>);
  expect(html.match(/data-testid="card-family-open"/g)).toHaveLength(1);
  expect(html).toContain('Ann Becker</button>');
  expect(html).toContain('<strong>Paul Becker</strong>');
  expect(html).toContain('data-testid="tools"');
  const none = renderToStaticMarkup(<ContactCard language="en" card={{ state: 'READY', card: card('PROSPECT', []) }} initialTab="family" familyTools={tools}/>);
  expect(none).toContain('data-testid="tools"');
  const denied = renderToStaticMarkup(<ContactCard language="en" card={{ state: 'READY', card: card('PROSPECT', null) }} initialTab="family" familyTools={tools}/>);
  expect(denied).not.toContain('data-testid="tools"');
});

it('Messages tab: a quick text or email already addressed to this contact, with no search, and a link to a group blast', () => {
  const html = renderToStaticMarkup(<CardQuickSend language="en" scope={scope} card={card('PROSPECT', [])} schoolName="Ideal MA"/>);
  expect(html).toContain('data-testid="card-quick-send"');
  expect(html).toContain('To: Paul Becker'); expect(html).toContain('+12015550140');
  expect(html).not.toContain('Find a contact'); expect(html).not.toContain('>Change<');
  expect(html).toContain('data-compact=""'); expect(html).not.toContain('aria-label="Preview"');
  expect(html).toContain(`href="${blastHref('SMS')}"`);
  const email = renderToStaticMarkup(<CardQuickSend language="en" scope={scope} card={card('PROSPECT', [])} schoolName="Ideal MA" initial="EMAIL"/>);
  expect(email).toContain('paul@example.com'); expect(email).toContain('Subject'); expect(email).toContain(`href="${blastHref('EMAIL')}"`);
});
