import React from 'react';
import { schoolNumberTransferSupportText, type SchoolNumberTransfer } from '@hon/contracts';
import { transferText, type TransferKey } from './copy';
import { openTransferOf, transferRequest, type TransferDraft, type TransferErrorKind } from './http';
import { formatPhone } from '../school-texting-number/http';
import styles from '../school-support/support.module.css';

type T = (key: TransferKey, vars?: Record<string, string>) => string;
export type TransfersState = { state: 'LOADING' | 'DENIED' | 'UNAVAILABLE' } | { state: 'READY'; transfers: readonly SchoolNumberTransfer[] };
export type TransferAction = 'request' | 'cancel' | 'filed';
export type TransferOutcome = null | Readonly<{ kind: 'SENDING' | 'DONE' | TransferErrorKind; action: TransferAction }>;

export type TransferViewProps = Readonly<{
  language: string; locale: string; transfers: TransfersState; draft: TransferDraft; confirmCancel: boolean; copied: boolean;
  outcome: TransferOutcome; locked: boolean; canRetry: boolean;
  onRefresh?: (() => void) | undefined; onDraft?: ((next: TransferDraft) => void) | undefined; onRequest?: (() => void) | undefined;
  onConfirmCancel?: ((on: boolean) => void) | undefined; onCancel?: (() => void) | undefined; onFiled?: (() => void) | undefined;
  onCopy?: ((text: string) => void) | undefined; onTryAgain?: (() => void) | undefined;
}>;

const when = (locale: string, iso: string) => { try { return new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(iso)); } catch { return iso; } };

function Open({ x, t, p }: { x: SchoolNumberTransfer; t: T; p: TransferViewProps }): React.ReactElement {
  const support = x.status === 'WAITING' ? schoolNumberTransferSupportText(x) : null;
  const cancellable = x.status === 'REQUESTED' || x.status === 'APPROVED' || x.status === 'WAITING';
  return <div className={styles.card} data-transfer-open={x.transferId} data-status={x.status}>
    <div className={styles.cardHead}><h2>{t('openTitle', { phone: formatPhone(x.phoneE164) })}</h2><span className={styles.chip} data-kind="open">{t(`st_${x.status}` as TransferKey)}</span></div>
    <p className={styles.meta}>{t(`help_${x.status}` as TransferKey)}</p>
    {support && <div data-transfer-support>
      <h3>{t('supportText')}</h3>
      <pre data-support-text style={{ whiteSpace: 'pre-wrap' }}>{support}</pre>
      <div className={styles.row}><button type="button" className={styles.secondary} onClick={() => p.onCopy?.(support)}>{t('copy')}</button>
        {p.copied && <span className={styles.meta} role="status">{t('copied')}</span>}</div>
      {x.ownerFiledAt ? <p className={styles.meta}>{t('ownerFiled', { time: when(p.locale, x.ownerFiledAt) })}</p>
        : <div className={styles.row}><button type="button" className={styles.primary} disabled={p.locked} onClick={p.onFiled}>{p.locked ? t('filing') : t('filed')}</button></div>}
      <p className={styles.meta}>{x.hqFiledAt && x.hqTicket ? t('hqFiled', { time: when(p.locale, x.hqFiledAt), ticket: x.hqTicket }) : t('hqNotYet')}</p>
    </div>}
    {cancellable && (p.confirmCancel
      ? <div className={styles.row}><button type="button" className={styles.primary} disabled={p.locked} onClick={p.onCancel}>{p.locked ? t('cancelling') : t('cancelConfirm')}</button>
        <button type="button" className={styles.secondary} disabled={p.locked} onClick={() => p.onConfirmCancel?.(false)}>{t('keep')}</button></div>
      : <div className={styles.row}><button type="button" className={styles.secondary} disabled={p.locked} onClick={() => p.onConfirmCancel?.(true)}>{t('cancel')}</button></div>)}
  </div>;
}

