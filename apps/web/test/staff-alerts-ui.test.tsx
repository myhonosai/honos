import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { STAFF_ALERTS_API, STAFF_ALERTS_COMMAND, StaffAlertError, prepareStaffAlerts } from '../src/components/staff-alerts/http';
import { StaffAlertSwitchesView, withSwitch } from '../src/components/staff-alerts/staff-alert-switches';
import { STAFF_ALERT_SWITCHES } from '@hon/contracts';
import { conversationDeepLink } from '../src/components/conversations/staff-conversations';

// 0780/0795 staff alerts: each person's own "Email me when" switches on Leads, Texts and Settings › Staff alerts. Nothing is sent from here.

const id = (n: number) => `${String(n).repeat(8)}-${String(n).repeat(4)}-4${String(n).repeat(3)}-8${String(n).repeat(3)}-${String(n).repeat(12)}`;
const SCOPE = { organizationId: id(1), schoolId: id(2) };
const PATH = `/api/v1/organizations/${id(1)}/schools/${id(2)}/staff-alerts/me`;
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const SETTINGS = { newLeads: true, newMessages: false, newBookings: true, paymentFailures: false, expiringMemberships: false, promotions: true,
  canLeads: true, canMessages: true, canBookings: true, canPaymentFailures: false, canExpiringMemberships: true, canPromotions: true, version: 0 };
const SIX = { newLeads: true, newMessages: false, newBookings: true, paymentFailures: false, expiringMemberships: false, promotions: true };
const noop = () => {};
const input = (html: string, name: string) => html.match(new RegExp(`<input[^>]*name="${name}"[^>]*>`))?.[0] ?? '';
const view = (over: Partial<React.ComponentProps<typeof StaffAlertSwitchesView>> = {}) => renderToStaticMarkup(<StaffAlertSwitchesView
  {...{ language: 'en', phase: 'READY' as const, settings: SETTINGS, pending: null, onChange: noop, onRetry: noop, ...over }}/>);

afterEach(() => { vi.unstubAllGlobals(); });

describe('Staff alert transport (0780)', () => {
  it('freezes exactly the six switches with a fresh key for one verified school', () => {
    const a = prepareStaffAlerts(SCOPE, SIX), b = prepareStaffAlerts(SCOPE, SIX);
    expect(Object.isFrozen(a)).toBe(true); expect(a.key).not.toBe(b.key);
    expect(a.path).toBe(PATH); expect(JSON.parse(a.body)).toEqual(SIX);
    expect(() => prepareStaffAlerts({ organizationId: 'x', schoolId: id(2) }, SIX)).toThrow(StaffAlertError);
    expect(() => prepareStaffAlerts(SCOPE, { newLeads: true, newMessages: true } as typeof SIX)).toThrow(StaffAlertError);
  });
  it('changing one switch sends the other five as shown', () => {
    expect(withSwitch(SETTINGS, 'paymentFailures', true)).toEqual({ ...SIX, paymentFailures: true });
    expect(withSwitch(SETTINGS, 'newLeads', false)).toEqual({ ...SIX, newLeads: false });
  });
  it('reads the exact envelope and treats drift as unavailable', async () => {
    const fetchMock = vi.fn(async () => json(200, { data: SETTINGS }));
    vi.stubGlobal('fetch', fetchMock);
    await expect(STAFF_ALERTS_API.read(SCOPE, new AbortController().signal)).resolves.toEqual(SETTINGS);
    expect((fetchMock.mock.calls[0] as unknown as [string])[0]).toBe(PATH);
    vi.stubGlobal('fetch', vi.fn(async () => json(200, { data: { ...SETTINGS, extra: 1 } })));
    expect(((await STAFF_ALERTS_API.read(SCOPE, new AbortController().signal).catch((e: unknown) => e)) as StaffAlertError).kind).toBe('UNAVAILABLE');
    vi.stubGlobal('fetch', vi.fn(async () => json(403, { code: 'STAFF_ALERT_FORBIDDEN' })));
    expect(((await STAFF_ALERTS_API.read(SCOPE, new AbortController().signal).catch((e: unknown) => e)) as StaffAlertError).kind).toBe('FORBIDDEN');
  });
  it('sends the human-command header and key; an unanswered save is UNKNOWN, never saved', async () => {
    const fetchMock = vi.fn(async (_path: string, _init: RequestInit) => json(200, { data: { record: { ...SETTINGS, newMessages: true, version: 1 }, replayed: false } }));
    vi.stubGlobal('fetch', fetchMock);
    const prepared = prepareStaffAlerts(SCOPE, { ...SIX, newMessages: true });
    await expect(STAFF_ALERTS_API.send(prepared)).resolves.toEqual({ record: { ...SETTINGS, newMessages: true, version: 1 }, replayed: false });
    const init = fetchMock.mock.calls[0]![1] as RequestInit & { headers: Record<string, string> };
    expect(init.method).toBe('POST');
    expect(init.headers['X-HON-Human-Command']).toBe(STAFF_ALERTS_COMMAND);
    expect(init.headers['Idempotency-Key']).toBe(prepared.key);
    expect(init.body).toBe(prepared.body);
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('network'); }));
    expect(((await STAFF_ALERTS_API.send(prepared).catch((e: unknown) => e)) as StaffAlertError).kind).toBe('UNKNOWN');
    vi.stubGlobal('fetch', vi.fn(async () => json(503, { code: 'STAFF_ALERTS_TIMEOUT' })));
    expect(((await STAFF_ALERTS_API.send(prepared).catch((e: unknown) => e)) as StaffAlertError).kind).toBe('UNKNOWN');
    vi.stubGlobal('fetch', vi.fn(async () => json(409, { code: 'STAFF_ALERT_IDEMPOTENCY_CONFLICT' })));
    expect(((await STAFF_ALERTS_API.send(prepared).catch((e: unknown) => e)) as StaffAlertError).kind).toBe('CONFLICT');
  });
});

