'use client';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { REVIEW_LIMITS, type GoogleReview, type ReviewFilter } from '@hon/contracts';
import { useLocale } from '../localization/provider';
import { useSchoolShell } from '../school-shell/context';
import { concealShellPrivateNow, onShellPrivacyEvent } from '../school-shell/privacy';
import { HON_SCHOOL_CONTEXT_CHANGED_EVENT, HON_SESSION_INVALIDATED_EVENT } from '../session-invalidation';
import type { ReviewsKey } from './copy';
import { ReviewsError, keepReviewsForRetry, reviewsApi, type ReviewsApi, type ReviewsScope } from './http';
import { ReviewsView, type ReplyBox, type ReviewsAction, type ReviewsOutcome, type ReviewsReadState } from './view';

/** What a finished write tells the page: the message to show, and for Marcus the reply to put in the box. */
type Done = Readonly<{ message: ReviewsKey; vars?: Record<string, string>; fill?: Readonly<{ reviewId: string; text: string; draftId: string }>; closeBox?: boolean;
  warn?: boolean }>;
/** One write whose outcome is not known yet: the exact request and key, in memory only, so Try again replays it. */
type Pending = Readonly<{ key: string; action: ReviewsAction; send: (api: ReviewsApi, key: string, signal: AbortSignal, owned: () => boolean) => Promise<Done> }>;
type Lock = 'NONE' | 'SENDING' | 'KEPT';

/**
 * Marketing > Reviews (0734). Reads the school's Google reviews; Check for new reviews, Send reply, settling an unknown
 * reply and Write with Marcus are each one human command with its own key, and the server decides permission and whether
 * each is turned on. Marcus only fills the reply box; a person always presses Send. Blur, a school change or a session
 * end hide the page, retire every read and drop the box and any kept request.
 */
