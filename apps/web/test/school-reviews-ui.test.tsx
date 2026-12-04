import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { GoogleReview, ReviewDraftView, ReviewList, ReviewReply } from '@hon/contracts';
import { REVIEWS_LANGUAGES, reviewsText } from '../src/components/school-reviews/copy';
import { ReviewsError, keepReviewsForRetry, reviewsApi, reviewsErrorFor } from '../src/components/school-reviews/http';
import { ReviewsView, answered, type ReviewsViewProps } from '../src/components/school-reviews/view';
import { schoolShellActiveRoute } from '../src/components/school-shell/catalog';
import { id } from './account-status-fixtures';

beforeEach(() => { vi.stubGlobal('window', new EventTarget()); });
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

const org = id(1), school = id(2), key = id(77), scope = { organizationId: org, schoolId: school };
const meta = { requestId: id(5), correlationId: id(5) };
const at = '2026-12-01T05:00:00.000Z';
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const stub = (response: Response) => { const f = vi.fn(async () => response); vi.stubGlobal('fetch', f); return f; };
const signal = () => new AbortController().signal;
const reply = (over: Partial<ReviewReply> = {}): ReviewReply => ({ replyId: id(70), text: 'Thank you, Sam!', status: 'SENT', resolvedByPerson: false, createdAt: at, version: 2, ...over });
const review = (over: Partial<GoogleReview> = {}): GoogleReview => ({ reviewId: id(60), accountId: id(40), accountName: 'Synthetic Dojo', rating: 5, reviewerName: 'Sam T.',
  text: 'Great classes for kids.', reviewedAt: at, googleReply: null, googleReplyAt: null, replyOn: true, lastReply: null, version: 1, ...over });
const list = (over: Partial<ReviewList> = {}): ReviewList => ({ reviews: [review()], summary: { count: 1, average: 5, needsReply: 1, stars: [0, 0, 0, 0, 1] }, profiles: 1,
  profilesWithReviewsOn: 1, lastCheckedAt: at, checkedAt: at, replyEnabled: true, syncEnabled: true, aiAvailable: true, ...over });
const draft = (over: Partial<ReviewDraftView> = {}): ReviewDraftView => ({ id: id(90), status: 'RESULT_RECORDED', reason: null, reviewId: id(60), mine: true,
  draft: { reply: 'Thank you so much, Sam!' }, problems: [], createdAt: at, updatedAt: at, ...over });
const props = (over: Partial<ReviewsViewProps> = {}): ReviewsViewProps => ({ language: 'en', locale: 'en-US', waiting: false, concealed: false, hasSchool: true,
  read: { state: 'READY', list: list(), older: [], more: false }, filter: 'ALL', box: null, outcome: null, locked: false, canRetry: false, ...over });
const render = (over: Partial<ReviewsViewProps> = {}) => renderToStaticMarkup(<ReviewsView {...props(over)} />);
const base = `/api/v1/organizations/${org}/schools/${school}/marketing/reviews`;

it('reads reviews with a plain GET, the filter and an optional older-than time', async () => {
  const f = stub(json({ data: list(), meta }));
  expect((await reviewsApi.list(scope, 'LOW', null, signal(), () => true)).reviews).toHaveLength(1);
  const [path, init] = f.mock.calls[0] as unknown as [string, RequestInit];
  expect(path).toBe(`${base}?filter=LOW`);
  expect(init).toMatchObject({ method: 'GET', credentials: 'same-origin', mode: 'same-origin', redirect: 'error' });
  expect(Object.keys(init.headers as object).some(k => /^x-hon|idempotency/i.test(k))).toBe(false);
  const g = stub(json({ data: list(), meta }));
  await reviewsApi.list(scope, 'ALL', at, signal(), () => true);
  expect(new URL((g.mock.calls[0] as unknown as [string])[0], 'https://x').searchParams.get('before')).toBe(at);
  expect(await reviewsApi.list(scope, 'ALL', 'yesterday', signal(), () => true).catch((e: unknown) => e)).toMatchObject({ kind: 'INVALID' });
});

