import React from 'react';
import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { isHqCreativeTwinWav } from '@hon/contracts';
import { creativeApi } from '../src/components/hq-creative/http';
import { HqTwinsView, twinInputFrom, type TwinDraft, type TwinsViewProps } from '../src/components/hq-creative/hq-twins';
import { encodeTwinWav, monoOf, toBase64 } from '../src/components/hq-creative/twin-media';
import { twinText } from '../src/components/hq-creative/twins-copy';

const yes = () => true;
beforeEach(() => { vi.stubGlobal('window', new EventTarget()); });
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const T = '2026-12-02T00:00:00.000Z';
const person = { principalId: id(50), displayName: 'Synthetic Marketer' };
const twin = (patch: Record<string, unknown> = {}) => ({ twinId: id(10), name: 'Coach twin', mine: true, person, signatureName: 'Synthetic Marketer',
  consentVersion: 'HON-LIKENESS-VOICE-2026-12', photoContentType: 'image/jpeg', photoByteSize: 2048, voiceByteSize: 320_044,
  voiceTranscript: twinText('en', 'script'), status: 'ACTIVE', withdrawnReason: null, withdrawnAt: null, createdAt: T, ...patch });
const records = (patch: Record<string, unknown> = {}) => ({ twins: [twin()], canManage: true, limit: 50, ...patch });
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const stub = (...answers: Response[]) => { const f = vi.fn(async () => answers.shift() ?? json({}, 500)); vi.stubGlobal('fetch', f); return f; };
const call = (f: ReturnType<typeof stub>, n = 0) => f.mock.calls[n] as unknown as [string, RequestInit];
const tenSeconds = () => encodeTwinWav(new Float32Array(48_000 * 10).map((_, i) => Math.sin(i / 20) * 0.5), 48_000);
const draft = (patch: Partial<TwinDraft> = {}): TwinDraft => ({ name: ' Coach  twin ', signatureName: 'Synthetic Marketer', ownLikeness: true, ownVoice: true,
  adult: true, marketingUse: true, photo: { data: toBase64(new Uint8Array(2048).fill(7)), contentType: 'image/jpeg', bytes: 2048 },
  recording: { data: toBase64(tenSeconds()), seconds: 10, url: 'blob:x' }, transcript: twinText('en', 'script'), ...patch });

it('the recorder writes a 16 kHz mono 16-bit WAV, caps it at 25 seconds and fits the 900 KiB voice limit', () => {
  const wav = tenSeconds();
  expect(isHqCreativeTwinWav(wav)).toBe(true);
  const v = new DataView(wav.buffer);
  expect([v.getUint16(22, true), v.getUint32(24, true), v.getUint16(34, true), v.getUint32(40, true)]).toEqual([1, 16_000, 16, 320_000]);
  const long = encodeTwinWav(new Float32Array(44_100 * 60), 44_100);
  expect(long.length).toBe(44 + 25 * 16_000 * 2);
  expect(long.length).toBeLessThanOrEqual(921_600);
  expect(Array.from(monoOf([new Float32Array([1, 0]), new Float32Array([0, 1])]))).toEqual([0.5, 0.5]);
  expect(atob(toBase64(new Uint8Array([1, 2, 250])))).toBe('\x01\x02\xfa');
});

it('a save needs every consent, a typed name, a photo and 8+ seconds of voice', () => {
  const input = twinInputFrom(draft())!;
  expect(input).toMatchObject({ consentVersion: 'HON-LIKENESS-VOICE-2026-12', ownLikeness: true, ownVoice: true, adult: true, marketingUse: true,
    name: 'Coach twin', photoContentType: 'image/jpeg' });
  for (const bad of [draft({ ownVoice: false }), draft({ ownLikeness: false }), draft({ adult: false }), draft({ marketingUse: false }), draft({ signatureName: 'x' }),
    draft({ photo: null }), draft({ recording: null }), draft({ recording: { data: toBase64(tenSeconds()), seconds: 5, url: 'blob:x' } }), draft({ name: '' })])
    expect(twinInputFrom(bad)).toBeNull();
});

