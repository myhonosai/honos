import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { STAFF_ALERT_PHONE_API, STAFF_ALERTS_COMMAND, StaffAlertError, prepareStaffAlertPhone, toE164 } from '../src/components/staff-alerts/http';
import { StaffAlertTextsView } from '../src/components/staff-alerts/staff-alert-texts';

// 0820 "Text me about new leads": each person's own mobile, its code and one switch on Settings › Staff alerts. Nothing is sent from here.

const id = (n: number) => `${String(n).repeat(8)}-${String(n).repeat(4)}-4${String(n).repeat(3)}-8${String(n).repeat(3)}-${String(n).repeat(12)}`;
const SCOPE = { organizationId: id(1), schoolId: id(2) };
const PATH = `/api/v1/organizations/${id(1)}/schools/${id(2)}/staff-alerts/me/phone`;
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const PHONE = { phoneE164: '+15555550123', verified: false, codePending: true, leadTexts: false, canLeads: true, schoolCanText: true, version: 1 };
const noop = () => {};
const view = (over: Partial<React.ComponentProps<typeof StaffAlertTextsView>> = {}) => renderToStaticMarkup(<StaffAlertTextsView
  {...{ language: 'en', phase: 'READY' as const, phone: PHONE, pending: null, onCommand: noop, onRetry: noop, onBadPhone: noop, ...over }}/>);
const err = async (p: Promise<unknown>) => ((await p.catch((e: unknown) => e)) as StaffAlertError).kind;

afterEach(() => { vi.unstubAllGlobals(); });

describe('Staff alert text transport (0820)', () => {
  it('turns typed numbers into +E.164 or nothing', () => {
    expect(toE164('(555) 555-0123')).toBe('+15555550123');
    expect(toE164('1 555 555 0123')).toBe('+15555550123');
    expect(toE164('+44 7700 900123')).toBe('+447700900123');
    expect(toE164('555-0123')).toBeNull();
    expect(toE164('+0 123')).toBeNull();
    expect(toE164('')).toBeNull();
  });
  it('freezes the checked body with a fresh key on the phone or verify path', () => {
    const set = prepareStaffAlertPhone(SCOPE, 'SET', { phoneE164: '+15555550123', leadTexts: true });
    expect(Object.isFrozen(set)).toBe(true);
    expect(set.path).toBe(PATH);
    expect(JSON.parse(set.body)).toEqual({ phoneE164: '+15555550123', leadTexts: true });
    const verify = prepareStaffAlertPhone(SCOPE, 'VERIFY', { code: '012345' });
    expect(verify.path).toBe(`${PATH}/verify`);
    expect(verify.key).not.toBe(set.key);
    expect(() => prepareStaffAlertPhone(SCOPE, 'SET', { phoneE164: '5555550123', leadTexts: true })).toThrow(StaffAlertError);
    expect(() => prepareStaffAlertPhone(SCOPE, 'VERIFY', { code: '12345' })).toThrow(StaffAlertError);
  });
  it('reads the exact envelope, sends the command header and maps the code errors', async () => {
    const read = vi.fn(async () => json(200, { data: PHONE }));
    vi.stubGlobal('fetch', read);
    await expect(STAFF_ALERT_PHONE_API.read(SCOPE, new AbortController().signal)).resolves.toEqual(PHONE);
    expect((read.mock.calls[0] as unknown as [string])[0]).toBe(PATH);
    vi.stubGlobal('fetch', vi.fn(async () => json(200, { data: { ...PHONE, extra: 1 } })));
    expect(await err(STAFF_ALERT_PHONE_API.read(SCOPE, new AbortController().signal))).toBe('UNAVAILABLE');

    const receipt = { record: PHONE, codeQueued: true, codeAccepted: null, replayed: false };
    const send = vi.fn(async (_p: string, _i: RequestInit) => json(200, { data: receipt }));
    vi.stubGlobal('fetch', send);
    const prepared = prepareStaffAlertPhone(SCOPE, 'SET', { phoneE164: '+15555550123', leadTexts: false });
    await expect(STAFF_ALERT_PHONE_API.send(prepared)).resolves.toEqual(receipt);
    const init = send.mock.calls[0]![1] as RequestInit & { headers: Record<string, string> };
    expect(init.headers['X-HON-Human-Command']).toBe(STAFF_ALERTS_COMMAND);
    expect(init.headers['Idempotency-Key']).toBe(prepared.key);
    vi.stubGlobal('fetch', vi.fn(async () => json(429, { code: 'STAFF_ALERT_CODE_LIMIT' })));
    expect(await err(STAFF_ALERT_PHONE_API.send(prepared))).toBe('CODE_LIMIT');
    vi.stubGlobal('fetch', vi.fn(async () => json(409, { code: 'STAFF_ALERT_CODE_EXPIRED' })));
    expect(await err(STAFF_ALERT_PHONE_API.send(prepared))).toBe('CODE_EXPIRED');
    vi.stubGlobal('fetch', vi.fn(async () => json(409, { code: 'STAFF_ALERT_IDEMPOTENCY_CONFLICT' })));
    expect(await err(STAFF_ALERT_PHONE_API.send(prepared))).toBe('CONFLICT');
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('network'); }));
    expect(await err(STAFF_ALERT_PHONE_API.send(prepared))).toBe('UNKNOWN');
  });
});