function Form({ t, p }: { t: T; p: TransferViewProps }): React.ReactElement {
  const d = p.draft, set = (patch: Partial<TransferDraft>) => p.onDraft?.({ ...d, ...patch }), ready = transferRequest(d) !== null;
  return <form className={styles.form} data-transfer-form onSubmit={(e) => { e.preventDefault(); if (ready) p.onRequest?.(); }}>
    <label className={styles.field}>{t('phone')}<input inputMode="tel" maxLength={20} value={d.phone} disabled={p.locked} onChange={(e) => set({ phone: e.target.value })} />
      <span className={styles.meta}>{t('phoneHelp')}</span></label>
    <label className={styles.field}>{t('account')}<input maxLength={34} autoComplete="off" spellCheck={false} value={d.accountSid} disabled={p.locked} onChange={(e) => set({ accountSid: e.target.value.trim() })} />
      <span className={styles.meta}>{t('accountHelp')}</span></label>
    <label className={styles.check}><input type="checkbox" checked={d.confirmed} disabled={p.locked} onChange={(e) => set({ confirmed: e.target.checked })} /> {t('confirm')}</label>
    <div className={styles.row}><button type="submit" className={styles.primary} disabled={p.locked || !ready}>{p.locked ? t('sending') : t('send')}</button></div>
    {!ready && <p className={styles.meta}>{t('notReady')}</p>}
  </form>;
}

/** Pure view: everything shown is the server's verified answer, or this person's own unsent form. */
export function TransferView(p: TransferViewProps): React.ReactElement {
  const t: T = (key, vars) => transferText(p.language, key, vars);
  const head = <div className={styles.head}><div><h2>{t('title')}</h2><p className={styles.intro}>{t('intro')}</p></div>
    {p.transfers.state === 'READY' && <button type="button" className={styles.secondary} disabled={p.locked} onClick={p.onRefresh}>{t('refresh')}</button>}</div>;
  if (p.transfers.state !== 'READY') return <section className={styles.card} data-number-transfer>{head}
    {p.transfers.state === 'LOADING' ? <p className={styles.meta} role="status">{t('loading')}</p>
      : <div className={styles.notice} role="alert"><p>{t(p.transfers.state === 'DENIED' ? 'denied' : 'unavailable')}</p></div>}
  </section>;
  const all = p.transfers.transfers, open = openTransferOf(all), connected = all.find((x) => x.status === 'CONNECTED') ?? null;
  const history = all.filter((x) => x !== open && x !== connected), o = p.outcome;
  return <section className={styles.card} data-number-transfer>
    {head}
    {o && o.kind !== 'SENDING' && <div className={`${styles.notice} ${o.kind === 'DONE' ? '' : styles.warn}`} role={o.kind === 'DONE' ? 'status' : 'alert'} data-transfer-outcome={o.kind}>
      <p>{o.kind === 'DONE' ? t(`done_${o.action}` as TransferKey) : t(`e_${o.kind}` as TransferKey)}</p>
      {p.canRetry && <button type="button" className={styles.primary} onClick={p.onTryAgain}>{t('tryAgain')}</button>}</div>}
    {connected ? <p data-transfer-connected={connected.phoneE164}>{t('connectedBody', { phone: formatPhone(connected.phoneE164) })}</p>
      : open ? <Open x={open} t={t} p={p} /> : <Form t={t} p={p} />}
    {history.length > 0 && <div data-transfer-history><h3>{t('historyTitle')}</h3><ol className={styles.list}>{history.map((h) => <li key={h.transferId} data-status={h.status}>
      <strong>{formatPhone(h.phoneE164)} · {t(`st_${h.status}` as TransferKey)}</strong>
      <span className={styles.meta}>{t('requested', { time: when(p.locale, h.createdAt) })}</span>
      {h.decisionNote && (h.status === 'REJECTED' || h.status === 'FAILED') && <span>{t('reason', { note: h.decisionNote })}</span>}
      {h.status === 'FAILED' && h.failureCode && <span className={styles.meta}>{t('failed_code', { code: h.failureCode })}</span>}</li>)}</ol></div>}
  </section>;
}
