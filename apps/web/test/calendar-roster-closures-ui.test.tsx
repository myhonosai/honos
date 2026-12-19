import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CalendarBlockOutReceipt, CalendarSettings, PublicShareCalendar } from '@hon/contracts';
import { CalendarSettingsView, closureText, type CalendarSettingsViewProps } from '../src/components/school-calendar/settings';
import { calendarSettingsApi } from '../src/components/school-calendar/settings-http';
import { SETTINGS_LANGUAGES, settingsText, type SettingsKey } from '../src/components/school-calendar/settings-copy';
import { CALENDAR_LANGUAGES } from '../src/components/school-calendar/copy';
import { PublicCalendarView } from '../src/components/school-calendar/public-calendar';
import { CardError, calendarCardsApi, cardErrorFor } from '../src/components/school-calendar/cards-http';
import { id, scope } from './account-status-fixtures';

/** 0796: "this and all future classes", closure days that cancel classes, Tell families, closed days on the public page. */
const settings = (over: Partial<CalendarSettings> = {}): CalendarSettings => ({ timezone: 'America/Los_Angeles', localToday: '2027-03-01', schoolName: 'Sample Dojo',
  settings: { address: '', phone: '', version: 1 }, programs: [], shareCalendars: [],
  blockOuts: [{ blockOutId: id(950), label: 'Spring break', firstDate: '2027-03-22', lastDate: '2027-03-26', version: 1, cancelsClasses: true, cancelledClasses: 12 },
    { blockOutId: id(951), label: 'Staff day', firstDate: '2027-03-30', lastDate: '2027-03-30', version: 1, cancelsClasses: false, cancelledClasses: 0 }], ...over });
const view = (over: Partial<CalendarSettingsViewProps> = {}) => renderToStaticMarkup(<CalendarSettingsView language="en" read={{ state: 'READY', settings: settings() }}
  section="blockOuts" onSection={() => undefined} busy={false} message={null} origin="https://app.example.test" {...over}/>);
const json = (data: unknown, status = 200) => new Response(JSON.stringify(status === 200 ? { data, meta: {} } : data), { status, headers: { 'content-type': 'application/json' } });
const t = (key: SettingsKey, vars?: Record<string, string | number>) => settingsText('en', key, vars);

afterEach(() => { vi.unstubAllGlobals(); });

describe('closure days on Block-out dates (0796 C1-C4)', () => {
  it('offers the cancel-classes switch and says what a closure did on each row', () => {
    const html = view();
    expect(html).toContain('data-testid="block-out-cancel"');
    expect(html).toContain('Cancel classes on these days');
    expect(html).toContain('Closed, 12 classes cancelled');
    expect(html).not.toContain('Closed, 0 classes cancelled');
  });
  it('offers Tell families only where posting is wired', () => {
    expect(view()).not.toContain('data-testid="tell-families"');
    expect((view({ onTellFamilies: async () => true }).match(/data-testid="tell-families"/g) ?? []).length).toBe(2);
  });
  it('reports cancelled classes and bookings, and names the kept classes with why', () => {
    const plain: CalendarBlockOutReceipt = { blockOutId: id(950), label: 'Staff day', firstDate: '2027-03-30', lastDate: '2027-03-30', version: 1, cancelsClasses: false, cancelledClasses: 0, closure: null };
    expect(closureText(t, plain)).toBe('Block-out added.');
    const closed: CalendarBlockOutReceipt = { ...plain, cancelsClasses: true, cancelledClasses: 3, closure: { cancelledClasses: 3, cancelledBookings: 5,
      kept: [{ sessionId: id(601), name: 'Black belt', startsAt: '2027-03-30T17:00:00.000Z', reason: 'CHECKED_IN' }] } };
    expect(closureText(t, closed)).toBe('Closed. 3 classes and 5 bookings cancelled. 1 kept: Black belt (student checked in).');
  });
  it('sends cancelClasses only when asked and verifies the closure receipt', async () => {
    const fetch = vi.fn(async () => json({ blockOutId: id(950), label: 'Holiday', firstDate: '2027-03-22', lastDate: '2027-03-22', version: 1, cancelsClasses: true,
      cancelledClasses: 2, closure: { cancelledClasses: 2, cancelledBookings: 1, kept: [] } }));
    vi.stubGlobal('fetch', fetch);
    const r = await calendarSettingsApi.addBlockOut(scope, { label: 'Holiday', firstDate: '2027-03-22', lastDate: '2027-03-22', cancelClasses: true }, id(900),
      new AbortController().signal, () => true);
    expect(r.closure?.cancelledBookings).toBe(1);
    expect(JSON.parse(String((fetch.mock.calls[0] as unknown as [string, RequestInit])[1].body))).toEqual({ label: 'Holiday', firstDate: '2027-03-22', lastDate: '2027-03-22', cancelClasses: true });
    // A plain block-out answer to a closure request is never trusted.
    vi.stubGlobal('fetch', vi.fn(async () => json({ blockOutId: id(950), label: 'Holiday', firstDate: '2027-03-22', lastDate: '2027-03-22', version: 1, cancelsClasses: false,
      cancelledClasses: 0, closure: null })));
    await expect(calendarSettingsApi.addBlockOut(scope, { label: 'Holiday', firstDate: '2027-03-22', lastDate: '2027-03-22', cancelClasses: true }, id(901),
      new AbortController().signal, () => true)).rejects.toMatchObject({ kind: 'UNKNOWN' });
  });
  it('has every new label in Korean and Spanish', () => {
    for (const language of ['ko', 'es'] as const) for (const key of Object.keys(SETTINGS_LANGUAGES.en)) {
      expect(SETTINGS_LANGUAGES[language][key as SettingsKey], `${language}.${key}`).toBeTruthy();
    }
    for (const language of ['ko', 'es'] as const) for (const key of ['scopeAsk', 'scopeOne', 'scopeAll', 'movedFuture', 'errROSTER', 'errDAYTAKEN'] as const) {
      expect(CALENDAR_LANGUAGES[language][key], `${language}.${key}`).toBeTruthy();
    }
  });
});

