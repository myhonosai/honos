import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { validatePersonRecord, verifySchoolContactCard } from '@hon/contracts';
import { AddContactError } from '../src/components/people/add-contact-http';
import { DuplicateContact } from '../src/components/people/duplicate-contact';
import { duplicateContactText } from '../src/components/people/duplicate-contact-copy';
import { buildDuplicatePlan, duplicateContactApi, duplicateFamilies, duplicateForm, prepareDuplicate, type DuplicateForm } from '../src/components/people/duplicate-contact-http';
import { NO_CONTACT_FILTERS } from '../src/components/people/contacts-http';
import { PeopleView, type PeopleViewProps } from '../src/components/people/view';
import { id, scope } from './account-status-fixtures';

// David, 2026-12-11: "also need duplicate button as well" … "it usually is for sibling or family but just label it duplicate".
beforeEach(() => { vi.stubGlobal('window', new EventTarget()); });
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

const person = id(30), sibling = id(31), parent = id(32), fam = id(40), other = id(41);
const cardBody = (familyAllowed = true) => ({ generatedAt: '2026-11-15T10:00:00.000Z',
  person: { personId: person, version: 3, givenName: 'Victor', familyName: 'Alvarez', email: 'alvarez@example.invalid', phoneE164: '+15555550100', createdAt: '2026-08-01T10:00:00.000Z' },
  overview: { segment: 'STUDENT', planName: null, programName: null, membershipEndsAt: null, ranks: [], openLead: false },
  family: familyAllowed ? { allowed: true, families: [
    { familyId: fam, name: 'Alvarez family', members: [
      { personId: person, givenName: 'Victor', familyName: 'Alvarez', role: 'STUDENT', billingContact: false },
      { personId: parent, givenName: 'Rosa', familyName: 'Alvarez', role: 'GUARDIAN', billingContact: true }] },
    { familyId: other, name: 'Carpool', members: [{ personId: parent, givenName: 'Rosa', familyName: 'Alvarez', role: 'GUARDIAN', billingContact: false }] }] } : { allowed: false },
  appointments: { allowed: false }, tasks: { allowed: false }, membership: { allowed: false }, billing: { allowed: false }, messages: { allowed: false }, timeline: [] });
const card = verifySchoolContactCard(cardBody(), person);

const headers = { 'Content-Type': 'application/json' };
const made = (n: number, status = 201) => new Response(JSON.stringify({ data: { id: id(n) } }), { status, headers });
const stub = (...responses: Response[]) => { const f = vi.fn(async () => responses.shift() ?? new Response('{}', { status: 500, headers })); vi.stubGlobal('fetch', f); return f; };
const sent = (f: ReturnType<typeof stub>) => (f.mock.calls as unknown as [string, RequestInit][]).map(([path, init]) => ({ path, key: (init.headers as Record<string, string>)['Idempotency-Key'], body: JSON.parse(String(init.body)) as Record<string, unknown> }));
const base = `/api/v1/organizations/${scope.organizationId.toLowerCase()}/schools/${scope.schoolId.toLowerCase()}`;
let n = 0;
const keys = () => id(300 + ++n);
const form = (over: Partial<DuplicateForm> = {}): DuplicateForm => ({ ...duplicateForm(card), givenName: ' Mia ', ...over });

it('opens with the first name blank and the last name, email, phone and the family the contact is in copied', () => {
  expect(duplicateFamilies(card)).toEqual([{ familyId: fam, name: 'Alvarez family', role: 'STUDENT' }]);
  expect(duplicateForm(card)).toEqual({ givenName: '', familyName: 'Alvarez', email: 'alvarez@example.invalid', phone: '+15555550100', familyId: fam, consent: true });
  // A viewer who cannot read families gets no family choice, and the copy is added on its own.
  const hidden = verifySchoolContactCard(cardBody(false), person);
  expect(duplicateFamilies(hidden)).toEqual([]);
  expect(duplicateForm(hidden).familyId).toBe('');
});

it('a student copy joins the same family as a student; consent is left out only when unticked or there is no address', () => {
  expect(buildDuplicatePlan(form(), duplicateFamilies(card))).toEqual({ ok: true, plan: {
    person: { givenName: 'Mia', familyName: 'Alvarez', email: 'alvarez@example.invalid', phoneE164: '+15555550100' },
    family: { familyId: fam, role: 'STUDENT', name: 'Alvarez family' }, label: 'Mia Alvarez' } });
  expect(buildDuplicatePlan(form({ consent: false }), duplicateFamilies(card))).toMatchObject({ plan: { person: { consentChannels: [] } } });
  expect(buildDuplicatePlan(form({ email: '', phone: '' }), duplicateFamilies(card))).toMatchObject({ plan: { person: { givenName: 'Mia', familyName: 'Alvarez', consentChannels: [] } } });
  // "Do not add to a family", or a family the contact is not in, adds the person alone.
  expect(buildDuplicatePlan(form({ familyId: '' }), duplicateFamilies(card))).toMatchObject({ plan: { family: null } });
  expect(buildDuplicatePlan(form({ familyId: other }), duplicateFamilies(card))).toMatchObject({ plan: { family: null } });
});

