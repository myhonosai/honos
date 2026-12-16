import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CalendarSettings, ManagedProgram } from '@hon/contracts';
import { CalendarSettingsView } from '../src/components/school-calendar/settings';
import { ProgramsView, duplicateProgram, programCopyName, emptyProgramDraft, movedProgramOrder, programDraftOf, programInput, type ProgramsViewProps } from '../src/components/school-calendar/programs-manager';
import { ProgramError, programErrorKind, programsApi } from '../src/components/school-calendar/programs-http';
import { SETTINGS_LANGUAGES, settingsText } from '../src/components/school-calendar/settings-copy';
import { id } from './account-status-fixtures';

const org = id(1), school = id(2), scope = { organizationId: org, schoolId: school }, key = id(77);
const kids = id(701), adults = id(702), old = id(703);
const program = (over: Partial<ManagedProgram> = {}): ManagedProgram => ({ programId: kids, name: 'Kids Karate', description: 'Ages 5 to 12, belts white to black.',
  minimumAgeMonths: 60, maximumAgeMonths: 144, status: 'ACTIVE', version: 3, ...over });
const programs = [program(), program({ programId: adults, name: 'Adult Karate', description: null, minimumAgeMonths: 192, maximumAgeMonths: null, version: 1 }),
  program({ programId: old, name: '2nd trial', description: null, minimumAgeMonths: null, maximumAgeMonths: null, status: 'ARCHIVED', version: 5 })];
const settings: CalendarSettings = { timezone: 'America/Los_Angeles', localToday: '2027-03-01', schoolName: 'Sample Dojo', settings: { address: '', phone: '', version: null },
  programs: [{ programId: kids, name: 'Kids Karate' }], blockOuts: [], shareCalendars: [] };
