import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { verifySchoolContactCard, type CrmAppointmentSummary } from '@hon/contracts';
import { ContactCard } from '../src/components/people/contact-card';
import { CardAppointmentError, cardAppointmentsApi, verifyPersonAppointments } from '../src/components/people/card-appointments-http';
import { APPOINTMENT_COPY } from '../src/components/people/card-appointments-copy';
import { CardAppointmentsView, draftTimes, type ViewProps } from '../src/components/people/card-appointments';
import { id } from './account-status-fixtures';

// David, 2026-12-15: "appointments should also be able to edit or add from here".
beforeEach(() => { vi.stubGlobal('window', new EventTarget()); });
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

const org = id(1), school = id(2), person = id(410), lead = id(430), trial = id(440), consult = id(441), staff = id(450);
const scope = { organizationId: org, schoolId: school };
const json = (status: number, payload: unknown) => new Response(JSON.stringify(payload), { status, headers: { 'content-type': 'application/json' } });
const appt = (over: Partial<CrmAppointmentSummary> = {}): CrmAppointmentSummary => ({ id: trial, crmLeadId: lead, appointmentType: 'TRIAL', status: 'SCHEDULED',
  startsAt: '2026-12-20T18:00:00.000Z', endsAt: '2026-12-20T19:00:00.000Z', createdByPrincipalId: staff, version: 2,
  createdAt: '2026-12-15T10:00:00.000Z', updatedAt: '2026-12-15T10:00:00.000Z', ...over });
const base = `/api/v1/organizations/${org}/schools/${school}/crm`;

it('every appointment wording exists in English, Korean and Spanish', () => {
  for (const table of [APPOINTMENT_COPY.ko, APPOINTMENT_COPY.es]) expect(Object.keys(table).sort()).toEqual(Object.keys(APPOINTMENT_COPY.en).sort());
});

it('reads one person\'s appointments and verifies the exact shape', async () => {
  const fetch = vi.fn(async () => json(200, { data: { bookingLeadId: lead, appointments: [appt(), appt({ id: consult, appointmentType: 'CONSULTATION', location: 'Office' })], inClassAppointmentIds: [] }, meta: {} }));
  vi.stubGlobal('fetch', fetch);
  const read = await cardAppointmentsApi.read(scope, person);
  expect(read.bookingLeadId).toBe(lead);
  expect(read.appointments.map(a => a.id)).toEqual([trial, consult]);
  const [path, init] = (fetch.mock.calls as unknown as [string, RequestInit][])[0]!;
  expect(path).toBe(`${base}/people/${person}/trials`);
  expect(init).toMatchObject({ method: 'GET', credentials: 'same-origin', cache: 'no-store', redirect: 'error' });
  expect(() => verifyPersonAppointments({ bookingLeadId: null, appointments: [], inClassAppointmentIds: [], extra: 1 })).toThrow(CardAppointmentError);
  expect(() => verifyPersonAppointments({ bookingLeadId: null, appointments: [] })).toThrow(CardAppointmentError);
  // Only a listed appointment can be named as booked into a class.
  expect(() => verifyPersonAppointments({ bookingLeadId: null, appointments: [], inClassAppointmentIds: [id(999)] })).toThrow(CardAppointmentError);
  expect(verifyPersonAppointments({ bookingLeadId: null, appointments: [appt()], inClassAppointmentIds: [appt().id] }).inClassAppointmentIds).toEqual([appt().id]);
  expect(() => verifyPersonAppointments({ bookingLeadId: 'x', appointments: [] })).toThrow(CardAppointmentError);
  expect(() => verifyPersonAppointments({ bookingLeadId: null, appointments: [{ ...appt(), surprise: true }] })).toThrow(CardAppointmentError);
  expect(() => verifyPersonAppointments({ bookingLeadId: null, appointments: [appt({ endsAt: '2026-12-20T17:00:00.000Z' })] })).toThrow(CardAppointmentError);
  fetch.mockImplementationOnce(async () => json(403, {}));
  await expect(cardAppointmentsApi.read(scope, person)).rejects.toMatchObject({ kind: 'DENIED' });
});

