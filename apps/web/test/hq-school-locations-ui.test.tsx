import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, it, vi } from 'vitest';
import { createLocationRequest, LocationError, locationApi, slugFromName, verifyLocationReceipt } from '../src/components/hq-school-locations/http';
import { LocationsCardView, type LocationsCardViewProps } from '../src/components/hq-school-locations/locations-card';
import { locationsText } from '../src/components/hq-school-locations/copy';

// 0737 "Add a location" on the HQ school page.
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const ORG = id(1), ME = id(2), NEW = id(3);
const form = { schoolName: 'Synthetic West', schoolSlug: 'synthetic-west', timezone: 'America/Los_Angeles' };
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const receipt = (patch: Record<string, unknown> = {}) => ({ organizationId: ORG, schoolId: NEW, schoolName: 'Synthetic West', locationCount: 2, replayed: false, actorPrincipalId: ME, ...patch });

it('suggests a web name from the location name', () => {
  expect(slugFromName('Ideal Martial Arts — Thousand Oaks')).toBe('ideal-martial-arts-thousand-oaks');
  expect(slugFromName('  Café   Norte!! ')).toBe('cafe-norte');
  expect(slugFromName('x'.repeat(100))).toHaveLength(80);
  expect(slugFromName('---')).toBe('');
});

it('builds only the closed body and refuses bad input before any request', () => {
  const r = createLocationRequest(ORG.toUpperCase(), { ...form, schoolName: ' Synthetic West ', schoolSlug: 'Synthetic-West' }, ME);
  expect(JSON.parse(r.body)).toEqual(form);
  expect(r.organizationId).toBe(ORG); expect(r.principalId).toBe(ME); expect(r.key).toMatch(/^[0-9a-f-]{36}$/);
  for (const bad of [{ ...form, schoolName: '' }, { ...form, schoolName: 'a​b' }, { ...form, schoolSlug: 'a b' }, { ...form, schoolSlug: 'a--b' },
    { ...form, timezone: 'Mars/Olympus' }, { ...form, schoolName: 'x'.repeat(121) }]) {
    expect(() => createLocationRequest(ORG, bad, ME)).toThrow(LocationError);
  }
  expect(() => createLocationRequest('nope', form, ME)).toThrow(LocationError);
});

it('accepts only the exact receipt for this organization and principal', () => {
  const req = createLocationRequest(ORG, form, ME);
  expect(verifyLocationReceipt({ data: receipt(), meta: { replayed: false } }, 201, req).schoolId).toBe(NEW);
  expect(verifyLocationReceipt({ data: receipt({ replayed: true }), meta: { replayed: true } }, 200, req).replayed).toBe(true);
  for (const [body, status] of [[{ data: receipt(), meta: { replayed: false } }, 200], [{ data: receipt({ organizationId: id(9) }), meta: { replayed: false } }, 201],
    [{ data: receipt({ actorPrincipalId: id(9) }), meta: { replayed: false } }, 201], [{ data: { ...receipt(), extra: 1 }, meta: { replayed: false } }, 201],
    [{ data: receipt({ locationCount: 1 }), meta: { replayed: false } }, 201], [{ data: receipt(), meta: { replayed: false }, extra: 1 }, 201]] as const) {
    expect(() => verifyLocationReceipt(body, status, req)).toThrow(LocationError);
  }
});

