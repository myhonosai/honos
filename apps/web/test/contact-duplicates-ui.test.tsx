import React from 'react';
import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { SCHOOL_SHELL_NAV } from '../src/components/school-shell/catalog';
import { ContactDuplicateError, contactDuplicatesApi, keepDuplicateDismissForRetry } from '../src/components/people/contact-duplicates-http';
import { CONTACT_DUPLICATES_COPY } from '../src/components/people/contact-duplicates-copy';
import { ContactDuplicatesView, groupKey, keptIn, type ContactDuplicatesViewProps } from '../src/components/people/contact-duplicates';
import { MergeStepView } from '../src/components/people/contact-actions';
import { actionText } from '../src/components/people/contact-actions-copy';
import { id } from './account-status-fixtures';

// 0794: Contacts › Possible duplicates (finder, keep choice, merge through 0523, "Not the same person").
beforeEach(() => { vi.stubGlobal('window', new EventTarget()); });
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

const org = id(1), school = id(2), kim = id(30), kim2 = id(31), lee = id(32), key = 'duplicate-k1', scope = { organizationId: org, schoolId: school };
const base = `/api/v1/organizations/${org}/schools/${school}/contact-duplicates`;
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const stub = (response: Response) => { const f = vi.fn(async () => response); vi.stubGlobal('fetch', f); return f; };
const signal = () => new AbortController().signal;
const fails = async (p: Promise<unknown>) => { try { await p; } catch (e) { return e as ContactDuplicateError; } throw new Error('expected a failure'); };
const person = (personId: string, over: Record<string, unknown> = {}) => ({ personId, version: 2, givenName: 'Kim', familyName: 'Lee', email: 'kim@example.test',
  phoneE164: null, createdAt: '2026-11-01T10:00:00.000Z', student: false, memberships: 0, openLeads: 0, ...over });
const group = { reason: 'EMAIL' as const, people: [person(kim, { student: true, memberships: 1 }), person(kim2, { openLeads: 1 })], suggestedKeepPersonId: kim };
const read = { groups: [group] };

it('reads duplicates with a plain GET and refuses a list that does not verify', async () => {
  const f = stub(json({ data: read, meta: {} }));
  await expect(contactDuplicatesApi.list(scope, signal())).resolves.toMatchObject({ groups: [{ reason: 'EMAIL', suggestedKeepPersonId: kim }] });
  const [path, init] = f.mock.calls[0] as unknown as [string, RequestInit];
  expect(path).toBe(base);
  expect(init).toMatchObject({ method: 'GET', credentials: 'same-origin', cache: 'no-store' });
  expect(Object.keys(init.headers as object).some(k => /^x-hon|idempotency/i.test(k))).toBe(false);
  stub(json({ data: { groups: [{ ...group, suggestedKeepPersonId: lee }] }, meta: {} }));
  expect((await fails(contactDuplicatesApi.list(scope, signal()))).kind).toBe('UNKNOWN');
  stub(json({ data: { groups: [{ ...group, people: [group.people[0]] }] }, meta: {} }));
  expect((await fails(contactDuplicatesApi.list(scope, signal()))).kind).toBe('UNKNOWN');
});

it('"Not the same person" sends its own command and the kept key, and checks the receipt is that pair', async () => {
  const sorted = [kim, kim2].sort();
  const f = stub(json({ data: { personIds: sorted, dismissed: true }, meta: { replayed: false } }, 201));
  await expect(contactDuplicatesApi.dismiss(scope, [kim2, kim], key, signal(), () => true)).resolves.toEqual({ personIds: sorted, dismissed: true });
  const [path, init] = f.mock.calls[0] as unknown as [string, RequestInit];
  expect(path).toBe(`${base}/dismiss`);
  expect(init).toMatchObject({ method: 'POST', headers: { 'Idempotency-Key': key, 'X-HON-Human-Command': 'people.contact.duplicates.dismiss' } });
  expect(JSON.parse(String(init.body))).toEqual({ personIds: [kim2, kim] });
  stub(json({ data: { personIds: [kim, lee].sort(), dismissed: true }, meta: {} }, 201));
  expect((await fails(contactDuplicatesApi.dismiss(scope, [kim, kim2], key, signal(), () => true))).kind).toBe('UNKNOWN');
  const none = vi.fn(); vi.stubGlobal('fetch', none);
  expect((await fails(contactDuplicatesApi.dismiss(scope, [kim, kim], key, signal(), () => true))).kind).toBe('INVALID');
  expect(none).not.toHaveBeenCalled();
});