it('book, move and close are the existing trial commands with the human-command marker, a key and the version the card showed', async () => {
  const at = { startsAt: '2026-12-22T17:00:00.000Z', endsAt: '2026-12-22T18:00:00.000Z' };
  const fetch = vi.fn(async (path: string) => path.endsWith('/trials') ? json(201, { data: appt({ version: 1, ...at, location: 'Main mat' }), meta: {} })
    : path.endsWith('/reschedule') ? json(200, { data: appt({ version: 3, ...at }), meta: {} })
      : json(200, { data: appt({ version: 3, status: 'NO_SHOW' }), meta: {} }));
  vi.stubGlobal('fetch', fetch);
  await cardAppointmentsApi.book(scope, lead, at, ' Main mat ', id(901));
  await cardAppointmentsApi.move(scope, appt(), at, id(902));
  await cardAppointmentsApi.close(scope, appt(), 'NO_SHOW', id(903));
  const calls = fetch.mock.calls as unknown as [string, RequestInit][];
  expect(calls.map(c => c[0])).toEqual([`${base}/leads/${lead}/trials`, `${base}/appointments/${trial}/reschedule`, `${base}/appointments/${trial}/outcome`]);
  expect(calls.map(c => JSON.parse(c[1].body as string))).toEqual([{ ...at, location: 'Main mat' }, { ...at, expectedVersion: 2 }, { status: 'NO_SHOW', expectedVersion: 2 }]);
  for (const [i, c] of calls.entries()) expect(c[1].headers).toMatchObject({ 'Idempotency-Key': id(901 + i), 'X-HON-Human-Command': 'crm-trial-appointment', 'Content-Type': 'application/json' });
  for (const c of calls) expect(c[1]).toMatchObject({ method: 'POST', credentials: 'same-origin', redirect: 'error' });
  // An answer that is not the change asked for is never taken as success.
  fetch.mockImplementationOnce(async () => json(200, { data: appt({ version: 2, ...at }), meta: {} }));
  await expect(cardAppointmentsApi.move(scope, appt(), at, id(904))).rejects.toMatchObject({ kind: 'UNKNOWN' });
  expect(() => cardAppointmentsApi.move(scope, appt(), { startsAt: at.endsAt, endsAt: at.startsAt }, id(905))).rejects.toMatchObject({ kind: 'INVALID' });
});

it('server answers become plain kinds: a busy trial, a changed trial, no permission, signed out, unknown', async () => {
  const at = { startsAt: '2026-12-22T17:00:00.000Z', endsAt: '2026-12-22T18:00:00.000Z' };
  const fetch = vi.fn();
  vi.stubGlobal('fetch', fetch);
  const cases: [Response | Error, string][] = [[json(409, { code: 'TRIAL_ALREADY_SCHEDULED' }), 'ACTIVE'], [json(409, { code: 'CRM_TRIAL_BOOKED_IN_CLASS' }), 'IN_CLASS'], [json(409, { code: 'VERSION_CONFLICT' }), 'STALE'],
    [json(409, { code: 'CRM_APPOINTMENT_NOT_SCHEDULED' }), 'STALE'], [json(409, { code: 'IDEMPOTENCY_IN_PROGRESS' }), 'UNKNOWN'], [json(409, { code: 'IDEMPOTENCY_KEY_REUSED' }), 'REJECTED'],
    [json(400, { code: 'VALIDATION_FAILED' }), 'INVALID'], [json(403, {}), 'DENIED'], [json(404, {}), 'GONE'], [json(500, {}), 'UNKNOWN'], [new TypeError('network'), 'UNKNOWN']];
  for (const [answer, kind] of cases) {
    fetch.mockImplementationOnce(async () => { if (answer instanceof Error) throw answer; return answer; });
    await expect(cardAppointmentsApi.move(scope, appt(), at, id(906))).rejects.toMatchObject({ kind });
  }
});

it('times are entered in the school\'s own zone; a time skipped by the clock change is refused', () => {
  expect(draftTimes({ when: '2026-12-20T10:00', minutes: 45, place: '' }, 'America/Los_Angeles'))
    .toEqual({ startsAt: '2026-12-20T18:00:00.000Z', endsAt: '2026-12-20T18:45:00.000Z' });
  expect(draftTimes({ when: '2027-03-14T02:30', minutes: 60, place: '' }, 'America/Los_Angeles')).toBe('NONEXISTENT');
  expect(draftTimes({ when: '', minutes: 60, place: '' }, 'America/Los_Angeles')).toBe('INVALID');
  expect(draftTimes({ when: '2026-12-20T10:00', minutes: 50, place: '' }, 'America/Los_Angeles')).toBe('INVALID');
});

const view = (over: Partial<ViewProps> = {}) => renderToStaticMarkup(<CardAppointmentsView language="en" name="Paul" zone="America/Los_Angeles" busy={null} notice={null}
  book={{ when: '', minutes: 60, place: '' }} moving={null} fallback={<p>read-only list</p>}
  read={{ state: 'READY', data: { bookingLeadId: lead, appointments: [appt(), appt({ id: consult, appointmentType: 'CONSULTATION' }), appt({ id: id(442), status: 'COMPLETED' })], inClassAppointmentIds: [] } }} {...over}/>);

