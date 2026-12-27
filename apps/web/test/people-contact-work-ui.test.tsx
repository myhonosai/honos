import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { verifySchoolContactCard, type ContactWork } from '@hon/contracts';
import { dueFromLocal, workApi } from '../src/components/people/card-work-http';
import { CardNotesView, CardWorkSummary, CardWorkTasksView, workFor, type ContactWorkHandle } from '../src/components/people/card-work';
import { CARD_WORK_COPY } from '../src/components/people/card-work-copy';
import { CARD_COPY } from '../src/components/people/contact-card-copy';
import { ContactCard, CARD_TABS } from '../src/components/people/contact-card';
import { initialCardTarget } from '../src/components/people/card-link';
import { id } from './account-status-fixtures';

// 0730 (owner audit 2026-12-03): notes and follow-up tasks on any contact, on the contact card.
beforeEach(() => { vi.stubGlobal('window', new EventTarget()); });
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const stub = (...answers: Response[]) => { const fetch = vi.fn(async () => answers.shift()!); vi.stubGlobal('fetch', fetch); return fetch; };
const signal = () => new AbortController().signal;
const school = id(2), person = id(610), now = Date.parse('2026-12-03T12:00:00.000Z');
const work = (over: Partial<ContactWork> = {}): ContactWork => ({ personId: person, canEdit: true,
  notes: [{ noteId: id(620), version: 2, body: 'Prefers evening calls.\nAsk about sparring.', pinned: true, authorName: 'Sam Lee', mine: true, createdAt: '2026-12-02T18:00:00.000Z' },
    { noteId: id(621), version: 1, body: 'Mom asked about summer camp.', pinned: false, authorName: 'Kim Park', mine: false, createdAt: '2026-12-03T09:00:00.000Z' }],
  tasks: [{ taskId: id(630), version: 1, title: 'Call about the trial class', priority: 'HIGH', status: 'OPEN', dueAt: '2026-12-01T17:00:00.000Z', createdByName: 'Sam Lee', createdAt: '2026-11-30T10:00:00.000Z', closedAt: null, assigneeId: id(640), assigneeName: 'Kim Park' },
    { taskId: id(631), version: 1, title: 'Send the uniform size chart', priority: 'LOW', status: 'OPEN', dueAt: null, createdByName: 'Kim Park', createdAt: '2026-12-01T10:00:00.000Z', closedAt: null, assigneeId: null, assigneeName: null },
    { taskId: id(632), version: 3, title: 'Book the belt test', priority: 'NORMAL', status: 'DONE', dueAt: null, createdByName: 'Sam Lee', createdAt: '2026-11-20T10:00:00.000Z', closedAt: '2026-11-28T10:00:00.000Z', assigneeId: null, assigneeName: null }],
  assignees: [{ assigneeId: id(640), name: 'Kim Park' }, { assigneeId: id(641), name: 'Lee Choi' }],
  ...over });
const ready = (over: Partial<ContactWork> = {}) => ({ state: 'READY', work: work(over) } as const);

