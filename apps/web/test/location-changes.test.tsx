import React from 'react';
import { randomUUID as K } from 'node:crypto';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SAAS_COMMANDS } from '@hon/contracts';
import { LOCATION_CHANGES_COPY, locationChangesCopy } from '../src/components/location-changes/copy';
import { LocationChangeError, locationChangesApi, slugFrom } from '../src/components/location-changes/http';
import { LocationChangesView } from '../src/components/location-changes/location-changes';

// 0812 (owner 2026-12-19): "Owner adds it, sees new total"; add buttons in School CRM and Organization CRM.
const ok = (data: unknown) => new Response(JSON.stringify({ data }), { status: 200, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'private, no-store' } });
const fail = (status: number, code: string) => new Response(JSON.stringify({ code }), { status, headers: { 'Content-Type': 'application/json' } });
afterEach(() => vi.restoreAllMocks());

const school = K(), org = K(), other = K();
const view = (billing: unknown = { billingInterval: 'MONTHLY', recurringTotalMinor: 44600, extraLocationPriceMinor: 19700, totalAfterAddMinor: 64300, totalAfterCloseMinor: 24900 }, over = {}) => ({
  schoolId: school, organizationId: org, locations: [{ schoolId: school, name: 'Main Dojo', closable: false }, { schoolId: other, name: 'Westside', closable: true }],
  billing, canChange: true, changes: [], asOf: '2031-01-01T00:00:00.000Z', ...over });
const change = (status: string, over = {}) => ({ changeId: K(), organizationId: org, kind: 'ADD', status, schoolId: status === 'APPLIED' ? K() : null, schoolName: 'Eastside',
  fromCount: 2, toCount: 3, billed: true, extraLocationPriceMinor: 19700, recurringTotalMinor: 64300, proratedAmountMinor: status === 'APPLIED' ? 9850 : null,
  failureReason: status === 'FAILED' ? 'PAYMENT_FAILED' : null, requestedAt: '2031-01-01T00:00:00.000Z', completedAt: status === 'PENDING_PROVIDER' ? null : '2031-01-01T00:00:01.000Z', ...over });
const c = locationChangesCopy('en');
const button = (html: string, id: string) => html.match(new RegExp(`<button[^>]*data-testid="${id}"[^>]*>`))?.[0] ?? '';
const render = (p: Partial<React.ComponentProps<typeof LocationChangesView>>) => renderToStaticMarkup(<LocationChangesView c={c} language="en"
  read={{ state: 'READY', view: view() as never }} draft={null} busy={false} message={null} onRetry={() => {}} onStartAdd={() => {}} onStartClose={() => {}}
  onEdit={() => {}} onCancel={() => {}} onConfirm={() => {}} {...p}/>);

describe('0812 location changes: http', () => {
  it('reads only its own school and sends the confirmed total with the command marker and one key', async () => {
    const f = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(ok(view())).mockResolvedValueOnce(ok({ change: change('APPLIED'), replayed: false }));
    expect((await locationChangesApi.read(school)).locations).toHaveLength(2);
    expect(String(f.mock.calls[0]![0])).toBe(`/api/v1/schools/${school}/hon-os-subscription-schedule-bindings/locations`);
    const key = K(), input = { kind: 'ADD' as const, schoolName: 'Eastside', schoolSlug: 'eastside', timezone: 'America/Los_Angeles', expectedRecurringTotalMinor: 64300 };
    expect((await locationChangesApi.change(school, input, key)).change.status).toBe('APPLIED');
    const init = f.mock.calls[1]![1]! as RequestInit & { headers: Record<string, string> };
    expect([init.method, init.headers['X-HON-Human-Command'], init.headers['Idempotency-Key'], JSON.parse(String(init.body)).expectedRecurringTotalMinor])
      .toEqual(['POST', SAAS_COMMANDS.changeLocations, key, 64300]);
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(ok(view(null, { schoolId: K() })));
    await expect(locationChangesApi.read(school)).rejects.toMatchObject({ code: 'INVALID_RESPONSE' });
  });
  it('a changed total is a definite refusal; a provider that did not answer is uncertain (retry the same key)', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(fail(422, 'SAAS_LOCATION_PRICE_CONFIRMATION_REQUIRED')).mockResolvedValueOnce(fail(503, 'SAAS_SCHEDULE_PROVIDER_UNAVAILABLE'))
      .mockResolvedValueOnce(fail(409, 'SAAS_LOCATION_CHANGE_IN_PROGRESS'));
    const input = { kind: 'CLOSE' as const, schoolId: other, expectedRecurringTotalMinor: 24900 };
    await expect(locationChangesApi.change(school, input, K())).rejects.toMatchObject({ code: 'SAAS_LOCATION_PRICE_CONFIRMATION_REQUIRED', uncertain: false });
    await expect(locationChangesApi.change(school, input, K())).rejects.toMatchObject({ code: 'SAAS_SCHEDULE_PROVIDER_UNAVAILABLE', uncertain: true });
    await expect(locationChangesApi.change(school, input, K())).rejects.toMatchObject({ code: 'SAAS_LOCATION_CHANGE_IN_PROGRESS', uncertain: false });
    expect(new LocationChangeError('X')).toBeInstanceOf(Error);
  });
  it('makes a web address name from a location name', () => {
    expect(slugFrom('  Eastside Dojo #2 ')).toBe('eastside-dojo-2');
    expect(slugFrom('Escuela Peñasco')).toBe('escuela-penasco');
    expect(slugFrom('---')).toBe('');
  });
});

