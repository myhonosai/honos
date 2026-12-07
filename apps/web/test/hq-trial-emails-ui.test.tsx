import React from 'react';
import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { HQ_TRIAL_EMAIL_LANGUAGES, HQ_TRIAL_EMAIL_STEPS, type HqTrialEmailRecord, type HqTrialEmailsView } from '@hon/contracts';
import { CommsError } from '../src/components/hq-communications/http';
import { hqTrialEmailApi } from '../src/components/hq-trial-emails/http';
import { HqTrialEmailsView as View, hqTrialEmailPreviewLanguage, hqTrialEmailResult, type HqTrialEmailsViewProps } from '../src/components/hq-trial-emails/hq-trial-emails';
import { HQ_TRIAL_EMAIL_COPY_LANGUAGES, hqTrialEmailCopyTable } from '../src/components/hq-trial-emails/copy';
import { HQ_INBOX } from '../src/components/hq-modern/catalog';

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const T = '2026-12-05T08:00:00.000Z';
const previews = () => HQ_TRIAL_EMAIL_LANGUAGES.flatMap(language => HQ_TRIAL_EMAIL_STEPS.map(step => ({ step, language, subject: `${language} ${step} subject`, body: `${language} ${step} body\nline two` })));
const record = (patch: Partial<HqTrialEmailRecord> = {}): HqTrialEmailRecord => ({ schoolId: id(7), schoolName: 'Synthetic Dojo', step: 'DAY2', status: 'QUEUED', skipReason: null,
  language: 'en', recipientCount: 2, dueAt: T, createdAt: T, ...patch });
const view = (patch: Partial<HqTrialEmailsView> = {}): HqTrialEmailsView => ({ settings: { enabled: false, version: 1, updatedAt: T, updatedBy: null }, canChange: true,
  previews: previews(), recent: [record(), record({ step: 'DAY10', status: 'SKIPPED', skipReason: 'PAID', recipientCount: 0 })], ...patch });
const noop = () => undefined;
const props = (patch: Partial<HqTrialEmailsViewProps> = {}): HqTrialEmailsViewProps => ({ language: 'en', formatTime: (iso) => `at ${iso}`, concealed: false,
  read: { state: 'READY', view: view() }, ask: false, previewLanguage: 'en', outcome: null, locked: false, canRetry: false, onRefresh: noop, onReveal: noop, onAsk: noop,
  onConfirm: noop, onPreviewLanguage: noop, onTryAgain: noop, onDismiss: noop, ...patch });
const html = (patch: Partial<HqTrialEmailsViewProps> = {}) => renderToStaticMarkup(<View {...props(patch)}/>);
const answer = (status: number, body: unknown) => new Response(JSON.stringify(status < 300 ? { data: body } : body), { status, headers: { 'content-type': 'application/json' } });

describe('HQ trial emails page', () => {
  it('shows off, the owner switch, every step for the chosen language and plain results', () => {
    const page = html();
    expect(page).toContain('data-hq-trial-emails="ready"');
    expect(page).toContain('Trial emails are off');
    expect(page).toContain('Turn on trial emails');
    expect(page).not.toContain('data-hq-trial-ask');
    for (const step of HQ_TRIAL_EMAIL_STEPS) expect(page).toContain(`en ${step} subject`);
    expect(page).not.toContain('ko DAY0 subject');
    expect(page).toContain('Every email ends with this footer and an unsubscribe link:');
    expect(page).toContain('HON OS, 546 W. Las Tunas Dr. San Gabriel CA 91776');
    expect(page).toContain('Sent to 2 owners');
    expect(page).toContain('Skipped: the school already chose a plan');
    expect(page).toContain('Synthetic Dojo');
    expect(html({ previewLanguage: 'ko' })).toContain('ko DAY13 subject');
  });
  it('asks before switching, and only the owner sees the switch', () => {
    const asking = html({ ask: true });
    expect(asking).toContain('data-hq-trial-ask="true"');
    expect(asking).toContain('Yes, turn them on');
    expect(asking).not.toContain('data-hq-trial-toggle');
    const on = html({ ask: true, read: { state: 'READY', view: view({ settings: { enabled: true, version: 2, updatedAt: T, updatedBy: 'Synthetic Owner' } }) } });
    expect(on).toContain('Trial emails are on');
    expect(on).toContain('Yes, turn them off');
    expect(on).toContain(`Last changed at ${T} by Synthetic Owner.`);
    const staff = html({ ask: true, read: { state: 'READY', view: view({ canChange: false }) } });
    expect(staff).toContain('Only the HQ owner can turn trial emails on or off.');
    expect(staff).not.toContain('data-hq-trial-toggle');
    expect(staff).not.toContain('data-hq-trial-ask');
  });
  it('shows loading, denied, unavailable, concealed, empty and outcomes', () => {
    expect(html({ read: { state: 'LOADING' } })).toContain('Loading trial emails');
    expect(html({ read: { state: 'DENIED' } })).toContain('handle onboarding');
    expect(html({ read: { state: 'UNAVAILABLE' } })).toContain('Try Refresh');
    const hidden = html({ concealed: true });
    expect(hidden).toContain('this page is hidden');
    expect(hidden).not.toContain('en DAY0 subject');
    expect(html({ read: { state: 'READY', view: view({ recent: [] }) } })).toContain('No trial emails yet.');
    expect(html({ outcome: { kind: 'DONE', receipt: { settings: { enabled: true, version: 2, updatedAt: T, updatedBy: 'X' }, replayed: false } } })).toContain('Trial emails are on.');
    const unknown = html({ outcome: { kind: 'UNKNOWN' }, canRetry: true });
    expect(unknown).toContain('data-hq-trial-outcome="UNKNOWN"');
    expect(unknown).toContain('Try again');
    expect(html({ outcome: { kind: 'CHANGED' } })).toContain('Someone else changed this');
  });
  it('words every skip reason and count, and picks the preview language', () => {
    expect(hqTrialEmailResult('en', record({ recipientCount: 1 }))).toBe('Sent to 1 owner');
    for (const reason of ['LATE', 'PAID', 'ENDED', 'INACTIVE', 'NO_RECIPIENT'] as const)
      expect(hqTrialEmailResult('en', record({ status: 'SKIPPED', skipReason: reason, recipientCount: 0 }))).toMatch(/^Skipped: /);
    expect(hqTrialEmailResult('es', record({ status: 'SKIPPED', skipReason: 'LATE', recipientCount: 0 }))).toMatch(/^Omitido: /);
    expect([hqTrialEmailPreviewLanguage('ko-KR'), hqTrialEmailPreviewLanguage('es'), hqTrialEmailPreviewLanguage('fr')]).toEqual(['ko', 'es', 'en']);
  });
  it('has every key filled in Korean and Spanish', () => {
    const en = hqTrialEmailCopyTable('en');
    expect(HQ_TRIAL_EMAIL_COPY_LANGUAGES).toEqual(['en', 'ko', 'es']);
    for (const language of ['ko', 'es']) {
      const table = hqTrialEmailCopyTable(language);
      expect(Object.keys(table).sort()).toEqual(Object.keys(en).sort());
      for (const value of Object.values(table)) expect(value.trim().length).toBeGreaterThan(0);
    }
  });
});