it('Appointments tab: a scheduled trial can be moved or closed; a consultation or a closed trial is read-only; booking needs a lead and the school clock', () => {
  const html = view();
  expect(html.match(/data-testid="appointment"/g)).toHaveLength(3);
  expect(html.match(/data-testid="appointment-move"/g)).toHaveLength(1);
  expect(html).toContain('data-testid="appointment-came"'); expect(html).toContain('data-testid="appointment-no-show"'); expect(html).toContain('data-testid="appointment-cancel"');
  expect(html).toContain('Consultation'); expect(html).toContain('Came');
  expect(html).toContain('data-testid="appointments-book"'); expect(html).toContain('America/Los_Angeles'); expect(html).toContain('Nothing is sent to Paul');
  expect(html).toMatch(/data-testid="appointments-book-button"[^>]*disabled|disabled=""[^>]*data-testid="appointments-book-button"/);
  const noLead = view({ read: { state: 'READY', data: { bookingLeadId: null, appointments: [], inClassAppointmentIds: [] } } });
  // A trial the walk-in kiosk booked into a class can be closed but not moved.
  const kiosk = view({ read: { state: 'READY', data: { bookingLeadId: lead, appointments: [appt()], inClassAppointmentIds: [appt().id] } } });
  expect(kiosk).not.toContain('data-testid="appointment-move"'); expect(kiosk).toContain('data-testid="appointment-came"');
  expect(kiosk).toContain('data-testid="appointment-in-class"'); expect(kiosk).toContain('cancel it and book again');
  expect(noLead).toContain('data-testid="appointments-no-lead"'); expect(noLead).toContain('add Paul as a lead first'); expect(noLead).not.toContain('appointments-book-button');
  const noClock = view({ zone: null });
  expect(noClock).toContain('time zone could not be read'); expect(noClock).not.toContain('appointment-move');
  const moving = view({ moving: { id: trial, draft: { when: '2026-12-21T10:00', minutes: 60, place: '' } } });
  expect(moving).toContain('data-testid="appointment-move-form"'); expect(moving).toContain('Save new time'); expect(moving).not.toContain('data-testid="appointment-move"');
  const busy = view({ busy: `close:${trial}` });
  expect(busy).toContain('Saving…'); expect(busy).toMatch(/disabled=""[^>]*data-testid="appointment-move"/);
  expect(view({ read: { state: 'DENIED' } })).toBe('<p>read-only list</p>');
  const failed = view({ read: { state: 'FAILED' } });
  expect(failed).toContain('read-only list'); expect(failed).toContain('could not be loaded');
  expect(view({ language: 'es', notice: { tone: 'blocked', text: APPOINTMENT_COPY.es.e_STALE } })).toContain('Alguien cambió esta prueba');
});

it('the card hands its read-only list to the appointments tools, which show it when their own read is not allowed', () => {
  const card = verifySchoolContactCard({ generatedAt: '2026-12-15T10:00:00.000Z',
    person: { personId: person, version: 1, givenName: 'Paul', familyName: 'Becker', email: null, phoneE164: null, createdAt: '2026-12-01T10:00:00.000Z' },
    overview: { segment: 'PROSPECT', planName: null, programName: null, membershipEndsAt: null, ranks: [], openLead: true },
    family: { allowed: false }, appointments: { allowed: true, items: [{ startsAt: '2026-12-20T18:00:00.000Z', endsAt: '2026-12-20T19:00:00.000Z', type: 'TRIAL', status: 'SCHEDULED' }] }, tasks: { allowed: false },
    membership: { allowed: false }, billing: { allowed: false }, messages: { allowed: false }, timeline: [] }, person);
  let given: React.ReactNode = null;
  const html = renderToStaticMarkup(<ContactCard language="en" card={{ state: 'READY', card }} initialTab="appointments"
    appointmentsSlot={(_c, fallback) => { given = fallback; return <div data-testid="tools">{fallback}</div>; }}/>);
  expect(html).toContain('data-testid="tools"');
  expect(renderToStaticMarkup(<>{given}</>)).toContain('Trial');
  const plain = renderToStaticMarkup(<ContactCard language="en" card={{ state: 'READY', card }} initialTab="appointments"/>);
  expect(plain).not.toContain('data-testid="tools"'); expect(plain).toContain('Trial');
});
