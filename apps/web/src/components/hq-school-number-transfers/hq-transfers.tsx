'use client';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { schoolNumberTransferSupportText, type HqSchoolNumberTransfer } from '@hon/contracts';
import { useLocale } from '../localization/provider';
import { HON_SESSION_INVALIDATED_EVENT } from '../session-invalidation';
import { formatPhone } from '../school-texting-number/http';
import { HQ_NOTE_MAX, HqNumberError, noteOk, type HqNumberErrorKind } from '../hq-school-numbers/http';
import { hqTransferText, type HqTransferKey } from './copy';
import { hqTransferApi, ticketOk, type HqTransferApi } from './http';
import styles from '../hq-access/hq-access.module.css';

export type HqTransfersState = { state: 'LOADING' | 'DENIED' | 'UNAVAILABLE' } | { state: 'READY'; transfers: readonly HqSchoolNumberTransfer[] };
export type HqTransferForm = null | Readonly<{ transferId: string; kind: 'APPROVE' | 'REJECT' | 'FILED' | 'GIVE_UP'; value: string }>;
export type HqTransferOutcome = null | Readonly<{ kind: 'DONE' | HqNumberErrorKind }>;
type T = (key: HqTransferKey, vars?: Record<string, string>) => string;

/** Whether the open form is what the server accepts. */
export function transferFormReady(f: NonNullable<HqTransferForm>): boolean {
  if (f.kind === 'APPROVE') return f.value === '' || noteOk(f.value);
  if (f.kind === 'FILED') return ticketOk(f.value);
  return noteOk(f.value);
}

/** HQ section for "bring my number" moves. A session end hides it; every command is followed by a fresh read. */
export function HqSchoolNumberTransfers({ api = hqTransferApi }: { api?: HqTransferApi }): React.ReactElement {
  const { preferences, formattingLocale } = useLocale();
  const [state, setState] = useState<HqTransfersState>({ state: 'LOADING' });
  const [concealed, setConcealed] = useState(false);
  const [form, setForm] = useState<HqTransferForm>(null);
  const [outcome, setOutcome] = useState<HqTransferOutcome>(null);
  const [busy, setBusy] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const generation = useRef(0), privacy = useRef(0), mounted = useRef(false), sending = useRef(false);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; generation.current++; privacy.current++; }; }, []);
  useEffect(() => {
    const conceal = () => { generation.current++; privacy.current++; setConcealed(true); setForm(null); setOutcome(null); setState({ state: 'LOADING' }); };
    window.addEventListener(HON_SESSION_INVALIDATED_EVENT, conceal);
    return () => { window.removeEventListener(HON_SESSION_INVALIDATED_EVENT, conceal); };
  }, []);
  useEffect(() => {
    if (concealed) return;
    const current = ++generation.current, owned = () => mounted.current && current === generation.current;
    const abort = new AbortController(), signal = AbortSignal.any([abort.signal, AbortSignal.timeout(20000)]);
    setState({ state: 'LOADING' });
    api.list(signal, owned).then((transfers) => { if (owned()) setState({ state: 'READY', transfers }); }, (error) => {
      if (!owned() || abort.signal.aborted) return;
      setState({ state: error instanceof HqNumberError && error.kind === 'DENIED' ? 'DENIED' : 'UNAVAILABLE' });
    });
    return () => { abort.abort(); };
  }, [api, refresh, concealed]);

  const submit = useCallback(async () => {
    if (!form || sending.current || state.state !== 'READY' || !transferFormReady(form)) return;
    const row = state.transfers.find((x) => x.transferId === form.transferId);
    if (!row) return;
    sending.current = true; setBusy(true);
    const shown = privacy.current, owned = () => mounted.current && shown === privacy.current, signal = AbortSignal.timeout(30000);
    let next: HqTransferOutcome;
    try {
      if (form.kind === 'APPROVE' || form.kind === 'REJECT') await api.decide(row.transferId, form.kind, form.value, row.version, signal, owned);
      else await api.update(row.transferId, form.kind, form.value, row.version, signal, owned);
      next = { kind: 'DONE' };
    } catch (error) { next = { kind: error instanceof HqNumberError && error.kind !== 'SESSION' ? error.kind : 'UNKNOWN' }; }
    finally { sending.current = false; setBusy(false); }
    if (!owned()) return;
    setOutcome(next);
    if (next.kind !== 'INVALID' && next.kind !== 'DENIED') setForm(null);
    setRefresh((n) => n + 1);
  }, [api, form, state]);

  return <HqSchoolNumberTransfersView language={preferences.language} formattingLocale={formattingLocale} concealed={concealed} state={state} form={form}
    outcome={outcome} busy={busy} onRefresh={() => { setOutcome(null); setRefresh((n) => n + 1); }}
    onForm={(f) => { if (!busy) { setForm(f); setOutcome(null); } }} onSubmit={() => { void submit(); }}/>;
}

export type HqSchoolNumberTransfersViewProps = Readonly<{
  language: string; formattingLocale: string; concealed: boolean; state: HqTransfersState; form: HqTransferForm; outcome: HqTransferOutcome; busy: boolean;
  onRefresh: () => void; onForm: (f: HqTransferForm) => void; onSubmit: () => void;
}>;

