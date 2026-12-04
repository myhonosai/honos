'use client';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import type { ReadyStudent, ReviewRequestSettings } from '@hon/contracts';
import { useLocale } from '../localization/provider';
import { useSchoolShell } from '../school-shell/context';
import { onShellPrivacyEvent } from '../school-shell/privacy';
import { HON_SCHOOL_CONTEXT_CHANGED_EVENT, HON_SESSION_INVALIDATED_EVENT } from '../session-invalidation';
import type { RequestsKey } from './copy';
import { RequestsError, keepRequestsForRetry, requestsApi, type RequestsApi, type RequestsScope } from './http';
import { RequestsView, askable, settingsInput, type RequestsAction, type RequestsOutcome, type RequestsReadState, type SettingsDraft } from './view';

type Done = Readonly<{ message: RequestsKey; vars?: Record<string, string>; warn?: boolean }>;
/** One write whose outcome is not known yet: the exact request and key, in memory only, so Try again replays it. */
type Pending = Readonly<{ key: string; action: RequestsAction; send: (api: RequestsApi, key: string, signal: AbortSignal, owned: () => boolean) => Promise<Done> }>;
type Lock = 'NONE' | 'SENDING' | 'KEPT';
const toDraft = (s: ReviewRequestSettings): SettingsDraft => ({ reviewLink: s.reviewLink ?? '', smsText: s.smsText, emailSubject: s.emailSubject, emailBody: s.emailBody,
  afterPromotion: s.afterPromotion, afterClasses: s.afterClasses, channel: s.channel });

/**
 * Marketing > Google reviews > Ask for reviews (0739). Reads who is ready to ask; saving the message, sending to the
 * selected students and "don't ask" are each one human command with its own key. The server decides the permission and
 * whether sending is turned on, and every request still goes through the ordinary message queue's consent and quiet-hours
 * checks. A school change or a session end drops the page, the selection and any kept request.
 */
