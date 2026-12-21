import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { squareCardFrom } from '../src/components/square-card/square-card-form';
import { publicCardLinkApi } from '../src/components/card-link/http';
import { CardPageView } from '../src/components/card-link/family-page';
import { methodsQueryFrom, savedMethodsApi } from '../src/components/saved-methods/http';
import { SavedMethodsView } from '../src/components/saved-methods/view';
import { id } from './account-status-fixtures';

// SQ-2 (0816): Square has no hosted card page, so the card is typed into Square's own fields on HON's page; the server
// saves the one-time card token at Square, then the usual finish reads the saved card back from Square.
beforeEach(() => { vi.stubGlobal('window', new EventTarget()); });
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const APP = 'sq0idp-abcdefghijklmnopqrstuv', SANDBOX_APP = 'sandbox-sq0idb-abcdefghijklmnopqrstuv';

it('reads the Square card setup only with an app id of its own environment and a well-formed location', () => {
  expect(squareCardFrom(`?squareCard=production&squareApp=${APP}&squareLocation=LOC1`)).toEqual({ environment: 'production', applicationId: APP, locationId: 'LOC1' });
  expect(squareCardFrom(`?squareCard=sandbox&squareApp=${SANDBOX_APP}&squareLocation=LOC1`)?.environment).toBe('sandbox');
  expect(squareCardFrom(`?squareCard=production&squareApp=${SANDBOX_APP}&squareLocation=LOC1`)).toBeNull();
  expect(squareCardFrom(`?squareCard=sandbox&squareApp=${APP}&squareLocation=LOC1`)).toBeNull();
  expect(squareCardFrom(`?squareCard=evil&squareApp=${APP}&squareLocation=LOC1`)).toBeNull();
  expect(squareCardFrom(`?squareCard=production&squareApp=${APP}&squareLocation=<x>`)).toBeNull();
  expect(squareCardFrom('?setup=x&state=y')).toBeNull();
  const payer = id(10), setup = id(80), state = 's'.repeat(43);
  expect(methodsQueryFrom(`?payer=${payer}&setup=${setup}&state=${state}&squareCard=production&squareApp=${APP}&squareLocation=LOC1`).returned)
    .toEqual({ payerId: payer, setupId: setup, setupState: state, square: { environment: 'production', applicationId: APP, locationId: 'LOC1' } });
  expect(methodsQueryFrom(`?payer=${payer}&setup=${setup}&state=${state}`).returned).toEqual({ payerId: payer, setupId: setup, setupState: state });
});

it('the family page shows Square\'s card form; the attach call is public and answers only closed words', async () => {
  const html = renderToStaticMarkup(<CardPageView state={{ kind: 'SQUARE', setup: { environment: 'production', applicationId: APP, locationId: 'LOC1' } }} agreed busy={false} notice={null}/>);
  expect(html).toContain('data-testid="square-card-form"');
  expect(html).toContain('HON never sees the card number');
  const f = vi.fn(async () => json({ result: 'ATTACHED' }));
  vi.stubGlobal('fetch', f);
  const token = 'A'.repeat(43);
  expect(await publicCardLinkApi.squareCard(token, id(80), 'cnon:ok12345', new AbortController().signal)).toBe('ATTACHED');
  const [path, init] = f.mock.calls[0] as unknown as [string, RequestInit];
  expect(path).toBe(`/api/v1/public/card-links/${token}/square-card`);
  expect(JSON.parse(String(init.body))).toEqual({ setupId: id(80), sourceId: 'cnon:ok12345' });
  vi.stubGlobal('fetch', vi.fn(async () => json({ result: 'DECLINED' }, 422)));
  expect(await publicCardLinkApi.squareCard(token, id(80), 'cnon:x1234567', new AbortController().signal)).toBe('DECLINED');
  vi.stubGlobal('fetch', vi.fn(async () => json({ result: 'SAVED' })));
  expect(await publicCardLinkApi.squareCard(token, id(80), 'cnon:x1234567', new AbortController().signal)).toBe('UNAVAILABLE');
  expect(await publicCardLinkApi.squareCard('bad', id(80), 'cnon:x1234567', new AbortController().signal)).toBe('GONE');
});

it('the staff page sends the Square card token with its own command and key, then shows Finish saving', async () => {
  const org = id(1), school = id(2), payer = id(10), setup = id(80), key = id(77);
  const f = vi.fn(async () => json({ data: { attached: true }, meta: {} }));
  vi.stubGlobal('fetch', f);
  await savedMethodsApi.squareCard({ organizationId: org, schoolId: school }, payer, setup, 'cnon:ok12345', key, new AbortController().signal, () => true);
  const [path, init] = f.mock.calls[0] as unknown as [string, RequestInit];
  expect(path).toBe(`/api/v1/organizations/${org}/schools/${school}/payments/payers/${payer}/method-setups/${setup}/square-card`);
  expect(init.headers).toMatchObject({ 'X-HON-Human-Command': 'school_pay.method.square_card', 'Idempotency-Key': key });
  vi.stubGlobal('fetch', vi.fn(async () => json({ data: { attached: true, extra: 1 }, meta: {} })));
  await expect(savedMethodsApi.squareCard({ organizationId: org, schoolId: school }, payer, setup, 'cnon:ok12345', key, new AbortController().signal, () => true)).rejects.toThrow();
  const props = { language: 'en' as const, waiting: false, concealed: false, hasSchool: true, schoolName: 'Dojo', payers: { state: 'LOADING' as const }, payerId: payer,
    payer: { state: 'LOADING' as const }, expiring: { state: 'LOADING' as const }, form: null, outcome: null, locked: false, canRetry: false };
  const square = renderToStaticMarkup(<SavedMethodsView {...props} returned={{ payerId: payer, setupId: setup, setupState: 's'.repeat(43), square: { environment: 'production', applicationId: APP, locationId: 'LOC1' } }}/>);
  expect(square).toContain('data-testid="square-card-form"');
  expect(square).not.toContain('Finish saving');
  const plain = renderToStaticMarkup(<SavedMethodsView {...props} returned={{ payerId: payer, setupId: setup, setupState: 's'.repeat(43) }}/>);
  expect(plain).toContain('Finish saving');
});