/** Presentation only. Every fact comes from the verified server answer. */
export function HqSchoolNumberTransfersView(p: HqSchoolNumberTransfersViewProps): React.ReactElement {
  const t: T = (key, vars) => hqTransferText(p.language, key, vars);
  const time = (iso: string) => { try { return `${new Intl.DateTimeFormat(p.formattingLocale, { timeZone: 'UTC', dateStyle: 'medium', timeStyle: 'short' }).format(new Date(iso))} UTC`; } catch { return iso; } };
  const head = <header className={styles.head}><div><h2>{t('title')}</h2><p className={styles.intro}>{t('intro')}</p></div>
    {!p.concealed && <button type="button" className={styles.secondary} disabled={p.state.state === 'LOADING' || p.busy} onClick={p.onRefresh}>{t('refresh')}</button>}</header>;
  if (p.concealed || p.state.state !== 'READY') return <section className={styles.access} data-hq-transfers={p.concealed ? 'concealed' : p.state.state.toLowerCase()}>{head}
    {!p.concealed && <p className={styles.notice} role="status">{t(p.state.state === 'LOADING' ? 'loading' : p.state.state === 'DENIED' ? 'denied' : 'unavailable')}</p>}</section>;
  const o = p.outcome, rows = [...p.state.transfers].reverse();
  return <section className={styles.access} data-hq-transfers="ready">{head}
    {o && <div className={styles.outcome} data-tone={o.kind === 'DONE' ? 'ok' : o.kind === 'UNKNOWN' ? 'waiting' : 'blocked'} role={o.kind === 'DONE' ? 'status' : 'alert'} data-hq-transfer-outcome={o.kind}>
      <p>{o.kind === 'DONE' ? t('done') : t(`e_${o.kind}` as HqTransferKey)}</p></div>}
    {rows.length === 0 ? <p className={styles.meta}>{t('none')}</p> : <ol className={styles.list}>{rows.map((r) => {
      const f = p.form?.transferId === r.transferId ? p.form : null, support = r.status === 'WAITING' ? schoolNumberTransferSupportText(r) : null;
      const set = (value: string) => f && p.onForm({ ...f, value });
      return <li key={r.transferId} className={styles.card} data-hq-transfer={r.transferId} data-status={r.status}>
        <div className={styles.cardHead}><h3>{r.schoolName} · {formatPhone(r.phoneE164)}</h3><span className={styles.status} data-tone={r.status === 'REQUESTED' ? 'waiting' : r.status === 'CONNECTED' ? 'ready' : undefined}>{t(`st_${r.status}` as HqTransferKey)}</span></div>
        <dl className={styles.facts}>
          <div><dt>{t('from', { sid: r.losingAccountSid })}</dt><dd>{r.gainingAccountSid ? t('to', { sid: r.gainingAccountSid }) : t('toNotYet')}</dd></div>
          <div><dt>{t('requested', { time: time(r.createdAt) })}</dt><dd>{r.ownerFiledAt ? t('ownerFiled', { time: time(r.ownerFiledAt) }) : t('ownerNotYet')}</dd></div>
          {r.hqFiledAt && r.hqTicket && <div><dt>{t('hqFiled', { time: time(r.hqFiledAt), ticket: r.hqTicket })}</dt><dd/></div>}
          {(r.failureCode || r.decisionNote) && <div><dt>{r.failureCode ? t('failure', { code: r.failureCode }) : ''}</dt><dd>{r.decisionNote ? t('said', { note: r.decisionNote }) : ''}</dd></div>}
        </dl>
        {support && <div data-hq-transfer-support><p className={styles.meta}>{t('supportText')}</p><pre style={{ whiteSpace: 'pre-wrap' }}>{support}</pre></div>}
        {f ? <form className={styles.form} data-hq-transfer-form={f.kind} onSubmit={(e) => { e.preventDefault(); if (transferFormReady(f)) p.onSubmit(); }}>
          {f.kind === 'FILED'
            ? <label>{t('ticket')}<input maxLength={40} value={f.value} disabled={p.busy} onChange={(e) => set(e.target.value.trim())}/><span className={styles.meta}>{t('ticketHelp')}</span></label>
            : <label>{f.kind === 'APPROVE' ? t('noteOptional') : t('note')}<textarea rows={3} maxLength={HQ_NOTE_MAX} value={f.value} disabled={p.busy} onChange={(e) => set(e.target.value)}/></label>}
          <div className={styles.actions}>
            <button type="submit" className={f.kind === 'REJECT' || f.kind === 'GIVE_UP' ? styles.danger : styles.primary} disabled={p.busy || !transferFormReady(f)}>{p.busy ? t('working') : t('confirm')}</button>
            <button type="button" className={styles.secondary} disabled={p.busy} onClick={() => p.onForm(null)}>{t('cancel')}</button></div>
        </form> : <div className={styles.actions}>
          {r.status === 'REQUESTED' && <><button type="button" className={styles.primary} disabled={p.busy} onClick={() => p.onForm({ transferId: r.transferId, kind: 'APPROVE', value: '' })}>{t('approve')}</button>
            <button type="button" className={styles.secondary} disabled={p.busy} onClick={() => p.onForm({ transferId: r.transferId, kind: 'REJECT', value: '' })}>{t('reject')}</button></>}
          {r.status === 'WAITING' && <><button type="button" className={styles.primary} disabled={p.busy} onClick={() => p.onForm({ transferId: r.transferId, kind: 'FILED', value: r.hqTicket ?? '' })}>{t('recordTicket')}</button>
            <button type="button" className={styles.secondary} disabled={p.busy} onClick={() => p.onForm({ transferId: r.transferId, kind: 'GIVE_UP', value: '' })}>{t('giveUp')}</button></>}
        </div>}
      </li>;
    })}</ol>}
  </section>;
}