describe('0812 location changes: what the owner sees', () => {
  it('shows the plan total, an Add button, and Close only for locations that can close', () => {
    const html = render({});
    expect(html).toContain('Your plan now: $446.00 a month');
    expect(html).toContain('data-testid="location-add"');
    expect(html.match(/data-testid="location-close"/g)).toHaveLength(1);
    expect(html).toContain('The location that holds the plan stays open.');
    expect(html).toContain('12,000 creative credits a month');
  });
  it('the add form shows the new total and that today only the rest of the period is charged', () => {
    const html = render({ draft: { kind: 'ADD', name: 'Eastside', slug: 'eastside', slugEdited: false, timezone: 'America/Los_Angeles' } });
    expect(html).toContain('New total: $643.00 a month ($197.00 a month for this location).');
    expect(html).toContain('Today you pay only for the days left in this billing period.');
    expect(button(html, 'location-add-confirm')).not.toContain('disabled');
    const yearly = render({ read: { state: 'READY', view: view({ billingInterval: 'ANNUAL', recurringTotalMinor: 375600, extraLocationPriceMinor: 165900, totalAfterAddMinor: 541500, totalAfterCloseMinor: 209700 }) as never },
      draft: { kind: 'ADD', name: 'Eastside', slug: 'eastside', slugEdited: false, timezone: 'America/Los_Angeles' } });
    expect(yearly).toContain('New total: $5,415.00 a year ($1,659.00 a year for this location).');
    expect(button(render({ draft: { kind: 'ADD', name: 'Eastside', slug: 'East Side', slugEdited: true, timezone: 'America/Los_Angeles' } }), 'location-add-confirm')).toContain('disabled');
  });
  it('closing says the lower total starts with the next bill and nothing is refunded', () => {
    const html = render({ draft: { kind: 'CLOSE', schoolId: other, name: 'Westside' } });
    expect(html).toContain('New total from your next bill: $249.00 a month.');
    expect(html).toContain('No refund for days already paid.');
    expect(html).toContain('Confirm and close Westside');
  });
  it('without a paid plan nothing is charged; while a change waits or the plan is not settled the buttons are off', () => {
    expect(render({ read: { state: 'READY', view: view(null) as never }, draft: { kind: 'ADD', name: 'A', slug: 'a', slugEdited: false, timezone: 'UTC' } }))
      .toContain('so nothing is charged');
    const waiting = render({ read: { state: 'READY', view: view(undefined, { canChange: false, changes: [change('PENDING_PROVIDER')] }) as never } });
    expect(waiting).toContain('A change is waiting for the payment provider.');
    expect(button(waiting, 'location-add')).toContain('disabled');
    expect(button(render({}), 'location-add')).not.toContain('disabled');
    expect(render({ read: { state: 'DENIED' } })).toContain('Only the school owner who manages the plan');
    expect(render({ read: { state: 'UNAVAILABLE' } })).toContain('Try again');
  });
  it('every language has every line', () => {
    const keys = (o: object): string[] => Object.entries(o).flatMap(([k, v]) => typeof v === 'object' ? keys(v).map((x) => `${k}.${x}`) : [k]).sort();
    expect(keys(LOCATION_CHANGES_COPY.ko)).toEqual(keys(LOCATION_CHANGES_COPY.en));
    expect(keys(LOCATION_CHANGES_COPY.es)).toEqual(keys(LOCATION_CHANGES_COPY.en));
  });
});
