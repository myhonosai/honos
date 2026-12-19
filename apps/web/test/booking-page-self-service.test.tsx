import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, it, vi } from 'vitest';
import { publicBookingTypeApi } from '../src/components/booking-types/http';
import { bookingTypeFormBody, draftFor } from '../src/components/booking-types/booking-types';
import { PublicBookingTypeView, emptyPublicTypeValues, type PublicBookingTypeViewProps } from '../src/components/booking-types/public-booking-type';
import { codeFromHash, googleCalendarUrl, icsFile, manageUrl, mapsUrl, outlookCalendarUrl } from '../src/components/booking-types/calendar-links';
import { id } from './account-status-fixtures';

// 0797: page sections, find / change / cancel by code, add to calendar, invite a friend and the private manage link.
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

const PUBLIC = 'b'.repeat(48), START = '2027-11-21T18:00:00.000Z', LATER = '2027-11-21T18:30:00.000Z', T = '2026-11-11T09:00:00.000Z';
const PAGE = { whatToBring: 'Water bottle\nUniform', faq: [{ question: 'Parking?', answer: 'Behind the school.' }], mapAddress: '12 Main St, Springfield' };
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const stub = (response: Response) => { const f = vi.fn(async () => response); vi.stubGlobal('fetch', f); return f; };
const signal = () => new AbortController().signal;
const view = (over: Record<string, unknown> = {}) => ({ publicId: PUBLIC, schoolName: 'Apex Dojo', branding: { logoUrl: null, coverUrl: null, accentColor: null, contactLine: null },
  name: 'Trial class', description: 'Come try a class.', template: 'OTHER', durationMinutes: 30, audience: 'OPEN', questions: [], waiver: '', timezone: 'America/Los_Angeles',
  status: 'OPEN', page: PAGE, times: [{ startsAt: START, localDate: '2027-11-21', localStart: '10:00', localEnd: '10:30', spotsLeft: 1 },
    { startsAt: LATER, localDate: '2027-11-21', localStart: '10:30', localEnd: '11:00', spotsLeft: 2 }], ...over });
const pub = (over: Partial<PublicBookingTypeViewProps> = {}): PublicBookingTypeViewProps => ({ language: 'en', busy: false, booking: null, cancel: null, code: '',
  values: emptyPublicTypeValues(0), read: view() as never, origin: 'https://app.example.test', ...over });
const found = { result: 'FOUND' as const, booking: { startsAt: START, endsAt: '2027-11-21T18:30:00.000Z', localDate: '2027-11-21', localStart: '10:00', durationMinutes: 30, status: 'BOOKED' as const, rescheduleLeft: 4 } };

it('page sections: what to bring, FAQ rows and a map link that loads nothing until tapped', () => {
  const html = renderToStaticMarkup(<PublicBookingTypeView {...pub()}/>);
  expect(html).toContain('What to bring');
  expect(html).toContain('Water bottle\nUniform');
  expect(html).toMatch(/<details[^>]*><summary>Parking\?<\/summary>/);
  expect(html).toContain('href="https://www.google.com/maps/search/?api=1&amp;query=12%20Main%20St%2C%20Springfield"');
  expect(html).not.toMatch(/<iframe|<img[^>]*maps/);
  expect(renderToStaticMarkup(<PublicBookingTypeView {...pub({ read: view({ page: { whatToBring: '', faq: [], mapAddress: '' } }) as never })}/>)).not.toContain('public-type-page');
  expect(renderToStaticMarkup(<PublicBookingTypeView {...pub({ read: view({ page: undefined }) as never })}/>)).not.toContain('public-type-page');
});