export function SchoolReviews({ api = reviewsApi }: { api?: ReviewsApi }): React.ReactElement {
  const locale = useLocale();
  const shell = useSchoolShell();
  const selection = shell.phase === 'READY' ? shell.selection : null;
  const orgId = selection?.organizationId ?? null, schoolId = selection?.schoolId ?? null;
  const [read, setRead] = useState<ReviewsReadState>({ state: 'LOADING' });
  const [filter, setFilter] = useState<ReviewFilter>('ALL');
  const [box, setBox] = useState<ReplyBox | null>(null);
  const [outcome, setOutcome] = useState<ReviewsOutcome>(null);
  const [lock, setLock] = useState<Lock>('NONE');
  const [refresh, setRefresh] = useState(0);
  const gen = useRef(0), privacy = useRef(0), mounted = useRef(false), sending = useRef(false), pending = useRef<Pending | null>(null);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; privacy.current++; gen.current++; pending.current = null; }; }, []);

  useEffect(() => onShellPrivacyEvent(() => {
    concealShellPrivateNow(); gen.current++; privacy.current++; pending.current = null;
    setLock(sending.current ? 'SENDING' : 'NONE'); setOutcome(null); setBox(null); setRead({ state: 'LOADING' });
  }, [HON_SESSION_INVALIDATED_EVENT, HON_SCHOOL_CONTEXT_CHANGED_EVENT]), []);

  useEffect(() => {
    const current = ++gen.current, shown = privacy.current;
    setRead({ state: 'LOADING' });
    if (!orgId || !schoolId) return;
    const scope = { organizationId: orgId, schoolId };
    const owned = () => mounted.current && current === gen.current && shown === privacy.current;
    const abort = new AbortController(), signal = AbortSignal.any([abort.signal, AbortSignal.timeout(15000)]);
    api.list(scope, filter, null, signal, owned).then(
      (list) => { if (owned()) setRead({ state: 'READY', list, older: [], more: list.reviews.length >= REVIEW_LIMITS.pageSize }); },
      (error) => { if (owned() && !abort.signal.aborted) setRead({ state: error instanceof ReviewsError && error.kind === 'DENIED' ? 'DENIED' : 'UNAVAILABLE' }); });
    return () => { abort.abort(); };
  }, [api, filter, orgId, schoolId, refresh]);

  const scope = (): ReviewsScope | null => orgId && schoolId ? { organizationId: orgId, schoolId } : null;

  const send = useCallback(async () => {
    const request = pending.current;
    if (!request || sending.current) return;
    sending.current = true; const shown = privacy.current;
    setLock('SENDING'); setOutcome({ kind: 'SENDING', action: request.action });
    let next: ReviewsOutcome, keep = false, done: Done | null = null;
    try {
      done = await request.send(api, request.key, AbortSignal.timeout(request.action === 'draft' ? 90000 : 30000),
        () => mounted.current && shown === privacy.current && pending.current?.key === request.key);
      next = { kind: 'DONE', action: request.action, message: done.message, ...(done.vars ? { vars: done.vars } : {}), ...(done.warn ? { warn: true } : {}) };
    } catch (error) {
      keep = keepReviewsForRetry(error);
      next = { kind: error instanceof ReviewsError && error.kind !== 'SESSION' ? error.kind : 'UNKNOWN', action: request.action };
    } finally { sending.current = false; }
    if (pending.current?.key === request.key) pending.current = keep ? request : null;
    setLock(pending.current ? 'KEPT' : 'NONE');
    if (shown !== privacy.current || !mounted.current) return;
    setOutcome(next);
    const fill = done?.fill;
    if (fill) setBox((b) => b && b.reviewId === fill.reviewId ? { ...b, text: fill.text, fromMarcus: true } : b);
    if (done?.closeBox) setBox(null);
    if (next?.kind === 'STALE' || next?.kind === 'STATE' || next?.kind === 'GONE' || next?.kind === 'OFF') { if (request.action !== 'draft') setBox(null); }
    if (request.action !== 'draft') setRefresh((n) => n + 1);
  }, [api]);

  const start = useCallback((action: ReviewsAction, run: Pending['send']) => {
    if (lock !== 'NONE' || pending.current || sending.current || !orgId || !schoolId) return;
    pending.current = { key: globalThis.crypto.randomUUID(), action, send: run };
    void send();
  }, [lock, orgId, schoolId, send]);

  const onSync = () => {
    const s = scope(); if (!s) return;
    start('sync', async (a, key, signal, owned) => {
      const r = await a.sync(s, key, signal, owned);
      return r.recent ? { message: 'done_syncRecent' } : r.failed > 0 ? { message: 'done_syncFailed', vars: { failed: String(r.failed) }, warn: true }
        : { message: 'done_sync', vars: { added: String(r.added), changed: String(r.changed) } };
    });
  };
  const onSend = (review: GoogleReview) => {
    const s = scope(), b = box; if (!s || !b || b.reviewId !== review.reviewId) return;
    const text = b.text.trim();
    start('reply', async (a, key, signal, owned) => {
      const r = await a.reply(s, review.reviewId, text, key, signal, owned);
      return r.reply.status === 'SENT' ? { message: 'done_reply', closeBox: true } : r.reply.status === 'FAILED' ? { message: 'done_replyFailed', closeBox: true, warn: true }
        : { message: 'done_replyUnknown', closeBox: true, warn: true };
    });
  };
  const onResolve = (review: GoogleReview, result: 'SENT' | 'NOT_SENT') => {
    const s = scope(), last = review.lastReply; if (!s || !last || last.status !== 'UNKNOWN') return;
    start('resolve', async (a, key, signal, owned) => { await a.resolve(s, last.replyId, { outcome: result, expectedVersion: last.version }, key, signal, owned); return { message: 'done_resolve' }; });
  };
  const onMarcus = (review: GoogleReview) => {
    const s = scope(), b = box; if (!s || !b || b.reviewId !== review.reviewId) return;
    const note = b.note.trim();
    start('draft', async (a, key, signal, owned) => {
      const v = await a.draft(s, review.reviewId, note ? { note } : {}, key, signal, owned);
      if (v.status === 'RESULT_RECORDED' && v.draft) {
        // The reply now lives in this person's box; marking the draft used is bookkeeping, and its failure changes nothing.
        a.closeDraft(s, v.id, 'APPLIED', globalThis.crypto.randomUUID(), AbortSignal.timeout(30000), owned).catch(() => undefined);
        return { message: 'done_draft', fill: { reviewId: review.reviewId, text: v.draft.reply, draftId: v.id } };
      }
      const message: ReviewsKey = v.status === 'RESULT_REJECTED' ? 'd_REJECTED' : v.status === 'UNKNOWN' || v.status === 'SENDING' ? 'd_HELD'
        : v.status === 'BLOCKED' ? 'd_BLOCKED' : v.status === 'CONFIGURATION_REQUIRED' ? 'd_CONFIGURATION_REQUIRED' : 'd_FAILED';
      return { message, warn: true };
    });
  };
  const onOlder = () => {
    const s = scope(), r = read; if (!s || r.state !== 'READY' || lock !== 'NONE') return;
    const all = [...r.list.reviews, ...r.older], last = all[all.length - 1]; if (!last) return;
    const current = gen.current, shown = privacy.current, owned = () => mounted.current && current === gen.current && shown === privacy.current;
    api.list(s, filter, last.reviewedAt, AbortSignal.timeout(15000), owned).then((page) => {
      if (!owned()) return;
      setRead((prev) => {
        if (prev.state !== 'READY') return prev;
        const seen = new Set([...prev.list.reviews, ...prev.older].map((x) => x.reviewId));
        return { ...prev, older: [...prev.older, ...page.reviews.filter((x) => !seen.has(x.reviewId))], more: page.reviews.length >= REVIEW_LIMITS.pageSize };
      });
    }, () => { if (owned()) setOutcome({ kind: 'UNKNOWN', action: 'older' }); });
  };
  const idle = lock === 'NONE';

  return <div key={shell.phase} data-shell-private="">
    <ReviewsView language={locale.preferences.language} locale={locale.formattingLocale} waiting={shell.phase === 'IDLE' || shell.phase === 'LOADING'}
      concealed={shell.phase === 'CONCEALED'} hasSchool={!!schoolId} read={read} filter={filter} box={box} outcome={outcome} locked={!idle} canRetry={lock === 'KEPT'}
      onRefresh={() => { setOutcome(null); setRefresh((n) => n + 1); }} onFilter={(f) => { if (idle) { setFilter(f); setBox(null); setOutcome(null); } }}
      onSync={onSync} onOlder={onOlder} onBox={(next) => { if (idle) { setBox(next); setOutcome(null); } }} onSend={onSend} onMarcus={onMarcus} onResolve={onResolve}
      onTryAgain={() => { void send(); }} />
  </div>;
}