it('reads and changes notes and tasks by fixed same-origin paths, one key per change, and verifies the answer', async () => {
  let fetch = stub(json({ data: work() }));
  expect(await workApi.read(school, person, signal())).toEqual(work());
  expect((fetch.mock.calls[0] as unknown as [string])[0]).toBe(`/api/v1/school/schools/${school}/people/${person}/work`);
  fetch = stub(json({ data: { noteId: id(622), work: work() } }));
  const key = id(699);
  await workApi.note({ schoolId: school, personId: person, action: 'ADD', noteId: null, expectedVersion: null, body: '  Hello  ' }, key, signal(), () => true);
  const [path, init] = fetch.mock.calls[0] as unknown as [string, RequestInit & { headers: Record<string, string> }];
  expect(path).toBe('/api/v1/school/people/notes');
  expect(init.method).toBe('POST'); expect(init.headers['Idempotency-Key']).toBe(key); expect(init.headers['X-HON-Human-Command']).toBe('school-person-record');
  expect(JSON.parse(init.body as string)).toEqual({ schoolId: school, personId: person, action: 'ADD', noteId: null, expectedVersion: null, body: 'Hello' });
  fetch = stub(json({ data: { taskId: id(633), work: work() } }));
  await workApi.task({ schoolId: school, personId: person, action: 'DONE', taskId: id(630), expectedVersion: 1, title: null, dueAt: null, priority: null }, key, signal(), () => true);
  expect((fetch.mock.calls[0] as unknown as [string])[0]).toBe('/api/v1/school/people/tasks');
  // Another person's answer, an extra field, and a refused body never reach the page.
  stub(json({ data: work({ personId: id(611) }) }));
  await expect(workApi.read(school, person, signal())).rejects.toMatchObject({ kind: 'UNKNOWN' });
  stub(json({ data: { ...work(), removed: [] } }));
  await expect(workApi.read(school, person, signal())).rejects.toMatchObject({ kind: 'UNKNOWN' });
  fetch = stub();
  await expect(workApi.note({ schoolId: school, personId: person, action: 'ADD', noteId: null, expectedVersion: null, body: ' ' }, key, signal(), () => true)).rejects.toMatchObject({ kind: 'INVALID' });
  await expect(workApi.task({ schoolId: school, personId: person, action: 'ADD', taskId: null, expectedVersion: null, title: 'x', dueAt: '2026-12-01', priority: 'LOW' }, key, signal(), () => true)).rejects.toMatchObject({ kind: 'INVALID' });
  expect(fetch).not.toHaveBeenCalled();
  // Closed refusals: a note or task changed meanwhile reads as a conflict; no permission reads as denied.
  for (const [status, code, kind] of [[404, 'CONTACT_NOTE_UNAVAILABLE', 'CONFLICT'], [409, 'PERSON_VERSION_CONFLICT', 'CONFLICT'], [400, 'PERSON_UNCHANGED', 'UNCHANGED'], [403, 'PERSON_FORBIDDEN', 'DENIED'], [503, 'PERSON_BUSY', 'BUSY']] as const) {
    stub(json({ code }, status));
    await expect(workApi.note({ schoolId: school, personId: person, action: 'PIN', noteId: id(621), expectedVersion: 1, body: null }, key, signal(), () => true)).rejects.toMatchObject({ kind });
  }
});

it('turns the due box into the exact UTC instant the server takes', () => {
  expect(dueFromLocal('')).toBeNull();
  expect(dueFromLocal('2026-12-10T17:30')).toBe(new Date('2026-12-10T17:30').toISOString());
  expect(dueFromLocal('2026-12-10T17:30')).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
  expect(dueFromLocal('nonsense')).toBe('INVALID');
  expect(dueFromLocal('1999-01-01T00:00')).toBe('INVALID');
});

it('Notes tab: add box for editors, pinned first with author and time, pin and remove; read-only without the edit permission', () => {
  const html = renderToStaticMarkup(<CardNotesView language="en" state={ready()} onChange={async () => true}/>);
  expect(html).toContain('New note'); expect(html).toContain('Add note'); expect(html).toContain('0 of 2,000');
  expect(html.indexOf('Prefers evening calls.')).toBeLessThan(html.indexOf('Mom asked about summer camp.'));
  expect(html).toContain('Pinned'); expect(html).toContain('Sam Lee (you)'); expect(html).toContain('Kim Park ·');
  expect(html).toContain('Unpin'); expect(html).toContain('Pin to top'); expect(html).toContain('>Remove<');
  const readOnly = renderToStaticMarkup(<CardNotesView language="en" state={ready({ canEdit: false })} onChange={async () => true}/>);
  expect(readOnly).not.toContain('Add note'); expect(readOnly).not.toContain('Pin to top'); expect(readOnly).toContain('your role can’t change them');
  expect(renderToStaticMarkup(<CardNotesView language="en" state={ready({ notes: [] })}/>)).toContain('No notes yet.');
  expect(renderToStaticMarkup(<CardNotesView language="en" state={{ state: 'DENIED' }}/>)).toContain('Your role doesn’t include notes and tasks.');
  expect(renderToStaticMarkup(<CardNotesView language="en" state={ready()} notice="changed" onChange={async () => true}/>)).toContain('Showing the latest');
  expect(renderToStaticMarkup(<CardNotesView language="ko" state={ready()} onChange={async () => true}/>)).toContain('메모 추가');
});

