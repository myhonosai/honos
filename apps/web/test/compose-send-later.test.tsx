import React, { type ReactElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';

const hooks = vi.hoisted(() => ({ cells: [] as unknown[], cursor: 0, effects: [] as (() => void)[] }));
vi.mock('react', async () => {
  const actual = await vi.importActual<typeof import('react')>('react');
  return { ...actual,
    useState: (initial: unknown) => { const i = hooks.cursor++; if (!(i in hooks.cells)) hooks.cells[i] = initial; return [hooks.cells[i], (value: unknown) => { hooks.cells[i] = typeof value === 'function' ? (value as (v: unknown) => unknown)(hooks.cells[i]) : value; }]; },
    useRef: (initial: unknown) => { const i = hooks.cursor++; if (!(i in hooks.cells)) hooks.cells[i] = { current: initial }; return hooks.cells[i]; },
    useEffect: (effect: () => (() => void) | void) => { const i = hooks.cursor++; if (!(i in hooks.cells)) { hooks.cells[i] = { setup: effect }; hooks.effects.push(() => { (hooks.cells[i] as { cleanup?: (() => void) | undefined }).cleanup = effect() || undefined; }); } },
  };
});
const people = vi.hoisted(() => ({ search: vi.fn() }));
vi.mock('../src/components/people/http', async () => {
  const actual = await vi.importActual<typeof import('../src/components/people/http')>('../src/components/people/http');
  return { ...actual, peopleApi: { ...actual.peopleApi, search: people.search } };
});
import { ComposeMessage } from '../src/components/family-messages/compose';
import { PersonRecordError, type PersonSummary } from '../src/components/people/http';
import { createDraft, listScheduled, rescheduleMessage, cancelMessage, sendLaterOk, ComposeUncertain, type ScheduledMessage } from '../src/components/family-messages/compose-http';
import { ScheduledMessages, fromLocalInput, localInputValue } from '../src/components/family-messages/scheduled-messages';

const id = (n: string) => `${n.repeat(8)}-${n.repeat(4)}-4${n.repeat(3)}-8${n.repeat(3)}-${n.repeat(12)}`;
const scope = { organizationId: id('1'), schoolId: id('2') };
const ana: PersonSummary = { personId: id('a'), givenName: 'Ana', familyName: 'Rivera', email: 'ana@example.test', phoneE164: '+15555550100' };
const ben: PersonSummary = { personId: id('b'), givenName: 'Ben', familyName: 'Lee', email: 'ben@example.test', phoneE164: null };
const base = `/api/v1/organizations/${scope.organizationId}/schools/${scope.schoolId}/communications/messages`;
const msg = (over: Record<string, unknown> = {}) => ({ id: id('d'), recipientPersonId: ana.personId, channel: 'SMS', content: 'Class is cancelled tonight', lifecycle: 'DRAFT',
  createdByPrincipalId: id('7'), version: 1, createdAt: '2026-11-16T10:00:00Z', updatedAt: '2026-11-16T10:00:00Z', ...over });
const ok = (data: unknown, status = 201) => Response.json({ data, meta: { requestId: id('8'), correlationId: id('8'), replayed: false } }, { status });
const problem = (status: number, code?: string) => Response.json(code ? { code, detail: 'x' } : { message: 'x' }, { status });

type Element = ReactElement<Record<string, any>>;
function elements(node: unknown): Element[] { if (Array.isArray(node)) return node.flatMap(elements); if (!React.isValidElement(node)) return []; const e = node as Element; return [e, ...elements(e.props.children)]; }
function text(node: unknown): string { if (Array.isArray(node)) return node.map(text).join(' '); if (React.isValidElement(node)) return text((node as Element).props.children); return typeof node === 'string' || typeof node === 'number' ? String(node) : ''; }
let channel: 'SMS' | 'EMAIL' = 'SMS';
let school: string | null = 'Sunrise Dojo';
let locks: boolean[] = [];
let initial = '';
let initialSubject = '';
function render(): Element { hooks.cursor = 0; const tree = ComposeMessage({ scope, channel, schoolName: school, initialContent: initial, initialSubject, onLockChange: v => locks.push(v) }) as Element; hooks.effects.splice(0).forEach(run => run()); return tree; }
function unmount(): void { for (const cell of hooks.cells) if (cell && typeof cell === 'object' && 'cleanup' in cell) (cell as { cleanup?: () => void }).cleanup?.(); }
const all = () => elements(render());
const field = (name: string, value?: string) => all().find(e => e.props.name === name && (value === undefined || e.props.value === value));
const forms = () => all().filter(e => e.type === 'form');
const settle = async () => { for (let i = 0; i < 60; i++) await Promise.resolve(); };
async function findAndPick(person = ana): Promise<void> {
  people.search.mockResolvedValue([ana, ben]);
  render(); field('composeQuery')!.props.onChange({ target: { value: 'Rivera' } });
  forms()[0]!.props.onSubmit({ preventDefault() {} }); await settle();
  all().find(e => e.props['data-person'] === person.personId)!.props.onClick();
}
function write(value: string): void { field('composeContent')!.props.onChange({ target: { value } }); }
function subject(value: string): void { field('composeSubject')!.props.onChange({ target: { value } }); }
function confirm(): void { field('confirmCompose')!.props.onChange({ target: { checked: true } }); }
function send(): void { forms().find(f => String(f.props['aria-label']).startsWith('Message to'))!.props.onSubmit({ preventDefault() {} }); }
const calls = (fetcher: { mock: { calls: unknown[][] } }) => fetcher.mock.calls.map(c => ({ path: c[0], key: ((c[1] as RequestInit).headers as Record<string, string>)['Idempotency-Key'], body: JSON.parse(String((c[1] as RequestInit).body)) }));


const NOW = new Date('2026-12-16T10:00:00Z');
beforeEach(() => { hooks.cells = []; hooks.cursor = 0; hooks.effects = []; people.search.mockReset(); channel = 'SMS'; school = 'Sunrise Dojo'; locks = []; initial = ''; initialSubject = '';
  vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(NOW); });
afterEach(() => { unmount(); vi.useRealTimers(); vi.restoreAllMocks(); });
const inHours = (h: number) => new Date(NOW.getTime() + h * 3_600_000);
const waiting = (over: Partial<Record<string, unknown>> = {}) => msg({ lifecycle: 'QUEUED', version: 2, scheduledAt: inHours(3).toISOString(), ...over });
const item: ScheduledMessage = { messageId: id('d'), version: 2, channel: 'SMS', content: 'See you Saturday', subject: null, scheduledAt: inHours(3).toISOString() };

describe('Send later: http', () => {
  it('keeps the time inside 5 minutes to 60 days ahead', () => {
    expect(sendLaterOk(new Date(NOW.getTime() + 4 * 60_000), NOW)).toBe(false);
    expect(sendLaterOk(new Date(NOW.getTime() + 5 * 60_000), NOW)).toBe(true);
    expect(sendLaterOk(new Date(NOW.getTime() + 60 * 86_400_000), NOW)).toBe(true);
    expect(sendLaterOk(new Date(NOW.getTime() + 61 * 86_400_000), NOW)).toBe(false);
    expect(sendLaterOk(new Date(Number.NaN), NOW)).toBe(false);
    expect(fromLocalInput('nope')).toBeNull();
    expect(localInputValue(fromLocalInput('2026-12-20T09:30')!)).toBe('2026-12-20T09:30');
  });
  it('sends the time with the draft and refuses an answer with another time', async () => {
    const at = inHours(2).toISOString();
    const fetcher = vi.spyOn(globalThis, 'fetch');
    fetcher.mockResolvedValueOnce(ok(msg({ scheduledAt: at })));
    await expect(createDraft(scope, ana.personId, 'SMS', 'Hi', id('e'), null, at)).resolves.toMatchObject({ messageId: id('d') });
    expect(calls(fetcher)[0]!.body).toEqual({ recipientPersonId: ana.personId, channel: 'SMS', content: 'Hi', scheduledAt: at });
    fetcher.mockResolvedValueOnce(ok(msg({ scheduledAt: inHours(5).toISOString() })));
    await expect(createDraft(scope, ana.personId, 'SMS', 'Hi', id('e'), null, at)).rejects.toBeInstanceOf(ComposeUncertain);
    fetcher.mockResolvedValueOnce(ok(msg({ scheduledAt: at })));
    await expect(createDraft(scope, ana.personId, 'SMS', 'Hi', id('e'))).rejects.toBeInstanceOf(ComposeUncertain);
    await expect(createDraft(scope, ana.personId, 'SMS', 'Hi', id('e'), null, 'later')).rejects.toMatchObject({ reason: 'INVALID' });
  });
  it('lists only checked waiting messages for this person and channel', async () => {
    const fetcher = vi.spyOn(globalThis, 'fetch');
    fetcher.mockResolvedValueOnce(ok([waiting(), waiting({ id: id('c'), channel: 'EMAIL', emailSubject: 'Hi' })], 200));
    expect(await listScheduled(scope, ana.personId, 'SMS')).toEqual({ state: 'UNAVAILABLE' });
    expect(String(fetcher.mock.calls[0]![0])).toBe(`${base}?recipientPersonId=${ana.personId}&channel=SMS&scheduled=WAITING&limit=50`);
    fetcher.mockResolvedValueOnce(ok([waiting()], 200));
    expect(await listScheduled(scope, ana.personId, 'SMS')).toEqual({ state: 'READY', items: [{ messageId: id('d'), version: 2, channel: 'SMS', content: 'Class is cancelled tonight', subject: null, scheduledAt: inHours(3).toISOString() }] });
    fetcher.mockResolvedValueOnce(ok([waiting({ recipientPersonId: ben.personId })], 200));
    expect(await listScheduled(scope, ana.personId, 'SMS')).toEqual({ state: 'UNAVAILABLE' });
    fetcher.mockResolvedValueOnce(problem(403));
    expect(await listScheduled(scope, ana.personId, 'SMS')).toEqual({ state: 'DENIED' });
    fetcher.mockRejectedValueOnce(new Error('offline'));
    expect(await listScheduled(scope, ana.personId, 'SMS')).toEqual({ state: 'UNAVAILABLE' });
  });
  it('moves or cancels at the listed version and maps a message that already started', async () => {
    const at = inHours(6).toISOString();
    const fetcher = vi.spyOn(globalThis, 'fetch');
    fetcher.mockResolvedValueOnce(ok(waiting({ version: 3, scheduledAt: at }), 200));
    await expect(rescheduleMessage(scope, item, at, id('e'))).resolves.toEqual({ messageId: id('d'), version: 3 });
    fetcher.mockResolvedValueOnce(ok(msg({ lifecycle: 'CANCELLED', version: 3 }), 200));
    await expect(cancelMessage(scope, item, id('f'))).resolves.toEqual({ messageId: id('d'), version: 3 });
    expect(calls(fetcher)).toEqual([
      { path: `${base}/${id('d')}/reschedule`, key: id('e'), body: { expectedVersion: 2, scheduledAt: at } },
      { path: `${base}/${id('d')}/cancel`, key: id('f'), body: { expectedVersion: 2 } }]);
    fetcher.mockResolvedValueOnce(problem(409, 'MESSAGE_NOT_SCHEDULED'));
    await expect(cancelMessage(scope, item, id('f'))).rejects.toMatchObject({ reason: 'NOT_SCHEDULED' });
    fetcher.mockResolvedValueOnce(ok(waiting({ version: 3 }), 200));
    await expect(rescheduleMessage(scope, item, at, id('e'))).rejects.toBeInstanceOf(ComposeUncertain);
  });
});

describe('Send later: composer', () => {
  function later(value: string): void {
    all().find(e => e.props.name === 'composeWhen' && e.props.checked === false)!.props.onChange();
    field('composeLaterAt')!.props.onChange({ target: { value } });
  }
  it('schedules with the picked time, then shows the time and the scheduled list', async () => {
    await findAndPick(); write('See you Saturday');
    later(localInputValue(inHours(2)));
    const at = inHours(2).toISOString();
    expect(text(render())).toContain(' Schedule this to Ana Rivera by text on ');
    confirm();
    const fetcher = vi.spyOn(globalThis, 'fetch');
    fetcher.mockResolvedValueOnce(ok(msg({ content: 'See you Saturday', scheduledAt: at })));
    fetcher.mockResolvedValueOnce(ok(msg({ content: 'See you Saturday', scheduledAt: at, lifecycle: 'QUEUED', version: 2 }), 200));
    send(); await settle();
    const sent = calls(fetcher);
    expect(sent[0]!.body).toEqual({ recipientPersonId: ana.personId, channel: 'SMS', content: 'See you Saturday', scheduledAt: at });
    expect(sent[1]!.path).toBe(`${base}/${id('d')}/queue`);
    const tree = render();
    expect(text(tree)).toContain('Scheduled for Ana Rivera by text on ');
    expect(elements(tree).find(e => e.type === ScheduledMessages)!.props).toMatchObject({ personId: ana.personId, channel: 'SMS', refresh: 1 });
    expect(field('composeLaterAt')).toBeUndefined();
  });
  it('will not schedule a time too soon or too far, and a retry keeps the same time', async () => {
    await findAndPick(); write('See you Saturday');
    later(localInputValue(new Date(NOW.getTime() + 2 * 60_000)));
    expect(text(render())).toContain('Pick a time at least 5 minutes ahead and within 60 days.');
    expect(field('confirmCompose')!.props.disabled).toBe(true);
    field('composeLaterAt')!.props.onChange({ target: { value: localInputValue(inHours(24 * 61)) } });
    expect(field('confirmCompose')!.props.disabled).toBe(true);
    field('composeLaterAt')!.props.onChange({ target: { value: localInputValue(inHours(4)) } });
    confirm();
    const fetcher = vi.spyOn(globalThis, 'fetch');
    fetcher.mockRejectedValueOnce(new Error('offline'));
    send(); await settle();
    vi.setSystemTime(new Date(NOW.getTime() + 30 * 60_000));
    fetcher.mockResolvedValueOnce(ok(msg({ content: 'See you Saturday', scheduledAt: inHours(4).toISOString() })));
    fetcher.mockResolvedValueOnce(ok(msg({ lifecycle: 'QUEUED', version: 2, scheduledAt: inHours(4).toISOString() }), 200));
    all().find(e => e.type === 'button' && text(e.props.children) === 'Retry the same message')!.props.onClick(); await settle();
    const sent = calls(fetcher);
    expect(sent[0]!.key).toBe(sent[1]!.key);
    expect(sent[1]!.body.scheduledAt).toBe(inHours(4).toISOString());
    expect(text(render())).toContain('Scheduled for Ana Rivera');
  });
  it('Send now stays the default and sends no time', async () => {
    await findAndPick(); write('Hi'); confirm();
    const fetcher = vi.spyOn(globalThis, 'fetch');
    fetcher.mockResolvedValueOnce(ok(msg({ content: 'Hi' })));
    fetcher.mockResolvedValueOnce(ok(msg({ content: 'Hi', lifecycle: 'QUEUED', version: 2 }), 200));
    send(); await settle();
    expect('scheduledAt' in calls(fetcher)[0]!.body).toBe(false);
    expect(text(render())).toContain('Queued to send to Ana Rivera by text.');
  });
});

describe('Send later: scheduled list', () => {
  const show = () => { hooks.cursor = 0; const tree = ScheduledMessages({ scope, personId: ana.personId, personName: 'Ana Rivera', channel: 'SMS', refresh: 0 }) as Element | null; hooks.effects.splice(0).forEach(run => run()); return tree; };
  const button = (label: string) => elements(show()).find(e => e.type === 'button' && text(e.props.children) === label)!;
  it('lists waiting messages and cancels one at its version, retrying an unanswered cancel with the same key', async () => {
    const fetcher = vi.spyOn(globalThis, 'fetch');
    fetcher.mockResolvedValueOnce(ok([waiting({ content: 'See you Saturday' })], 200));
    show(); await settle();
    expect(text(show())).toContain('See you Saturday');
    fetcher.mockRejectedValueOnce(new Error('offline'));
    button('Cancel').props.onClick(); await settle();
    expect(text(show())).toContain('Not sure the change went through.');
    fetcher.mockResolvedValueOnce(ok(msg({ lifecycle: 'CANCELLED', version: 3 }), 200));
    button('Cancel').props.onClick(); await settle();
    const posts = calls({ mock: { calls: fetcher.mock.calls.filter(c => (c[1] as RequestInit).method === 'POST') } });
    expect(posts.map(p => p.body)).toEqual([{ expectedVersion: 2 }, { expectedVersion: 2 }]);
    expect(posts[0]!.key).toBe(posts[1]!.key);
    expect(text(show())).toContain('Cancelled. Nothing will be sent to Ana Rivera.');
  });
  it('changes the time only to a time in the window, and shows a message that already started', async () => {
    const fetcher = vi.spyOn(globalThis, 'fetch');
    fetcher.mockResolvedValueOnce(ok([waiting()], 200));
    show(); await settle();
    button('Change time').props.onClick();
    const box = () => elements(show()).find(e => e.props.type === 'datetime-local')!;
    box().props.onChange({ target: { value: localInputValue(new Date(NOW.getTime() + 60_000)) } });
    button('Save time').props.onClick(); await settle();
    expect(text(show())).toContain('Pick a time at least 5 minutes ahead');
    expect(fetcher.mock.calls.filter(c => (c[1] as RequestInit).method === 'POST')).toHaveLength(0);
    box().props.onChange({ target: { value: localInputValue(inHours(8)) } });
    fetcher.mockResolvedValueOnce(problem(409, 'MESSAGE_NOT_SCHEDULED'));
    button('Save time').props.onClick(); await settle();
    expect(calls({ mock: { calls: fetcher.mock.calls.filter(c => (c[1] as RequestInit).method === 'POST') } })[0]!.body).toEqual({ expectedVersion: 2, scheduledAt: inHours(8).toISOString() });
    expect(text(show())).toContain('already started sending or was cancelled');
  });
  it('shows nothing for a role without message access', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(problem(403));
    show(); await settle();
    expect(show()).toBeNull();
  });
});
