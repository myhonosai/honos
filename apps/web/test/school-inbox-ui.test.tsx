import { afterEach, describe, expect, it, vi } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { ConversationRow, SocialConversation, SocialConversationDetail } from '@hon/contracts';
import {
  SOCIAL_INBOX_REFUSALS, SocialInboxError, hideSocialComment, loadSocialConversation, loadSocialInbox, markSocialRead, replySocial, resolveSocialReply, socialReplyOk,
} from '../src/components/social-inbox/http';
import { socialInboxCopy } from '../src/components/social-inbox/copy';
import { SocialThread, keyFor, socialComposerState } from '../src/components/social-inbox/social-thread';
import { LIVE_INTERVAL_MS, mergeInbox, mergeLive, socialMatches, startLiveRefresh } from '../src/components/conversations/live';
import { StaffConversations } from '../src/components/conversations/staff-conversations';
import { NO_SCHOOL_SHELL, SchoolShellProvider } from '../src/components/school-shell/context';

// IN1 (docs/architecture/SCHOOL_UNIFIED_INBOX.md): texts + Facebook/Instagram in one live inbox; email stays separate.
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const A = '11111111-1111-4111-8111-111111111111', B = '22222222-2222-4222-8222-222222222222', C = '33333333-3333-4333-8333-333333333333';
const D = '44444444-4444-4444-8444-444444444444', E = '55555555-5555-4555-8555-555555555555';
const scope = { organizationId: A, schoolId: B };
const base = `/api/v1/organizations/${A}/schools/${B}/marketing/social/inbox`;
const conv = (patch: Partial<SocialConversation> = {}): SocialConversation => ({ conversationId: C, accountId: D, platform: 'FACEBOOK', accountName: 'Sunrise Karate', kind: 'DM',
  participantName: 'Mia Park', lastInboundAt: '2026-12-03T05:00:00.000Z', lastMessageAt: '2026-12-03T05:00:00.000Z', unread: 2, assignedPrincipalId: null, linkedLeadId: null,
  linkedPersonId: null, commentHidden: false, inboxOn: true, replyWindowOpen: true, preview: 'Do you have kids classes?', version: 3, ...patch });
const msg = (patch = {}) => ({ messageId: E, direction: 'OUTBOUND', text: 'Yes, Saturdays at 10.', status: 'SENT', sentByPerson: true, resolvedByPerson: false, occurredAt: '2026-12-03T05:01:00.000Z', version: 1, ...patch });
const detail = (patch: Partial<SocialConversation> = {}, enabled = true): SocialConversationDetail => ({ conversation: conv(patch), messages: [], inboxEnabled: enabled, checkedAt: '2026-12-03T05:02:00.000Z' });
const sms = (id: string, at: string, patch: Partial<ConversationRow> = {}): ConversationRow => ({ conversationId: id, channel: 'SMS', contactAddress: '+15125550100', contactName: 'Ada Lee',
  personId: null, leadId: null, leadStatus: null, leadStage: null, status: 'OPEN', unread: 0, tags: [], assignedTo: null, lastMessage: null, lastMessageAt: at, lastInboundAt: at, version: 1, ...patch } as ConversationRow);
afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); });

