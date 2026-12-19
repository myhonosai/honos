import React from 'react';
import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { SCHOOL_SHELL_NAV } from '../src/components/school-shell/catalog';
import { ContactFieldError, contactFieldsApi, keepContactFieldForRetry } from '../src/components/contact-fields/http';
import { CONTACT_FIELDS_COPY, contactFieldsText } from '../src/components/contact-fields/copy';
import { ContactFieldsView, contactFieldBody, fieldDraftFor, freeFieldKey, type ContactFieldsViewProps } from '../src/components/contact-fields/contact-fields-settings';
import { ContactCustomFieldsView, cardRows, changedValues, type ContactCustomFieldsViewProps } from '../src/components/contact-fields/contact-custom-fields';
import { id } from './account-status-fixtures';

// 0793: contact custom fields: Settings › Contact fields, and the More details panel on the contact card.
beforeEach(() => { vi.stubGlobal('window', new EventTarget()); });
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

const org = id(1), school = id(2), person = id(3), shirtId = id(40), dateId = id(41), oldId = id(42), key = id(77), scope = { organizationId: org, schoolId: school };
const meta = { requestId: id(5), correlationId: id(5) };
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const stub = (response: Response) => { const f = vi.fn(async () => response); vi.stubGlobal('fetch', f); return f; };
const signal = () => new AbortController().signal;
const fails = async (p: Promise<unknown>) => { try { await p; } catch (e) { return e as ContactFieldError; } throw new Error('expected a failure'); };
const shirt = { fieldId: shirtId, key: 'shirt_size', label: 'Shirt size', kind: 'CHOICE', choices: ['S', 'M', 'L'], position: 1, archived: false, version: 2 };
const start = { fieldId: dateId, key: 'start_date', label: 'Start date', kind: 'DATE', choices: [], position: 2, archived: false, version: 1 };
const old = { fieldId: oldId, key: 'photo_ok', label: 'Photo OK', kind: 'YES_NO', choices: [], position: 3, archived: true, version: 3 };
const list = (over: Record<string, unknown> = {}) => ({ fields: [shirt, start, old], canEdit: true, ...over });
const values = (over: Record<string, unknown> = {}) => ({ personId: person, version: 4, values: [{ fieldId: shirtId, key: 'shirt_size', value: 'M' }], ...over });

it('reads fields and values as plain same-origin GETs, with no key and no x-hon header', async () => {
  const f = stub(json({ data: list(), meta }));
  await expect(contactFieldsApi.list(scope, signal())).resolves.toMatchObject({ canEdit: true, fields: [{ key: 'shirt_size' }, { key: 'start_date' }, { key: 'photo_ok' }] });
  const [path, init] = f.mock.calls[0] as unknown as [string, RequestInit];
  expect(path).toBe(`/api/v1/organizations/${org}/schools/${school}/contact-fields`);
  expect(init).toMatchObject({ method: 'GET', credentials: 'same-origin', mode: 'same-origin', cache: 'no-store', redirect: 'error' });
  expect(Object.keys(init.headers as object).some(k => /^x-hon|idempotency/i.test(k))).toBe(false);
  const g = stub(json({ data: values(), meta }));
  await expect(contactFieldsApi.values(scope, person, signal())).resolves.toMatchObject({ version: 4 });
  expect((g.mock.calls[0] as unknown as [string])[0]).toBe(`/api/v1/organizations/${org}/schools/${school}/contacts/${person}/field-values`);
  stub(json({ data: values({ personId: id(9) }), meta }));
  expect((await fails(contactFieldsApi.values(scope, person, signal()))).kind).toBe('UNKNOWN');
  stub(json({ data: list({ fields: [{ ...shirt, kind: 'TEXT' }] }), meta }));
  expect((await fails(contactFieldsApi.list(scope, signal()))).kind).toBe('UNKNOWN');
});

