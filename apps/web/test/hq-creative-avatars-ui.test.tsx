import React from 'react';
import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { validateHqCreativeAvatarList } from '@hon/contracts';
import { creativeApi } from '../src/components/hq-creative/http';
import { avatarInputFrom, avatarVideoInputFrom, HqAvatarsView, type AvatarsViewProps } from '../src/components/hq-creative/hq-avatars';
import { avatarText } from '../src/components/hq-creative/avatars-copy';
import { marketingCommandError } from '../src/components/hq-marketing/http';

const yes = () => true;
beforeEach(() => { vi.stubGlobal('window', new EventTarget()); });
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const T = '2026-12-01T00:00:00.000Z', T2 = '2026-12-01T00:05:00.000Z';
const person = { principalId: id(50), displayName: 'Synthetic Marketer' };
const gen = (patch: Record<string, unknown> = {}) => ({ generationId: id(1), periodStart: '2026-12-01', campaign: null, operationCode: 'avatar.create', mediaKind: 'IMAGE',
  units: 1, format: 'PORTRAIT', prompt: 'Friendly coach in a black gi', status: 'SUCCEEDED', failureReason: null, reservedCredits: 10, chargedCredits: 10, requestedBy: person,
  version: 2, createdAt: T, completedAt: T2, assets: [{ assetId: id(8), ordinal: 1, mediaType: 'image/png', width: 1024, height: 1024, durationSeconds: null,
    origin: 'SYNTHETIC', stored: false, review: 'NOT_REQUIRED' }], ...patch });
const avatar = (patch: Record<string, unknown> = {}, g: Record<string, unknown> = {}) => ({ avatarId: id(10), name: 'Coach Hana', style: 'REALISTIC',
  description: 'Friendly coach in a black gi', status: 'READY', createdBy: person, createdAt: T, generation: gen(g), ...patch });
const video = (patch: Record<string, unknown> = {}, g: Record<string, unknown> = {}) => ({ videoId: id(20), avatarId: id(10), script: 'Welcome to HON.', seconds: 10,
  format: 'PORTRAIT', status: 'CREATING', createdBy: person, createdAt: T2, generation: gen({ generationId: id(2), operationCode: 'avatar.video', mediaKind: 'VIDEO',
    units: 10, prompt: 'Welcome to HON.', status: 'GENERATING', chargedCredits: null, reservedCredits: 150, completedAt: null, createdAt: T2, version: 1, assets: [], ...g }), ...patch });
const list = (patch: Record<string, unknown> = {}) => ({ provider: 'CONNECTED', avatars: [avatar()], videos: [video()], limit: 50, ...patch });
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const stub = (...answers: Response[]) => { const f = vi.fn(async () => answers.shift() ?? json({}, 500)); vi.stubGlobal('fetch', f); return f; };
const call = (f: ReturnType<typeof stub>, n = 0) => f.mock.calls[n] as unknown as [string, RequestInit];
const look = { name: 'Coach Hana', style: 'REALISTIC', description: 'Friendly coach in a black gi' } as const;
const talk = { avatarId: id(10), script: 'Welcome to HON.', seconds: 10, format: 'PORTRAIT' } as const;

it('reads avatars with a plain same-origin GET and refuses drift or provider identity', async () => {
  const f = stub(json({ data: list() }));
  const l = await creativeApi.avatars(new AbortController().signal, yes);
  expect(l.avatars[0]!.name).toBe('Coach Hana');
  const [path, init] = call(f);
  expect(path).toBe('/api/v1/hq/marketing/creative/avatars');
  expect(init).toMatchObject({ method: 'GET', credentials: 'same-origin', cache: 'no-store' });
  for (const body of [list({ providerId: 'X' }), list({ avatars: [{ ...avatar(), model: 'x' }] }), list({ avatars: [avatar({ status: 'CREATING' })] }),
    list({ videos: [video({ seconds: 11 })] })]) {
    stub(json({ data: body }));
    await expect(creativeApi.avatars(new AbortController().signal, yes)).rejects.toMatchObject({ kind: 'UNKNOWN' });
  }
});