describe('Text me card (0820)', () => {
  it('asks for a number first', () => {
    const html = view({ phone: { ...PHONE, phoneE164: null, codePending: false } });
    expect(html).toContain('data-staff-alert-texts="NUMBER"');
    expect(html).toContain('name="staff-alert-phone"');
    expect(html).toContain('Text me a code');
    expect(html).not.toContain('staff-alert-lead-texts');
  });
  it('asks for the code once a number is saved but not confirmed', () => {
    const html = view();
    expect(html).toContain('data-staff-alert-texts="CODE"');
    expect(html).toContain('A code is on its way to +15555550123');
    expect(html).toContain('name="staff-alert-code"');
    expect(html).toContain('Send a new code');
  });
  it('shows the switch only for a confirmed number; locked without People access', () => {
    const html = view({ phone: { ...PHONE, verified: true, codePending: false, leadTexts: true } });
    expect(html).toContain('data-staff-alert-texts="VERIFIED"');
    expect(html).toContain('Confirmed: +15555550123');
    expect(html.match(/<input[^>]*name="staff-alert-lead-texts"[^>]*>/)?.[0]).toContain('checked=""');
    expect(html).toContain('Remove my number');
    const locked = view({ phone: { ...PHONE, verified: true, codePending: false, canLeads: false } });
    expect(locked.match(/<input[^>]*name="staff-alert-lead-texts"[^>]*>/)?.[0]).toContain('disabled=""');
    expect(locked).toContain('Lead texts need access to People.');
  });
  it('says when the school cannot text yet, and shows each error in plain words', () => {
    expect(view({ phone: { ...PHONE, schoolCanText: false } })).toContain('needs an active texting number');
    expect(view({ pending: { state: 'WRONG_CODE' } })).toContain('That code did not match');
    expect(view({ pending: { state: 'CODE_LIMIT' } })).toContain('Three codes were sent');
    expect(view({ pending: { state: 'CODE_EXPIRED' } })).toContain('That code has expired');
    expect(view({ pending: { state: 'BAD_PHONE' }, phone: { ...PHONE, phoneE164: null } })).toContain('Enter a mobile number');
    const unknown = view({ pending: { state: 'UNKNOWN' } });
    expect(unknown).toContain('Retry');
    expect(unknown).toContain('disabled=""');
  });
  it('is hidden while loading or without access, and in Korean and Spanish', () => {
    expect(view({ phase: 'HIDDEN' })).toBe('');
    expect(view({ phase: 'LOADING' })).toBe('');
    expect(view({ phase: 'UNAVAILABLE', phone: null })).toContain('could not be loaded');
    expect(view({ language: 'ko' })).toContain('문자 알림');
    expect(view({ language: 'es' })).toContain('Avísame por texto');
  });
});