it('sends each write with its own command, key and exact body', async () => {
  const cases: [() => Promise<unknown>, string, string, unknown, unknown][] = [
    [() => reviewsApi.sync(scope, key, signal(), () => true), 'sync', 'marketing.reviews.sync', {}, { recent: false, accounts: 1, added: 2, changed: 0, failed: 0 }],
    [() => reviewsApi.reply(scope, id(60), 'Thank you, Sam!', key, signal(), () => true), `${id(60)}/reply`, 'marketing.reviews.reply', { text: 'Thank you, Sam!' },
      { review: review(), reply: reply() }],
    [() => reviewsApi.resolve(scope, id(70), { outcome: 'NOT_SENT', expectedVersion: 3 }, key, signal(), () => true), `replies/${id(70)}/resolve`, 'marketing.reviews.resolve',
      { outcome: 'NOT_SENT', expectedVersion: 3 }, { review: review(), reply: reply({ status: 'FAILED', resolvedByPerson: true, version: 4 }) }],
    [() => reviewsApi.draft(scope, id(60), { note: 'They train on Tuesdays' }, key, signal(), () => true), `${id(60)}/draft`, 'marketing.reviews.draft',
      { note: 'They train on Tuesdays' }, draft()],
    [() => reviewsApi.draft(scope, id(60), {}, key, signal(), () => true), `${id(60)}/draft`, 'marketing.reviews.draft', {}, draft()],
    [() => reviewsApi.closeDraft(scope, id(90), 'APPLIED', key, signal(), () => true), `drafts/${id(90)}/close`, 'marketing.reviews.draft', { status: 'APPLIED' },
      draft({ status: 'APPLIED' })],
  ];
  for (const [call, suffix, command, body, answer] of cases) {
    const g = stub(json({ data: answer, meta }));
    await call();
    const [gp, gi] = g.mock.calls[0] as unknown as [string, RequestInit];
    expect(gp).toBe(`${base}/${suffix}`);
    expect(gi).toMatchObject({ method: 'POST', credentials: 'same-origin', mode: 'same-origin', redirect: 'error' });
    expect(gi.headers).toMatchObject({ 'X-HON-Human-Command': command, 'Idempotency-Key': key });
    expect(JSON.parse(gi.body as string)).toEqual(body);
  }
});

it('refuses bad input before sending and treats an answer about something else as unknown', async () => {
  const f = stub(json({ data: { review: review(), reply: reply() }, meta }));
  for (const call of [
    () => reviewsApi.reply(scope, id(60), '   ', key, signal(), () => true),
    () => reviewsApi.reply(scope, id(60), 'x'.repeat(4001), key, signal(), () => true),
    () => reviewsApi.reply(scope, id(60), 'Thanks', 'not-a-key', signal(), () => true),
    () => reviewsApi.reply(scope, 'not-an-id', 'Thanks', key, signal(), () => true),
    () => reviewsApi.draft(scope, id(60), { note: ' padded ' }, key, signal(), () => true),
    () => reviewsApi.draft(scope, id(60), { note: 'x'.repeat(301) }, key, signal(), () => true),
    () => reviewsApi.resolve(scope, id(70), { outcome: 'MAYBE' as 'SENT', expectedVersion: 1 }, key, signal(), () => true),
  ]) expect(await call().catch((e: unknown) => e)).toMatchObject({ kind: 'INVALID' });
  expect(f).not.toHaveBeenCalled();
  stub(json({ data: { review: review({ reviewId: id(61) }), reply: reply() }, meta }));
  expect(await reviewsApi.reply(scope, id(60), 'Thanks', key, signal(), () => true).catch((e: unknown) => e)).toMatchObject({ kind: 'UNKNOWN' });
  stub(json({ data: { review: review(), reply: reply({ replyId: id(71) }) }, meta }));
  expect(await reviewsApi.resolve(scope, id(70), { outcome: 'SENT', expectedVersion: 1 }, key, signal(), () => true).catch((e: unknown) => e)).toMatchObject({ kind: 'UNKNOWN' });
  stub(json({ data: draft({ reviewId: id(61) }), meta }));
  expect(await reviewsApi.draft(scope, id(60), {}, key, signal(), () => true).catch((e: unknown) => e)).toMatchObject({ kind: 'UNKNOWN' });
  stub(json({ data: { recent: true, accounts: 2, added: 0, changed: 0, failed: 0 }, meta }));
  expect(await reviewsApi.sync(scope, key, signal(), () => true).catch((e: unknown) => e)).toMatchObject({ kind: 'UNKNOWN' });
});