it('each change sends its own human command and the caller key, and verifies the receipt', async () => {
  const input = { fieldId: null, expectedVersion: 0, key: 'shirt_size', label: 'Shirt size', kind: 'CHOICE' as const, choices: ['S', 'M', 'L'], position: 1, archived: false };
  const f = stub(json({ data: { ...shirt, version: 1 }, meta: { ...meta, replayed: false } }, 201));
  await contactFieldsApi.save(scope, input, key, signal(), () => true);
  const [path, init] = f.mock.calls[0] as unknown as [string, RequestInit];
  expect(path).toBe(`/api/v1/organizations/${org}/schools/${school}/contact-fields`);
  expect(init).toMatchObject({ method: 'POST', headers: { 'Idempotency-Key': key, 'X-HON-Human-Command': 'people.contact_field.save' } });
  expect(JSON.parse(String(init.body))).toEqual(input);
  stub(json({ data: { ...shirt, key: 'other' }, meta }, 201));
  expect((await fails(contactFieldsApi.save(scope, input, key, signal(), () => true))).kind).toBe('UNKNOWN');
  const g = stub(json({ data: { personId: person, version: 5, changed: ['shirt_size', 'start_date'] }, meta }, 201));
  await contactFieldsApi.setValues(scope, person, 4, { shirt_size: 'L', start_date: null }, key, signal(), () => true);
  const [vpath, vinit] = g.mock.calls[0] as unknown as [string, RequestInit];
  expect(vpath).toBe(`/api/v1/organizations/${org}/schools/${school}/contacts/${person}/field-values`);
  expect(vinit).toMatchObject({ method: 'POST', headers: { 'Idempotency-Key': key, 'X-HON-Human-Command': 'people.contact_field.values' } });
  expect(JSON.parse(String(vinit.body))).toEqual({ version: 4, values: { shirt_size: 'L', start_date: null } });
  const none = vi.fn(); vi.stubGlobal('fetch', none);
  expect((await fails(contactFieldsApi.setValues(scope, person, 4, {}, key, signal(), () => true))).kind).toBe('INVALID');
  expect((await fails(contactFieldsApi.save(scope, { ...input, kind: 'TEXT' }, key, signal(), () => true))).kind).toBe('INVALID');
  expect(none).not.toHaveBeenCalled();
});

it('maps every refusal to one kind, and keeps the key only when the outcome is unknown or busy', async () => {
  for (const [status, code, kind] of [[403, 'SCHOOL_CONTACTS_FORBIDDEN', 'DENIED'], [404, 'CONTACT_FIELD_NOT_FOUND', 'MISSING'], [409, 'CONTACT_FIELD_KEY_TAKEN', 'KEY_TAKEN'],
    [409, 'CONTACT_FIELD_LABEL_TAKEN', 'LABEL_TAKEN'], [409, 'CONTACT_FIELD_VERSION_CONFLICT', 'STALE'], [409, 'SCHOOL_CONTACT_VERSION_CONFLICT', 'STALE'],
    [409, 'CONTACT_FIELD_CHOICE_IN_USE', 'CHOICE_IN_USE'], [409, 'CONTACT_FIELDS_FULL', 'FULL'], [409, 'SCHOOL_CONTACT_CONFLICT', 'BUSY'], [400, 'VALIDATION_FAILED', 'INVALID'],
    [503, 'SCHOOL_CONTACTS_UNAVAILABLE', 'UNKNOWN']] as const) {
    stub(json({ code }, status));
    expect((await fails(contactFieldsApi.setValues(scope, person, 4, { shirt_size: 'L' }, key, signal(), () => true))).kind, code).toBe(kind);
  }
  stub(json({ code: 'CONTACT_FIELD_VALUE_INVALID', key: 'shirt_size' }, 400));
  const e = await fails(contactFieldsApi.setValues(scope, person, 4, { shirt_size: 'L' }, key, signal(), () => true));
  expect([e.kind, e.fieldKey]).toEqual(['VALUE', 'shirt_size']);
  expect(keepContactFieldForRetry(new ContactFieldError('UNKNOWN'))).toBe(true);
  expect(keepContactFieldForRetry(new ContactFieldError('BUSY'))).toBe(true);
  expect(keepContactFieldForRetry(new ContactFieldError('STALE'))).toBe(false);
  expect(keepContactFieldForRetry(new Error('network'))).toBe(true);
});