it('refuses a missing name, a bad address and a bad number before anything is sent', () => {
  expect(buildDuplicatePlan(form({ givenName: ' ' }), [])).toEqual({ ok: false, problem: 'nameMissing' });
  expect(buildDuplicatePlan(form({ familyName: '' }), [])).toEqual({ ok: false, problem: 'nameMissing' });
  expect(buildDuplicatePlan(form({ email: 'nope' }), [])).toEqual({ ok: false, problem: 'emailInvalid' });
  expect(buildDuplicatePlan(form({ phone: '12' }), [])).toEqual({ ok: false, problem: 'phoneInvalid' });
  const built = buildDuplicatePlan(form(), duplicateFamilies(card)); if (!built.ok) throw new Error(built.problem);
  expect(() => prepareDuplicate({ organizationId: 'x', schoolId: scope.schoolId }, person, built.plan, form(), keys)).toThrow();
  expect(() => prepareDuplicate(scope, person, built.plan, form(), () => id(1))).toThrow();
});

it('sends create person then add family member, each with its own key; a replay sends the same keys', async () => {
  const built = buildDuplicatePlan(form(), duplicateFamilies(card)); if (!built.ok) throw new Error(built.problem);
  const capsule = prepareDuplicate(scope, person, built.plan, form(), keys);
  const f = stub(made(31), made(50));
  await expect(duplicateContactApi.add(capsule)).resolves.toEqual({ personId: sibling, familyId: fam });
  const calls = sent(f);
  expect(calls.map(c => c.path)).toEqual([`${base}/people`, `${base}/families/${fam}/members`]);
  expect(calls[0]!.body).toEqual({ givenName: 'Mia', familyName: 'Alvarez', email: 'alvarez@example.invalid', phoneE164: '+15555550100' });
  expect(calls[1]!.body).toEqual({ personId: sibling, memberRole: 'STUDENT' });
  expect(calls[0]!.key).toBe(capsule.keys.person); expect(calls[1]!.key).toBe(capsule.keys.member);

  // The family link refused: the person is saved (a partial answer), and Try again replays both steps with the same keys.
  const g = stub(made(31, 200), new Response('{}', { status: 403, headers }));
  await expect(duplicateContactApi.add(capsule)).rejects.toEqual(new AddContactError('DENIED', 'adultMember'));
  expect(sent(g).map(c => c.key)).toEqual([capsule.keys.person, capsule.keys.member]);
});

it('a copy with no family is one person and nothing else', async () => {
  const built = buildDuplicatePlan(form({ familyId: '' }), duplicateFamilies(card)); if (!built.ok) throw new Error(built.problem);
  const f = stub(made(31));
  await expect(duplicateContactApi.add(prepareDuplicate(scope, person, built.plan, form(), keys))).resolves.toEqual({ personId: sibling, familyId: null });
  expect(sent(f)).toHaveLength(1);
});

it('the form shows the copied details, the family choice with the role, and Duplicate / Cancel', () => {
  const html = renderToStaticMarkup(<DuplicateContact language="en" scope={scope} card={card} onDone={() => {}} onCancel={() => {}}/>);
  expect(html).toContain('data-testid="duplicate-contact"');
  expect(html).toContain('value="Alvarez"');
  expect(html).toContain('value="alvarez@example.invalid"');
  expect(html).toContain('value="+15555550100"');
  expect(html).toContain('data-autofocus=""');
  expect(html).toContain('Add to Alvarez family as student');
  expect(html).toContain('Do not add to a family');
  expect(html).toMatch(/<button type="submit"[^>]*>Duplicate<\/button>/);
  expect(html).toContain('>Cancel<');
});

it('puts Duplicate beside Edit profile only when the page gives the form, and keeps the pop-up closed until pressed', () => {
  const record = validatePersonRecord({ personId: person, schoolId: scope.schoolId, givenName: 'Victor', familyName: 'Alvarez', email: null, phoneE164: null,
    version: 3, updatedAt: '2026-11-07T06:30:00.000Z', student: null, consents: { EMAIL: 'NOT_RECORDED', SMS: 'NOT_RECORDED' }, canEdit: true });
  const props: PeopleViewProps = { language: 'en', waiting: false, concealed: false, hasSchool: true,
    list: { state: 'READY', filters: NO_CONTACT_FILTERS, counts: { ALL: 1, STUDENT: 1, TRIAL: 0, PROSPECT: 0, INACTIVE: 0, ARCHIVED: 0 }, nextCursor: null, more: 'IDLE', rows: [] },
    filters: NO_CONTACT_FILTERS, options: null, record: { state: 'READY', record }, selectedId: person, outcome: null, locked: false, canRetry: false,
    onSaveContact: () => {}, onSaveBirth: () => {}, card: { state: 'READY', card } };
  const without = renderToStaticMarkup(<PeopleView {...props}/>);
  expect(without).not.toContain('contact-duplicate');
  const withSlot = renderToStaticMarkup(<PeopleView {...props} duplicateSlot={() => <p>form</p>}/>);
  expect(withSlot).toMatch(/data-testid="contact-edit-profile"[\s\S]*?<\/button><button[^>]*data-testid="contact-duplicate"[^>]*aria-label="Duplicate Victor Alvarez"/);
  expect(withSlot).not.toContain('contact-duplicate-dialog');
});

it('has every wording in Korean and Spanish', () => {
  for (const language of ['ko', 'es']) expect(duplicateContactText(language, 'button')).not.toBe(duplicateContactText('en', 'button'));
  expect(duplicateContactText('en', 'savedFamily', { name: 'Mia Alvarez', family: 'Alvarez family' })).toBe('Mia Alvarez was added to Alvarez family. Their card is open.');
});