it('maps only exact refusals to closed kinds; everything else may be retried with the same key only', async () => {
  expect(reviewsErrorFor(403, 'SOCIAL_FORBIDDEN').kind).toBe('DENIED');
  expect(reviewsErrorFor(403, 'REVIEW_DRAFT_FORBIDDEN').kind).toBe('AI_DENIED');
  expect(reviewsErrorFor(403, 'REVIEW_DRAFT_SPEND_STOPPED').kind).toBe('AI_PAUSED');
  expect(reviewsErrorFor(404, 'REVIEW_NOT_FOUND').kind).toBe('GONE');
  expect(reviewsErrorFor(429, null).kind).toBe('LIMIT');
  expect(reviewsErrorFor(400, 'REVIEW_INVALID').kind).toBe('INVALID');
  expect(reviewsErrorFor(409, 'REVIEW_REPLIES_OFF').kind).toBe('OFF');
  expect(reviewsErrorFor(409, 'REVIEW_BUSY').kind).toBe('BUSY');
  expect(reviewsErrorFor(409, 'REVIEW_REPLY_STATE').kind).toBe('STATE');
  expect(reviewsErrorFor(409, 'REVIEW_DRAFT_NOT_OPEN').kind).toBe('STATE');
  expect(reviewsErrorFor(409, 'REVIEW_VERSION_CONFLICT').kind).toBe('STALE');
  expect(reviewsErrorFor(409, 'REVIEW_DRAFT_CONFLICT').kind).toBe('UNKNOWN');
  expect(reviewsErrorFor(503, 'REVIEW_REPLY_NOT_ENABLED').kind).toBe('NOT_ENABLED');
  expect(reviewsErrorFor(503, 'REVIEW_SYNC_NOT_ENABLED').kind).toBe('NOT_ENABLED');
  expect(reviewsErrorFor(503, 'REVIEW_DRAFT_UNAVAILABLE').kind).toBe('UNKNOWN');
  expect(reviewsErrorFor(500, null).kind).toBe('UNKNOWN');
  expect(keepReviewsForRetry(new ReviewsError('UNKNOWN'))).toBe(true);
  expect(keepReviewsForRetry(new ReviewsError('BUSY'))).toBe(true);
  expect(keepReviewsForRetry(new Error('network'))).toBe(true);
  for (const kind of ['DENIED', 'NOT_ENABLED', 'OFF', 'STALE', 'INVALID'] as const) expect(keepReviewsForRetry(new ReviewsError(kind))).toBe(false);
  stub(json({ code: 'REVIEW_REPLY_NOT_ENABLED' }, 503));
  expect(await reviewsApi.reply(scope, id(60), 'Thanks', key, signal(), () => true).catch((e: unknown) => e)).toMatchObject({ kind: 'NOT_ENABLED' });
  stub(new Response('<html>', { status: 200, headers: { 'Content-Type': 'text/html' } }));
  expect(await reviewsApi.sync(scope, key, signal(), () => true).catch((e: unknown) => e)).toMatchObject({ kind: 'UNKNOWN' });
});

it('has the same wording keys in every language and a Marketing nav entry', () => {
  const keys = Object.keys(REVIEWS_LANGUAGES.en).sort();
  expect(Object.keys(REVIEWS_LANGUAGES.ko).sort()).toEqual(keys);
  expect(Object.keys(REVIEWS_LANGUAGES.es).sort()).toEqual(keys);
  for (const table of Object.values(REVIEWS_LANGUAGES)) for (const v of Object.values(table)) expect(v.trim().length).toBeGreaterThan(0);
  expect(reviewsText('es', 'done_sync', { added: '2', changed: '1' })).toBe('Revisado. 2 nuevas, 1 actualizadas.');
  expect(schoolShellActiveRoute('/staff/marketing/reviews')?.href).toBe('/staff/marketing/reviews');
});

it('shows the summary, stars, the review and a Reply button for an unanswered review', () => {
  const html = render();
  expect(html).toContain('data-reviews-summary');
  expect(html).toContain('5.0 ★');
  expect(html).toContain('★★★★★');
  expect(html).toContain('Great classes for kids.');
  expect(html).toContain('data-reviews-open');
  expect(html).toContain('data-reviews-sync');
  expect(html).not.toContain('data-reviews-reply-off');
  for (const f of ['ALL', 'NEEDS_REPLY', 'LOW']) expect(html).toContain(`data-reviews-filter="${f}"`);
});

