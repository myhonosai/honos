// @vitest-environment jsdom
// Golden master for area 4 of the code cleanup: the booking types and school events staff pages share one copied page
// controller (list and detail reads, one kept command, form open/close, copy link, privacy reset). Each is driven through
// the same script with a fake API; every API call (with its key) and the rendered page after each step (what staff see)
// is pinned as it is today. Expected values come from the current code (characterization), not from a spec.
// Re-record on purpose only: npx vitest run test/booking-pages-golden.test.tsx -u
import React from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { act } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { HON_SCHOOL_CONTEXT_CHANGED_EVENT } from '../src/components/session-invalidation';

const shell = vi.hoisted(() => ({ state: { phase: 'READY', selection: { organizationId: '', schoolId: '' } } as Record<string, unknown> }));
vi.mock('../src/components/school-shell/context', () => ({ useSchoolShell: () => shell.state }));
vi.mock('../src/components/localization/provider', () => ({ useLocale: () => ({ preferences: { language: 'en' } }) }));

import { BookingTypesPage, draftFor } from '../src/components/booking-types/booking-types';
import { SchoolEventsPage } from '../src/components/school-events/school-events';
import { BookingTypeError } from '../src/components/booking-types/http';
import { EventError } from '../src/components/school-events/http';

const U = (n: number) => `${String(n).repeat(8)}-${String(n).repeat(4)}-4${String(n).repeat(3)}-8${String(n).repeat(3)}-${String(n).repeat(12)}`;
const ORG = U(1), SCHOOL = U(2), OTHER_SCHOOL = U(3), ITEM = U(4), BOOKING = U(9);

const TYPE = { typeId: ITEM, publicId: 'abc123', status: 'ACTIVE', version: 3, upcomingCount: 1, createdAt: '2026-12-01T00:00:00Z',
  name: 'Trial class', description: '', template: 'TEST_RESERVATION', durationMinutes: 30, spotsPerTime: 1,
  weeklyHours: [{ day: 6, start: '10:00', end: '12:00' }], horizonDays: 30, noticeHours: 12, audience: 'OPEN', questions: [],
  waiver: '', thankYou: '', page: { whatToBring: '', faq: [], mapAddress: '' } };
const EVENT = { eventId: ITEM, publicId: 'evt123', title: 'Sale day', description: '', place: '', localDate: '2026-12-20', opensAt: '10:00',
  closesAt: '14:00', slotMinutes: 30, spotsPerSlot: 4, status: 'PUBLISHED', version: 2, slotCount: 8, bookedCount: 1, createdAt: '2026-12-01T00:00:00Z' };

type Answer = { ok: unknown } | { fail: string };
/** A fake API that logs every call and answers each method from its own script, in order; past the script a call never settles. */
function fakeApi(ErrorClass: new (kind: never) => Error, log: unknown[], answers: Record<string, Answer[]>) {
  const answer = (method: string, args: unknown[]) => {
    log.push({ call: method, args: args.map((a) => a instanceof AbortSignal ? '<signal>' : typeof a === 'function' ? '<owned>' : a) });
    const next = answers[method]?.shift();
    if (!next) return new Promise(() => undefined);
    return 'ok' in next ? Promise.resolve(next.ok) : Promise.reject(new ErrorClass(next.fail as never));
  };
  return new Proxy({}, { get: (_t, method: string) => (...args: unknown[]) => answer(method, args) });
}

let root: Root, container: HTMLElement, keys = 0, clipboard: string[] = [];
beforeEach(() => {
  container = document.createElement('div'); document.body.append(container); root = createRoot(container);
  keys = 0; clipboard = [];
  vi.spyOn(globalThis.crypto, 'randomUUID').mockImplementation(() => U(5 + (keys++ % 4)) as `${string}-${string}-${string}-${string}-${string}`);
  Object.defineProperty(globalThis.navigator, 'clipboard', { configurable: true, value: { writeText: (v: string) => { clipboard.push(v); return Promise.resolve(); } } });
  shell.state = { phase: 'READY', selection: { organizationId: ORG, schoolId: SCHOOL } };
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});
afterEach(() => { act(() => root.unmount()); container.remove(); vi.restoreAllMocks(); });

const settle = async () => { for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, 0)); };
type Fiber = { type: unknown; memoizedProps: Record<string, unknown>; child: Fiber | null; sibling: Fiber | null; stateNode: { current: Fiber } };
/** The page's view props, read from React's tree (test only): the view sits in the same module, so it cannot be mocked. */
function viewProps(): Record<string, unknown> {
  const key = Object.keys(container).find((k) => k.startsWith('__reactContainer$'))!;
  const walk = (f: Fiber | null): Fiber | null => {
    for (; f; f = f.sibling) {
      if (typeof f.type === 'function' && /View$/.test((f.type as { name: string }).name)) return f;
      const found = walk(f.child); if (found) return found;
    }
    return null;
  };
  // The container holds the first root fiber; its root's `current` is the tree as last committed.
  return walk((container as unknown as Record<string, Fiber>)[key]!.stateNode.current)!.memoizedProps;
}
const handler = (name: string) => viewProps()[name] as (...args: unknown[]) => unknown;
const shown = () => Object.fromEntries(Object.entries(viewProps()).filter(([, v]) => typeof v !== 'function'));
async function step(name: string, record: unknown[], run: () => unknown) {
  await act(async () => { await run(); await settle(); });
  record.push({ step: name, props: shown(), html: container.innerHTML });
}