describe('social inbox http (0435)', () => {
  it('reads as a plain same-origin GET with no key, and only the UNREAD view and a before time as query', async () => {
    const fetcher = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => json(200, { data: { conversations: [conv()], inboxEnabled: false, checkedAt: '2026-12-03T05:02:00.000Z' }, meta: {} }));
    const list = await loadSocialInbox(scope, { unreadOnly: true, before: '2026-12-03T05:00:00.000Z' });
    expect(list.conversations[0]!.participantName).toBe('Mia Park');
    const [url, init] = fetcher.mock.calls[0]!;
    expect(url).toBe(`${base}?view=UNREAD&before=${encodeURIComponent('2026-12-03T05:00:00.000Z')}`);
    expect(init).toMatchObject({ method: 'GET', credentials: 'same-origin', mode: 'same-origin', cache: 'no-store', redirect: 'error' });
    expect((init as RequestInit).headers).not.toHaveProperty('Idempotency-Key');
    expect((init as RequestInit).headers).not.toHaveProperty('X-HON-Human-Command');
    await loadSocialInbox(scope);
    expect(fetcher.mock.calls[1]![0]).toBe(base);
    await expect(loadSocialInbox(scope, { before: 'yesterday' })).rejects.toBeInstanceOf(SocialInboxError);
    await expect(loadSocialInbox({ organizationId: '../x', schoolId: B })).rejects.toBeInstanceOf(SocialInboxError);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
  it('refuses an answer that does not verify, or a detail for another conversation', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(json(200, { data: { conversations: [{ ...conv(), extra: 1 }], inboxEnabled: true, checkedAt: '2026-12-03T05:02:00.000Z' }, meta: {} }))
      .mockResolvedValueOnce(json(200, { data: detail({ conversationId: D }), meta: {} }));
    expect((await loadSocialInbox(scope).catch(e => e)).kind).toBe('UNKNOWN');
    expect((await loadSocialConversation(scope, C).catch(e => e)).kind).toBe('UNKNOWN');
  });
  it('sends each command with its human command header and idempotency key, and checks the receipt', async () => {
    const fetcher = vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(json(200, { data: { conversation: conv({ version: 4 }), message: msg() }, meta: { replayed: false } }))
      .mockResolvedValueOnce(json(200, { data: conv({ unread: 0, version: 4 }), meta: { replayed: false } }))
      .mockResolvedValueOnce(json(200, { data: { conversation: conv({ kind: 'COMMENT', commentHidden: true }), actionId: D, action: 'HIDE', status: 'DONE' }, meta: { replayed: false } }))
      .mockResolvedValueOnce(json(200, { data: msg({ status: 'SENT', resolvedByPerson: true, version: 2 }), meta: { replayed: false } }));
    await replySocial(scope, C, 'Yes, Saturdays at 10.', 'key-00001');
    await markSocialRead(scope, conv(), 'key-00002');
    await hideSocialComment(scope, C, 'HIDE', 'key-00003');
    await resolveSocialReply(scope, msg({ status: 'UNKNOWN' }) as never, 'SENT', 'key-00004');
    const calls = fetcher.mock.calls.map(([url, init]) => [url, (init as RequestInit).body, (init as RequestInit).headers]);
    expect(calls[0]).toEqual([`${base}/conversations/${C}/reply`, JSON.stringify({ text: 'Yes, Saturdays at 10.' }), expect.objectContaining({ 'X-HON-Human-Command': 'marketing.social.inbox.reply', 'Idempotency-Key': 'key-00001' })]);
    expect(calls[1]).toEqual([`${base}/conversations/${C}`, JSON.stringify({ expectedVersion: 3, read: true }), expect.objectContaining({ 'X-HON-Human-Command': 'marketing.social.inbox.change' })]);
    expect(calls[2]).toEqual([`${base}/conversations/${C}/comment`, JSON.stringify({ action: 'HIDE' }), expect.objectContaining({ 'X-HON-Human-Command': 'marketing.social.inbox.comment' })]);
    expect(calls[3]).toEqual([`${base}/messages/${E}/resolve`, JSON.stringify({ expectedVersion: 1, outcome: 'SENT' }), expect.objectContaining({ 'X-HON-Human-Command': 'marketing.social.inbox.resolve' })]);
  });
  it('refuses a reply receipt with other text, and never sends a blank, oversized or keyless reply', async () => {
    const fetcher = vi.spyOn(globalThis, 'fetch').mockResolvedValue(json(200, { data: { conversation: conv(), message: msg({ text: 'Other' }) }, meta: { replayed: false } }));
    expect((await replySocial(scope, C, 'Yes, Saturdays at 10.', 'key-00001').catch(e => e)).kind).toBe('UNKNOWN');
    await expect(replySocial(scope, C, '   ', 'key-00001')).rejects.toThrow();
    await expect(replySocial(scope, C, 'x'.repeat(2001), 'key-00001')).rejects.toThrow();
    await expect(replySocial(scope, C, 'Hi', 'bad key!')).rejects.toBeInstanceOf(SocialInboxError);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(socialReplyOk('Hi')).toBe(true); expect(socialReplyOk(' ')).toBe(false); expect(socialReplyOk('x'.repeat(2001))).toBe(false);
  });
  it('tells definite refusals from access errors, limits and unknown outcomes', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(json(409, { code: 'SOCIAL_REPLY_WINDOW_CLOSED' })).mockResolvedValueOnce(json(503, { code: 'SOCIAL_INBOX_NOT_ENABLED' }))
      .mockResolvedValueOnce(json(503, { code: 'SOCIAL_INBOX_OFF' })).mockResolvedValueOnce(json(403, {})).mockResolvedValueOnce(json(401, {}))
      .mockResolvedValueOnce(json(429, {})).mockResolvedValueOnce(json(502, { code: 'SOCIAL_PROVIDER_UNAVAILABLE' })).mockRejectedValueOnce(new TypeError('offline'))
      .mockResolvedValueOnce(new Response('<html>', { status: 200, headers: { 'content-type': 'text/html' } }));
    const kinds: Array<[string, string | null]> = [];
    for (let i = 0; i < 9; i++) { const e = (await replySocial(scope, C, 'Hi', 'key-00001').catch(x => x)) as SocialInboxError; kinds.push([e.kind, e.code]); }
    expect(kinds).toEqual([['REFUSED', 'SOCIAL_REPLY_WINDOW_CLOSED'], ['REFUSED', 'SOCIAL_INBOX_NOT_ENABLED'], ['UNKNOWN', null], ['DENIED', null], ['SESSION', null],
      ['LIMIT', null], ['UNKNOWN', null], ['UNKNOWN', null], ['UNKNOWN', null]]);
  });
});

