import React from 'react';
import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { verifySchoolContactCard } from '@hon/contracts';
import { ContactsTable, contactsCsv } from '../src/components/people/contacts-table';
import { CONTACTS_TABLE_COPY } from '../src/components/people/contacts-table-copy';
import { cardPlanName, csvCell, readablePlanCode, rowPlanLabel } from '../src/components/people/plan-label';
import { TagError, bulkTag, tagOk, tagsApi } from '../src/components/people/tags-http';
import { CardTagsView } from '../src/components/people/card-tags';
import { ContactCard } from '../src/components/people/contact-card';
import { id, scope } from './account-status-fixtures';

// Owner audit 2026-12-03: contacts as a table with select-many tag actions, tags on the card, and no false "No plan on file".
beforeEach(() => { vi.stubGlobal('window', new EventTarget()); });
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const stub = (...answers: Response[]) => { const fetch = vi.fn(async () => answers.shift()!); vi.stubGlobal('fetch', fetch); return fetch; };
const signal = () => new AbortController().signal;
const row = (n: number, over: Record<string, unknown> = {}) => ({ personId: id(500 + n), version: 1, givenName: `Avery${n}`, familyName: 'Able', email: `a${n}@example.test`,
  phoneE164: '+15550100000', segment: 'STUDENT', planName: null, planCode: 'DEMO_KIDS_KARATE', programName: 'Kids', membershipEndsAt: null, membershipState: 'ACTIVE',
  age: 9, ranks: [{ rank: 'White', color: '#ffffff' }], ...over }) as never;

it('never says "No plan on file" for a membership that only has a plan code', () => {
  expect(readablePlanCode('DEMO_KIDS_KARATE')).toBe('Kids Karate');
  expect(readablePlanCode('TEENS_12_MONTH')).toBe('Teens 12 Month');
  expect(readablePlanCode(null)).toBeNull();
  expect(rowPlanLabel({ planName: 'Kids monthly', planCode: 'X', programName: 'Little Tigers' })).toBe('Kids monthly · Little Tigers');
  expect(rowPlanLabel({ planName: null, planCode: 'DEMO_TEENS_ADULTS', programName: null })).toBe('Teens Adults');
  expect(rowPlanLabel({ planName: null, planCode: null, programName: null })).toBeNull();
  expect(rowPlanLabel({ planName: null, planCode: 'DEMO_KIDS_KARATE', programName: 'Kids Karate' })).toBe('Kids Karate');
  const card = (over: Record<string, unknown>) => ({ overview: { segment: 'STUDENT', planName: null, programName: null, membershipEndsAt: null, ranks: [], openLead: false },
    membership: { allowed: true, items: [{ membershipId: id(1), state: 'EXPIRED', planCode: 'OLD', planName: 'Old plan', startedAt: null, endsAt: null },
      { membershipId: id(2), state: 'ACTIVE', planCode: 'DEMO_LITTLE_DRAGONS', planName: null, startedAt: null, endsAt: null }] }, ...over }) as never;
  expect(cardPlanName(card({}))).toBe('Little Dragons');
  expect(cardPlanName(card({ membership: { allowed: false } }))).toBeNull();
});

it('the card Overview shows the membership plan, or "Membership on file", instead of contradicting the Timeline', () => {
  const body = { generatedAt: '2026-11-15T10:00:00.000Z',
    person: { personId: id(410), version: 1, givenName: 'Chris', familyName: 'Bennett', email: null, phoneE164: null, createdAt: '2026-08-01T10:00:00.000Z' },
    overview: { segment: 'STUDENT', planName: null, programName: null, membershipEndsAt: null, ranks: [], openLead: false },
    family: { allowed: false }, appointments: { allowed: false }, tasks: { allowed: false },
    membership: { allowed: true, items: [{ membershipId: id(411), state: 'ACTIVE', planCode: 'DEMO_KIDS_KARATE', planName: null, startedAt: '2026-09-19T07:00:00.000Z', endsAt: null }] },
    billing: { allowed: false }, messages: { allowed: false }, timeline: [] };
  const render = (b: unknown, tagsSlot?: () => React.ReactNode) =>
    renderToStaticMarkup(<ContactCard language="en" card={{ state: 'READY', card: verifySchoolContactCard(b, id(410)) }} initialTab="overview" tagsSlot={tagsSlot}/>);
  const shown = render(body);
  expect(shown).toContain('Kids Karate'); expect(shown).not.toContain('No plan on file');
  expect(render({ ...body, membership: { allowed: false } })).toContain('Membership on file');
  expect(render({ ...body, overview: { ...body.overview, segment: 'PROSPECT' }, membership: { allowed: true, items: [] } })).toContain('No plan on file');
  expect(render(body, () => <p>tags here</p>)).toContain('tags here');
  // 0793: More details (custom fields) sits under the tags on the Overview.
  const withDetails = renderToStaticMarkup(<ContactCard language="en" card={{ state: 'READY', card: verifySchoolContactCard(body, id(410)) }} initialTab="overview"
    tagsSlot={() => <p>tags here</p>} detailsSlot={() => <p>more details here</p>}/>);
  expect(withDetails.indexOf('more details here')).toBeGreaterThan(withDetails.indexOf('tags here'));
});