type Screen = { name: string; render: (api: unknown) => React.ReactElement; ErrorClass: new (kind: never) => Error;
  list: unknown; detail: unknown; receipt: unknown; run: string; edit: unknown; good: unknown; bad: unknown; past?: unknown; copy: unknown[] };
const SCREENS: Screen[] = [
  { name: 'booking types', ErrorClass: BookingTypeError, render: (api) => <BookingTypesPage api={api as never}/>,
    list: { localToday: '2026-12-10', timezone: 'America/Los_Angeles', bookingTypes: [TYPE] },
    detail: { bookingType: TYPE, timezone: 'America/Los_Angeles', bookings: [] }, receipt: { bookingType: TYPE }, run: 'type',
    edit: { kind: 'edit', typeId: ITEM }, good: { ...draftFor(null), name: 'Free trial' }, bad: { ...draftFor(null), durationMinutes: 'x' },
    copy: ['embed', '<a href="x">Book</a>'] },
  { name: 'school events', ErrorClass: EventError, render: (api) => <SchoolEventsPage api={api as never}/>,
    list: { localToday: '2026-12-10', timezone: 'America/Los_Angeles', events: [EVENT] },
    detail: { event: EVENT, timezone: 'America/Los_Angeles', slots: [] }, receipt: { event: EVENT, skippedTimes: ['10:30'] }, run: 'event',
    edit: { kind: 'edit', eventId: ITEM },
    good: { title: 'Sale day', description: '', place: 'Main hall', localDate: '2026-12-20', opensAt: '10:00', closesAt: '14:00', slotMinutes: '30', spotsPerSlot: '4' },
    bad: { title: 'Sale day', slotMinutes: 'x' },
    past: { title: 'Sale day', description: '', place: '', localDate: '2026-12-01', opensAt: '10:00', closesAt: '14:00', slotMinutes: '30', spotsPerSlot: '4' },
    copy: ['https://example.test/book/evt123'] },
];

for (const screen of SCREENS) {
  it(`${screen.name} page keeps its exact calls, keys and view states`, async () => {
    const log: unknown[] = [], record: unknown[] = [];
    const answers: Record<string, Answer[]> = {
      list: [{ ok: screen.list }, { ok: screen.list }, { ok: screen.list }, { ok: screen.list }, { ok: screen.list }, { ok: screen.list }, { ok: screen.list }, { fail: 'DENIED' }],
      detail: [{ ok: screen.detail }, { ok: screen.detail }, { ok: screen.detail }, { fail: 'GONE' }],
      // The first save's outcome is unknown (kept for Try again); the edit is refused as invalid (form stays open).
      send: [{ fail: 'UNKNOWN' }, { ok: screen.receipt }, { fail: 'INVALID' }, { fail: 'REFUSED' }],
      bookingStatus: [{ fail: 'CHANGED' }, { ok: { booking: {} } }],
    };
    const api = fakeApi(screen.ErrorClass, log, answers);
    await step('mount', record, () => root.render(screen.render(api)));
    await step('open create', record, () => handler('onOpen')({ kind: 'create' }));
    await step('submit bad', record, () => handler('onSubmit')(screen.bad));
    if (screen.past) await step('submit past date', record, () => handler('onSubmit')(screen.past));
    await step('submit (unknown)', record, () => handler('onSubmit')(screen.good));
    await step('submit while kept', record, () => handler('onSubmit')(screen.good));
    await step('try again', record, () => handler('onTryAgain')());
    await step('select', record, () => handler('onSelect')(ITEM));
    await step('copy', record, () => (handler('onCopy') as (...a: unknown[]) => unknown)(...screen.copy));
    await step('booking status (changed)', record, () => handler('onRequest')({ run: 'booking', bookingId: BOOKING, expectedVersion: 1, status: 'CANCELLED' }));
    await step('booking status', record, () => handler('onRequest')({ run: 'booking', bookingId: BOOKING, expectedVersion: 2, status: 'CANCELLED' }));
    await step('open edit', record, () => handler('onOpen')(screen.edit));
    await step('submit edit (invalid)', record, () => handler('onSubmit')(screen.good));
    await step('submit edit (refused)', record, () => handler('onSubmit')(screen.good));
    await step('open create again', record, () => handler('onOpen')({ kind: 'create' }));
    await step('close', record, () => handler('onClose')());
    await step('refresh', record, () => handler('onRefresh')());
    await step('select none', record, () => handler('onSelect')(null));
    await step('select again', record, () => handler('onSelect')(ITEM));
    await step('school change', record, () => {
      shell.state = { phase: 'READY', selection: { organizationId: ORG, schoolId: OTHER_SCHOOL } };
      root.render(screen.render(api));
    });
    await step('select at other school', record, () => handler('onSelect')(ITEM));
    await step('privacy event', record, () => window.dispatchEvent(new Event(HON_SCHOOL_CONTEXT_CHANGED_EVENT)));
    await step('concealed shell', record, () => { shell.state = { phase: 'CONCEALED' }; root.render(screen.render(api)); });
    expect({ calls: log, clipboard, views: record }).toMatchSnapshot();
  });
}