it('maps refusals to closed kinds and keeps the key only when nothing is proven', async () => {
  for (const [status, body, kind] of [[403, { code: 'SCHOOL_CONTACT_ADMIN_FORBIDDEN' }, 'DENIED'], [404, { code: 'SCHOOL_CONTACT_NOT_FOUND' }, 'MISSING'],
    [409, { code: 'SCHOOL_CONTACT_CONFLICT' }, 'BUSY'], [400, { code: 'VALIDATION_FAILED' }, 'INVALID'], [500, {}, 'UNKNOWN']] as const) {
    stub(json(body, status));
    expect((await fails(contactDuplicatesApi.dismiss(scope, [kim, kim2], key, signal(), () => true))).kind).toBe(kind);
  }
  expect(['DENIED', 'MISSING', 'INVALID', 'SESSION'].map(k => keepDuplicateDismissForRetry(new ContactDuplicateError(k as never)))).toEqual([false, false, false, false]);
  expect(['BUSY', 'UNKNOWN'].map(k => keepDuplicateDismissForRetry(new ContactDuplicateError(k as never)))).toEqual([true, true]);
  expect(keepDuplicateDismissForRetry(new Error('x'))).toBe(true);
});

const props = (over: Partial<ContactDuplicatesViewProps> = {}): ContactDuplicatesViewProps => ({ language: 'en', list: { state: 'READY', read }, picked: {}, merging: null,
  dismiss: null, notice: null, onPick: () => {}, onMerge: () => {}, onDismiss: () => {}, onRetryDismiss: () => {}, onCancelDismiss: () => {}, onReload: () => {}, ...over });
const html = (over: Partial<ContactDuplicatesViewProps> = {}) => renderToStaticMarkup(<ContactDuplicatesView {...props(over)}/>);

it('shows each group with the suggested person kept, their facts, and merge / not-the-same buttons on the others', () => {
  const out = html();
  expect(out).toContain('Same email');
  expect(out).toContain('Kim Lee</strong> · Keep · Suggested');
  expect(out).toContain('Student');
  expect(out).toContain('Memberships: 1');
  expect(out).toContain('Open leads: 1');
  expect(out.match(/data-testid="duplicate-merge"/g)).toHaveLength(1);
  expect(out).toContain('Merge into Kim Lee');
  expect(out).toContain('Not the same person');
  expect(keptIn(group, {})).toBe(kim);
  expect(keptIn(group, { [groupKey(group)]: kim2 })).toBe(kim2);
  expect(keptIn(group, { [groupKey(group)]: lee })).toBe(kim);
  expect(groupKey({ ...group, people: [...group.people].reverse() })).toBe(groupKey(group));
});

it('shows loading, denied, empty and dismiss outcomes, and the merge step only under the pair being merged', () => {
  expect(html({ list: { state: 'LOADING' } })).toContain('Looking for duplicates');
  expect(html({ list: { state: 'DENIED' } })).toContain('doesn’t include merging');
  expect(html({ list: { state: 'READY', read: { groups: [] } } })).toContain('duplicates-none');
  const unknown = html({ dismiss: { pair: [kim, kim2], state: 'UNKNOWN' } });
  expect(unknown).toContain('won’t save twice');
  expect(unknown).toContain('Try again');
  expect(html({ dismiss: { pair: [kim, kim2], state: 'DENIED' } })).not.toContain('Try again');
  const merging = html({ merging: [kim, kim2], mergeSlot: <div data-testid="slot"/> });
  expect(merging).toContain('data-testid="slot"');
  expect(merging).toMatch(/data-testid="duplicate-merge"[^>]*disabled|disabled[^>]*data-testid="duplicate-merge"/);
  expect(html({ merging: [kim, lee], mergeSlot: <div data-testid="slot"/> })).not.toContain('data-testid="slot"');
});