it('reads twins with a no-store GET, saves with the save marker and a key, deletes with an empty body; drift is refused', async () => {
  let f = stub(json({ data: records() }));
  expect((await creativeApi.twins(new AbortController().signal, yes)).twins[0]!.twinId).toBe(id(10));
  expect(call(f)[0]).toBe('/api/v1/hq/marketing/creative/twins');
  expect(call(f)[1]).toMatchObject({ method: 'GET', credentials: 'same-origin', cache: 'no-store' });
  stub(json({ data: records({ twins: [{ ...twin(), photo: 'AAAA' }] }) }));
  await expect(creativeApi.twins(new AbortController().signal, yes)).rejects.toMatchObject({ kind: 'UNKNOWN' });
  const input = twinInputFrom(draft())!, key = id(99);
  f = stub(json({ data: { twin: twin(), replayed: false } }));
  await creativeApi.saveTwin(input, key, new AbortController().signal, yes);
  expect(call(f)[0]).toBe('/api/v1/hq/marketing/creative/twins');
  expect(call(f)[1].headers).toMatchObject({ 'X-HON-Human-Command': 'hq-creative-twin-save', 'Idempotency-Key': key });
  expect(JSON.parse(String(call(f)[1].body))).toEqual(input);
  stub(json({ data: { twin: twin({ name: 'Other twin' }), replayed: false } }));
  await expect(creativeApi.saveTwin(input, key, new AbortController().signal, yes)).rejects.toMatchObject({ kind: 'UNKNOWN' });
  f = stub(json({ data: { twin: twin({ status: 'WITHDRAWN', withdrawnReason: 'DELETED_BY_SUBJECT', withdrawnAt: T }) } }));
  await creativeApi.deleteTwin(id(10), id(98), new AbortController().signal, yes);
  expect(call(f)[0]).toBe(`/api/v1/hq/marketing/creative/twins/${id(10)}/delete`);
  expect(call(f)[1].headers).toMatchObject({ 'X-HON-Human-Command': 'hq-creative-twin-delete' });
  expect(call(f)[1].body).toBe('{}');
  await expect(creativeApi.saveTwin({ ...input, ownVoice: false } as never, key, new AbortController().signal, yes)).rejects.toMatchObject({ kind: 'INVALID' });
});

const props = (patch: Partial<TwinsViewProps> = {}): TwinsViewProps => ({ language: 'en', formattingLocale: 'en-US', concealed: false,
  state: { state: 'READY', records: records() as never, asOf: T }, outcome: null, locked: false, canRetry: false, photo: null, recording: null,
  recorder: { state: 'IDLE' }, viewing: null, onRefresh() {}, onReveal() {}, onPhoto() {}, onRecord() {}, onStop() {}, onSave() {}, onRemove() {}, onTryAgain() {},
  onView() {}, ...patch });

it('the page shows the script to read, the four consents, and own-media buttons only on your own twin', () => {
  const html = renderToStaticMarkup(<HqTwinsView {...props({ state: { state: 'READY', asOf: T, records: records({ twins: [twin(),
    twin({ twinId: id(11), mine: false, person: { principalId: id(51), displayName: 'Other Person' } }),
    twin({ twinId: id(12), status: 'WITHDRAWN', withdrawnReason: 'REPLACED', withdrawnAt: T })] }) as never } })}/>);
  expect(html).toContain('data-twin-form');
  expect(html).toContain(twinText('en', 'script').replace(/’/g, '’'));
  for (const k of ['consentOwnLikeness', 'consentOwnVoice', 'consentAdult', 'consentMarketing'] as const) expect(html).toContain(twinText('en', k));
  expect(html.match(/Show my photo/g)?.length).toBe(1);
  expect(html.match(/Delete twin/g)?.length).toBe(2);
  expect(html).toContain('Replaced by a newer twin');
  const reader = renderToStaticMarkup(<HqTwinsView {...props({ state: { state: 'READY', asOf: T, records: records({ canManage: false, twins: [twin({ mine: false })] }) as never } })}/>);
  expect(reader).toContain('data-twin-cannot-manage');
  expect(reader).not.toContain('data-twin-form');
  expect(reader).not.toContain('Delete twin');
  const rec = renderToStaticMarkup(<HqTwinsView {...props({ recorder: { state: 'RECORDING', seconds: 4 } })}/>);
  expect(rec).toContain('Recording… 4 s');
});

it('the twins page is listed and linked from the avatars page', () => {
  const manifest = JSON.parse(readFileSync('public/manus-routes.json', 'utf8')) as { routes: { path: string }[] };
  expect(manifest.routes.some(r => r.path === '/hq/marketing/creative/twins')).toBe(true);
  expect(readFileSync('src/components/hq-creative/hq-avatars.tsx', 'utf8')).toContain('href="/hq/marketing/creative/twins"');
});