it('Follow-ups tab: the contact’s own tasks with Add task, overdue marked, Done and Cancel when open, Reopen when closed', () => {
  const html = renderToStaticMarkup(<CardWorkTasksView language="en" state={ready()} now={now} onChange={async () => true}/>);
  expect(html).toContain('Tasks for this contact'); expect(html).toContain('Add task'); expect(html).toContain('type="datetime-local"');
  expect(html).toMatch(/data-status="OPEN" data-overdue="true"[^]*Call about the trial class[^]*Overdue ·/);
  expect(html).toContain('Send the uniform size chart'); expect(html).toContain('Added by Kim Park');
  expect(html).toMatch(/Book the belt test[^]*Done[^]*Reopen/); expect(html).toContain('Cancel task');
  expect(html).toMatch(/Tasks for this contact<span[^>]*>2<\/span>/);
  const readOnly = renderToStaticMarkup(<CardWorkTasksView language="en" state={ready({ canEdit: false })} now={now} onChange={async () => true}/>);
  expect(readOnly).not.toContain('Add task'); expect(readOnly).not.toContain('Reopen'); expect(readOnly).toContain('Call about the trial class');
  expect(renderToStaticMarkup(<CardWorkTasksView language="es" state={ready({ tasks: [] })} onChange={async () => true}/>)).toContain('Aún no hay tareas.');
});

it('Overview shows the pinned note and the next open task, and nothing when there is neither', () => {
  const html = renderToStaticMarkup(<CardWorkSummary language="en" state={ready()} now={now}/>);
  expect(html).toContain('Pinned note'); expect(html).toContain('Prefers evening calls.');
  expect(html).toContain('Next task · 2 open'); expect(html).toContain('Call about the trial class'); expect(html).toContain('data-overdue="true"');
  expect(renderToStaticMarkup(<CardWorkSummary language="en" state={ready({ notes: [], tasks: [] })}/>)).toBe('');
  expect(renderToStaticMarkup(<CardWorkSummary language="en" state={{ state: 'LOADING' }}/>)).toBe('');
  // The shared read is shown only for the contact it belongs to.
  const handle = { personId: person, state: ready(), busy: false, notice: null, note: async () => true, task: async () => true } as ContactWorkHandle;
  expect(workFor(handle, person.toUpperCase())).toEqual(ready()); expect(workFor(handle, id(611))).toEqual({ state: 'LOADING' });
});

