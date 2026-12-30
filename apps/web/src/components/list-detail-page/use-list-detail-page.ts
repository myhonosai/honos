'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { concealShellPrivateNow, onShellPrivacyEvent } from '../school-shell/privacy';
import { HON_SCHOOL_CONTEXT_CHANGED_EVENT, HON_SESSION_INVALIDATED_EVENT } from '../session-invalidation';

export type Scope = Readonly<{ organizationId: string; schoolId: string }>;
type Owned = () => boolean;
export type Read<T> = { state: 'LOADING' | 'DENIED' | 'UNAVAILABLE' } | { state: 'READY'; read: T };
type Pending<R> = Readonly<{ key: string; scope: Scope; request: R }>;
type Lock = 'NONE' | 'SENDING' | 'KEPT';

export type ListDetailOptions<L, D, R, O extends { kind: string }, K extends string> = Readonly<{
  api: Readonly<{
    list(scope: Scope, signal: AbortSignal, owned: Owned): Promise<L>;
    detail(scope: Scope, id: string, signal: AbortSignal, owned: Owned): Promise<D>;
  }>;
  /** Sends one staff command and returns the DONE outcome; the hook keeps the key and handles every failure. */
  run: (scope: Scope, request: R, key: string, signal: AbortSignal, owned: Owned) => Promise<O>;
  keepForRetry: (error: unknown) => boolean;
  /** This page's error kind for a thrown value, or null when it is not one of this page's errors. */
  errorKind: (error: unknown) => K | null;
  /** Failures the person can fix in the open form; every other answer closes it and reads again. */
  fixable: readonly K[];
  /** Clears page-only state (the copied mark) on a privacy event and when another item is selected. Must be stable. */
  onClear: () => void;
}>;

/**
 * The page controller the school booking types and sale-day events staff pages share. Lists the school's items, opens one
 * to see its detail, and sends one command at a time. Blur, a hidden tab, page hide, a school change or a session end hide
 * the page at once, retire every read and drop any kept command. Every command answer is followed by fresh reads.
 */