it('lists contacts as a table with a checkbox per row, select all, and tags only when they were read', () => {
  const html = renderToStaticMarkup(<ContactsTable language="en" rows={[row(1), row(2, { segment: 'PROSPECT', planCode: null, programName: null, ranks: [] })]}
    selectedId={id(501)} noEmail="No email" noPhone="No phone"/>);
  expect(html).toContain('data-testid="contacts-table"'); expect(html).toContain('aria-label="Select all shown"');
  expect(html).toContain('aria-label="Select Avery1 Able"'); expect(html).toMatch(/aria-current="true"[^>]*data-segment="STUDENT"/);
  expect(html).toContain('Kids Karate · Kids'); expect(html).toContain('a1@example.test'); expect(html).toContain('+15550100000');
  expect(html).not.toContain('>Tags<'); expect(html).not.toContain('contacts-bulk');
});

it('exports the chosen rows as CSV with formula signs defused and phone numbers kept', () => {
  const csv = contactsCsv('en', [row(1, { givenName: '=HYPERLINK("x")' }), row(2)], new Map([[id(502), ['VIP', 'Belt test']]]));
  const lines = csv.split('\r\n');
  expect(lines[0]).toBe('"Name","Type","Plan","Belt","Membership ends","Tags","Email","Phone"');
  expect(lines[1]).toContain(`"'=HYPERLINK(""x"") Able"`); expect(lines[1]).toContain('"+15550100000"');
  expect(lines[2]).toContain('"VIP; Belt test"');
  expect(csvCell('-1')).toBe(`"'-1"`); expect(csvCell(null)).toBe('""');
  expect(contactsCsv('en', [row(1)], null).split('\r\n')[0]).not.toContain('Tags');
});

it('reads, adds and removes tags through the existing commands with the right headers', async () => {
  const fetch = stub(json({ data: { people: [{ personId: id(501), tags: ['VIP'] }] }, meta: {} }),
    json({ data: { personId: id(501), tags: [{ tag: 'VIP', tagKey: 'vip', addedSource: 'HUMAN_UI', addedAt: '2026-12-03T05:00:00.000Z' }] }, meta: {} }),
    json({ data: { personId: id(501), tags: [{ tag: 'VIP', tagKey: 'vip', addedSource: 'HUMAN_UI', addedAt: '2026-12-03T05:00:00.000Z' }], changed: true }, meta: {} }),
    json({ data: { personId: id(501), tags: [], changed: true }, meta: {} }));
  const map = await tagsApi.lookup(scope, [id(501), id(501)], signal());
  expect(map.get(id(501))).toEqual(['VIP']);
  const [lookupPath, lookupInit] = fetch.mock.calls[0] as unknown as [string, RequestInit];
  expect(lookupPath).toBe(`/api/v1/organizations/${scope.organizationId}/schools/${scope.schoolId}/contact-tags/lookup`);
  expect(lookupInit.headers).toMatchObject({ 'X-HON-Human-Command': 'contact.tag.lookup' }); expect(lookupInit.headers).not.toHaveProperty('Idempotency-Key');
  expect(JSON.parse(String(lookupInit.body))).toEqual({ personIds: [id(501)] });
  expect((await tagsApi.person(scope, id(501), signal())).tags[0]!.tag).toBe('VIP');
  expect((fetch.mock.calls[1] as unknown as [string, RequestInit])[1].method).toBe('GET');
  await tagsApi.change(scope, id(501), ' VIP ', true);
  const [addPath, addInit] = fetch.mock.calls[2] as unknown as [string, RequestInit];
  expect(addPath).toBe(`/api/v1/organizations/${scope.organizationId}/schools/${scope.schoolId}/people/${id(501)}/tags`);
  expect(addInit.headers).toMatchObject({ 'X-HON-Human-Command': 'contact.tag.add', 'Idempotency-Key': expect.stringMatching(/^[0-9a-f-]{36}$/) });
  expect(JSON.parse(String(addInit.body))).toEqual({ tag: 'VIP' });
  await tagsApi.change(scope, id(501), 'VIP', false);
  expect((fetch.mock.calls[3] as unknown as [string])[0]).toMatch(/\/tags\/remove$/);
  expect((fetch.mock.calls[3] as unknown as [string, RequestInit])[1].headers).toMatchObject({ 'X-HON-Human-Command': 'contact.tag.remove' });
});