const t = (k: Parameters<typeof settingsText>[1], v?: Record<string, string | number>) => settingsText('en', k, v);
const view = (over: Partial<ProgramsViewProps> = {}) => renderToStaticMarkup(<ProgramsView t={t} read={{ state: 'READY', programs }} busy={false} settings={settings} {...over}/>);
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const stub = (response: Response) => { const f = vi.fn(async () => response); vi.stubGlobal('fetch', f); return f; };
const signal = () => new AbortController().signal;
const fails = async (p: Promise<unknown>) => { try { await p; } catch (e) { return e as ProgramError; } throw new Error('expected a failure'); };

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('Calendar settings → Programs: add, edit, archive and restore in the tab', () => {
  it('lists active programs with details and actions, archived ones apart with Restore, and an Add program button; no "Manage programs" hand-off', () => {
    const html = view();
    expect(html).toContain('Kids Karate'); expect(html).toContain('Ages 5 to 12, belts white to black.'); expect(html).toContain('Ages 5 to 12');
    expect(html).toContain('Ages 16 and up');
    expect(html).toContain('aria-label="Edit: Kids Karate"'); expect(html).toContain('aria-label="Archive: Adult Karate"');
    expect(html).toContain('Archived programs'); expect(html).toContain('aria-label="Restore: 2nd trial"');
    expect(html).not.toContain('aria-label="Edit: 2nd trial"');
    expect(html).toContain('Add program'); expect(html).not.toContain('Manage programs');
  });

  it('shows the add form, the edit form with the stored details, and the archive question in plain words', () => {
    expect(view({ initialAdding: true })).toContain('data-testid="program-add-form"');
    const edit = view({ initialDraft: programDraftOf(programs[0]!) });
    expect(edit).toContain('data-testid="program-edit-form"'); expect(edit).toContain('value="Kids Karate"'); expect(edit).toContain('value="5"'); expect(edit).toContain('value="12"');
    const ask = view({ initialArchiving: programs[1]! });
    expect(ask).toContain('Archive Adult Karate? It stops showing in program choices, on shared calendars and on the kiosk, and membership plans tied to it stop taking new sign-ups.');
  });

  it('shows loading, denied and unavailable states with a retry', () => {
    expect(view({ read: { state: 'LOADING' } })).toContain('Loading programs');
    expect(view({ read: { state: 'DENIED' } })).toContain('does not include adding or changing programs');
    expect(view({ read: { state: 'UNAVAILABLE' } })).toContain('Try again');
  });

  it('the settings page renders the manager in the Programs tab when given, and still lists names without it', () => {
    const base = { language: 'en', read: { state: 'READY' as const, settings }, section: 'programs' as const, onSection: () => undefined, busy: false, message: null, origin: 'https://x.test' };
    expect(renderToStaticMarkup(<CalendarSettingsView {...base} programsPanel={<p>MANAGER</p>}/>)).toContain('MANAGER');
    const plain = renderToStaticMarkup(<CalendarSettingsView {...base}/>);
    expect(plain).toContain('Kids Karate'); expect(plain).not.toContain('Manage programs');
  });

  it('turns a draft into an update body: whole years to months, untouched odd months kept, blanks to null, bad input refused', () => {
    expect(programInput({ ...programDraftOf(programs[0]!), name: ' Little Dragons ', description: ' ', minText: '4' }))
      .toEqual({ expectedVersion: 3, name: 'Little Dragons', description: null, minimumAgeMonths: 48, maximumAgeMonths: 144 });
    const odd = programDraftOf(program({ minimumAgeMonths: 54, maximumAgeMonths: null }));
    expect(odd.minText).toBe('4.5');
    expect(programInput(odd)).toMatchObject({ minimumAgeMonths: 54, maximumAgeMonths: null });
    expect(programInput({ ...odd, minText: '' })).toMatchObject({ minimumAgeMonths: null });
    for (const patch of [{ name: '' }, { minText: 'abc' }, { minText: '-1' }, { minText: '100' }, { minText: '13', maxText: '12' }, { name: 'x'.repeat(141) }])
      expect(programInput({ ...programDraftOf(programs[0]!), ...patch })).toBeNull();
    expect(programInput(emptyProgramDraft())).toBeNull();
  });

  it('reads the list and sends update/archive/restore with the fixed command header, a key and only the closed body', async () => {
    let f = stub(json({ data: { programs }, meta: {} }));
    await expect(programsApi.list(scope, signal(), () => true)).resolves.toEqual({ programs });
    expect((f.mock.calls[0] as unknown as [string])[0]).toBe(`/api/v1/organizations/${org}/schools/${school}/programs`);
    expect((f.mock.calls[0] as unknown as [string, RequestInit])[1].method).toBe('GET');
    const updated = program({ name: 'Little Dragons', version: 4 });
    f = stub(json({ data: updated, meta: {} }));
    const input = { expectedVersion: 3, name: 'Little Dragons', description: null, minimumAgeMonths: 48, maximumAgeMonths: 144 };
    await expect(programsApi.update(scope, kids, input, key, signal(), () => true)).resolves.toEqual(updated);
    let [path, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(path).toBe(`/api/v1/organizations/${org}/schools/${school}/programs/${kids}/update`);
    expect(init).toMatchObject({ method: 'POST', credentials: 'same-origin', mode: 'same-origin', headers: { 'X-HON-Human-Command': 'program.update', 'Idempotency-Key': key } });
    expect(JSON.parse(init.body as string)).toEqual(input);
    for (const action of ['archive', 'restore'] as const) {
      f = stub(json({ data: program({ status: action === 'archive' ? 'ARCHIVED' : 'ACTIVE' }), meta: {} }));
      await programsApi[action](scope, kids, 3, key, signal(), () => true);
      [path, init] = f.mock.calls[0] as unknown as [string, RequestInit];
      expect(path).toBe(`/api/v1/organizations/${org}/schools/${school}/programs/${kids}/${action}`);
      expect((init.headers as Record<string, string>)['X-HON-Human-Command']).toBe(`program.${action}`);
      expect(JSON.parse(init.body as string)).toEqual({ expectedVersion: 3 });
    }
  });

  it('refuses bad input before sending, an answer for another program, and maps refusals to plain kinds', async () => {
    const f = stub(json({ data: program(), meta: {} }));
    expect((await fails(programsApi.update(scope, kids, { expectedVersion: 0, name: 'A', description: null, minimumAgeMonths: null, maximumAgeMonths: null }, key, signal(), () => true))).kind).toBe('INVALID');
    expect((await fails(programsApi.archive(scope, 'nope', 1, key, signal(), () => true))).kind).toBe('INVALID');
    expect((await fails(programsApi.archive(scope, kids, 1, 'not-a-key', signal(), () => true))).kind).toBe('INVALID');
    expect(f).not.toHaveBeenCalled();
    stub(json({ data: program({ programId: adults }), meta: {} }));
    expect((await fails(programsApi.archive(scope, kids, 3, key, signal(), () => true))).kind).toBe('UNKNOWN');
    stub(json({ code: 'PROGRAM_NAME_EXISTS' }, 409));
    expect((await fails(programsApi.update(scope, kids, { expectedVersion: 3, name: 'Adult Karate', description: null, minimumAgeMonths: null, maximumAgeMonths: null }, key, signal(), () => true))).kind).toBe('EXISTS');
    expect(programErrorKind(409, 'VERSION_CONFLICT')).toBe('CHANGED');
    expect(programErrorKind(404, 'PROGRAM_NOT_FOUND')).toBe('GONE');
    expect(programErrorKind(403, null)).toBe('DENIED');
    expect(programErrorKind(409, 'IDEMPOTENCY_IN_PROGRESS')).toBe('UNKNOWN');
    expect(programErrorKind(500, null)).toBe('UNKNOWN');
  });

  it('shows Move up and Move down on active programs only, the ends disabled, and says the order is used everywhere', () => {
    const html = view();
    expect(html).toContain('Programs appear everywhere in the order shown here.');
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*aria-label="Move up: Kids Karate"/);
    expect(html).not.toMatch(/<button[^>]*disabled=""[^>]*aria-label="Move down: Kids Karate"/);
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*aria-label="Move down: Adult Karate"/);
    expect(html).not.toContain('Move up: 2nd trial');
    expect(view({ read: { state: 'READY', programs: [program()] } })).not.toContain('Move up');
  });

  it('moves one active program one place and refuses a move past either end', () => {
    const [a, b, c] = [program(), program({ programId: adults, name: 'Adult Karate' }), program({ programId: id(704), name: 'Tots' })];
    expect(movedProgramOrder([a, b, c], 2, -1)?.map((g) => g.name)).toEqual(['Kids Karate', 'Tots', 'Adult Karate']);
    expect(movedProgramOrder([a, b, c], 0, 1)?.map((g) => g.name)).toEqual(['Adult Karate', 'Kids Karate', 'Tots']);
    expect(movedProgramOrder([a, b, c], 0, -1)).toBeNull(); expect(movedProgramOrder([a, b, c], 2, 1)).toBeNull();
  });

  it('sends reorder with the fixed command header, a key and every active program with its version, and reads the list back', async () => {
    const f = stub(json({ data: { programs }, meta: {} }));
    const order = [{ programId: adults, expectedVersion: 1 }, { programId: kids, expectedVersion: 3 }];
    await expect(programsApi.reorder(scope, order, key, signal(), () => true)).resolves.toEqual({ programs });
    const [path, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(path).toBe(`/api/v1/organizations/${org}/schools/${school}/programs/reorder`);
    expect(init).toMatchObject({ method: 'POST', headers: { 'X-HON-Human-Command': 'program.reorder', 'Idempotency-Key': key } });
    expect(JSON.parse(init.body as string)).toEqual({ programs: order });
    const none = stub(json({ data: { programs }, meta: {} }));
    expect((await fails(programsApi.reorder(scope, [], key, signal(), () => true))).kind).toBe('INVALID');
    expect((await fails(programsApi.reorder(scope, [order[0]!, order[0]!], key, signal(), () => true))).kind).toBe('INVALID');
    expect(none).not.toHaveBeenCalled();
  });

  it('every language has every program key', () => {
    const keys = Object.keys(SETTINGS_LANGUAGES.en).filter((k) => k.startsWith('prog') || k === 'errEXISTS');
    expect(keys.length).toBeGreaterThan(20);
    for (const lang of Object.values(SETTINGS_LANGUAGES)) for (const k of keys) expect((lang as Record<string, string>)[k]).toBeTruthy();
  });

  // David 2026-12-11: Duplicate on programs.
  it('names a copy so it never clashes and stays within the name limit', () => {
    expect(programCopyName('Kids Karate', ['Kids Karate', 'Adult Karate'])).toBe('Kids Karate copy');
    expect(programCopyName('Kids Karate', ['kids karate copy'])).toBe('Kids Karate copy 2');
    expect(programCopyName('x'.repeat(140), []).length).toBeLessThanOrEqual(140);
  });
  it('shows Duplicate on each active program when the page can copy', () => {
    expect(view({ onDuplicate: vi.fn() })).toContain('aria-label="Duplicate: Kids Karate"');
    expect(view()).not.toContain('>Duplicate<');
  });
  it('duplicates: adds the copy, then gives it the description and ages using the version read back', async () => {
    const made = id(799), calls: string[] = [];
    const fake = {
      create: vi.fn(async (_s: unknown, name: string, k: string) => { calls.push(`create ${name} ${k}`); return { programId: made, name }; }),
      list: vi.fn(async () => ({ programs: [...programs, program({ programId: made, name: 'Kids Karate copy', description: null, minimumAgeMonths: null, maximumAgeMonths: null, version: 1 })] })),
      update: vi.fn(async (_s: unknown, pid: string, input: { expectedVersion: number; description: string | null; minimumAgeMonths: number | null }, k: string) => {
        calls.push(`update ${pid === made ? 'copy' : pid} v${input.expectedVersion} ${input.description} ${input.minimumAgeMonths} ${k}`); return program({ programId: made, name: 'Kids Karate copy' }); }),
    };
    const g = program();
    const r = await duplicateProgram(fake as never, scope, g, programs.map((p) => p.name), key, signal(), () => true, () => 'second');
    expect(r.name).toBe('Kids Karate copy');
    expect(calls).toEqual([`create Kids Karate copy ${key}`, `update copy v1 ${g.description} ${g.minimumAgeMonths} second`]);
    const bare = await duplicateProgram(fake as never, scope, program({ description: null, minimumAgeMonths: null, maximumAgeMonths: null }), [], key, signal(), () => true);
    expect(bare.programId).toBe(made); expect(fake.update).toHaveBeenCalledTimes(1);
  });
});
