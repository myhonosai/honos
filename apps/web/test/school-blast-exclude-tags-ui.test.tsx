import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { validateSaveSchoolBlast, type SchoolBlast } from '@hon/contracts';
import { BLAST_COPY } from '../src/components/school-blasts/copy';
import { blastDraftOf, blastInput, blastProblems, newBlastDraft, toggleBlastTag, type BlastDraft } from '../src/components/school-blasts/format';
import { SchoolBlastsView, type SchoolBlastsViewProps } from '../src/components/school-blasts/view';
import { id } from './account-status-fixtures';

// 0762: leave people out of a blast by tag, next to picking people by tag.
beforeEach(() => { vi.stubGlobal('window', new EventTarget()); });
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

const BLAST = id(71);
const base = (): BlastDraft => ({ ...newBlastDraft('SMS'), name: 'Open house', body: 'Hi {{first_name}}' });
const options = { ranks: [], programs: [], plans: [], tags: ['VIP', 'do-not-text', 'Adults'] };
function props(over: Partial<SchoolBlastsViewProps> = {}): SchoolBlastsViewProps {
  return { language: 'en', waiting: false, concealed: false, hasSchool: true, list: { state: 'READY', blasts: [] }, selected: null, draft: base(),
    dirty: true, problems: [], preview: null, scheduleLocal: '', scheduleValid: false, ask: null, outcome: null, locked: false, canRetry: false,
    pictures: { state: 'READY', assets: [] }, filterOptions: { state: 'READY', options }, ...over };
}

it('left-out tags are sent only when set, and the contract accepts them', () => {
  expect(blastInput(base()).audience).toEqual({ groups: ['ACTIVE_STUDENTS'], tags: [] });
  const d = { ...base(), tags: 'VIP', excludeTags: 'do-not-text, Adults' };
  expect(blastInput(d).audience).toEqual({ groups: ['ACTIVE_STUDENTS'], tags: ['VIP'], excludeTags: ['do-not-text', 'Adults'] });
  expect(blastProblems(d)).toEqual([]);
  expect(validateSaveSchoolBlast(blastInput(d)).audience.excludeTags).toEqual(['do-not-text', 'Adults']);
});

it('refuses left-out tags the server would refuse: bad spelling, repeats, more than 10, or also included', () => {
  for (const excludeTags of ['bad!', 'a, A', Array.from({ length: 11 }, (_, i) => `t${i}`).join(', ')]) {
    expect(blastProblems({ ...base(), excludeTags })).toEqual(['excludeTags']);
  }
  const both = { ...base(), tags: 'VIP', excludeTags: 'vip' };
  expect(blastProblems(both)).toEqual(['excludeTags']);
  expect(() => validateSaveSchoolBlast(blastInput(both))).toThrow();
  for (const excludeTags of [[], 'x', [''], ['a', 'A']]) {
    expect(() => validateSaveSchoolBlast({ ...blastInput(base()), audience: { groups: ['ACTIVE_STUDENTS'], tags: [], excludeTags } })).toThrow();
  }
});

it('a tag chip moves a tag between the two lists, and pressing it again takes it out', () => {
  let d = toggleBlastTag(base(), 'tags', 'VIP');
  expect([d.tags, d.excludeTags]).toEqual(['VIP', '']);
  d = toggleBlastTag(d, 'excludeTags', 'vip');
  expect([d.tags, d.excludeTags]).toEqual(['', 'vip']);
  d = toggleBlastTag(d, 'excludeTags', 'do-not-text');
  expect(d.excludeTags).toBe('vip, do-not-text');
  d = toggleBlastTag(d, 'excludeTags', 'VIP');
  expect(d.excludeTags).toBe('do-not-text');
});

it('a saved draft reopens with its left-out tags; an older draft has none', () => {
  const blast = (audience: object) => ({ blastId: BLAST, version: 2, name: 'Open house', channel: 'SMS', subject: null, body: 'Hi', audience }) as unknown as SchoolBlast;
  expect(blastDraftOf(blast({ groups: ['ALL_CONTACTS'], tags: [], excludeTags: ['do-not-text', 'Adults'] })).excludeTags).toBe('do-not-text, Adults');
  expect(blastDraftOf(blast({ groups: ['ALL_CONTACTS'], tags: ['VIP'] })).excludeTags).toBe('');
});

it('the composer shows include and leave-out tag chips plus a typed leave-out box, in every language', () => {
  const html = renderToStaticMarkup(<SchoolBlastsView {...props({ draft: { ...base(), tags: 'VIP', excludeTags: 'do-not-text' } })}/>);
  expect(html).toContain('data-testid="blast-tag-chips"');
  expect(html).toContain('data-testid="blast-exclude-tag-chips"');
  expect(html).toMatch(/data-exclude="true"[^>]*aria-pressed="true"|aria-pressed="true"[^>]*data-exclude="true"/);
  expect(html).toContain('data-field="excludeTags"');
  expect(html).toContain('value="do-not-text"');
  expect(html).toContain(BLAST_COPY.en.fieldExcludeTags);
  for (const language of ['en', 'ko', 'es'] as const) {
    const c = BLAST_COPY[language];
    expect(c.leaveOutTag && c.fieldExcludeTags && c.excludeTagsHint && c.problems.excludeTags).toBeTruthy();
  }
  const none = renderToStaticMarkup(<SchoolBlastsView {...props({ filterOptions: { state: 'READY', options: { ...options, tags: [] } } })}/>);
  expect(none).not.toContain('blast-exclude-tag-chips');
  expect(none).toContain('data-field="excludeTags"');
});