it('refuses answers about someone else, and maps denied, limit and bad tags', async () => {
  stub(json({ data: { people: [{ personId: id(999), tags: [] }] }, meta: {} }));
  await expect(tagsApi.lookup(scope, [id(501)], signal())).rejects.toMatchObject({ kind: 'UNKNOWN' });
  stub(json({ data: { personId: id(999), tags: [], changed: true }, meta: {} }));
  await expect(tagsApi.change(scope, id(501), 'VIP', true)).rejects.toMatchObject({ kind: 'UNKNOWN' });
  stub(json({ code: 'AUTOMATION_FORBIDDEN' }, 403));
  await expect(tagsApi.person(scope, id(501), signal())).rejects.toMatchObject({ kind: 'DENIED' });
  stub(json({ code: 'CONTACT_TAG_LIMIT_REACHED' }, 422));
  await expect(tagsApi.change(scope, id(501), 'VIP', true)).rejects.toMatchObject({ kind: 'LIMIT' });
  const fetch = stub();
  await expect(tagsApi.change(scope, id(501), 'no;way', true)).rejects.toMatchObject({ kind: 'INVALID' });
  expect(fetch).not.toHaveBeenCalled();
  expect(await tagsApi.lookup(scope, [], signal())).toEqual(new Map());
  expect(tagOk(' Belt test ')).toBe(true); expect(tagOk('x'.repeat(41))).toBe(false); expect(tagOk('')).toBe(false);
});

it('tags many contacts one at a time, counts the results, and stops at a denial', async () => {
  const seen: string[] = [];
  const ok = { change: vi.fn(async (_s: unknown, personId: string) => { seen.push(personId);
    return { personId, tags: [{ tag: 'VIP', tagKey: 'vip', addedSource: 'HUMAN_UI' as const, addedAt: '2026-12-03T05:00:00.000Z' }], changed: personId !== id(2) }; }) };
  const progress: number[] = [];
  const done = await bulkTag(ok, scope, [id(1), id(2), id(3)], 'VIP', true, n => progress.push(n));
  expect(done).toMatchObject({ changed: 2, same: 1, failed: 0, denied: false }); expect(seen).toEqual([id(1), id(2), id(3)]); expect(progress).toEqual([1, 2, 3]);
  expect(done.tags.get(id(3))).toEqual(['VIP']);
  let calls = 0;
  const denied = { change: vi.fn(async () => { calls++; if (calls === 2) throw new TagError('DENIED'); return { personId: id(1), tags: [], changed: true }; }) };
  expect(await bulkTag(denied, scope, [id(1), id(2), id(3), id(4)], 'VIP', false)).toMatchObject({ changed: 1, failed: 3, denied: true });
  expect(denied.change).toHaveBeenCalledTimes(2);
  const flaky = { change: vi.fn(async (_s: unknown, p: string) => { if (p === id(2)) throw new TagError('UNKNOWN'); return { personId: p, tags: [], changed: true }; }) };
  expect(await bulkTag(flaky, scope, [id(1), id(2), id(3)], 'VIP', true)).toMatchObject({ changed: 2, failed: 1, denied: false });
});

it('the card shows tags with remove buttons and an Add box only when allowed', () => {
  const tags = [{ tag: 'VIP', tagKey: 'vip', addedSource: 'HUMAN_UI' as const, addedAt: '2026-12-03T05:00:00.000Z' },
    { tag: 'Trial no-show', tagKey: 'trial no-show', addedSource: 'AUTOMATION' as const, addedAt: '2026-12-03T05:00:00.000Z' }];
  const manage = renderToStaticMarkup(<CardTagsView language="en" state={{ state: 'READY', tags }} onAdd={() => {}} onRemove={() => {}}/>);
  expect(manage).toContain('aria-label="Remove tag VIP"'); expect(manage).toContain('title="added by an automation"'); expect(manage).toContain('>Add</button>');
  const read = renderToStaticMarkup(<CardTagsView language="en" state={{ state: 'READY', tags }}/>);
  expect(read).not.toContain('Remove tag'); expect(read).not.toContain('>Add</button>');
  expect(renderToStaticMarkup(<CardTagsView language="ko" state={{ state: 'READY', tags: [] }}/>)).toContain('아직 태그가 없습니다.');
});

it('has the same wording keys in every language', () => {
  const keys = Object.keys(CONTACTS_TABLE_COPY.en).sort();
  expect(Object.keys(CONTACTS_TABLE_COPY.ko).sort()).toEqual(keys); expect(Object.keys(CONTACTS_TABLE_COPY.es).sort()).toEqual(keys);
});

it('the lead board and Contacts use the whole page width through one shell rule', () => {
  const shell = readFileSync(new URL('../src/components/school-shell/shell.module.css', import.meta.url), 'utf8');
  expect(shell).toContain(".main:has([data-hon-page-width='full']) { max-width: none; }");
  for (const file of ['../src/components/lead-pipeline/view.tsx', '../src/components/people/view.tsx'])
    expect(readFileSync(new URL(file, import.meta.url), 'utf8')).toContain('data-hon-page-width="full"');
  expect(readFileSync(new URL('../src/components/people/people.module.css', import.meta.url), 'utf8')).not.toMatch(/\.people \{[^}]*max-width: 1080px/);
});