it('does not offer a reply once answered on Google or sent from HON, and shows the Google reply', () => {
  const onGoogle = review({ googleReply: 'Thanks from the owner', googleReplyAt: at });
  expect(answered(onGoogle)).toBe(true);
  const html = render({ read: { state: 'READY', list: list({ reviews: [onGoogle] }), older: [], more: false } });
  expect(html).toContain('Thanks from the owner');
  expect(html).not.toContain('data-reviews-open');
  const sent = review({ lastReply: reply() });
  expect(answered(sent)).toBe(true);
  expect(render({ read: { state: 'READY', list: list({ reviews: [sent] }), older: [], more: false } })).not.toContain('data-reviews-open');
});

it('asks a person to settle an unknown reply and never offers to resend it', () => {
  const unknown = review({ lastReply: reply({ status: 'UNKNOWN', version: 3 }) });
  const html = render({ read: { state: 'READY', list: list({ reviews: [unknown] }), older: [], more: false } });
  expect(html).toContain('data-reviews-resolve="SENT"');
  expect(html).toContain('data-reviews-resolve="NOT_SENT"');
  expect(html).not.toContain('data-reviews-open');
  const failed = review({ lastReply: reply({ status: 'FAILED' }) });
  expect(render({ read: { state: 'READY', list: list({ reviews: [failed] }), older: [], more: false } })).toContain('data-reviews-open');
});

it('keeps Send off while replies are off on the server, and hides Marcus when he is not available', () => {
  const box = { reviewId: id(60), text: 'Thank you!', note: '', fromMarcus: false };
  const off = render({ box, read: { state: 'READY', list: list({ replyEnabled: false, aiAvailable: false }), older: [], more: false } });
  expect(off).toContain('data-reviews-reply-off');
  expect(off).toMatch(/<button[^>]*disabled=""[^>]*data-reviews-send/);
  expect(off).toContain('data-reviews-marcus-off');
  expect(off).not.toContain('data-reviews-marcus=');
  const on = render({ box });
  expect(on).not.toMatch(/<button[^>]*disabled=""[^>]*data-reviews-send/);
  expect(on).toContain('data-reviews-marcus');
  expect(render({ box: { ...box, text: 'Thanks, Sam', fromMarcus: true } })).toContain('data-reviews-from-marcus');
});

it('points to Social accounts when no profile is connected or Reviews is off, and hides Check when reading is off', () => {
  expect(render({ read: { state: 'READY', list: list({ profiles: 0, profilesWithReviewsOn: 0, reviews: [], summary: { count: 0, average: null, needsReply: 0, stars: [0, 0, 0, 0, 0] } }), older: [], more: false } }))
    .toContain('data-reviews-no-profile');
  const off = render({ read: { state: 'READY', list: list({ profilesWithReviewsOn: 0 }), older: [], more: false } });
  expect(off).toContain('data-reviews-off');
  expect(off).not.toContain('data-reviews-sync');
  const noSync = render({ read: { state: 'READY', list: list({ syncEnabled: false }), older: [], more: false } });
  expect(noSync).toContain('data-reviews-sync-off');
  expect(noSync).not.toContain('data-reviews-sync=');
});

it('shows outcomes with Try again only for a kept request, and the older-reviews button only when there may be more', () => {
  const kept = render({ outcome: { kind: 'UNKNOWN', action: 'reply' }, canRetry: true, locked: true });
  expect(kept).toContain('data-reviews-outcome="UNKNOWN"');
  expect(kept).toContain('Try again');
  const done = render({ outcome: { kind: 'DONE', action: 'sync', message: 'done_sync', vars: { added: '2', changed: '0' } } });
  expect(done).toContain('Checked. 2 new, 0 updated.');
  expect(done).toContain('role="status"');
  expect(render({ outcome: { kind: 'DONE', action: 'reply', message: 'done_replyUnknown', warn: true } })).toContain('role="alert"');
  expect(render()).not.toContain('data-reviews-older');
  expect(render({ read: { state: 'READY', list: list(), older: [], more: true } })).toContain('data-reviews-older');
});

it('shows waiting, hidden, no-school, denied and unavailable states without any review', () => {
  expect(render({ waiting: true })).not.toContain('Great classes');
  expect(render({ concealed: true })).not.toContain('Great classes');
  expect(render({ hasSchool: false })).toContain('Choose a school');
  expect(render({ read: { state: 'DENIED' } })).toContain('social inbox permission');
  expect(render({ read: { state: 'UNAVAILABLE' } })).toContain('could not be loaded');
  expect(render({ language: 'ko' })).toContain('리뷰');
});