it('the form body: a free key from the label, kind and key kept on edit, choices one per line, retire and restore', () => {
  const read = list() as never;
  expect(freeFieldKey('Shirt Size!', read)).toBe('shirt_size_2');
  expect(freeFieldKey('Belt goal', read)).toBe('belt_goal');
  expect(freeFieldKey('2nd school', read)).toBe('nd_school');
  expect(contactFieldBody({ kind: 'create' }, { label: ' Belt goal ', kind: 'CHOICE', choices: 'Black\n\n Brown \n', position: '3' }, read))
    .toEqual({ fieldId: null, expectedVersion: 0, key: 'belt_goal', label: 'Belt goal', kind: 'CHOICE', choices: ['Black', 'Brown'], position: 3, archived: false });
  expect(contactFieldBody({ kind: 'edit', fieldId: shirtId }, { label: 'Uniform size', kind: 'TEXT', choices: 'S\nM\nL\nXL', position: '1' }, read))
    .toMatchObject({ fieldId: shirtId, expectedVersion: 2, key: 'shirt_size', kind: 'CHOICE', choices: ['S', 'M', 'L', 'XL'] });
  expect(contactFieldBody({ kind: 'edit', fieldId: shirtId }, fieldDraftFor(shirt as never, read), read, true)).toMatchObject({ archived: true, expectedVersion: 2 });
  expect(contactFieldBody({ kind: 'edit', fieldId: oldId }, fieldDraftFor(old as never, read), read, false)).toMatchObject({ archived: false, kind: 'YES_NO', choices: [] });
  for (const draft of [{ label: '', kind: 'TEXT', choices: '', position: '1' }, { label: 'X', kind: 'CHOICE', choices: '', position: '1' }, { label: 'X', kind: 'TEXT', choices: '', position: '31' },
    { label: 'X', kind: 'TEXT', choices: '', position: 'one' }, { label: '{{x}}', kind: 'TEXT', choices: '', position: '1' }] as const) {
    expect(() => contactFieldBody({ kind: 'create' }, draft, read), JSON.stringify(draft)).toThrow(ContactFieldError);
  }
  expect(() => contactFieldBody({ kind: 'edit', fieldId: id(99) }, fieldDraftFor(null, read), read)).toThrow(ContactFieldError);
  expect(fieldDraftFor(null, read).position).toBe('3');
});

const props = (over: Partial<ContactFieldsViewProps> = {}): ContactFieldsViewProps => ({ language: 'en', waiting: false, concealed: false, hasSchool: true,
  list: { state: 'READY', read: list() as never }, form: null, outcome: null, locked: false, canRetry: false, ...over });

it('settings page: active fields with edit and retire, retired fields to restore, read-only for people.read, and the form', () => {
  const html = renderToStaticMarkup(<ContactFieldsView {...props()}/>);
  expect(html).toContain('Shirt size'); expect(html).toContain('S, M, L'); expect(html).toContain('Retired fields'); expect(html).toContain('Restore');
  expect(html.match(/data-testid="field-row"/g)).toHaveLength(3);
  expect(html).toContain('New field'); expect(html).toContain('Retire');
  const reader = renderToStaticMarkup(<ContactFieldsView {...props({ list: { state: 'READY', read: list({ canEdit: false }) as never } })}/>);
  expect(reader).toContain('Changing them needs the people update permission'); expect(reader).not.toContain('New field'); expect(reader).not.toContain('>Retire<');
  const form = renderToStaticMarkup(<ContactFieldsView {...props({ form: { kind: 'edit', fieldId: shirtId } })}/>);
  expect(form).toContain('data-testid="field-form"'); expect(form).toContain('The kind cannot change'); expect(form).toContain('S\nM\nL');
  expect(form).not.toContain('name="kind"');
  expect(renderToStaticMarkup(<ContactFieldsView {...props({ form: { kind: 'create' } })}/>)).toContain('name="kind"');
  expect(renderToStaticMarkup(<ContactFieldsView {...props({ outcome: { kind: 'CHOICE_IN_USE' } })}/>)).toContain('still used by a contact');
  expect(renderToStaticMarkup(<ContactFieldsView {...props({ outcome: { kind: 'UNKNOWN' }, canRetry: true, locked: true })}/>)).toContain('Try again');
  expect(renderToStaticMarkup(<ContactFieldsView {...props({ concealed: true })}/>)).not.toContain('Shirt size');
  expect(renderToStaticMarkup(<ContactFieldsView {...props({ list: { state: 'DENIED' } })}/>)).toContain('people read permission');
  const full = list({ fields: Array.from({ length: 30 }, (_, i) => ({ ...start, fieldId: id(100 + i), key: `f${i}`, label: `Field ${i}`, position: i + 1 })) });
  expect(renderToStaticMarkup(<ContactFieldsView {...props({ list: { state: 'READY', read: full as never } })}/>)).toMatch(/<button[^>]*disabled=""[^>]*>New field/);
});

const ready = (over: { fields?: Record<string, unknown>; values?: Record<string, unknown> } = {}) =>
  ({ state: 'READY', fields: list(over.fields) as never, values: values(over.values) as never }) as const;
