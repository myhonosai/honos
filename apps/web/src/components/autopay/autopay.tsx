'use client';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import type { SchoolPayChargeAttempt, SchoolPayPayerAutopay } from '@hon/contracts';
import { loadInvoiceableMemberships } from '../invoice-pickers';
import { membershipListApi, type MembershipListApi } from '../membership-list/http';
import { useSchoolShell } from '../school-shell/context';
import { concealShellPrivateNow, onShellPrivacyEvent } from '../school-shell/privacy';
import { HON_SCHOOL_CONTEXT_CHANGED_EVENT, HON_SESSION_INVALIDATED_EVENT } from '../session-invalidation';
import { payerOptions } from '../saved-methods/saved-methods';
import { AUTOPAY_CONSENT_VERSION, AutopayError, autopayApi, keepForRetry, type AutopayApi, type AutopayCommand, type AutopayErrorKind, type AutopayScope } from './http';
import { AutopayView, discountBody, type AutopayForm, type AutopayOutcome, type DiscountDraft, type DiscountState, type PayersState, type PayerState } from './view';

/** A command whose outcome is not known: the exact request and key, in memory only, so Try again replays it. */
type Pending = Readonly<{ key: string; action: AutopayCommand; scope: AutopayScope; payerId: string | null; targetId: string; body: unknown }>;
type Lock = 'NONE' | 'SENDING' | 'KEPT';
const FIXABLE: readonly AutopayErrorKind[] = ['INVALID', 'RATE', 'UNKNOWN'];
const readKind = (error: unknown) => error instanceof AutopayError ? error.kind : 'UNKNOWN';

/** The request body for a payer command, from the last verified read only; it throws when the details are not acceptable. */
export function autopayBody(action: Exclude<AutopayCommand, 'discount'>, read: SchoolPayPayerAutopay, extra: Readonly<{ methodId?: string; state?: 'ACTIVE' | 'PAUSED'; reason?: string; cycleDate?: string; cycleId?: string }> = {}): unknown {
  if (!read.canManage) throw new AutopayError('INVALID');
  const plan = read.plan;
  const usable = (id: string | undefined) => !!id && read.methods.some((m) => m.method.methodId === id.toLowerCase() && m.autopayUsable && m.method.status === 'ACTIVE');
  switch (action) {
    case 'enroll': if (plan || !usable(extra.methodId)) throw new AutopayError('INVALID'); return { methodId: extra.methodId!.toLowerCase(), consentTextVersion: AUTOPAY_CONSENT_VERSION };
    case 'method': if (!plan || plan.state === 'CANCELLED' || !usable(extra.methodId)) throw new AutopayError('INVALID'); return { expectedVersion: plan.version, methodId: extra.methodId!.toLowerCase() };
    case 'state': if (!plan || plan.state === 'CANCELLED' || !extra.state || plan.state === extra.state) throw new AutopayError('INVALID'); return { expectedVersion: plan.version, state: extra.state };
    case 'cancel': { const reason = (extra.reason ?? '').replace(/\s+/g, ' ').trim(); if (!plan || plan.state === 'CANCELLED' || !reason) throw new AutopayError('INVALID'); return { expectedVersion: plan.version, reason }; }
    case 'cycle': if (!plan || plan.state !== 'ACTIVE' || !/^\d{4}-\d{2}-\d{2}$/.test(extra.cycleDate ?? '')) throw new AutopayError('INVALID'); return { expectedVersion: plan.version, cycleDate: extra.cycleDate };
    case 'charge': { const c = read.cycles.find((x) => x.cycleId === extra.cycleId?.toLowerCase()); if (!c) throw new AutopayError('INVALID'); return { totalMinor: c.totalMinor, currency: c.currency }; }
    case 'reconcile': return {};
  }
}

/**
 * Autopay (B-TUI-2 pieces 4 and 5a, 0322 and 0337), test mode only. Staff set the school's sibling discount, choose a
 * payer, start autopay on one of the payer's saved methods (with the payer's agreement), pause, resume, change the method
 * or cancel it, make a period's bills (one payer, all their students, sibling discount applied) and charge them. Blur, a
 * hidden tab, page hide, a school change or a session end hide the page and retire every read. Every command answer is
 * followed by a fresh read. HON takes no fee.
 */