export function useListDetailPage<L, D, F, R, O extends { kind: string }, K extends string>(
  orgId: string | null, schoolId: string | null, options: ListDetailOptions<L, D, R, O, K>) {
  const { api, run, keepForRetry, errorKind, fixable, onClear } = options;
  const readState = (error: unknown): { state: 'DENIED' | 'UNAVAILABLE' } => ({ state: errorKind(error) === 'DENIED' ? 'DENIED' : 'UNAVAILABLE' });
  const [list, setList] = useState<Read<L>>({ state: 'LOADING' });
  const [selected, setSelected] = useState<string | null>(null);
  const [detail, setDetail] = useState<Read<D> | null>(null);
  const [form, setForm] = useState<F | null>(null);
  const [outcome, setOutcome] = useState<O | { kind: 'SENDING' } | { kind: K } | null>(null);
  const [lock, setLock] = useState<Lock>('NONE');
  const [refresh, setRefresh] = useState(0);
  const [origin, setOrigin] = useState('');
  const gen = useRef({ list: 0, detail: 0 }), privacy = useRef(0), mounted = useRef(false), lastSchool = useRef<string | null>(null);
  const pending = useRef<Pending<R> | null>(null), sending = useRef(false);
  const retire = () => { gen.current.list++; gen.current.detail++; };
  useEffect(() => { mounted.current = true; setOrigin(globalThis.location?.origin ?? ''); return () => { mounted.current = false; privacy.current++; retire(); pending.current = null; }; }, []);

  useEffect(() => onShellPrivacyEvent(() => {
    concealShellPrivateNow(); retire(); privacy.current++; pending.current = null;
    setLock(sending.current ? 'SENDING' : 'NONE'); setForm(null); setOutcome(null); setSelected(null); setDetail(null); onClear();
    setList({ state: 'LOADING' });
  }, [HON_SESSION_INVALIDATED_EVENT, HON_SCHOOL_CONTEXT_CHANGED_EVENT]), [onClear]);

  // Another school starts clean: nothing chosen at one school carries over to the next.
  const school = schoolId ? schoolId.toLowerCase() : null;
  useEffect(() => {
    if (school !== null && lastSchool.current !== null && school !== lastSchool.current) { setSelected(null); setDetail(null); setForm(null); setOutcome(null); }
    if (school !== null) lastSchool.current = school;
  }, [school]);

  useEffect(() => {
    const current = ++gen.current.list, shown = privacy.current;
    setList({ state: 'LOADING' });
    if (!orgId || !schoolId) return;
    const owned = () => mounted.current && current === gen.current.list && shown === privacy.current;
    const abort = new AbortController(), signal = AbortSignal.any([abort.signal, AbortSignal.timeout(15000)]);
    api.list({ organizationId: orgId, schoolId }, signal, owned).then(
      (read) => { if (owned()) setList({ state: 'READY', read }); },
      (error) => { if (owned() && !abort.signal.aborted) setList(readState(error)); });
    return () => { abort.abort(); };
  }, [api, orgId, schoolId, refresh]);

  useEffect(() => {
    const current = ++gen.current.detail, shown = privacy.current;
    if (!orgId || !schoolId || !selected) { setDetail(null); return; }
    setDetail({ state: 'LOADING' });
    const owned = () => mounted.current && current === gen.current.detail && shown === privacy.current;
    const abort = new AbortController(), signal = AbortSignal.any([abort.signal, AbortSignal.timeout(15000)]);
    api.detail({ organizationId: orgId, schoolId }, selected, signal, owned).then(
      (read) => { if (owned()) setDetail({ state: 'READY', read }); },
      (error) => { if (owned() && !abort.signal.aborted) setDetail(readState(error)); });
    return () => { abort.abort(); };
  }, [api, orgId, schoolId, selected, refresh]);

  const send = useCallback(async () => {
    const p = pending.current;
    if (!p || sending.current) return;
    sending.current = true; const shown = privacy.current;
    setLock('SENDING'); setOutcome({ kind: 'SENDING' });
    let next: O | { kind: K }, keep = false;
    try {
      const owned = () => mounted.current && shown === privacy.current && pending.current?.key === p.key;
      next = await run(p.scope, p.request, p.key, AbortSignal.timeout(30000), owned);
    } catch (error) {
      keep = keepForRetry(error);
      const kind = errorKind(error);
      next = { kind: kind !== null && kind !== 'SESSION' ? kind : 'UNKNOWN' as K };
    } finally { sending.current = false; }
    if (pending.current?.key === p.key) pending.current = keep ? p : null;
    setLock(pending.current ? 'KEPT' : 'NONE');
    if (shown !== privacy.current || !mounted.current) return;
    setOutcome(next);
    if (next.kind === 'DONE' || !fixable.includes(next.kind as K)) setForm(null);
    setRefresh((n) => n + 1);
  }, [api, run]);

  const start = useCallback((request: R) => {
    if (!orgId || !schoolId) return;
    pending.current = { key: globalThis.crypto.randomUUID(), scope: { organizationId: orgId, schoolId }, request };
    void send();
  }, [orgId, schoolId, send]);
  /** Nothing is sending or kept: a new command may start. */
  const idle = useCallback(() => lock === 'NONE' && !pending.current && !sending.current, [lock]);

  const onRequest = useCallback((request: R) => { if (idle()) { setOutcome(null); start(request); } }, [idle, start]);
  const onSelect = useCallback((id: string | null) => { if (lock === 'NONE') { setSelected(id); onClear(); } }, [lock, onClear]);
  const onOpen = useCallback((next: F | null) => { if (lock === 'NONE') { setForm(next); setOutcome(null); } }, [lock]);
  const onClose = useCallback(() => { if (lock === 'NONE') setForm(null); }, [lock]);
  const onRefresh = useCallback(() => setRefresh((n) => n + 1), []);
  const onTryAgain = useCallback(() => { void send(); }, [send]);

  return {
    list, form, idle, start, setOutcome, isMounted: () => mounted.current,
    viewProps: {
      hasSchool: !!schoolId, origin, list, selected, detail, form, outcome, locked: lock !== 'NONE', canRetry: lock === 'KEPT',
      onRefresh, onSelect, onOpen, onClose, onRequest, onTryAgain,
    },
  };
}
