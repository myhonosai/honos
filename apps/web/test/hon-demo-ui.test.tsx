import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, it, vi } from 'vitest';
import { HON_DEMO_DISCLOSURE_VERSION, validateHonDemoRequestInput } from '@hon/contracts';
import { EMPTY_DEMO, HonDemoView, demoInputFrom } from '../src/components/hon-demo/demo-page';
import { demoText } from '../src/components/hon-demo/copy';
import { HON_DEMO_PATH, honDemoKey, submitHonDemo } from '../src/components/hon-demo/http';

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });
const filled = { ...EMPTY_DEMO, fullName: '  Synthetic   Owner ', schoolName: 'Synthetic Dojo', email: ' Owner@Example.TEST ', phone: '(626) 555-0100' };

it('builds the exact request the server accepts: trimmed text, lower-case email, +1 phone, texts only with a phone', () => {
  const input = demoInputFrom({ ...filled, textOptIn: true, studentsBand: 'OVER_300', note: ' Tuesdays ' }, 'ko')!;
  expect(input).toEqual({ fullName: 'Synthetic Owner', schoolName: 'Synthetic Dojo', email: 'owner@example.test', phone: '+16265550100', studentsBand: 'OVER_300',
    currentSoftware: null, note: 'Tuesdays', language: 'ko', emailOptIn: false, textOptIn: true, disclosureVersion: HON_DEMO_DISCLOSURE_VERSION });
  expect(validateHonDemoRequestInput(input)).toBe(input);
  expect(demoInputFrom({ ...filled, phone: '', textOptIn: true }, 'en')!.textOptIn).toBe(false);
  expect(demoInputFrom({ ...filled, phone: '12' }, 'en')).toBeNull();
  expect(demoInputFrom({ ...filled, studentsBand: 'LOTS' }, 'en')!.studentsBand).toBeNull();
});

it('shows both boxes unticked, disables texts without a phone, and hides the form once accepted', () => {
  const html = renderToStaticMarkup(<HonDemoView language="en" values={EMPTY_DEMO} busy={false} result={null}/>);
  expect(html).toContain('Book a demo');
  expect(html).not.toContain('checked');
  expect(html).toMatch(/<input[^>]*name="text-opt-in"[^>]*>/); expect(html.match(/<input[^>]*name="text-opt-in"[^>]*>/)![0]).toContain("disabled");
  expect(html).toContain('Reply STOP to stop');
  expect(html).toContain('href="/privacy"');
  const done = renderToStaticMarkup(<HonDemoView language="es" values={filled} busy={false} result="accepted"/>);
  expect(done).toContain(demoText('es', 'accepted'));
  expect(done).not.toContain('<form');
  for (const l of ['ko', 'es'] as const) expect(demoText(l, 'textOptIn')).not.toBe(demoText('en', 'textOptIn'));
});

it('posts without cookies to the public path with the key, and maps each answer', async () => {
  const input = demoInputFrom(filled, 'en')!;
  const f = vi.fn(async () => new Response('{}', { status: 202 }));
  vi.stubGlobal('fetch', f);
  await expect(submitHonDemo(input, 'k'.repeat(32), new AbortController().signal)).resolves.toBe('accepted');
  const [path, init] = f.mock.calls[0] as unknown as [string, RequestInit];
  expect(path).toBe(HON_DEMO_PATH);
  expect(init.credentials).toBe('omit');
  expect((init.headers as Record<string, string>)['Idempotency-Key']).toBe('k'.repeat(32));
  for (const [status, result] of [[400, 'invalid'], [429, 'rate-limited'], [503, 'unknown'], [500, 'unknown']] as const) {
    f.mockResolvedValueOnce(new Response('{}', { status }));
    await expect(submitHonDemo(input, 'k'.repeat(32), new AbortController().signal)).resolves.toBe(result);
  }
  f.mockRejectedValueOnce(new TypeError('offline'));
  await expect(submitHonDemo(input, 'k'.repeat(32), new AbortController().signal)).resolves.toBe('unknown');
  await expect(submitHonDemo({ ...input, email: 'nope' }, 'k'.repeat(32), new AbortController().signal)).resolves.toBe('invalid');
  expect(honDemoKey()).toMatch(/^[0-9a-f]{32}$/);
});