export function Autopay({ api = autopayApi, listApi = membershipListApi }: { api?: AutopayApi; listApi?: Pick<MembershipListApi, 'page'> }): React.ReactElement {
  const shell = useSchoolShell();
  const selection = shell.phase === 'READY' ? shell.selection : null;
  const orgId = selection?.organizationId ?? null, schoolId = selection?.schoolId ?? null;
  const [payers, setPayers] = useState<PayersState>({ state: 'LOADING' });
  const [payerId, setPayerId] = useState<string | null>(null);
  const [payer, setPayer] = useState<PayerState>({ state: 'NONE' });
  const [discount, setDiscount] = useState<DiscountState>({ state: 'LOADING' });
  const [form, setForm] = useState<AutopayForm>(null);
  const [outcome, setOutcome] = useState<AutopayOutcome>(null);
  const [lock, setLock] = useState<Lock>('NONE');
  const [refresh, setRefresh] = useState(0);
  const gen = useRef(0), privacy = useRef(0), mounted = useRef(false), lastSchool = useRef<string | null>(null);
  const pending = useRef<Pending | null>(null), sending = useRef(false);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; privacy.current++; gen.current++; pending.current = null; }; }, []);

  useEffect(() => onShellPrivacyEvent((event) => {
    concealShellPrivateNow(); gen.current++; privacy.current++; pending.current = null;
    setLock(sending.current ? 'SENDING' : 'NONE'); setForm(null); setOutcome(null);
    setPayers({ state: 'LOADING' }); setDiscount({ state: 'LOADING' }); setPayer((p) => p.state === 'NONE' ? p : { state: 'LOADING' });
    if (event.type === HON_SESSION_INVALIDATED_EVENT || event.type === HON_SCHOOL_CONTEXT_CHANGED_EVENT) { setPayerId(null); setPayer({ state: 'NONE' }); }
  }, [HON_SESSION_INVALIDATED_EVENT, HON_SCHOOL_CONTEXT_CHANGED_EVENT]), []);

  const school = schoolId ? schoolId.toLowerCase() : null;
  useEffect(() => {
    if (school !== null && lastSchool.current !== null && school !== lastSchool.current) { setForm(null); setOutcome(null); setPayerId(null); setPayer({ state: 'NONE' }); }
    if (school !== null) lastSchool.current = school;
  }, [school]);

  useEffect(() => {
    const current = ++gen.current, shown = privacy.current;
    setPayers({ state: 'LOADING' }); setDiscount({ state: 'LOADING' }); setPayer(payerId ? { state: 'LOADING' } : { state: 'NONE' });
    if (!orgId || !schoolId) return;
    const scope = { organizationId: orgId, schoolId };
    const owned = () => mounted.current && current === gen.current && shown === privacy.current;
    const abort = new AbortController(), signal = AbortSignal.any([abort.signal, AbortSignal.timeout(15000)]);
    const failed = (error: unknown) => readKind(error) === 'DENIED' ? 'DENIED' as const : 'UNAVAILABLE' as const;
    loadInvoiceableMemberships(listApi, scope, signal, owned).then(
      ({ items }) => { if (owned()) setPayers({ state: 'READY', payers: payerOptions(items) }); },
      () => { if (owned() && !abort.signal.aborted) setPayers({ state: 'UNAVAILABLE' }); });
    api.discount(scope, signal, owned).then(
      (read) => { if (owned()) setDiscount({ state: 'READY', read }); },
      (error) => { if (owned() && !abort.signal.aborted) setDiscount({ state: failed(error) }); });
    if (payerId) Promise.all([api.payer(scope, payerId, signal, owned), api.charges(scope, payerId, signal, owned).catch(() => null)]).then(
      ([read, charges]) => { if (owned()) setPayer({ state: 'READY', read, charges }); },
      (error) => { if (owned() && !abort.signal.aborted) setPayer({ state: readKind(error) === 'GONE' ? 'GONE' : failed(error) }); });
    return () => { abort.abort(); };
  }, [api, listApi, orgId, schoolId, payerId, refresh]);

  const send = useCallback(async () => {
    const request = pending.current;
    if (!request || sending.current) return;
    sending.current = true; const shown = privacy.current;
    setLock('SENDING'); setOutcome({ kind: 'SENDING', action: request.action });
    let next: AutopayOutcome, keep = false;
    try {
      const owned = () => mounted.current && shown === privacy.current && pending.current?.key === request.key;
      const signal = AbortSignal.timeout(30000), { scope, key, body, targetId } = request;
      let charge: SchoolPayChargeAttempt | undefined;
      switch (request.action) {
        case 'discount': await api.setDiscount(scope, body, key, signal, owned); break;
        case 'enroll': await api.enroll(scope, request.payerId!, body, key, signal, owned); break;
        case 'method': await api.changeMethod(scope, targetId, body, key, signal, owned); break;
        case 'state': await api.setState(scope, targetId, body, key, signal, owned); break;
        case 'cancel': await api.cancel(scope, targetId, body, key, signal, owned); break;
        case 'cycle': await api.prepare(scope, targetId, body, key, signal, owned); break;
        case 'charge': charge = await api.charge(scope, targetId, body, key, signal, owned); break;
        case 'reconcile': charge = await api.reconcile(scope, targetId, key, signal, owned); break;
      }
      next = { kind: 'DONE', action: request.action, ...(charge ? { charge } : {}) };
    } catch (error) {
      keep = keepForRetry(error);
      next = { kind: error instanceof AutopayError && error.kind !== 'SESSION' ? error.kind : 'UNKNOWN', action: request.action };
    } finally { sending.current = false; }
    if (pending.current?.key === request.key) pending.current = keep ? request : null;
    setLock(pending.current ? 'KEPT' : 'NONE');
    if (shown !== privacy.current || !mounted.current) return;
    setOutcome(next);
    if (next.kind === 'DONE' || !FIXABLE.includes(next.kind as AutopayErrorKind)) setForm(null);
    setRefresh((n) => n + 1);
  }, [api]);

  const read = payer.state === 'READY' ? payer.read : null;
  const begin = useCallback((action: AutopayCommand, targetId: string, build: () => unknown, needsPayer = true) => {
    if (lock !== 'NONE' || pending.current || sending.current || !orgId || !schoolId || (needsPayer && !read)) return;
    let body: unknown;
    try { body = build(); } catch { setOutcome({ kind: 'INVALID', action }); return; }
    pending.current = { key: globalThis.crypto.randomUUID(), action, scope: { organizationId: orgId, schoolId }, payerId: read?.billingAccountId ?? null, targetId, body };
    void send();
  }, [lock, orgId, schoolId, read, send]);

  const planId = read?.plan?.planId ?? '';
  const onSetDiscount = useCallback((draft: DiscountDraft) => {
    if (discount.state !== 'READY' || !discount.read.canManage) { setOutcome({ kind: 'INVALID', action: 'discount' }); return; }
    const basedOn = discount.read.rule?.version ?? 0;
    begin('discount', '', () => discountBody(draft, basedOn), false);
  }, [begin, discount]);
  const onEnroll = useCallback((methodId: string) => begin('enroll', '', () => autopayBody('enroll', read!, { methodId })), [begin, read]);
  const onChangeMethod = useCallback((methodId: string) => begin('method', planId, () => autopayBody('method', read!, { methodId })), [begin, read, planId]);
  const onSetState = useCallback((state: 'ACTIVE' | 'PAUSED') => begin('state', planId, () => autopayBody('state', read!, { state })), [begin, read, planId]);
  const onCancel = useCallback((reason: string) => begin('cancel', planId, () => autopayBody('cancel', read!, { reason })), [begin, read, planId]);
  const onPrepare = useCallback((cycleDate: string) => begin('cycle', planId, () => autopayBody('cycle', read!, { cycleDate })), [begin, read, planId]);
  const onCharge = useCallback((cycleId: string) => begin('charge', cycleId, () => autopayBody('charge', read!, { cycleId })), [begin, read]);
  const onReconcile = useCallback((attemptId: string) => begin('reconcile', attemptId, () => autopayBody('reconcile', read!)), [begin, read]);
  const onPickPayer = useCallback((id: string) => { if (lock === 'NONE') { setForm(null); setOutcome(null); setPayerId(id.toLowerCase()); } }, [lock]);
  const onOpen = useCallback((next: AutopayForm) => { if (lock === 'NONE') { setForm(next); setOutcome(null); } }, [lock]);
  const onClose = useCallback(() => { if (lock === 'NONE') setForm(null); }, [lock]);
  const onRefresh = useCallback(() => setRefresh((n) => n + 1), []);
  const onTryAgain = useCallback(() => { void send(); }, [send]);

  return <div key={shell.phase} data-shell-private="">
    <AutopayView waiting={shell.phase === 'IDLE' || shell.phase === 'LOADING'} concealed={shell.phase === 'CONCEALED'}
      hasSchool={!!schoolId} schoolName={shell.schoolName ?? ''} payers={payers} payerId={payerId} payer={payer} discount={discount}
      form={form} outcome={outcome} locked={lock !== 'NONE'} canRetry={lock === 'KEPT'}
      onPickPayer={onPickPayer} onRefresh={onRefresh} onOpen={onOpen} onClose={onClose} onSetDiscount={onSetDiscount} onEnroll={onEnroll}
      onChangeMethod={onChangeMethod} onSetState={onSetState} onCancel={onCancel} onPrepare={onPrepare} onCharge={onCharge} onReconcile={onReconcile} onTryAgain={onTryAgain}/>
  </div>;
}
