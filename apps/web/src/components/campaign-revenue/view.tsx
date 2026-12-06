import React from 'react';
import { CAMPAIGN_REVENUE_DAYS, type CampaignRevenueDays, type CampaignRevenueMoney, type CampaignRevenueReport, type CampaignRevenueRow } from '@hon/contracts';
import { campaignRevenueText, sourceLabel, type CampaignRevenueKey } from './copy';
import base from '../membership-changes/membership-changes.module.css';
import styles from './report.module.css';

/**
 * Campaign-to-revenue report (CR1, 0765). Pure view: everything shown comes from one verified server read; nothing here
 * writes, sends or charges. Counts and money totals only.
 */
export type CampaignRevenueReadState = { state: 'LOADING' | 'DENIED' | 'UNAVAILABLE' } | { state: 'READY'; read: CampaignRevenueReport };
export type CampaignRevenueViewProps = Readonly<{
  language: string; waiting: boolean; concealed: boolean; hasSchool: boolean; report: CampaignRevenueReadState; days: CampaignRevenueDays;
  busy?: boolean | undefined; onDays?: ((days: CampaignRevenueDays) => void) | undefined; onRefresh?: (() => void) | undefined;
}>;
type T = (key: CampaignRevenueKey, vars?: Readonly<Record<string, string | number>>) => string;

/** Money in minor units for one currency, in the reader's language (JPY and KRW have no minor unit). */
export function moneyLabel(language: string, m: CampaignRevenueMoney): string {
  const digits = new Intl.NumberFormat('en', { style: 'currency', currency: m.currency }).resolvedOptions().maximumFractionDigits ?? 2;
  return new Intl.NumberFormat(language, { style: 'currency', currency: m.currency, maximumFractionDigits: digits }).format(m.amountMinor / 10 ** digits);
}
const moneyList = (language: string, list: readonly CampaignRevenueMoney[], none: string) => list.length ? list.map((m) => moneyLabel(language, m)).join(' · ') : none;

function Channel({ row, p, t }: { row: CampaignRevenueRow; p: CampaignRevenueViewProps; t: T }) {
  if (row.kind === 'CAMPAIGN') {
    const status = row.campaignStatus ? t(`status${row.campaignStatus}`) : '';
    return <span className={styles.channel}><span><span className={styles.tag}>{t('campaignTag')}</span>{row.campaignName}</span>{status ? <small>{status}</small> : null}</span>;
  }
  return <span className={styles.channel}><span>{sourceLabel(p.language, row.sourceCode ?? 'UNKNOWN')}</span>
    {row.adCampaignId ? <small>{t('adCampaign', { id: row.adCampaignId })}</small> : null}</span>;
}

export function CampaignRevenueView(p: CampaignRevenueViewProps): React.ReactElement {
  const t: T = (key, vars) => campaignRevenueText(p.language, key, vars);
  const n = (v: number) => v.toLocaleString(p.language);
  const head = <header className={base.head}><div><h1>{t('pageTitle')}</h1><p className={base.meta}>{t('pageIntro')}</p></div>
    {p.report.state !== 'LOADING' && p.onRefresh ? <button type="button" className={styles.linkButton} disabled={p.busy} onClick={p.onRefresh}>{t('refresh')}</button> : null}</header>;
  const note = (key: CampaignRevenueKey, role: 'status' | 'alert' = 'status') => <main className={base.page} data-testid="campaign-revenue">{head}<p className={base.notice} role={role}>{t(key)}</p></main>;
  if (p.concealed) return note('concealed');
  if (p.waiting) return note('waiting');
  if (!p.hasSchool) return note('noSchool');
  if (p.report.state === 'LOADING') return note('loading');
  if (p.report.state === 'DENIED') return note('denied', 'alert');
  if (p.report.state !== 'READY') return note('unavailable', 'alert');
  const read = p.report.read, totals = read.totals;
  const none = t('kpiNone');
  return <main className={base.page} data-testid="campaign-revenue" aria-busy={p.busy || undefined}>
    {head}
    <label className={styles.pick}>{t('period')} <select value={p.days} disabled={p.busy} onChange={(event) => p.onDays?.(Number(event.target.value) as CampaignRevenueDays)}>
      {CAMPAIGN_REVENUE_DAYS.map((d) => <option key={d} value={d}>{t(`days${d}`)}</option>)}
    </select></label>
    <div className={styles.report}>
      <ul className={styles.kpis}>
        <li className={styles.kpi}><span className={styles.kpiLabel}>{t('kpiLeads')}</span><span className={styles.kpiValue}>{n(totals.leads)}</span></li>
        <li className={styles.kpi}><span className={styles.kpiLabel}>{t('kpiWon')}</span><span className={styles.kpiValue}>{n(totals.won)}</span>
          {totals.leads > 0 ? <small>{t('conversion', { pct: Math.round((100 * totals.won) / totals.leads) })}</small> : null}</li>
        <li className={styles.kpi}><span className={styles.kpiLabel}>{t('kpiMembers')}</span><span className={styles.kpiValue}>{n(totals.newMemberships)}</span></li>
        <li className={styles.kpi}><span className={styles.kpiLabel}>{t('kpiCollected')}</span><span className={styles.kpiValue} data-collected="">{moneyList(p.language, totals.collected, none)}</span></li>
      </ul>
      <article className={base.card}>
        {read.rows.length === 0 ? <p className={base.meta}>{t('empty')}</p> : <div className={styles.scroll}><table className={styles.table}>
          <thead><tr><th scope="col">{t('colChannel')}</th><th scope="col">{t('colLeads')}</th><th scope="col">{t('colWon')}</th><th scope="col">{t('colMembers')}</th>
            <th scope="col">{t('colCollected')}</th><th scope="col">{t('colBudget')}</th></tr></thead>
          <tbody>{read.rows.map((row) => <tr key={`${row.campaignId}|${row.sourceCode}|${row.adCampaignId}`} data-kind={row.kind}>
            <th scope="row"><Channel row={row} p={p} t={t}/></th><td>{n(row.leads)}</td><td>{n(row.won)}</td><td>{n(row.newMemberships)}</td>
            <td>{moneyList(p.language, row.collected, none)}</td>
            <td>{row.plannedBudgetMinor !== null && row.budgetCurrency ? moneyLabel(p.language, { currency: row.budgetCurrency, amountMinor: row.plannedBudgetMinor }) : none}</td>
          </tr>)}</tbody>
          <tfoot><tr><th scope="row">{t('kpiLeads')}</th><td>{n(totals.leads)}</td><td>{n(totals.won)}</td><td>{n(totals.newMemberships)}</td><td>{moneyList(p.language, totals.collected, none)}</td><td/></tr></tfoot>
        </table></div>}
        {read.truncated ? <p className={base.meta}>{t('truncated')}</p> : null}
      </article>
      <details className={styles.rules}><summary>{t('rules')}</summary><ul><li>{t('rule1')}</li><li>{t('rule2')}</li><li>{t('rule3')}</li></ul></details>
    </div>
  </main>;
}