it('after booking: calendar links, the private manage link with the code in the fragment, and invite a friend', () => {
  const html = renderToStaticMarkup(<PublicBookingTypeView {...pub({ booking: { result: 'BOOKED', code: 'ABCDEF012345', startsAt: START, localDate: '2027-11-21', localStart: '10:00',
    thankYou: 'See you!', status: 'BOOKED' } })}/>);
  expect(html).toContain('https://calendar.google.com/calendar/render?action=TEMPLATE');
  expect(html).toContain('dates=20271121T180000Z%2F20271121T183000Z');
  expect(html).toContain('https://outlook.live.com/calendar/0/deeplink/compose?');
  expect(html).toMatch(/href="data:text\/calendar;charset=utf-8,[^"]+" download="booking.ics"/);
  expect(html).toContain(`https://app.example.test/book/t/${PUBLIC}#code=ABCD-EF01-2345`);
  expect(html).toContain('data-testid="public-type-invite"');
  expect(renderToStaticMarkup(<PublicBookingTypeView {...pub({ invite: 'COPIED', booking: { result: 'BOOKED', code: 'ABCDEF012345', startsAt: START, localDate: '2027-11-21',
    localStart: '10:00', thankYou: '', status: 'BOOKED' } })}/>)).toContain('Link copied');
});

it('find, then change the time to another open time; refusals are worded and nothing else is shown', () => {
  const html = renderToStaticMarkup(<PublicBookingTypeView {...pub({ code: 'ABCD-EF01-2345', found, moveTo: LATER })}/>);
  expect(html).toContain('Booked for Sunday, November 21 at 10:00 (30 minutes).');
  expect(html).toContain('4 changes left.');
  expect(html).toContain(`value="${LATER}"`);
  expect(html).not.toContain(`<option value="${START}"`);
  expect(html).toContain('data-testid="public-type-move"');
  expect(html).toContain('data-testid="public-type-calendar"');
  const none = renderToStaticMarkup(<PublicBookingTypeView {...pub({ found: { ...found, booking: { ...found.booking, rescheduleLeft: 0 } } })}/>);
  expect(none).not.toContain('public-type-change');
  const paused = renderToStaticMarkup(<PublicBookingTypeView {...pub({ read: view({ status: 'PAUSED', times: [] }) as never, found })}/>);
  expect(paused).not.toContain('public-type-change');
  const cancelled = renderToStaticMarkup(<PublicBookingTypeView {...pub({ found: { ...found, booking: { ...found.booking, status: 'CANCELLED' } } })}/>);
  expect(cancelled).toContain('was cancelled');
  expect(cancelled).not.toContain('public-type-calendar');
  expect(renderToStaticMarkup(<PublicBookingTypeView {...pub({ found: { result: 'INVALID' } })}/>)).toContain('That code was not found here.');
  expect(renderToStaticMarkup(<PublicBookingTypeView {...pub({ move: { result: 'LIMIT' } })}/>)).toContain('changed the most times allowed');
  expect(renderToStaticMarkup(<PublicBookingTypeView {...pub({ move: { result: 'RESCHEDULED', startsAt: LATER, localDate: '2027-11-21', localStart: '10:30' } })}/>))
    .toContain('Done. You are now booked for Sunday, November 21 at 10:30.');
});

it('find and reschedule send the normalized code with no cookie and verify the answer', async () => {
  const f = stub(json(found.booking ? { result: 'FOUND', ...found.booking } : {}));
  await expect(publicBookingTypeApi.find(PUBLIC, 'abcd-ef01-2345', signal())).resolves.toEqual(found);
  expect(f.mock.calls[0]).toMatchObject([`/api/v1/public/booking-types/${PUBLIC}/lookups`, { method: 'POST', credentials: 'omit', body: '{"code":"ABCDEF012345"}' }]);
  stub(json({ result: 'FOUND', ...found.booking, name: 'Kim' }));
  await expect(publicBookingTypeApi.find(PUBLIC, 'ABCDEF012345', signal())).resolves.toEqual({ result: 'UNAVAILABLE' });
  const g = stub(json({ result: 'RESCHEDULED', startsAt: LATER, localDate: '2027-11-21', localStart: '10:30' }));
  await expect(publicBookingTypeApi.reschedule(PUBLIC, 'ABCD-EF01-2345', LATER, signal())).resolves.toMatchObject({ result: 'RESCHEDULED', startsAt: LATER });
  expect(g.mock.calls[0]).toMatchObject([`/api/v1/public/booking-types/${PUBLIC}/reschedules`, { method: 'POST', credentials: 'omit' }]);
  expect(JSON.parse(String((g.mock.calls[0] as unknown as [string, RequestInit])[1].body))).toEqual({ code: 'ABCDEF012345', startsAt: LATER });
  const none = stub(json({}));
  await expect(publicBookingTypeApi.reschedule(PUBLIC, 'nope', LATER, signal())).resolves.toEqual({ result: 'INVALID' });
  await expect(publicBookingTypeApi.find('nope', 'ABCDEF012345', signal())).resolves.toEqual({ result: 'INVALID' });
  expect(none).not.toHaveBeenCalled();
});