describe('HQ trial emails requests', () => {
  it('reads the declared path and verifies the answer', async () => {
    const fetchMock = vi.fn(async () => answer(200, view()));
    vi.stubGlobal('fetch', fetchMock);
    const v = await hqTrialEmailApi.read(AbortSignal.timeout(1000), () => true);
    expect(v.previews).toHaveLength(15);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('/api/v1/hq/communications/trial-emails');
    expect((init.method ?? 'GET').toUpperCase()).toBe('GET');
  });
  it('a drifted read is UNKNOWN, a 403 is DENIED', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => answer(200, { ...view(), previews: previews().slice(1) })));
    await expect(hqTrialEmailApi.read(AbortSignal.timeout(1000), () => true)).rejects.toMatchObject({ kind: 'UNKNOWN' });
    vi.stubGlobal('fetch', vi.fn(async () => answer(403, { code: 'SAAS_FORBIDDEN' })));
    await expect(hqTrialEmailApi.read(AbortSignal.timeout(1000), () => true)).rejects.toBeInstanceOf(CommsError);
  });
  it('switches with the marker and key, and checks the new version', async () => {
    let fetchMock = vi.fn(async () => answer(200, { settings: { enabled: true, version: 4, updatedAt: T, updatedBy: 'Synthetic Owner' }, replayed: false }));
    vi.stubGlobal('fetch', fetchMock);
    const r = await hqTrialEmailApi.set({ enabled: true, expectedVersion: 3 }, id(60), AbortSignal.timeout(1000), () => true);
    expect(r.settings.enabled).toBe(true);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('/api/v1/hq/communications/trial-emails');
    expect(init.method).toBe('POST');
    const headers = new Headers(init.headers);
    expect(headers.get('x-hon-human-command')).toBe('hq-trial-emails-set');
    expect(headers.get('idempotency-key')).toBe(id(60));
    expect(JSON.parse(String(init.body))).toEqual({ enabled: true, expectedVersion: 3 });
    fetchMock = vi.fn(async () => answer(200, { settings: { enabled: true, version: 9, updatedAt: T, updatedBy: 'Synthetic Owner' }, replayed: false }));
    vi.stubGlobal('fetch', fetchMock);
    await expect(hqTrialEmailApi.set({ enabled: true, expectedVersion: 3 }, id(61), AbortSignal.timeout(1000), () => true)).rejects.toMatchObject({ kind: 'UNKNOWN' });
    vi.stubGlobal('fetch', vi.fn(async () => answer(200, { settings: { enabled: false, version: 4, updatedAt: T, updatedBy: 'Synthetic Owner' }, replayed: false })));
    await expect(hqTrialEmailApi.set({ enabled: true, expectedVersion: 3 }, id(62), AbortSignal.timeout(1000), () => true)).rejects.toMatchObject({ kind: 'UNKNOWN' });
    vi.stubGlobal('fetch', vi.fn(async () => answer(409, { code: 'SAAS_VERSION_CONFLICT' })));
    await expect(hqTrialEmailApi.set({ enabled: true, expectedVersion: 3 }, id(63), AbortSignal.timeout(1000), () => true)).rejects.toMatchObject({ kind: 'CHANGED' });
    const none = vi.fn();
    vi.stubGlobal('fetch', none);
    await expect(hqTrialEmailApi.set({ enabled: 'yes' as never, expectedVersion: 3 }, id(64), AbortSignal.timeout(1000), () => true)).rejects.toMatchObject({ kind: 'INVALID' });
    expect(none).not.toHaveBeenCalled();
  });
  it('is listed in HQ navigation, the route manifest and the inbox', () => {
    expect(HQ_INBOX.map((item) => item.path)).toContain('/hq/communications/trial-emails');
    expect(readFileSync('public/manus-routes.json', 'utf8')).toContain('"/hq/communications/trial-emails"');
    expect(readFileSync('src/components/hq-communications/inbox.tsx', 'utf8')).toContain('href="/hq/communications/trial-emails"');
  });
});