describe('inbox merge and live helpers', () => {
  it('lists texts and social together, newest first, and filters by channel and search', () => {
    const texts = [sms(A, '2026-12-03T04:00:00.000Z'), sms(B, '2026-12-03T06:00:00.000Z')];
    const social = [conv(), conv({ conversationId: D, platform: 'INSTAGRAM', kind: 'COMMENT', participantName: 'Leo', preview: 'Love this!', lastMessageAt: '2026-12-03T05:30:00.000Z' })];
    expect(mergeInbox(texts, social, 'ALL').map(i => i.id)).toEqual([B, D, C, A]);
    expect(mergeInbox(texts, social, 'SMS').map(i => i.id)).toEqual([B, A]);
    expect(mergeInbox(texts, social, 'FACEBOOK').map(i => i.id)).toEqual([C]);
    expect(mergeInbox(texts, social, 'INSTAGRAM').map(i => i.id)).toEqual([D]);
    expect(mergeInbox(texts, social, 'ALL', 'love').map(i => i.id)).toEqual([B, D, A]);
    expect(socialMatches(conv(), 'sunrise')).toBe(true); expect(socialMatches(conv(), 'kids')).toBe(true); expect(socialMatches(conv(), 'zzz')).toBe(false);
  });
  it('folds a fresh first page in without losing rows paged in with Show more', () => {
    type R = { id: string; at: string };
    const r = (id: string, h: number): R => ({ id, at: `2026-12-03T0${h}:00:00.000Z` });
    const shown = [r('a', 8), r('b', 7), r('c', 5), r('d', 4)];
    const fresh = [r('n', 9), r('a', 8), r('b', 7)];
    expect(mergeLive(fresh, shown, x => x.id, x => x.at, false).map(x => x.id)).toEqual(['n', 'a', 'b', 'c', 'd']);
    expect(mergeLive(fresh, shown, x => x.id, x => x.at, true).map(x => x.id)).toEqual(['n', 'a', 'b']);
    expect(mergeLive([], shown, x => x.id, x => x.at, false)).toEqual(shown);
  });
  it('reads again every 15 seconds only while the tab is visible, and at once on return', () => {
    vi.useFakeTimers();
    let visibility: DocumentVisibilityState = 'visible';
    const listeners: Array<() => void> = [];
    const fakeDocument = { get visibilityState() { return visibility; }, addEventListener: (_: string, f: () => void) => listeners.push(f), removeEventListener: vi.fn() };
    const run = vi.fn();
    const stop = startLiveRefresh(run, LIVE_INTERVAL_MS, fakeDocument as never);
    expect(LIVE_INTERVAL_MS).toBe(15_000);
    vi.advanceTimersByTime(45_000); expect(run).toHaveBeenCalledTimes(3);
    visibility = 'hidden'; listeners.forEach(f => f());
    vi.advanceTimersByTime(60_000); expect(run).toHaveBeenCalledTimes(3);
    visibility = 'visible'; listeners.forEach(f => f()); expect(run).toHaveBeenCalledTimes(4);
    vi.advanceTimersByTime(15_000); expect(run).toHaveBeenCalledTimes(5);
    stop(); vi.advanceTimersByTime(60_000); expect(run).toHaveBeenCalledTimes(5);
    expect(fakeDocument.removeEventListener).toHaveBeenCalled();
  });
});