it('calendar and link builders', () => {
  const e = { title: 'Trial class – Apex Dojo', startsAt: START, endsAt: LATER, details: 'Line one\nLine, two; three', location: '12 Main St, Springfield' };
  const ics = icsFile(e, 'uid-1@hon-os', new Date(T));
  expect(ics).toContain('DTSTART:20271121T180000Z\r\nDTEND:20271121T183000Z');
  expect(ics).toContain('LOCATION:12 Main St\\, Springfield');
  expect(ics).toContain('DESCRIPTION:Line one\\nLine\\, two\\; three');
  expect(ics.split('\r\n').every((l) => l.length <= 75)).toBe(true);
  expect(ics.endsWith('END:VCALENDAR\r\n')).toBe(true);
  expect(googleCalendarUrl({ ...e, location: '' })).not.toContain('location=');
  expect(outlookCalendarUrl(e)).toContain('startdt=2027-11-21T18%3A00%3A00.000Z');
  expect(mapsUrl('a&b')).toBe('https://www.google.com/maps/search/?api=1&query=a%26b');
  expect(manageUrl('https://x.test', PUBLIC, 'ABCD-EF01-2345')).toBe(`https://x.test/book/t/${PUBLIC}#code=ABCD-EF01-2345`);
  expect(codeFromHash('#code=abcd-ef01-2345')).toBe('ABCD-EF01-2345');
  expect(codeFromHash('#code=<script>')).toBe('');
  expect(codeFromHash('')).toBe('');
});

it('staff editor: page fields go into the save body, and an edit of a type read without a page leaves the key out', () => {
  const base = { typeId: id(40), publicId: PUBLIC, name: 'Trial class', description: '', template: 'OTHER', durationMinutes: 30, spotsPerTime: 2,
    weeklyHours: [{ day: 6, start: '10:00', end: '12:00' }], horizonDays: 30, noticeHours: 12, audience: 'OPEN', questions: [], waiver: '', thankYou: '',
    status: 'ACTIVE', version: 2, upcomingCount: 0, createdAt: T } as const;
  const list = (t: object) => ({ localToday: '2026-11-11', timezone: 'America/Los_Angeles', bookingTypes: [t] }) as never;
  const withPage = { ...base, page: PAGE };
  const draft = draftFor(withPage as never);
  expect(draft.faq).toEqual(PAGE.faq);
  const body = bookingTypeFormBody({ kind: 'edit', typeId: base.typeId }, { ...draft, mapAddress: ' 1 Elm St ', faq: [...draft.faq, { question: 'Shoes?', answer: 'No shoes on the mat.' }] }, list(withPage));
  expect(body.action === 'edit' && body.input.page).toEqual({ whatToBring: PAGE.whatToBring, mapAddress: '1 Elm St', faq: [...PAGE.faq, { question: 'Shoes?', answer: 'No shoes on the mat.' }] });
  const old = bookingTypeFormBody({ kind: 'edit', typeId: base.typeId }, draftFor(base as never), list(base));
  expect(old.action === 'edit' && 'page' in old.input).toBe(false);
  const made = bookingTypeFormBody({ kind: 'create' }, { ...draftFor(null), name: 'Trial' }, list(base));
  expect(made.action === 'create' && made.input.page).toEqual({ whatToBring: '', faq: [], mapAddress: '' });
  expect(() => bookingTypeFormBody({ kind: 'create' }, { ...draftFor(null), name: 'X', faq: [{ question: 'Only a question', answer: '' }] }, list(base))).toThrow();
});