it('the shared merge step lists every kind of history that moves', () => {
  const t = (k: Parameters<typeof actionText>[1], v?: Readonly<Record<string, string | number>>) => actionText('en', k, v);
  const p = { keep: { personId: kim, version: 2, givenName: 'Kim', familyName: 'Lee', email: 'a@example.test', phoneE164: null },
    merge: { personId: kim2, version: 1, givenName: 'Kim', familyName: 'Lee', email: 'b@example.test', phoneE164: null }, blockers: [],
    moves: { leads: 1, familyLinks: 0, billingAccounts: 0, consents: 0, conversations: 1, messages: 3, notes: 2, tasks: 1, tags: 1, fieldValues: 2, memberships: 0, attendance: 0, classes: 0, belts: 0, agreements: 0, activity: 0 }, stays: { consents: 0, studentHistory: 0 }, planHash: 'c'.repeat(64) };
  const out = renderToStaticMarkup(<MergeStepView t={t} mode={{ phase: 'READY', keep: kim, merge: kim2, preview: p }} onConfirm={() => {}} onPreview={() => {}} onCancel={() => {}}/>);
  for (const s of ['Merge Kim Lee (b@example.test) into Kim Lee (a@example.test)', 'Messages: 3', 'Notes: 2', 'Tasks: 1', 'Conversations: 1', 'Leads: 1']) expect(out).toContain(s);
  expect(out).toContain('contact-merge-confirm');
});

it('0805: a student-into-student merge lists the student record that moves and what stays, and the same-program refusal', () => {
  const t = (k: Parameters<typeof actionText>[1], v?: Readonly<Record<string, string | number>>) => actionText('en', k, v);
  const who = (personId: string, version: number, email: string) => ({ personId, version, givenName: 'Kim', familyName: 'Lee', email, phoneE164: null });
  const zero = { leads: 0, familyLinks: 0, billingAccounts: 0, consents: 0, conversations: 0, messages: 0, notes: 0, tasks: 0, tags: 0, fieldValues: 0 };
  const p = { keep: who(kim, 2, 'a@example.test'), merge: who(kim2, 1, 'b@example.test'), blockers: [] as never[],
    moves: { ...zero, memberships: 2, attendance: 14, classes: 3, belts: 1, agreements: 1, activity: 2 }, stays: { consents: 0, studentHistory: 4 }, planHash: 'c'.repeat(64) };
  const out = renderToStaticMarkup(<MergeStepView t={t} mode={{ phase: 'READY', keep: kim, merge: kim2, preview: p }} onConfirm={() => {}} onPreview={() => {}} onCancel={() => {}}/>);
  for (const s of ['Memberships (with their invoices and payments): 2', 'Attendance: 14', 'Class bookings and absences: 3', 'Belts, awards and assessments: 1',
    'Signed agreements and links: 1', 'Sales, calls, reviews, chats and cards: 2', 'would clash with Kim Lee (a@example.test)', ': 4']) expect(out).toContain(s);
  expect(out.indexOf('Memberships')).toBeLessThan(out.indexOf('Attendance'));
  expect(out).toContain('contact-merge-confirm');
  const refused = renderToStaticMarkup(<MergeStepView t={t} mode={{ phase: 'READY', keep: kim, merge: kim2,
    preview: { ...p, blockers: ['SAME_PROGRAM_MEMBERSHIPS'] } }} onConfirm={() => {}} onPreview={() => {}} onCancel={() => {}}/>);
  expect(refused).toContain('Both have a current membership in the same program. End or cancel one first.');
  expect(refused).not.toContain('contact-merge-confirm');
});

it('has every phrase in en, ko and es, and the page is in the menu and route list', () => {
  const keys = Object.keys(CONTACT_DUPLICATES_COPY.en).sort();
  for (const lang of ['ko', 'es'] as const) {
    expect(Object.keys(CONTACT_DUPLICATES_COPY[lang]).sort()).toEqual(keys);
    for (const k of keys) {
      const holes = (s: string) => (s.match(/\{\w+\}/g) ?? []).sort();
      expect(holes(CONTACT_DUPLICATES_COPY[lang][k as keyof typeof CONTACT_DUPLICATES_COPY.en]), `${lang}.${k}`).toEqual(holes(CONTACT_DUPLICATES_COPY.en[k as keyof typeof CONTACT_DUPLICATES_COPY.en]));
    }
  }
  expect(SCHOOL_SHELL_NAV.flatMap((g) => g.routes.map((r) => r.href))).toContain('/staff/people/duplicates');
  const manifest = JSON.parse(readFileSync('public/manus-routes.json', 'utf8')) as { routes: { path: string }[] };
  expect(manifest.routes.map(r => r.path)).toContain('/staff/people/duplicates');
});
