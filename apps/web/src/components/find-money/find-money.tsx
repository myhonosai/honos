'use client';
import React, { useEffect, useState } from 'react';
import type { FindMoney, FindMoneyCall, FindMoneyReason } from '@hon/contracts';
import { formatMinor } from '../invoice-pickers';
import { cardLink } from '../people/card-link';
import { findMoneyApi, FindMoneyError, type FindMoneyApi, type FindMoneyScope } from './http';
import { findMoneyText, type FindMoneyKey } from './copy';
import styles from './find-money.module.css';

/**
 * Find money and Power hour (0810, docs/architecture/FIND_MONEY_AND_POWER_HOUR.md) on School Home, under Money at a glance:
 * four totals (past due, renewals, trials not joined, students at risk) that open their lists, and today's ranked call list.
 * The server decides every section; a hidden one is left out, never shown as zero. Read only: "Called" ticks stay in this
 * browser tab for this school and day, and nothing is sent, charged or changed.
 */
export type Panel = { state: 'LOADING' } | { state: 'HIDDEN' } | { state: 'FAILED' } | { state: 'READY'; value: FindMoney };
type Section = 'pastDue' | 'renewals' | 'trials' | 'atRisk';

const LOCALES: Record<string, string> = { en: 'en-US', ko: 'ko-KR', es: 'es-US' };
function shortDate(language: string, day: string): string {
  return new Date(`${day}T00:00:00.000Z`).toLocaleDateString(LOCALES[language] ?? 'en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
}

/** One plain line per reason, in the reader's language. */
export function reasonText(language: string, reason: FindMoneyReason): string {
  const t = (key: FindMoneyKey, vars?: Record<string, string | number>) => findMoneyText(language, key, vars);
  switch (reason.kind) {
    case 'PAST_DUE': return t('daysLate', { amount: formatMinor(reason.balanceMinor, reason.currency), days: reason.daysLate });
    case 'RENEWAL_DUE': return reason.daysLeft === 0 ? t('dueToday') : t('dueIn', { days: reason.daysLeft });
    case 'RENEWAL_LAPSED': return reason.daysLeft === 0 ? t('endedToday') : t('ended', { days: -reason.daysLeft });
    case 'TRIAL': return t(reason.outcome === 'COMPLETED' ? 'trialDone' : 'trialMissed', { date: shortDate(language, reason.trialOn) });
    case 'AT_RISK': return t(reason.level === 'HIGH' ? 'riskHIGH' : 'riskMEDIUM');
  }
}

/** "Called" ticks: this tab only (sessionStorage), per school and school day; person ids only, never names or numbers. */
const tickKey = (schoolId: string, day: string) => `hon.powerHour:${schoolId.toLowerCase()}:${day}`;
export function readTicks(storage: Pick<Storage, 'getItem'> | null, schoolId: string, day: string): string[] {
  try {
    const value = JSON.parse(storage?.getItem(tickKey(schoolId, day)) ?? '[]') as unknown;
    return Array.isArray(value) ? value.filter((x): x is string => typeof x === 'string' && /^[0-9a-f-]{36}$/.test(x)).slice(0, 20) : [];
  } catch { return []; }
}
function writeTicks(storage: Pick<Storage, 'setItem'> | null, schoolId: string, day: string, ids: readonly string[]): void {
  try { storage?.setItem(tickKey(schoolId, day), JSON.stringify(ids)); } catch { /* storage full or blocked: ticks stay in memory */ }
}
const sessionStore = () => { try { return typeof window === 'undefined' ? null : window.sessionStorage; } catch { return null; } };

export function FindMoneyCard({ scope, language, api = findMoneyApi }: Readonly<{ scope: FindMoneyScope; language: string; api?: FindMoneyApi }>): React.ReactElement | null {
  const [panel, setPanel] = useState<Panel>({ state: 'LOADING' });
  const [ticks, setTicks] = useState<string[]>([]);
  useEffect(() => {
    const controller = new AbortController(), signal = controller.signal;
    setPanel({ state: 'LOADING' });
    api.read(scope, signal, () => !signal.aborted).then(
      (value) => { if (signal.aborted) return; setPanel({ state: 'READY', value }); setTicks(readTicks(sessionStore(), scope.schoolId, value.localToday)); },
      (error: unknown) => { if (signal.aborted) return; const kind = error instanceof FindMoneyError ? error.kind : 'UNKNOWN';
        setPanel(kind === 'DENIED' || kind === 'SESSION' ? { state: 'HIDDEN' } : { state: 'FAILED' }); });
    return () => controller.abort();
  }, [api, scope.organizationId, scope.schoolId]); // eslint-disable-line react-hooks/exhaustive-deps
  const toggle = (personId: string) => {
    if (panel.state !== 'READY') return;
    const next = ticks.includes(personId) ? ticks.filter((x) => x !== personId) : [...ticks, personId];
    setTicks(next); writeTicks(sessionStore(), scope.schoolId, panel.value.localToday, next);
  };
  return <FindMoneyView language={language} panel={panel} ticks={ticks} onTick={toggle}/>;
}

export function FindMoneyView({ language, panel, ticks = [], onTick, initiallyOpen = null }: Readonly<{
  language: string; panel: Panel; ticks?: readonly string[]; onTick?: (personId: string) => void; initiallyOpen?: Section | null;
}>): React.ReactElement | null {
  const [open, setOpen] = useState<Section | null>(initiallyOpen);
  const t = (key: FindMoneyKey, vars?: Record<string, string | number>) => findMoneyText(language, key, vars);
  if (panel.state === 'HIDDEN') return null;
  const head = <><h2 id="home-find-money">{t('title')}</h2><p className={styles.muted}>{t('intro')}</p></>;
  if (panel.state !== 'READY') {
    return <section className={styles.section} aria-labelledby="home-find-money" data-testid="home-find-money">{head}
      <p className={styles.muted} role={panel.state === 'LOADING' ? 'status' : undefined}>{t(panel.state === 'LOADING' ? 'loading' : 'unavailable')}</p></section>;
  }
  const v = panel.value;
  const contact = (personId: string) => <a href={cardLink(personId, 'overview')}>{t('openContact')}</a>;
  const tile = (section: Section, title: FindMoneyKey, figure: React.ReactNode, line: string, rows: React.ReactNode[]) =>
    <article className={styles.tile} data-testid={`find-money-${section}`}>
      <h3>{t(title)}</h3><span className={styles.big}>{figure}</span><p className={styles.muted}>{line}</p>
      {rows.length > 0 && <button type="button" className={styles.toggle} aria-expanded={open === section} aria-controls={`find-money-list-${section}`}
        onClick={() => setOpen(open === section ? null : section)}>{open === section ? t('hide') : t('show')}</button>}
    </article>;
  const list = (section: Section, rows: React.ReactNode[]) => open === section && rows.length > 0
    ? <ul id={`find-money-list-${section}`} className={styles.list} data-testid={`find-money-list-${section}`}>{rows}</ul> : null;

  const sections: { key: Section; tile: React.ReactNode; rows: React.ReactNode[] }[] = [];
  if (v.pastDue.available) {
    const rows = v.pastDue.items.map((r) => <li key={r.personId + r.currency}><strong>{r.name}</strong>
      <span>{reasonText(language, { kind: 'PAST_DUE', balanceMinor: r.balanceMinor, currency: r.currency, daysLate: r.daysLate })}</span>{contact(r.personId)}</li>);
    sections.push({ key: 'pastDue', rows, tile: tile('pastDue', 'pastDueTitle', v.pastDue.totals.length === 0 ? '—'
      : v.pastDue.totals.map((x) => formatMinor(x.balanceMinor, x.currency)).join(' + '),
      v.pastDue.count === 0 ? t('pastDueNone') : v.pastDue.count === 1 ? t('pastDueOne') : t('pastDueLine', { count: v.pastDue.count }), rows) });
  }
  if (v.renewals.available) {
    const rows = v.renewals.items.map((r) => <li key={r.membershipId}><strong>{r.name}</strong>
      <span>{reasonText(language, { kind: r.status === 'DUE' ? 'RENEWAL_DUE' : 'RENEWAL_LAPSED', endsOn: r.endsOn, daysLeft: r.daysLeft })}
        {r.priceMinor !== null && r.currency !== null ? ` · ${t('price', { amount: formatMinor(r.priceMinor, r.currency) })}` : ''}</span>{contact(r.personId)}</li>);
    const total = v.renewals.dueCount + v.renewals.lapsedCount;
    sections.push({ key: 'renewals', rows, tile: tile('renewals', 'renewalsTitle', total,
      total === 0 ? t('renewalsNone') : t('renewalsLine', { due: v.renewals.dueCount, lapsed: v.renewals.lapsedCount }), rows) });
  }
  if (v.trials.available) {
    const rows = v.trials.items.map((r) => <li key={r.leadId}><strong>{r.name}</strong>
      <span>{reasonText(language, { kind: 'TRIAL', outcome: r.outcome, trialOn: r.trialOn })}</span>{contact(r.personId)}</li>);
    sections.push({ key: 'trials', rows, tile: tile('trials', 'trialsTitle', v.trials.count,
      v.trials.count === 0 ? t('trialsNone') : v.trials.count === 1 ? t('trialsOne') : t('trialsLine', { count: v.trials.count }), rows) });
  }
  if (v.atRisk.available) {
    const rows = v.atRisk.items.map((r) => <li key={r.membershipId}><strong>{r.name}</strong>
      <span>{reasonText(language, { kind: 'AT_RISK', level: r.level, score: r.score })}</span>{contact(r.personId)}</li>);
    const total = v.atRisk.highCount + v.atRisk.mediumCount;
    sections.push({ key: 'atRisk', rows, tile: tile('atRisk', 'riskTitle', total,
      total === 0 ? t('riskNone') : t('riskLine', { high: v.atRisk.highCount, medium: v.atRisk.mediumCount }), rows) });
  }
  const done = v.callList.filter((c) => ticks.includes(c.personId)).length;
  const callRow = (c: FindMoneyCall, index: number) => {
    const ticked = ticks.includes(c.personId);
    return <li key={c.personId} className={ticked ? styles.done : undefined} data-testid="power-hour-row">
      <label className={styles.tick}><input type="checkbox" checked={ticked} onChange={() => onTick?.(c.personId)} disabled={!onTick}/>
        <span className={styles.srOnly}>{t('called')}: {c.name}</span></label>
      <div className={styles.who}><strong>{index + 1}. {c.name}</strong>
        <span className={styles.reasons}>{c.reasons.map((r) => reasonText(language, r)).join(' · ')}</span>
        <span className={styles.opener}>{t(c.opener)}</span></div>
      <div className={styles.actions}>
        {c.phone && <a href={`tel:${c.phone}`} className={styles.call}>{t('call')} {c.phone}</a>}
        {contact(c.personId)}
      </div>
    </li>;
  };
  return <section className={styles.section} aria-labelledby="home-find-money" data-testid="home-find-money">{head}
    <div className={styles.grid}>{sections.map((s) => <React.Fragment key={s.key}>{s.tile}</React.Fragment>)}</div>
    {sections.map((s) => <React.Fragment key={`list-${s.key}`}>{list(s.key, s.rows)}</React.Fragment>)}
    <article className={styles.calls} aria-labelledby="home-power-hour" data-testid="power-hour">
      <div className={styles.callsHead}><h3 id="home-power-hour">{t('callsTitle')}</h3>
        {v.callList.length > 0 && <span className={styles.muted} data-testid="power-hour-progress">{t('callsProgress', { done, total: v.callList.length })}</span>}</div>
      {v.callList.length === 0 ? <p className={styles.muted}>{t('callsNone')}</p> : <>
        <p className={styles.muted}>{t('callsIntro')}</p>
        <ol className={styles.callList}>{v.callList.map(callRow)}</ol></>}
    </article>
  </section>;
}