it('sends one same-origin POST with the location command, the bound principal and the key; maps refusals', async () => {
  const req = createLocationRequest(ORG, form, ME);
  const f = vi.fn(async () => json({ data: receipt(), meta: { replayed: false } }, 201)); vi.stubGlobal('fetch', f);
  expect((await locationApi.send(req)).schoolId).toBe(NEW);
  const [path, init] = f.mock.calls[0] as unknown as [string, RequestInit];
  expect(path).toBe(`/api/v1/hq/organizations/${ORG}/schools`);
  expect(init).toMatchObject({ method: 'POST', credentials: 'same-origin', mode: 'same-origin', redirect: 'error', cache: 'no-store', body: req.body });
  expect(init.headers).toMatchObject({ 'X-HON-Human-Command': 'hq-school-location-add', 'X-HON-Expected-Principal': ME, 'Idempotency-Key': req.key });
  for (const [res, problem] of [[json({ code: 'HQ_LOCATION_SLUG_TAKEN' }, 409), 'SLUG_TAKEN'], [json({ code: 'HQ_LOCATION_LIMIT' }, 409), 'LIMIT'],
    [json({ code: 'HQ_PROVISIONING_FORBIDDEN' }, 403), 'FORBIDDEN'], [json({ code: 'HQ_LOCATION_ORGANIZATION_UNAVAILABLE' }, 404), 'GONE'],
    [json({ code: 'HQ_EXPECTED_PRINCIPAL_MISMATCH' }, 409), 'MISMATCH'], [json({ code: 'HQ_LOCATION_UNAVAILABLE' }, 503), 'UNKNOWN'],
    [json({ code: 'SOMETHING_ELSE' }, 400), 'UNKNOWN'], [json({ code: 'HQ_PROVISIONING_INPUT_INVALID', detail: 'x' }, 400), 'UNKNOWN']] as const) {
    vi.stubGlobal('fetch', vi.fn(async () => res));
    await expect(locationApi.send(req)).rejects.toMatchObject({ problem });
  }
});

it('only an HQ owner session is used as the bound principal', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => json({ data: { principalId: ME, hqRole: 'HON_HQ_OWNER' } })));
  expect(await locationApi.authorize(new AbortController().signal)).toBe(ME);
  vi.stubGlobal('fetch', vi.fn(async () => json({ data: { principalId: ME, hqRole: 'HON_HQ_OPERATOR' } })));
  await expect(locationApi.authorize(new AbortController().signal)).rejects.toMatchObject({ problem: 'OWNER_ONLY' });
});

const base: LocationsCardViewProps = { language: 'en', organizationName: 'Synthetic Dojo', schools: [{ schoolId: ME, schoolDisplayName: 'Synthetic Main', schoolStatus: 'ACTIVE' }],
  currentSchoolId: ME, step: { step: 'IDLE' }, form, problem: null, onStart: () => {}, onForm: () => {}, onSubmit: () => {}, onCancel: () => {} };
it('renders the start button, the form, refusals and the verified outcome with next steps', () => {
  const idle = renderToStaticMarkup(<LocationsCardView {...base}/>);
  expect(idle).toContain('Add another location to Synthetic Dojo'); expect(idle).toContain('Add a location'); expect(idle).not.toContain('data-hq-locations-list');
  const two = renderToStaticMarkup(<LocationsCardView {...base} schools={[...base.schools, { schoolId: NEW, schoolDisplayName: 'Synthetic West', schoolStatus: 'ACTIVE' }]}/>);
  expect(two).toContain('This organization has 2 locations'); expect(two).toContain(`href="/hq/schools/${NEW}"`); expect(two).toContain('Synthetic Main · this page');
  const open = renderToStaticMarkup(<LocationsCardView {...base} step={{ step: 'FORM' }} problem="SLUG_TAKEN"/>);
  expect(open).toContain('name="schoolSlug"'); expect(open).toContain('value="synthetic-west"'); expect(open).toContain(locationsText('en', 'slugTaken'));
  // David 2026-12-11 "explain web name?": a plain label, what it is for, and what will be saved.
  expect(open).toContain('Short name'); expect(open).not.toContain('Web name'); expect(open).toContain('families never see it');
  expect(open).toContain('Saved as: synthetic-west');
  const sending = renderToStaticMarkup(<LocationsCardView {...base} step={{ step: 'SENDING' }}/>);
  expect(sending).toContain('Adding…'); expect(sending).toContain('disabled=""');
  const done = renderToStaticMarkup(<LocationsCardView {...base} step={{ step: 'DONE', receipt: { ...receipt(), locationCount: 3 } }}/>);
  expect(done).toContain('Synthetic West was added. This organization now has 3 locations.');
  expect(done).toContain(`href="/hq/schools/${NEW}"`); expect(done).toContain('href="/hq/school-owner-invitations"');
  expect(renderToStaticMarkup(<LocationsCardView {...base} language="ko"/>)).toContain('지점 추가하기');
  expect(renderToStaticMarkup(<LocationsCardView {...base} language="es"/>)).toContain('Agregar una sede');
});