describe('closed days on the public calendar (0796 C6)', () => {
  const school = { name: 'Sample Dojo', address: '', phone: '', logoUrl: null, accentColor: '#b91c1c', contactLine: null };
  const program: PublicShareCalendar = { publicId: 'a'.repeat(48), kind: 'PROGRAM', name: 'Kids', description: '', timezone: 'America/Los_Angeles', school,
    ageMin: null, ageMax: null, calendars: [], times: [], closures: [{ label: 'Spring break', firstDate: '2027-03-22', lastDate: '2027-03-26' },
      { label: 'Holiday', firstDate: '2027-04-05', lastDate: '2027-04-05' }] };
  it('lists each closure with its dates', () => {
    const html = renderToStaticMarkup(<PublicCalendarView language="en" read={program}/>);
    expect(html).toContain('School closed');
    expect(html).toContain('Spring break');
    expect(html).toContain('Monday, March 22 to Friday, March 26');
    expect(html).toContain('Monday, April 5');
  });
  it('shows nothing extra without closures (an older server)', () => {
    const { closures: _closures, ...old } = program;
    expect(renderToStaticMarkup(<PublicCalendarView language="en" read={old}/>)).not.toContain('public-calendar-closed');
  });
});

describe('this and all future classes (0796 F)', () => {
  const input = { expectedVersion: 2, expectedRosterVersion: 4, startsAt: '2027-03-01T18:30:00.000Z', endsAt: '2027-03-01T19:15:00.000Z' };
  const receipt = { sessionId: id(601), version: 3, startsAt: input.startsAt, endsAt: input.endsAt, oldSeriesId: id(701), newSeriesId: id(702), newSeriesVersion: 2,
    cutoverDate: '2027-03-01', moved: 8, bookedMoved: 1, kept: 1, created: 0, skippedDates: [] };
  it('maps the new refusals', () => {
    expect(cardErrorFor(409, 'CALENDAR_ROSTER_NOT_AVAILABLE').kind).toBe('ROSTER');
    expect(cardErrorFor(409, 'CALENDAR_ROSTER_DAY_TAKEN').kind).toBe('DAYTAKEN');
  });
  it('sends one move-future human command with its key and verifies the receipt', async () => {
    const fetch = vi.fn(async () => json(receipt));
    vi.stubGlobal('fetch', fetch);
    const r = await calendarCardsApi.moveFuture(scope, id(601), input, id(900), new AbortController().signal, () => true);
    expect(r.moved).toBe(8);
    const [path, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(path).toBe(`/api/v1/organizations/${scope.organizationId.toLowerCase()}/schools/${scope.schoolId.toLowerCase()}/schedule/calendar/cards/${id(601)}/move-future`);
    expect(init.headers).toMatchObject({ 'X-HON-Human-Command': 'schedule.calendar.move_future', 'Idempotency-Key': id(900) });
    expect(JSON.parse(String(init.body))).toEqual(input);
  });
  it('never trusts a receipt for another class or time, and refuses a bad body before sending', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => json({ ...receipt, startsAt: '2027-03-01T18:45:00.000Z' })));
    await expect(calendarCardsApi.moveFuture(scope, id(601), input, id(900), new AbortController().signal, () => true)).rejects.toMatchObject({ kind: 'UNKNOWN' });
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    await expect(calendarCardsApi.moveFuture(scope, id(601), { ...input, expectedRosterVersion: 0 }, id(900), new AbortController().signal, () => true)).rejects.toBeInstanceOf(CardError);
    expect(fetch).not.toHaveBeenCalled();
  });
});