describe('social conversation pane', () => {
  const copy = socialInboxCopy('en');
  const render = (d: SocialConversationDetail) => renderToStaticMarkup(<SocialThread scope={scope} detail={d} copy={copy} date={iso => iso} backLabel="Back"
    onBack={() => undefined} onReload={async () => undefined} onAccess={() => undefined} />);
  it('says why the reply box is closed, in the order a person can fix it', () => {
    expect(socialComposerState(detail({}, false))).toBe('NOT_ENABLED');
    expect(socialComposerState(detail({ inboxOn: false }))).toBe('INBOX_OFF');
    expect(socialComposerState(detail({ replyWindowOpen: false }))).toBe('WINDOW_CLOSED');
    expect(socialComposerState(detail({ kind: 'COMMENT', replyWindowOpen: false }))).toBe('OPEN');
    expect(render(detail({}, false))).toContain(copy.notEnabled);
    expect(render(detail({ inboxOn: false }))).toContain('href="/staff/marketing/social"');
    expect(render(detail({ replyWindowOpen: false }))).toContain('within 24 hours');
  });
  it('shows the reply box, hide for a comment, and Mark read, as text only', () => {
    const open = render({ ...detail({ kind: 'COMMENT', platform: 'INSTAGRAM', participantName: '<b>Leo</b>' }), messages: [msg({ direction: 'INBOUND', status: 'RECEIVED', sentByPerson: false, text: '<img src=x>' }) as never] });
    expect(open).toContain('Reply to &lt;b&gt;Leo&lt;/b&gt;'); expect(open).toContain('Instagram comment'); expect(open).toContain('Hide comment'); expect(open).toContain('Mark read (2 new)');
    expect(open).toContain('&lt;img src=x&gt;'); expect(open).not.toContain('<img');
    expect(open).not.toContain(A); expect(open).not.toContain(D);
  });
  it('offers to settle a reply whose outcome is unknown', () => {
    const html = render({ ...detail(), messages: [msg({ status: 'UNKNOWN' }) as never] });
    expect(html).toContain('Not confirmed'); expect(html).toContain('It was sent'); expect(html).toContain('It was not sent');
  });
  it('keeps one key per exact command and makes a new one for anything else', () => {
    const slot = { current: null as { fingerprint: string; key: string } | null };
    const first = keyFor(slot, 'reply:c:Hi');
    expect(keyFor(slot, 'reply:c:Hi')).toBe(first);
    expect(keyFor(slot, 'reply:c:Hi!')).not.toBe(first);
  });
  it('has every string and refusal in English, Korean and Spanish', () => {
    const en = socialInboxCopy('en');
    for (const language of ['en', 'ko', 'es'] as const) {
      const c = socialInboxCopy(language);
      expect(Object.keys(c).sort()).toEqual(Object.keys(en).sort());
      expect(Object.keys(c.kind).sort()).toEqual(Object.keys(en.kind).sort());
      expect(Object.keys(c.status).sort()).toEqual(Object.keys(en.status).sort());
      for (const code of SOCIAL_INBOX_REFUSALS) expect(c.refusal[code], `${language} ${code}`).toBeTruthy();
    }
  });
});

describe('inbox page', () => {
  it('names itself Inbox, has channel chips, and has no Refresh button', () => {
    const html = renderToStaticMarkup(<SchoolShellProvider value={{ ...NO_SCHOOL_SHELL, phase: 'READY', selection: scope, schoolName: 'Sunrise' }}><StaffConversations /></SchoolShellProvider>);
    expect(html).toContain('<h1>Inbox</h1>'); expect(html).toContain('Email has its own page');
    const source = readFileSync(resolve('src/components/conversations/staff-conversations.tsx'), 'utf8');
    expect(source).not.toContain('copy.refresh');
    expect(source).toContain("channelChip('FACEBOOK', social.chFacebook)"); expect(source).toContain("channelChip('INSTAGRAM', social.chInstagram)");
    expect(source).toContain('useLiveRefresh(');
    // Channels and Unread share one line; the status chips show only for texts (UX review 2026-12-26).
    expect(source.slice(source.indexOf('data-inbox-channels'), source.indexOf('data-inbox-unread'))).toContain("channelChip('INSTAGRAM'");
    expect(source).toContain("{channel === 'SMS' && <ul className={s.chips} aria-label={copy.filterStatus}>");
    expect(source).toContain("socialDenied.current ? Promise.resolve<SocialRead>({ state: 'NONE' }) : readSocial(");
  });
  it('never stores, injects HTML or calls a provider from the browser', () => {
    for (const file of ['social-inbox/http.ts', 'social-inbox/social-thread.tsx', 'conversations/live.ts', 'conversations/staff-conversations.tsx']) {
      const source = readFileSync(resolve('src/components', file), 'utf8');
      expect(source).not.toMatch(/localStorage|sessionStorage|dangerouslySetInnerHTML|zernio\.com|graph\.facebook|apiKey/i);
    }
  });
});
