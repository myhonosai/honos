import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { GoogleLeadFormsView, type GoogleLeadsViewProps } from '../src/components/google-lead-forms/panel';
import { googleLeadsApi, googleLeadsErrorFor, keepGoogleLeadsForRetry, GoogleLeadsError } from '../src/components/google-lead-forms/http';
import { GOOGLE_LEADS_COPY } from '../src/components/google-lead-forms/copy';

const org = '11111111-1111-4111-8111-111111111111', school = '22222222-2222-4222-8222-222222222222';
const stage = '33333333-3333-4333-8333-333333333333', hookId = '44444444-4444-4444-8444-444444444444', pipe = '55555555-5555-4555-8555-555555555555';
const hook = { hookId, pipelineId: pipe, pipelineStageId: stage, status: 'ACTIVE' as const, version: 2, keySetAt: '2026-12-06T07:00:00Z', updatedAt: '2026-12-06T07:00:00Z',
  leads30Days: 4, skipped30Days: 1, lastLeadAt: '2026-12-06T07:30:00Z', lastTestAt: null };
const url = `https://api.example.test/v1/communications/webhooks/google-leads/${hookId}`;
const key = 'A'.repeat(43);
const base: GoogleLeadsViewProps = { language: 'en', state: { phase: 'READY', view: { hook: null, webhookUrl: null } }, stages: [{ pipelineId: pipe, stageId: stage, label: 'New' }],
  stageId: stage, busy: false, shownKey: null, notice: null, canRetry: false, onStage: () => {}, onSave: () => {}, onRetry: () => {} };
const html = (p: Partial<GoogleLeadsViewProps>) => renderToStaticMarkup(<GoogleLeadFormsView {...base} {...p} />);
const response = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json' } });
afterEach(() => vi.restoreAllMocks());

describe('Google lead forms screen', () => {
  it('offers Connect before a hook exists and never shows a URL or key', () => {
    const out = html({});
    expect(out).toContain('Connect Google lead forms');
    expect(out).not.toContain('Webhook URL');
  });
  it('shows the key once with the warning, the webhook URL, counts and Turn off', () => {
    const out = html({ state: { phase: 'READY', view: { hook, webhookUrl: url } }, shownKey: key });
    expect(out).toContain(key); expect(out).toContain(url);
    expect(out).toContain('cannot show it again');
    expect(out).toContain('4 leads in the last 30 days'); expect(out).toContain('1 skipped');
    expect(out).toContain('Turn off'); expect(out).toContain('Make a new key');
  });
  it('after a reload says how to get a key instead of showing one, and says when the server has no public address', () => {
    const out = html({ state: { phase: 'READY', view: { hook: { ...hook, status: 'DISABLED' }, webhookUrl: null } } });
    expect(out).toContain('make a new key'); expect(out).toContain('not set up on this server'); expect(out).toContain('Turn on');
    expect(out).not.toContain('data-key-once');
  });
  it('explains the permission and missing stages plainly', () => {
    expect(html({ state: { phase: 'DENIED' } })).toContain('social accounts permission');
    expect(html({ stages: [] })).toContain('Add a pipeline stage first');
  });
  it('has the same wording keys in every language', () => {
    const keys = Object.keys(GOOGLE_LEADS_COPY.en).sort();
    expect(Object.keys(GOOGLE_LEADS_COPY.ko).sort()).toEqual(keys);
    expect(Object.keys(GOOGLE_LEADS_COPY.es).sort()).toEqual(keys);
  });
  it('is on the lead forms page', () => {
    expect(readFileSync(new URL('../src/app/staff/marketing/forms/page.tsx', import.meta.url), 'utf8')).toContain('<GoogleLeadFormsPanel />');
  });
});

describe('Google lead forms transport', () => {
  it('reads and saves same-origin with the human command and idempotency key', async () => {
    const mock = vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(response({ data: { hook, webhookUrl: url }, meta: {} }))
      .mockResolvedValueOnce(response({ data: { hook, webhookUrl: url, key }, meta: {} }));
    const scope = { organizationId: org, schoolId: school };
    expect((await googleLeadsApi.read(scope, new AbortController().signal, () => true)).hook?.hookId).toBe(hookId);
    const idem = '66666666-6666-4666-8666-666666666666';
    const saved = await googleLeadsApi.save(scope, { expectedVersion: 2, pipelineStageId: stage, status: 'ACTIVE', newKey: true }, idem, new AbortController().signal, () => true);
    expect(saved.key).toBe(key);
    const [path, init] = mock.mock.calls[1]!;
    expect(path).toBe(`/api/v1/organizations/${org}/schools/${school}/marketing/google-lead-forms`);
    expect(init).toMatchObject({ method: 'POST', credentials: 'same-origin', mode: 'same-origin', redirect: 'error' });
    expect((init as RequestInit).headers).toMatchObject({ 'X-HON-Human-Command': 'marketing.google_leads.set', 'Idempotency-Key': idem });
  });
  it('refuses a malformed answer and bad input before sending', async () => {
    const mock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(response({ data: { hook, webhookUrl: 'http://evil.test/x' }, meta: {} }));
    const scope = { organizationId: org, schoolId: school };
    await expect(googleLeadsApi.read(scope, new AbortController().signal, () => true)).rejects.toMatchObject({ kind: 'UNKNOWN' });
    await expect(googleLeadsApi.save(scope, { expectedVersion: null, pipelineStageId: stage, status: 'ACTIVE', newKey: false }, '66666666-6666-4666-8666-666666666666', new AbortController().signal, () => true)).rejects.toMatchObject({ kind: 'INVALID' });
    expect(mock).toHaveBeenCalledTimes(1);
  });
  it('maps errors and keeps only unknown or busy saves for a retry', () => {
    expect(googleLeadsErrorFor(403, null).kind).toBe('DENIED');
    expect(googleLeadsErrorFor(409, 'GOOGLE_LEADS_VERSION_CONFLICT').kind).toBe('STALE');
    expect(googleLeadsErrorFor(500, null).kind).toBe('UNKNOWN');
    expect(keepGoogleLeadsForRetry(new GoogleLeadsError('BUSY'))).toBe(true);
    expect(keepGoogleLeadsForRetry(new GoogleLeadsError('STALE'))).toBe(false);
  });
});