const cardProps = (over: Partial<ContactCustomFieldsViewProps> = {}): ContactCustomFieldsViewProps => ({ language: 'en', read: ready(), editing: false, outcome: null,
  locked: false, canRetry: false, settingsHref: '/staff/settings/contact-fields', ...over });

it('card panel: active fields in order with values, Not set for empty, retired hidden; edit inputs fit each kind', () => {
  expect(cardRows(ready()).map((r) => `${r.field.key}=${r.value}`)).toEqual(['shirt_size=M', 'start_date=']);
  const html = renderToStaticMarkup(<ContactCustomFieldsView {...cardProps()}/>);
  expect(html).toContain('More details'); expect(html).toContain('Shirt size'); expect(html).toContain('Not set'); expect(html).not.toContain('Photo OK');
  expect(html).toContain('Edit details');
  expect(renderToStaticMarkup(<ContactCustomFieldsView {...cardProps({ read: ready({ fields: { canEdit: false } }) })}/>)).not.toContain('Edit details');
  const edit = renderToStaticMarkup(<ContactCustomFieldsView {...cardProps({ editing: true })}/>);
  expect(edit).toContain('<select name="shirt_size"'); expect(edit).toContain('type="date"'); expect(edit).toContain('<option value="M" selected="">M</option>');
  const empty = renderToStaticMarkup(<ContactCustomFieldsView {...cardProps({ read: ready({ fields: { fields: [] } }) })}/>);
  expect(empty).toContain('No contact fields set up yet'); expect(empty).toContain('href="/staff/settings/contact-fields"');
  expect(renderToStaticMarkup(<ContactCustomFieldsView {...cardProps({ outcome: { kind: 'VALUE', label: 'Start date' } })}/>)).toContain('Start date: check this value.');
  expect(renderToStaticMarkup(<ContactCustomFieldsView {...cardProps({ read: { state: 'UNAVAILABLE' } })}/>)).toContain('not available');
});

it('card save sends only what changed, a cleared box as null, and refuses a value that does not fit', () => {
  const rows = cardRows(ready());
  expect(changedValues(rows, {})).toEqual({});
  expect(changedValues(rows, { shirt_size: 'M', start_date: '2026-09-01' })).toEqual({ start_date: '2026-09-01' });
  expect(changedValues(rows, { shirt_size: '' })).toEqual({ shirt_size: null });
  const bad = (() => { try { changedValues(rows, { start_date: '2026-02-30' }); } catch (e) { return e as ContactFieldError; } return null; })();
  expect([bad?.kind, bad?.fieldKey]).toEqual(['VALUE', 'start_date']);
  expect(() => changedValues(rows, { shirt_size: 'XL' })).toThrow(ContactFieldError);
});

it('Contact fields is in the settings nav and route list, and every wording key has the same {placeholders} in all three languages', () => {
  expect(SCHOOL_SHELL_NAV.flatMap((g) => g.routes.map((r) => r.href))).toContain('/staff/settings/contact-fields');
  const manifest = JSON.parse(readFileSync('public/manus-routes.json', 'utf8')) as { routes: { path: string }[] };
  expect(manifest.routes.filter((r) => r.path === '/staff/settings/contact-fields')).toHaveLength(1);
  const vars = (text: string) => [...text.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort().join(',');
  const keys = Object.keys(CONTACT_FIELDS_COPY.en) as (keyof typeof CONTACT_FIELDS_COPY.en)[];
  for (const lang of ['ko', 'es'] as const) {
    expect(Object.keys(CONTACT_FIELDS_COPY[lang]).sort()).toEqual([...keys].sort());
    for (const k of keys) expect(vars(CONTACT_FIELDS_COPY[lang][k]), `${lang}.${k}`).toBe(vars(CONTACT_FIELDS_COPY.en[k]));
  }
  expect(contactFieldsText('fr', 'cardTitle')).toBe('More details');
});

it('the card panel re-reads the card after a save (its version went up), so the next name or phone edit is not refused', async () => {
  const { contactDetailsPanel } = await import('../src/components/people/people');
  const onReload = () => {};
  const el = contactDetailsPanel(scope, person, 'en', onReload) as React.ReactElement<{ onSaved: () => void; personId: string; scope: unknown }>;
  expect(el.props.onSaved).toBe(onReload);
  expect(el.props.personId).toBe(person);
  expect(el.props.scope).toEqual(scope);
});