it('the card has a Notes tab and puts the contact’s tasks above any lead follow-ups', () => {
  expect(CARD_TABS).toContain('notes');
  expect(initialCardTarget(`?person=${person}&tab=notes`)).toEqual({ personId: person, tab: 'notes' });
  const body = { generatedAt: '2026-11-15T10:00:00.000Z',
    person: { personId: person, version: 1, givenName: 'Avery', familyName: 'Able', email: null, phoneE164: null, createdAt: '2026-08-01T10:00:00.000Z' },
    overview: { segment: 'STUDENT', planName: 'Kids monthly', programName: null, membershipEndsAt: null, ranks: [], openLead: true },
    family: { allowed: false }, appointments: { allowed: false }, tasks: { allowed: true, items: [{ title: 'Lead: confirm the trial', status: 'OPEN', priority: 'NORMAL', dueAt: null }] },
    membership: { allowed: false }, billing: { allowed: false }, messages: { allowed: false }, timeline: [] };
  const card = { state: 'READY', card: verifySchoolContactCard(body, person) } as const;
  const slots = { notesSlot: () => <p>NOTES-SLOT</p>, workTasksSlot: () => <p>OWN-TASKS</p>, workSummarySlot: () => <p>SUMMARY-SLOT</p> };
  const tab = (initialTab: (typeof CARD_TABS)[number], s = slots) => renderToStaticMarkup(<ContactCard language="en" card={card} initialTab={initialTab} {...s}/>);
  expect(tab('overview')).toMatch(/data-tab="notes" data-allowed="true">Notes &amp; follow-ups</); expect(tab('overview')).toContain('SUMMARY-SLOT');
  expect(tab('notes')).toContain('NOTES-SLOT');
  const tasks = tab('tasks');
  expect(tasks.indexOf('OWN-TASKS')).toBeLessThan(tasks.indexOf('Lead follow-ups')); expect(tasks).toContain('Lead: confirm the trial');
  // Without the slots (another page), the card is unchanged: no Notes access, lead follow-ups as before.
  expect(tab('notes', {} as typeof slots)).toMatch(/data-testid="contact-part-notes" data-allowed="false"/);
  expect(tab('tasks', {} as typeof slots)).toContain('Lead: confirm the trial');
  const denied = { ...body, tasks: { allowed: false } };
  expect(renderToStaticMarkup(<ContactCard language="en" card={{ state: 'READY', card: verifySchoolContactCard(denied, person) }} initialTab="tasks" {...slots}/>)).not.toContain('Your role doesn’t include this.');
});

it('every language has every label', () => {
  const keys = Object.keys(CARD_WORK_COPY.en).sort();
  for (const lang of ['ko', 'es'] as const) expect(Object.keys(CARD_WORK_COPY[lang]).sort()).toEqual(keys);
  for (const lang of ['en', 'ko', 'es'] as const) { expect(CARD_COPY[lang].notes).toBeTruthy(); expect(CARD_COPY[lang].leadFollowUps).toBeTruthy(); }
});

it('0769: assigns an open task by a fixed path, shows who has it, and offers the picker only to editors with a staff list', async () => {
  const key = '99999999-9999-4999-8999-999999999999';
  const fetch = stub(json({ data: { taskId: id(631), work: work() } }));
  await workApi.assign({ schoolId: school, personId: person, taskId: id(631), expectedVersion: 1, assigneeId: id(641) }, key, signal(), () => true);
  const [path, init] = fetch.mock.calls[0] as unknown as [string, RequestInit & { headers: Record<string, string> }];
  expect(path).toBe('/api/v1/school/people/tasks/assign');
  expect(init.headers['Idempotency-Key']).toBe(key);
  expect(JSON.parse(init.body as string)).toEqual({ schoolId: school, personId: person, taskId: id(631), expectedVersion: 1, assigneeId: id(641) });
  await expect(workApi.assign({ schoolId: school, personId: person, taskId: id(631), expectedVersion: 1, assigneeId: 'nope' }, key, signal(), () => true)).rejects.toMatchObject({ kind: 'INVALID' });
  // A reader that cannot edit must not be handed the staff list.
  stub(json({ data: work({ canEdit: false }) }));
  await expect(workApi.read(school, person, signal())).rejects.toMatchObject({ kind: 'UNKNOWN' });
  const html = renderToStaticMarkup(<CardWorkTasksView language="en" state={ready()} now={now} onChange={async () => true} onAssign={async () => true}/>);
  expect(html).toContain('Assigned to Kim Park');
  expect(html.match(/data-testid="card-task-assign"/g)).toHaveLength(2);
  expect(html).toContain('Lee Choi');
  expect(renderToStaticMarkup(<CardWorkTasksView language="en" state={ready({ canEdit: false, assignees: [] })} now={now}/>)).not.toContain('card-task-assign');
  expect(renderToStaticMarkup(<CardWorkTasksView language="en" state={ready({ assignees: [] })} now={now} onChange={async () => true} onAssign={async () => true}/>)).not.toContain('card-task-assign');
});
