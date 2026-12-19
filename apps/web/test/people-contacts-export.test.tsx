import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, it, vi } from 'vitest';
import { DEFAULT_EXPORT_COLUMNS, EXPORT_COLUMNS, EXPORT_MAX_ROWS, collectContacts, exportCsv, exportFileName } from '../src/components/people/contacts-export';
import { CONTACTS_EXPORT_COPY } from '../src/components/people/contacts-export-copy';
import { ContactsExport } from '../src/components/people/contacts-export-panel';
import { NO_CONTACT_FILTERS } from '../src/components/people/contacts-http';
import { PersonRecordError } from '../src/components/people/http';
import { TagError } from '../src/components/people/tags-http';
import { id, scope } from './account-status-fixtures';

// Manus gap 3 (owner 2026-12-15): export the whole filtered contact list, with a column picker.
afterEach(() => { vi.restoreAllMocks(); });
const signal = () => new AbortController().signal;
const row = (n: number, over: Record<string, unknown> = {}) => ({ personId: id(700 + n), version: 1, givenName: `Avery${n}`, familyName: 'Able', email: `a${n}@example.test`,
  phoneE164: '+15550100000', segment: 'STUDENT', planName: 'Kids monthly', planCode: null, programName: null, membershipEndsAt: '2027-01-31T08:00:00.000Z',
  membershipState: 'ACTIVE', age: 9, ranks: [{ rank: 'White', color: null }, { rank: 'Yellow', color: null }], ...over }) as never;
const page = (rows: unknown[], nextCursor: string | null) => ({ rows, nextCursor, hasMore: nextCursor !== null, counts: {} }) as never;

it('reads every page with the same filters, writes a moved contact once, then reads tags in parts of 200', async () => {
  const filters = { ...NO_CONTACT_FILTERS, segment: 'STUDENT' as const, tag: 'VIP' };
  const list = vi.fn()
    .mockResolvedValueOnce(page([row(1), row(2)], 'c1'))
    .mockResolvedValueOnce(page([row(2), row(3)], null));
  const lookup = vi.fn(async (_s: unknown, ids: readonly string[]) => new Map(ids.map(i => [i.toLowerCase(), ['VIP']] as const)));
  const progress: number[] = [];
  const result = await collectContacts({ list }, scope, filters, signal(), { tags: { lookup }, withTags: true, onProgress: n => progress.push(n) });
  expect(list).toHaveBeenCalledTimes(2);
  expect(list.mock.calls.map(c => [c[2], c[3]])).toEqual([[null, false], ['c1', false]]);
  expect(list.mock.calls.every(c => c[1] === filters)).toBe(true);
  expect(result.rows.map(r => r.givenName)).toEqual(['Avery1', 'Avery2', 'Avery3']);
  expect(progress).toEqual([2, 3]);
  expect(lookup).toHaveBeenCalledTimes(1);
  expect(result.tags?.get(id(701).toLowerCase())).toEqual(['VIP']);
  expect(result.truncated).toBe(false);
});

it('stops at the export cap and says the file was cut', async () => {
  let n = 0;
  const list = vi.fn(async () => page(Array.from({ length: 50 }, () => row(n++)), 'more'));
  const lookup = vi.fn(async () => new Map());
  const result = await collectContacts({ list }, scope, NO_CONTACT_FILTERS, signal(), { tags: { lookup }, withTags: true });
  expect(result.rows).toHaveLength(EXPORT_MAX_ROWS);
  expect(result.truncated).toBe(true);
  expect(list).toHaveBeenCalledTimes(EXPORT_MAX_ROWS / 50 + 1);
  expect(lookup).toHaveBeenCalledTimes(EXPORT_MAX_ROWS / 200);
});

it('skips tags for a role without them, does not read tags when the column is off, and stops on a list failure', async () => {
  const list = vi.fn(async () => page([row(1)], null));
  const denied = vi.fn(async () => { throw new TagError('DENIED'); });
  expect((await collectContacts({ list }, scope, NO_CONTACT_FILTERS, signal(), { tags: { lookup: denied }, withTags: true })).tags).toBeNull();
  const unused = vi.fn();
  expect((await collectContacts({ list }, scope, NO_CONTACT_FILTERS, signal(), { tags: { lookup: unused }, withTags: false })).tags).toBeNull();
  expect(unused).not.toHaveBeenCalled();
  const broken = vi.fn(async () => { throw new TagError('UNKNOWN'); });
  await expect(collectContacts({ list }, scope, NO_CONTACT_FILTERS, signal(), { tags: { lookup: broken }, withTags: true })).rejects.toBeInstanceOf(TagError);
  const failing = vi.fn(async () => { throw new PersonRecordError('DENIED'); });
  await expect(collectContacts({ list: failing }, scope, NO_CONTACT_FILTERS, signal(), { withTags: false })).rejects.toBeInstanceOf(PersonRecordError);
});

it('writes only the chosen columns in a fixed order, defuses formulas, and drops Tags when tags were not read', () => {
  const rows = [row(1), row(2, { givenName: '=HYPERLINK("x")', email: null, phoneE164: null, ranks: [], membershipEndsAt: null, age: null, segment: 'PROSPECT', planName: null })];
  const tags = new Map([[id(701).toLowerCase(), ['VIP', 'Kids']]]);
  const csv = exportCsv('en', { rows, tags, truncated: false }, new Set(['phone', 'name', 'tags', 'belt', 'age', 'ends']));
  const lines = csv.split('\r\n');
  expect(lines[0]).toBe('"Name","Belt","Membership ends","Age","Tags","Phone"');
  expect(lines[1]).toBe('"Avery1 Able","White; Yellow","2027-01-31","9","VIP; Kids","+15550100000"');
  expect(lines[2]).toBe(`"'=HYPERLINK(""x"") Able","","","","",""`);
  const noTags = exportCsv('en', { rows, tags: null, truncated: false }, new Set(['name', 'tags', 'type']));
  expect(noTags.split('\r\n')[0]).toBe('"Name","Type"');
  expect(exportCsv('es', { rows: [row(1)], tags: null, truncated: false }, new Set(['givenName', 'familyName', 'plan'])).split('\r\n'))
    .toEqual(['"Nombre","Apellido","Plan"', '"Avery1","Able","Kids monthly"']);
  expect(exportFileName(new Date(2026, 11, 5))).toBe('contacts-2026-12-05.csv');
  expect(DEFAULT_EXPORT_COLUMNS.every(c => EXPORT_COLUMNS.includes(c))).toBe(true);
});

it('shows one Export button until opened, and every column label exists in en, ko and es', () => {
  const html = renderToStaticMarkup(<ContactsExport language="en" filters={NO_CONTACT_FILTERS} total={12} exporter={{ scope, api: { list: vi.fn() } }}/>);
  expect(html).toContain('data-testid="contacts-export-open"'); expect(html).toContain('>Export<');
  for (const lang of ['en', 'ko', 'es'] as const) {
    const copy = CONTACTS_EXPORT_COPY[lang];
    expect(Object.keys(copy).sort()).toEqual(Object.keys(CONTACTS_EXPORT_COPY.en).sort());
    for (const c of EXPORT_COLUMNS) expect(copy[`col_${c}`]).toBeTruthy();
    expect(new Set(EXPORT_COLUMNS.map(c => copy[`col_${c}`])).size).toBe(EXPORT_COLUMNS.length);
  }
});