export function SchoolReviewRequests({ api = requestsApi }: { api?: RequestsApi }): React.ReactElement | null {
  const locale = useLocale();
  const shell = useSchoolShell();
  const selection = shell.phase === 'READY' ? shell.selection : null;
  const orgId = selection?.organizationId ?? null, schoolId = selection?.schoolId ?? null;
  const [read, setRead] = useState<RequestsReadState>({ state: 'LOADING' });
  const [draft, setDraft] = useState<SettingsDraft | null>(null);
  const [selected, setSelected] = useState<string[]>([]);
  const [outcome, setOutcome] = useState<RequestsOutcome>(null);
  const [lock, setLock] = useState<Lock>('NONE');
  const [refresh, setRefresh] = useState(0);
  const gen = useRef(0), privacy = useRef(0), mounted = useRef(false), sending = useRef(false), pending = useRef<Pending | null>(null);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; privacy.current++; gen.current++; pending.current = null; }; }, []);

  useEffect(() => onShellPrivacyEvent(() => {
    gen.current++; privacy.current++; pending.current = null;
    setLock(sending.current ? 'SENDING' : 'NONE'); setOutcome(null); setDraft(null); setSelected([]); setRead({ state: 'LOADING' });
  }, [HON_SESSION_INVALIDATED_EVENT, HON_SCHOOL_CONTEXT_CHANGED_EVENT]), []);

  useEffect(() => {
    const current = ++gen.current, shown = privacy.current;
    if (!orgId || !schoolId) return;
    const scope = { organizationId: orgId, schoolId };
    const owned = () => mounted.current && current === gen.current && shown === privacy.current;
    const abort = new AbortController(), signal = AbortSignal.any([abort.signal, AbortSignal.timeout(15000)]);
    api.read(scope, signal, owned).then(
      (view) => {
        if (!owned()) return;
        setRead({ state: 'READY', view });
        // Unsaved edits stay; a successful save clears them so the saved settings show.
        setDraft((d) => d ?? toDraft(view.settings));
        setSelected((s) => s.filter((id) => view.ready.some((r) => r.studentId === id && askable(r))));
      },
      (error) => { if (owned() && !abort.signal.aborted) setRead({ state: error instanceof RequestsError && error.kind === 'DENIED' ? 'DENIED' : 'UNAVAILABLE' }); });
    return () => { abort.abort(); };
  }, [api, orgId, schoolId, refresh]);

  const scope = (): RequestsScope | null => orgId && schoolId ? { organizationId: orgId, schoolId } : null;

  const send = useCallback(async () => {
    const request = pending.current;
    if (!request || sending.current) return;
    sending.current = true; const shown = privacy.current;
    setLock('SENDING'); setOutcome({ kind: 'SENDING', action: request.action });
    let next: RequestsOutcome, keep = false;
    try {
      const done = await request.send(api, request.key, AbortSignal.timeout(30000), () => mounted.current && shown === privacy.current && pending.current?.key === request.key);
      next = { kind: 'DONE', action: request.action, message: done.message, ...(done.vars ? { vars: done.vars } : {}), ...(done.warn ? { warn: true } : {}) };
    } catch (error) {
      keep = keepRequestsForRetry(error);
      next = { kind: error instanceof RequestsError && error.kind !== 'SESSION' ? error.kind : 'UNKNOWN', action: request.action };
    } finally { sending.current = false; }
    if (pending.current?.key === request.key) pending.current = keep ? request : null;
    setLock(pending.current ? 'KEPT' : 'NONE');
    if (shown !== privacy.current || !mounted.current) return;
    setOutcome(next);
    if (next?.kind === 'DONE') { if (request.action === 'save') setDraft(null); if (request.action === 'send') setSelected([]); }
    if (next?.kind !== 'UNKNOWN' && next?.kind !== 'BUSY') setRefresh((n) => n + 1);
  }, [api]);

  const start = useCallback((action: RequestsAction, run: Pending['send']) => {
    if (lock !== 'NONE' || pending.current || sending.current || !orgId || !schoolId) return;
    pending.current = { key: globalThis.crypto.randomUUID(), action, send: run };
    void send();
  }, [lock, orgId, schoolId, send]);

  const onSave = () => {
    const s = scope(), d = draft; if (!s || !d || read.state !== 'READY') return;
    const input = settingsInput(d, read.view.settings.version);
    start('save', async (a, key, signal, owned) => { await a.saveSettings(s, input, key, signal, owned); return { message: 'done_saved' }; });
  };
  const onSend = () => {
    const s = scope(); if (!s || selected.length === 0) return;
    const ids = [...selected];
    start('send', async (a, key, signal, owned) => {
      const r = await a.send(s, ids, key, signal, owned);
      const queued = r.results.filter((x) => x.outcome === 'QUEUED').length, missed = r.results.length - queued;
      const vars = { queued: String(queued), asked: String(r.results.length), count: String(missed) };
      return missed ? { message: 'done_sentSkipped', vars, warn: true } : { message: 'done_sent', vars };
    });
  };
  const onSkip = (student: ReadyStudent) => {
    const s = scope(); if (!s) return;
    start('skip', async (a, key, signal, owned) => { await a.skip(s, student.studentId, key, signal, owned); return { message: 'done_skip' }; });
  };

  if (shell.phase !== 'READY' || !schoolId) return null;
  return <div data-shell-private="">
    <RequestsView language={locale.preferences.language} locale={locale.formattingLocale} read={read} draft={draft} selected={selected} outcome={outcome}
      locked={lock !== 'NONE'} canRetry={lock === 'KEPT'}
      onRefresh={() => { setOutcome(null); setRefresh((n) => n + 1); }}
      onDraft={(d) => { if (lock === 'NONE') { setDraft(d); setOutcome(null); } }} onSave={onSave}
      onSelect={(id, on) => { if (lock === 'NONE') setSelected((s) => on ? (s.includes(id) || s.length >= 50 ? s : [...s, id]) : s.filter((x) => x !== id)); }}
      onSend={onSend} onSkip={onSkip} onTryAgain={() => { void send(); }} />
  </div>;
}
