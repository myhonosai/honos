import React from 'react';
import { LEAD_FUNNEL_DAYS, leadFunnelRate, type LeadFunnelDays, type LeadFunnelReport } from '@hon/contracts';
import { leadFunnelText, type LeadFunnelKey } from './copy';
import { sourceLabel } from '../campaign-revenue/copy';
import base from '../membership-changes/membership-changes.module.css';
import styles from '../campaign-revenue/report.module.css';

/** Lead funnel report (0822). Pure view of one verified server read; counts and staff names only; nothing here writes. */
export type LeadFunnelReadState = { state: 'LOADING' | 'DENIED' | 'UNAVAILABLE' } | { state: 'READY'; read: LeadFunnelReport };
export type LeadFunnelViewProps = Readonly<{
  language: string; waiting: boolean; concealed: boolean; hasSchool: boolean; report: LeadFunnelReadState; days: LeadFunnelDays;
  busy?: boolean | undefined; onDays?: ((days: LeadFunnelDays) => void) | undefined; onRefresh?: (() => void) | undefined;
}>;

export function LeadFunnelView(p: LeadFunnelViewProps): React.ReactElement {
  const t = (key: LeadFunnelKey, vars?: Readonly<Record<string, string | number>>) => leadFunnelText(p.language, key, vars);
  const n = (v: number) => v.toLocaleString(p.language);
  const pct = (part: number, whole: number) => { const r = leadFunnelRate(part, whole); return r === null ? t('none') : `${r}%`; };
  const head = <header className={base.head}><div><h1>{t('pageTitle')}</h1><p className={base.meta}>{t('pageIntro')}</p></div>
    {p.report.state !== 'LOADING' && p.onRefresh ? <button type="button" className={styles.linkButton} disabled={p.busy} onClick={p.onRefresh}>{t('refresh')}</button> : null}</header>;
  const note = (key: LeadFunnelKey, role: 'status' | 'alert' = 'status') => <main className={base.page} data-testid="lead-funnel">{head}<p className={base.notice} role={role}>{t(key)}</p></main>;
  if (p.concealed) return note('concealed');
  if (p.waiting) return note('waiting');
  if (!p.hasSchool) return note('noSchool');
  if (p.report.state === 'LOADING') return note('loading');
  if (p.report.state === 'DENIED') return note('denied', 'alert');
  if (p.report.state !== 'READY') return note('unavailable', 'alert');
  const read = p.report.read, x = read.totals;
  const steps: [LeadFunnelKey, number, number | null][] = [['stepLeads', x.leads, null], ['stepIntro', x.intro, x.leads], ['stepTrial', x.trial, x.intro], ['stepMember', x.member, x.trial]];
  return <main className={base.page} data-testid="lead-funnel" aria-busy={p.busy || undefined}>
    {head}
    <label className={styles.pick}>{t('period')} <select value={p.days} disabled={p.busy} onChange={(event) => p.onDays?.(Number(event.target.value) as LeadFunnelDays)}>
      {LEAD_FUNNEL_DAYS.map((d) => <option key={d} value={d}>{t(`days${d}`)}</option>)}
    </select></label>
    <div className={styles.report}>
      <ul className={styles.kpis}>{steps.map(([key, value, before]) => <li key={key} className={styles.kpi}>
        <span className={styles.kpiLabel}>{t(key)}</span><span className={styles.kpiValue}>{n(value)}</span>
        {before !== null && before > 0 ? <small>{t('ofPrevious', { pct: leadFunnelRate(value, before)! })}</small> : null}</li>)}</ul>
      <article className={base.card}><h2>{t('bySource')}</h2>
        {read.sources.length === 0 ? <p className={base.meta}>{t('emptySources')}</p> : <div className={styles.scroll}><table className={styles.table}>
          <thead><tr><th scope="col">{t('colSource')}</th><th scope="col">{t('stepLeads')}</th><th scope="col">{t('stepIntro')}</th><th scope="col">{t('stepTrial')}</th><th scope="col">{t('stepMember')}</th></tr></thead>
          <tbody>{read.sources.map((r) => <tr key={r.sourceCode}><th scope="row">{sourceLabel(p.language, r.sourceCode)}</th><td>{n(r.leads)}</td>
            <td>{n(r.intro)} <small>{pct(r.intro, r.leads)}</small></td><td>{n(r.trial)} <small>{pct(r.trial, r.leads)}</small></td><td>{n(r.member)} <small>{pct(r.member, r.leads)}</small></td></tr>)}</tbody>
        </table></div>}
        {read.sourcesTruncated ? <p className={base.meta}>{t('truncated')}</p> : null}
      </article>
      <article className={base.card}><h2>{t('byStaff')}</h2>
        {read.staff.length === 0 ? <p className={base.meta}>{t('emptyStaff')}</p> : <div className={styles.scroll}><table className={styles.table}>
          <thead><tr><th scope="col">{t('colStaff')}</th><th scope="col">{t('stepIntro')}</th><th scope="col">{t('stepTrial')}</th><th scope="col">{t('stepMember')}</th></tr></thead>
          <tbody>{read.staff.map((r) => <tr key={r.principalId ?? 'online'}><th scope="row">{r.name ?? t('online')}</th><td>{n(r.intro)}</td>
            <td>{n(r.trial)} <small>{pct(r.trial, r.intro)}</small></td><td>{n(r.member)} <small>{pct(r.member, r.intro)}</small></td></tr>)}</tbody>
        </table></div>}
        {read.staffTruncated ? <p className={base.meta}>{t('truncated')}</p> : null}
      </article>
      <details className={styles.rules}><summary>{t('rules')}</summary><ul><li>{t('rule1')}</li><li>{t('rule2')}</li><li>{t('rule3')}</li></ul></details>
    </div>
  </main>;
}