it('creates a look and a talking video with the human-command marker and key; a mismatched answer is never trusted', async () => {
  const key = id(77);
  const f = stub(json({ data: { avatar: avatar(), replayed: false } }));
  await creativeApi.createAvatar(look, key, new AbortController().signal, yes);
  expect(call(f)[0]).toBe('/api/v1/hq/marketing/creative/avatars');
  expect(call(f)[1].headers).toMatchObject({ 'X-HON-Human-Command': 'hq-creative-avatar-create', 'Idempotency-Key': key });
  expect(JSON.parse(call(f)[1].body as string)).toEqual(look);
  stub(json({ data: { avatar: avatar({ name: 'Someone Else' }), replayed: false } }));
  await expect(creativeApi.createAvatar(look, key, new AbortController().signal, yes)).rejects.toMatchObject({ kind: 'UNKNOWN' });
  const v = stub(json({ data: { video: video(), replayed: false } }));
  await creativeApi.createAvatarVideo(talk, key, new AbortController().signal, yes);
  expect(call(v)[0]).toBe('/api/v1/hq/marketing/creative/avatar-videos');
  expect(call(v)[1].headers).toMatchObject({ 'X-HON-Human-Command': 'hq-creative-avatar-video-create', 'Idempotency-Key': key });
  expect(JSON.parse(call(v)[1].body as string)).toEqual(talk);
  stub(json({ data: { video: video({ script: 'Other words.' }, { prompt: 'Other words.' }), replayed: false } }));
  await expect(creativeApi.createAvatarVideo(talk, key, new AbortController().signal, yes)).rejects.toMatchObject({ kind: 'UNKNOWN' });
  // A request that is not closed is never sent.
  const none = stub();
  await expect(creativeApi.createAvatar({ ...look, style: 'ANIME' as never }, key, new AbortController().signal, yes)).rejects.toMatchObject({ kind: 'INVALID' });
  await expect(creativeApi.createAvatarVideo({ ...talk, seconds: 61 }, key, new AbortController().signal, yes)).rejects.toMatchObject({ kind: 'INVALID' });
  expect(none).not.toHaveBeenCalled();
});

it('treats the avatar rule refusals as definitive (nothing kept)', () => {
  for (const code of ['CREATIVE_AVATAR_LIMIT_REACHED', 'CREATIVE_AVATAR_RATE_INVALID', 'CREATIVE_AVATAR_NOT_READY'])
    expect(marketingCommandError(422, code)).toMatchObject({ kind: 'REFUSED', code });
});

it('builds closed requests from typed forms', () => {
  expect(avatarInputFrom({ name: '  Coach   Hana ', style: 'CHIBI', description: '  Line one\r\nLine two ' }))
    .toEqual({ name: 'Coach Hana', style: 'CHIBI', description: 'Line one\nLine two' });
  expect(avatarInputFrom({ name: '', style: 'CHIBI', description: 'x' })).toBeNull();
  expect(avatarInputFrom({ name: 'A', style: 'ANIME', description: 'x' })).toBeNull();
  expect(avatarVideoInputFrom({ avatarId: id(10), script: ' Hi ', seconds: ' 12 ', format: 'SQUARE' })).toEqual({ avatarId: id(10), script: 'Hi', seconds: 12, format: 'SQUARE' });
  for (const seconds of ['4', '61', '1.5', 'ten', '']) expect(avatarVideoInputFrom({ avatarId: id(10), script: 'Hi', seconds, format: 'SQUARE' })).toBeNull();
  expect(avatarVideoInputFrom({ avatarId: 'nope', script: 'Hi', seconds: '10', format: 'SQUARE' })).toBeNull();
});

const props = (over: Partial<AvatarsViewProps> = {}): AvatarsViewProps => ({ language: 'en', formattingLocale: 'en-US', concealed: false,
  state: { state: 'READY', list: validateHqCreativeAvatarList(list()), asOf: T2 }, outcome: null, locked: false, canRetry: false, viewing: null,
  onRefresh: () => {}, onReveal: () => {}, onCreate: () => {}, onVideo: () => {}, onTryAgain: () => {}, onView: () => {}, ...over });

