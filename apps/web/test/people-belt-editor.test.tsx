import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, it, vi } from 'vitest';
import type { RankSetupProgram, RankSetupRank } from '@hon/contracts';
import { BeltView, beltRows, beltText, type BeltRead } from '../src/components/people/belt-editor';
import { DetailsCard } from '../src/components/people/profile-details';
import { pickerApi } from '../src/components/school-pickers/http';
import { id, scope } from './account-status-fixtures';

// David, 2026-12-11: "i made rank but can't edit rank on contact card".
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

const meta = { requestId: id(5), correlationId: id(5), limit: 50 };
const tkd = id(70), kick = id(71), student = id(72), person = id(73), enrollment = id(74);
const rank = (n: number, name: string): RankSetupRank => ({ id: id(80 + n), name, color: null, order: n, version: 1, classes: 0, days: 0, students: 0, requirements: [], stripes: 0, stripeColor: null } as RankSetupRank);
const program = (pid: string, name: string, ranks: RankSetupRank[]): RankSetupProgram => ({ id: pid, name, version: 1, ranks });
const programs = [program(tkd, 'Taekwondo', [rank(1, 'White belt'), rank(2, 'White belt, 1 stripe'), rank(3, 'Yellow belt')]), program(kick, 'Kickboxing', [rank(4, 'Level 1')])];
const ready = (placed: boolean, over: Partial<Extract<BeltRead, { state: 'READY' }>> = {}): Extract<BeltRead, { state: 'READY' }> => ({ state: 'READY',
  student: { studentProfileId: student, givenName: 'Mateo', familyName: 'Rivera' }, programs,
  placements: placed ? [{ enrollmentId: enrollment, programId: tkd, studentProfileId: student, givenName: 'Mateo', familyName: 'Rivera', currentRankId: id(81), version: 3 },
    { enrollmentId: id(75), programId: kick, studentProfileId: id(99), givenName: 'Other', familyName: 'Kid', currentRankId: null, version: 1 }] : [], ...over });
const view = (read: BeltRead, extra: Partial<React.ComponentProps<typeof BeltView>> = {}) =>
  renderToStaticMarkup(<BeltView language="en" read={read} busy={false} notice={null} picks={{}} addProgram="" addRank="" {...extra}/>);

it('splits the programs into the ones this student is in and the ones they can be added to; other students never count', () => {
  const rows = beltRows(ready(true));
  expect(rows.placed.map(r => [r.program.name, r.placement.enrollmentId])).toEqual([['Taekwondo', enrollment]]);
  expect(rows.open.map(p => p.name)).toEqual(['Kickboxing']);
  expect(beltRows(ready(false)).open.map(p => p.name)).toEqual(['Taekwondo', 'Kickboxing']);
});

it('shows the current belt with every belt of the program to pick from, and Save stays off until the belt changes', () => {
  const html = view(ready(true));
  expect(html).toContain('Belt in Taekwondo');
  expect(html).toMatch(/<option value="[^"]+" selected="">White belt<\/option>/);
  expect(html).toContain('White belt, 1 stripe');
  expect(html).toMatch(/<button type="button"[^>]*disabled=""[^>]*>Save belt<\/button>/);
  expect(view(ready(true), { picks: { [enrollment]: id(83) } })).toMatch(/<button type="button" class="[^"]*">Save belt<\/button>/);
  // Not yet in Kickboxing: it can be added with the belt they wear today.
  expect(html).toContain('Add to a program'); expect(html).toContain('>Kickboxing<'); expect(html).toContain('Belt they wear today');
});

it('says plainly why there is nothing to change', () => {
  expect(view({ state: 'NOT_STUDENT' })).toContain(beltText('en', 'notStudent'));
  expect(view({ state: 'DENIED' })).toContain(beltText('en', 'denied'));
  expect(view({ state: 'UNAVAILABLE' }, { onReload: () => {} })).toContain('>Try again<');
  expect(view(ready(true, { programs: [] }))).toContain('href="/staff/curriculum/ranks"');
  expect(view(ready(true, { placements: null }))).toContain(beltText('en', 'noProgress'));
  expect(view(ready(true), { notice: { tone: 'ok', text: 'Belt saved: Yellow belt.' } })).toContain('Belt saved: Yellow belt.');
  for (const language of ['ko', 'es']) expect(beltText(language, 'save')).not.toBe(beltText('en', 'save'));
});

it('sits in Edit profile under Program and rank', () => {
  const html = renderToStaticMarkup(<DetailsCard language="en" canEdit read={{ state: 'LOADING' }} draft={null} primary={{ email: null, phoneE164: null }}
    standing={{ programName: null, ranks: [] }} belt={<p>BELT</p>} outcome={null} locked={false} canRetry={false}/>);
  expect(html.indexOf('details-standing')).toBeLessThan(html.indexOf('BELT'));
});

it('finds the open contact\'s student profile by person id under the curriculum list', async () => {
  const f = vi.fn(async () => new Response(JSON.stringify({ data: [{ studentProfileId: student, givenName: 'Mateo', familyName: 'Rivera' }], meta }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
  vi.stubGlobal('fetch', f);
  await expect(pickerApi.studentOfPerson(scope, person.toUpperCase(), AbortSignal.timeout(1000))).resolves.toEqual({ studentProfileId: student, givenName: 'Mateo', familyName: 'Rivera' });
  const url = String((f.mock.calls[0] as unknown as [string])[0]);
  expect(url).toContain('/pickers/students?for=curriculum&person=' + person.toLowerCase());
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ data: [], meta }), { status: 200, headers: { 'Content-Type': 'application/json' } })));
  await expect(pickerApi.studentOfPerson(scope, person, AbortSignal.timeout(1000))).resolves.toBeNull();
  await expect(pickerApi.studentOfPerson(scope, 'nope', AbortSignal.timeout(1000))).rejects.toThrow();
});