describe('Staff alert switches (0780)', () => {
  it('shows both switches with their current state in plain words', () => {
    const html = view();
    expect(html).toContain('Email me when');
    expect(input(html, 'staff-alert-leads')).toContain('checked=""');
    expect(input(html, 'staff-alert-messages')).not.toContain('checked');
    expect(html).toContain('a new lead comes in');
    expect(html).toContain('a text or website chat comes in');
  });
  it('a switch the person may not turn on is locked and says why; one already on can still be turned off', () => {
    const html = view({ settings: { ...SETTINGS, newLeads: false, canLeads: false } });
    expect(input(html, 'staff-alert-leads')).toContain('disabled=""');
    expect(html).toContain('Lead alerts need access to People.');
    const on = view({ settings: { ...SETTINGS, newLeads: true, canLeads: false } });
    expect(input(on, 'staff-alert-leads')).not.toContain('disabled');
    expect(input(on, 'staff-alert-leads')).toContain('checked=""');
  });
  it('an unconfirmed save locks the switches and offers a clickable retry', () => {
    const html = view({ pending: { state: 'UNKNOWN' } });
    expect(html).toMatch(/<fieldset[^>]*disabled=""/);
    expect(html).toMatch(/<\/fieldset>.*Retry<\/button>/s);
    expect(view({ pending: { state: 'SAVED' } })).toContain('Saved.');
  });
  it('shows nothing to a person without access and says so when it cannot load', () => {
    expect(view({ phase: 'HIDDEN' })).toBe('');
    expect(view({ phase: 'LOADING' })).toBe('');
    expect(view({ phase: 'UNAVAILABLE', settings: null })).toContain('could not be loaded');
  });
  it('Settings shows all six switches in plain words, each locked when the role cannot turn it on', () => {
    const html = view({ kinds: STAFF_ALERT_SWITCHES });
    for (const name of ['leads', 'messages', 'bookings', 'payments', 'memberships', 'promotions']) expect(input(html, `staff-alert-${name}`)).not.toBe('');
    expect(html).toContain('a family books a class, appointment or event');
    expect(html).toContain('a payment fails');
    expect(html).toContain('a membership ends within a week and is not renewed');
    expect(html).toContain('a student is promoted to a new belt');
    expect(input(html, 'staff-alert-payments')).toContain('disabled=""');
    expect(html).toContain('Payment alerts need access to Payments.');
    expect(input(html, 'staff-alert-memberships')).not.toContain('disabled');
    expect(input(html, 'staff-alert-promotions')).toContain('checked=""');
    expect(view()).not.toContain('staff-alert-bookings');
  });
  it('speaks Korean and Spanish', () => {
    expect(view({ language: 'ko' })).toContain('이메일 알림');
    expect(view({ language: 'es' })).toContain('Avísame por email cuando');
  });
});

describe('Texts deep link (0780)', () => {
  it('opens only one well-formed conversation id', () => {
    expect(conversationDeepLink(`?conversation=${id(4).toUpperCase()}`)).toBe(id(4));
    expect(conversationDeepLink('?conversation=nope')).toBeNull();
    expect(conversationDeepLink(`?conversation=${id(4)}&conversation=${id(5)}`)).toBeNull();
    expect(conversationDeepLink('')).toBeNull();
  });
});