it('shows looks, videos, status and credits, and never a provider, model or cost', () => {
  const html = renderToStaticMarkup(<HqAvatarsView {...props()}/>);
  expect(html).toContain('data-hq-avatars="ready"');
  expect(html).toContain('Coach Hana');
  expect(html).toContain('data-avatar-status="READY"');
  expect(html).toContain('Presented by Coach Hana');
  expect(html).toContain('Reserved 150 credits');
  expect(html).toContain('Charged 10 credits');
  expect(html).toContain('1 of 12 looks');
  expect(html).toContain('data-avatar-video-form=""');
  expect(html).not.toMatch(/higgsfield|openrouter|heygen|microunit/i);
});

it('turns forms off with no provider, asks for a ready look first, and explains refusals', () => {
  const off = renderToStaticMarkup(<HqAvatarsView {...props({ state: { state: 'READY', list: validateHqCreativeAvatarList(list({ provider: 'NOT_CONNECTED' })), asOf: T2 } })}/>);
  expect(off).toContain(avatarText('en', 'providerOff'));
  expect(off).toMatch(/<fieldset[^>]*disabled=""/);
  const none = renderToStaticMarkup(<HqAvatarsView {...props({ state: { state: 'READY', list: validateHqCreativeAvatarList(list({ avatars: [], videos: [] })), asOf: T2 } })}/>);
  expect(none).toContain('data-avatar-needs-ready=""');
  expect(none).toContain(avatarText('en', 'looksNone'));
  const refused = renderToStaticMarkup(<HqAvatarsView {...props({ outcome: { kind: 'REFUSED', code: 'CREATIVE_AVATAR_LIMIT_REACHED' } })}/>);
  expect(refused).toContain(avatarText('en', 'CREATIVE_AVATAR_LIMIT_REACHED'));
  const budget = renderToStaticMarkup(<HqAvatarsView {...props({ outcome: { kind: 'REFUSED', code: 'HQ_CREATIVE_BUDGET_EXHAUSTED' } })}/>);
  expect(budget).toContain('Not enough HQ credits left this month');
  const unknown = renderToStaticMarkup(<HqAvatarsView {...props({ outcome: { kind: 'UNKNOWN' }, canRetry: true })}/>);
  expect(unknown).toContain(avatarText('en', 'tryAgain'));
  for (const s of ['LOADING', 'DENIED', 'UNAVAILABLE'] as const)
    expect(renderToStaticMarkup(<HqAvatarsView {...props({ state: { state: s } })}/>)).toContain(`data-hq-avatars="${s.toLowerCase()}"`);
  expect(renderToStaticMarkup(<HqAvatarsView {...props({ concealed: true })}/>)).not.toContain('Coach Hana');
});

it('offers a stored look through the private link only', () => {
  const asset = { assetId: id(9), ordinal: 1, mediaType: 'image/png', width: 1024, height: 1024, durationSeconds: null, origin: 'PROVIDER', stored: true, review: 'APPROVED' };
  const l = validateHqCreativeAvatarList(list({ avatars: [avatar({}, { assets: [asset] })] }));
  expect(renderToStaticMarkup(<HqAvatarsView {...props({ state: { state: 'READY', list: l, asOf: T2 } })}/>)).toContain(`data-avatar-asset="${id(9)}"`);
  const shown = renderToStaticMarkup(<HqAvatarsView {...props({ state: { state: 'READY', list: l, asOf: T2 },
    viewing: { assetId: id(9), state: 'READY', view: { assetId: id(9), mediaType: 'image/png', url: 'https://storage.example/x', expiresAt: T2 } as never } })}/>);
  expect(shown).toContain('src="https://storage.example/x"');
  expect(shown).toContain('referrerPolicy="no-referrer"');
});

it('links the avatars page from Creative Studio, in every language, and lists the route', () => {
  for (const lang of ['en', 'ko', 'es']) expect(avatarText(lang, 'link').length).toBeGreaterThan(0);
  const src = readFileSync('src/components/hq-creative/view.tsx', 'utf8');
  expect(src).toContain('href="/hq/marketing/creative/avatars"');
  const manifest = JSON.parse(readFileSync('public/manus-routes.json', 'utf8')) as { routes: { path: string }[] };
  expect(manifest.routes.filter(r => r.path === '/hq/marketing/creative/avatars')).toHaveLength(1);
});
