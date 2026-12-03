'use client';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { formatHqCaTaxRate, hqCaTaxCurrentQuarterStart, type HqCaSalesTaxReport, type HqCaTaxLine, type HqCaTaxRateInput, type HqCaTaxRateKind } from '@hon/contracts';
import { useLocale } from '../localization/provider';
import { HON_SESSION_INVALIDATED_EVENT } from '../session-invalidation';
import { taxText, type TaxKey } from './copy';
import { TaxError, taxApi, type TaxApi } from './http';
import styles from '../hq-access/hq-access.module.css';
import own from './hq-ca-sales-tax.module.css';

export type TaxState = { state: 'LOADING' } | { state: 'DENIED' } | { state: 'UNAVAILABLE' } | { state: 'READY'; view: HqCaSalesTaxReport };
export type TaxPeriod = { from: string; months: number };
export type AddState = { state: 'IDLE' } | { state: 'SAVING' } | { state: 'DONE' } | { state: 'ERROR'; kind: 'DENIED' | 'EXISTS' | 'INVALID' | 'UNKNOWN' };
const FIRST_QUARTER = '2026-10';

/** Quarters from Q4 2026 (annual payments made before the start can reach into 2027) through this quarter, then whole years. */
export function taxPeriods(now: Date = new Date()): TaxPeriod[] {
  const current = hqCaTaxCurrentQuarterStart(now), last = current < '2027-01' ? '2027-01' : current;
  const out: TaxPeriod[] = [];
  for (let [y, m] = FIRST_QUARTER.split('-').map(Number) as [number, number]; `${y}-${String(m).padStart(2, '0')}` <= last; m += 3) {
    if (m > 12) { y++; m -= 12; if (`${y}-${String(m).padStart(2, '0')}` > last) break; }
    out.push({ from: `${y}-${String(m).padStart(2, '0')}`, months: 3 });
  }
  out.reverse();
  for (let y = Number(last.slice(0, 4)); y >= 2027; y--) out.push({ from: `${y}-01`, months: 12 });
  return out;
}
export const quarterName = (from: string) => `${from.slice(0, 4)}-Q${Math.floor((Number(from.slice(5, 7)) - 1) / 3) + 1}`;

const CSV_TEXT = /^[=+\-@\t\r]/;
const cell = (v: string | number | null, text = false) => {
  if (v === null) return '';
  let s = String(v);
  if (text && CSV_TEXT.test(s)) s = `'${s}`; // never a spreadsheet formula
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
const dollars = (minor: number) => (minor / 100).toFixed(2);
const pacificDate = (iso: string) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(iso));

/** The lines as CSV (dollars, California dates). School and place names are written as text, never as formulas. */
export function taxCsv(lines: readonly HqCaTaxLine[]): string {
  const head = ['Date (California)', 'Month', 'Type', 'School', 'Location status', 'Country', 'State', 'City', 'Postal code', 'Billing', 'Covered from',
    'Covered to', 'Amount (USD)', 'California taxable (USD)', 'Rate %', 'Rate source', 'Rate name', 'Tax if added on top (USD)',
    'Tax if price includes tax (USD)', 'Checks', 'Payment mode'];
  const rows = lines.map(l => [cell(pacificDate(l.at)), cell(l.month), cell(l.kind), cell(l.schoolName, true), cell(l.locationStatus), cell(l.country, true),
    cell(l.state, true), cell(l.city, true), cell(l.postalCode, true), cell(l.billingInterval), cell(l.coveredFrom && pacificDate(l.coveredFrom)),
    cell(l.coveredTo && pacificDate(l.coveredTo)), cell(dollars(l.amountMinor)), cell(dollars(l.taxableMinor)),
    cell(l.ratePpm === null ? null : (l.ratePpm / 10_000).toString()), cell(l.rateSource), cell(l.rateLabel, true), cell(dollars(l.taxOnTopMinor)),
    cell(dollars(l.taxIncludedMinor)), cell(l.flags.join(' ')), cell(l.providerMode)].join(','));
  return [head.join(','), ...rows].join('\r\n') + '\r\n';
}

/** "9.375" → 93750 parts per million; null when not a percent above 0 and up to 20 with at most 4 decimals. */
export function percentToPpm(text: string): number | null {
  const t = text.trim();
  if (!/^\d{1,2}(\.\d{1,4})?$/.test(t)) return null;
  const [whole = '0', frac = ''] = t.split('.'), ppm = Number(whole) * 10_000 + Number(frac.padEnd(4, '0'));
  return ppm >= 1 && ppm <= 200_000 ? ppm : null;
}

function download(csv: string, name: string) {
  const url = URL.createObjectURL(new Blob(['﻿', csv], { type: 'text/csv;charset=utf-8' }));
  const a = document.createElement('a'); a.href = url; a.download = name; a.rel = 'noopener'; document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/**
 * HQ California sales tax (0725). Reads one period at a time; a session end hides the report and retires the read. The
 * HQ owner adds rates; the server decides who may read and who may add every time.
 */
export function HqCaSalesTaxPage({ api = taxApi }: { api?: TaxApi }): React.ReactElement {
  const { preferences, formattingLocale } = useLocale();
  const [periods] = useState(() => taxPeriods());
  const [period, setPeriod] = useState<TaxPeriod>(() => periods.find(p => p.months === 3 && p.from <= hqCaTaxCurrentQuarterStart()) ?? periods[0]!);
  const [state, setState] = useState<TaxState>({ state: 'LOADING' });
  const [concealed, setConcealed] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const [add, setAdd] = useState<AddState>({ state: 'IDLE' });
  const key = useRef<{ body: string; key: string } | null>(null);
  const generation = useRef(0), mounted = useRef(false);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; generation.current++; }; }, []);
  useEffect(() => {
    const conceal = () => { generation.current++; setConcealed(true); setState({ state: 'LOADING' }); };
    window.addEventListener(HON_SESSION_INVALIDATED_EVENT, conceal);
    return () => { window.removeEventListener(HON_SESSION_INVALIDATED_EVENT, conceal); };
  }, []);
  useEffect(() => {
    if (concealed) return;
    const current = ++generation.current, owned = () => mounted.current && current === generation.current;
    const abort = new AbortController(), signal = AbortSignal.any([abort.signal, AbortSignal.timeout(30000)]);
    setState({ state: 'LOADING' });
    api.report(period.from, period.months, signal, owned).then(view => { if (owned()) setState({ state: 'READY', view }); }, (error) => {
      if (!owned() || abort.signal.aborted) return;
      setState({ state: error instanceof TaxError && error.kind === 'DENIED' ? 'DENIED' : 'UNAVAILABLE' });
    });
    return () => { abort.abort(); };
  }, [api, period, refresh, concealed]);

  const onAdd = useCallback((input: HqCaTaxRateInput) => {
    const body = JSON.stringify(input);
    // The same request keeps its key, so a retry after an unknown outcome never adds twice.
    if (key.current?.body !== body) key.current = { body, key: crypto.randomUUID() };
    const k = key.current.key;
    setAdd({ state: 'SAVING' });
    api.addRate(input, k, AbortSignal.timeout(20000), () => mounted.current).then(() => {
      if (!mounted.current) return; key.current = null; setAdd({ state: 'DONE' }); setRefresh(n => n + 1);
    }, (error) => {
      if (!mounted.current) return;
      const kind = error instanceof TaxError && (error.kind === 'DENIED' || error.kind === 'EXISTS' || error.kind === 'INVALID') ? error.kind : 'UNKNOWN';
      if (kind !== 'UNKNOWN') key.current = null;
      setAdd({ state: 'ERROR', kind });
    });
  }, [api]);

  return <HqCaSalesTaxView language={preferences.language} formattingLocale={formattingLocale} concealed={concealed} state={state} periods={periods}
    period={period} add={add} onPeriod={setPeriod} onRefresh={useCallback(() => setRefresh(n => n + 1), [])} onReveal={useCallback(() => setConcealed(false), [])}
    onAdd={onAdd} onDownload={useCallback((csv: string, name: string) => download(csv, name), [])}/>;
}

export function HqCaSalesTaxView(props: Readonly<{ language: string; formattingLocale: string; concealed: boolean; state: TaxState; periods: TaxPeriod[];
  period: TaxPeriod; add: AddState; onPeriod: (p: TaxPeriod) => void; onRefresh: () => void; onReveal: () => void; onAdd: (input: HqCaTaxRateInput) => void;
  onDownload: (csv: string, name: string) => void }>): React.ReactElement {
  const { language, formattingLocale, concealed, state, period } = props;
  const t = (k: TaxKey, vars?: Record<string, string>) => taxText(language, k, vars);
  const n = (value: number) => new Intl.NumberFormat(formattingLocale).format(value);
  const money = (minor: number) => new Intl.NumberFormat(formattingLocale, { style: 'currency', currency: 'USD' }).format(minor / 100);
  const time = (iso: string) => new Intl.DateTimeFormat(formattingLocale, { timeZone: 'America/Los_Angeles', dateStyle: 'medium', timeStyle: 'short' }).format(new Date(iso));
  const day = (iso: string) => new Intl.DateTimeFormat(formattingLocale, { timeZone: 'America/Los_Angeles', dateStyle: 'medium' }).format(new Date(iso));
  const monthName = (k: string) => new Intl.DateTimeFormat(formattingLocale, { timeZone: 'UTC', year: 'numeric', month: 'short' }).format(new Date(`${k}-01T00:00:00Z`));
  const periodName = (p: TaxPeriod) => p.months === 12 ? t('yearOption', { year: p.from.slice(0, 4) }) : t('quarterOption', { quarter: quarterName(p.from) });
  const valueOf = (p: TaxPeriod) => `${p.from}/${p.months}`;
  const head = <header className={styles.head}>
    <div><p className={styles.meta}><a href="/hq/revenue">{t('back')}</a></p><h1>{t('title')}</h1><p className={styles.intro}>{t('intro')}</p></div>
    {!concealed && <div className={styles.actions}>
      <label className={own.picker}><span>{t('period')}</span>
        <select value={valueOf(period)} disabled={state.state === 'LOADING'} onChange={e => { const p = props.periods.find(x => valueOf(x) === e.target.value); if (p) props.onPeriod(p); }}>
          {props.periods.map(p => <option key={valueOf(p)} value={valueOf(p)}>{periodName(p)}</option>)}
        </select></label>
      <button type="button" className={styles.secondary} disabled={state.state === 'LOADING'} onClick={props.onRefresh}>{t('refresh')}</button>
    </div>}
  </header>;
  const banner = <div className={styles.notice} role="note" data-tax-notes=""><p>{t('testMode')}</p><p>{t('advice')}</p></div>;
  if (concealed) return <section className={styles.access} data-hq-ca-tax="concealed">{head}
    <div className={styles.notice} role="status"><p>{t('concealed')}</p><button type="button" className={styles.secondary} onClick={props.onReveal}>{t('reveal')}</button></div></section>;
  if (state.state !== 'READY') return <section className={styles.access} data-hq-ca-tax={state.state.toLowerCase()} aria-busy={state.state === 'LOADING'}>{head}{banner}
    <p className={styles.notice} role="status">{t(state.state === 'LOADING' ? 'loading' : state.state === 'DENIED' ? 'denied' : 'unavailable')}</p></section>;
  const v = state.view;
  const sum = (k: 'caTaxableMinor' | 'taxOnTopMinor' | 'taxIncludedMinor' | 'caGrossMinor' | 'caRefundsMinor') => v.months.reduce((a, m) => a + m[k], 0);
  const facts: [TaxKey, number][] = [['taxable', sum('caTaxableMinor')], ['onTop', sum('taxOnTopMinor')], ['included', sum('taxIncludedMinor')],
    ['gross', sum('caGrossMinor')], ['refunds', sum('caRefundsMinor')]];
  const place = (p: string) => p === 'MISSING' ? t('placeMissing') : p === 'OUTSIDE_US' ? t('placeOutside') : p;
  const where = (l: HqCaTaxLine) => l.locationStatus === 'MISSING' ? t('placeMissing')
    : [l.city, l.state, l.locationStatus === 'OUTSIDE_US' ? l.country : null].filter(Boolean).join(', ');
  const csvName = `hon-california-sales-tax-${period.months === 12 ? period.from.slice(0, 4) : quarterName(period.from)}.csv`;
  const money4 = (k: 'caTaxableMinor' | 'taxOnTopMinor' | 'taxIncludedMinor' | 'caGrossMinor' | 'caRefundsMinor', r: Record<typeof k, number>) => <td>{money(r[k])}</td>;
  const cols = ['caGrossMinor', 'caRefundsMinor', 'caTaxableMinor', 'taxOnTopMinor', 'taxIncludedMinor'] as const;
  const colHead = <>{([['gross'], ['refunds'], ['taxable'], ['onTop'], ['included']] as [TaxKey][]).map(([k]) => <th key={k} scope="col">{t(k)}</th>)}</>;
  return <section className={styles.access} data-hq-ca-tax="ready">{head}{banner}
    <article className={styles.card} aria-labelledby="hq-tax-totals">
      <div className={styles.cardHead}><h2 id="hq-tax-totals">{t('totalsTitle', { period: periodName(period) })}</h2></div>
      <dl className={styles.facts}>{facts.map(([k, value]) => <div key={k} data-tax-fact={k}><dt>{t(k)}</dt><dd>{money(value)}</dd></div>)}</dl>
      <p className={styles.meta}>{t('bothWays')}</p>
    </article>
    <article className={styles.card} aria-labelledby="hq-tax-months">
      <div className={styles.cardHead}><h2 id="hq-tax-months">{t('monthsTitle')}</h2></div>
      <div role="region" aria-labelledby="hq-tax-months" tabIndex={0} className={own.scroll}>
        <table className={own.table}><thead><tr><th scope="col">{t('month')}</th>{colHead}<th scope="col">{t('missingNet')}</th></tr></thead>
          <tbody>{v.months.map(m => <tr key={m.month} data-tax-month={m.month}>
            <th scope="row">{m.monthToDate ? t('toDate', { month: monthName(m.month) }) : monthName(m.month)}</th>
            {cols.map(k => <React.Fragment key={k}>{money4(k, m)}</React.Fragment>)}<td>{money(m.locationMissingNetMinor)}</td></tr>)}
            {v.quarters.map(q => <tr key={q.quarter} data-tax-quarter={q.quarter} className={own.total}>
              <th scope="row">{q.complete ? q.quarter : t('partial', { quarter: q.quarter })}</th>
              {cols.map(k => <React.Fragment key={k}>{money4(k, q)}</React.Fragment>)}<td/></tr>)}</tbody></table>
      </div>
    </article>
    <article className={styles.card} aria-labelledby="hq-tax-places">
      <div className={styles.cardHead}><h2 id="hq-tax-places">{t('placesTitle')}</h2></div>
      {v.byPlace.length === 0 ? <p className={styles.meta}>{t('placesEmpty')}</p> :
        <div role="region" aria-labelledby="hq-tax-places" tabIndex={0} className={own.scroll}>
          <table className={own.table}><thead><tr><th scope="col">{t('place')}</th><th scope="col">{t('schools')}</th><th scope="col">{t('placeGross')}</th><th scope="col">{t('placeRefunds')}</th></tr></thead>
            <tbody>{v.byPlace.map(p => <tr key={p.place} data-tax-place={p.place}><th scope="row">{place(p.place)}</th><td>{n(p.schools)}</td><td>{money(p.grossMinor)}</td><td>{money(p.refundsMinor)}</td></tr>)}</tbody></table>
        </div>}
    </article>
    <article className={styles.card} aria-labelledby="hq-tax-missing" data-tax-missing={v.missingLocations.length}>
      <div className={styles.cardHead}><h2 id="hq-tax-missing">{t('missingTitle')}</h2></div>
      {v.missingLocations.length === 0 ? <p className={styles.meta}>{t('missingNone')}</p> : <>
        <p className={styles.meta}>{t('missingIntro')}</p>
        <ul className={own.list}>{v.missingLocations.map(s => <li key={s.schoolId}><a href={`/hq/schools/${s.schoolId}`}>{s.schoolName}</a></li>)}</ul></>}
    </article>
    <article className={styles.card} aria-labelledby="hq-tax-lines">
      <div className={styles.cardHead}><h2 id="hq-tax-lines">{t('linesTitle')}</h2>
        <button type="button" className={styles.secondary} disabled={v.lines.length === 0} data-tax-download=""
          onClick={() => props.onDownload(taxCsv(v.lines), csvName)}>{t('download')}</button></div>
      {v.linesTruncated && <p className={styles.notice} role="note">{t('linesTruncated', { shown: n(v.lines.length), total: n(v.lineCount) })}</p>}
      {v.lines.length === 0 ? <p className={styles.meta}>{t('linesEmpty')}</p> :
        <div role="region" aria-labelledby="hq-tax-lines" tabIndex={0} className={own.scroll}>
          <table className={own.table}><thead><tr>{(['colDate', 'colSchool', 'colPlace', 'colKind', 'colAmount', 'colTaxable', 'colRate', 'colOnTop', 'colIncluded', 'colFlags'] as TaxKey[])
            .map(k => <th key={k} scope="col">{t(k)}</th>)}</tr></thead>
            <tbody>{v.lines.map((l, i) => <tr key={i} data-tax-line={l.locationStatus}>
              <th scope="row">{day(l.at)}</th><td className={own.text}>{l.schoolName}</td><td className={own.text}>{where(l)}</td>
              <td className={own.text}>{t(l.kind === 'PAYMENT' ? 'payment' : 'refund')}</td><td>{money(l.amountMinor)}</td><td>{money(l.taxableMinor)}</td>
              <td>{l.ratePpm === null ? '' : formatHqCaTaxRate(l.ratePpm)}</td><td>{money(l.taxOnTopMinor)}</td><td>{money(l.taxIncludedMinor)}</td>
              <td className={own.text}>{l.flags.map(f => t(f)).join('; ')}</td></tr>)}</tbody></table>
        </div>}
    </article>
    <RatesCard t={t} view={v} add={props.add} onAdd={props.onAdd} day={(d: string) => day(`${d}T20:00:00Z`)}/>
    <p className={styles.meta}>{t('notes')}</p>
    <p className={styles.meta}>{t('extra', { legacy: n(v.legacyPaymentsNotIncluded), disputes: n(v.disputesInRange) })}</p>
    <p className={styles.meta}>{t('asOf', { time: time(v.asOf) })}</p>
  </section>;
}

function RatesCard({ t, view, add, onAdd, day }: Readonly<{ t: (k: TaxKey, vars?: Record<string, string>) => string; view: HqCaSalesTaxReport; add: AddState;
  onAdd: (input: HqCaTaxRateInput) => void; day: (d: string) => string }>): React.ReactElement {
  const [kind, setKind] = useState<HqCaTaxRateKind>('CITY');
  const [value, setValue] = useState(''), [label, setLabel] = useState(''), [pct, setPct] = useState(''), [from, setFrom] = useState('2027-01-01'), [source, setSource] = useState('');
  const ppm = percentToPpm(pct);
  const ready = ppm !== null && label.trim() !== '' && source.trim() !== '' && from >= '2027-01-01' && (kind === 'STATEWIDE' || value.trim() !== '') && add.state !== 'SAVING';
  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!ready || ppm === null) return;
    onAdd({ matchKind: kind, matchValue: kind === 'STATEWIDE' ? 'CA' : value.trim(), label: label.trim(), ratePpm: ppm, effectiveFrom: from, sourceNote: source.trim() });
  };
  return <article className={styles.card} aria-labelledby="hq-tax-rates">
    <div className={styles.cardHead}><h2 id="hq-tax-rates">{t('ratesTitle')}</h2></div>
    <p className={styles.meta}>{t('ratesIntro')}</p>
    <div role="region" aria-labelledby="hq-tax-rates" tabIndex={0} className={own.scroll}>
      <table className={own.table}><thead><tr><th scope="col">{t('rateWhere')}</th><th scope="col">{t('rateValue')}</th><th scope="col">{t('rateFrom')}</th><th scope="col">{t('rateSource')}</th></tr></thead>
        <tbody>{view.rates.map(r => <tr key={r.id} data-tax-rate={r.matchKind}>
          <th scope="row" className={own.text}>{r.label}<span className={styles.meta}> · {t(r.matchKind)}{r.matchKind === 'STATEWIDE' ? '' : ` ${r.matchValue}`}</span></th>
          <td>{formatHqCaTaxRate(r.ratePpm)}</td><td>{day(r.effectiveFrom)}</td><td className={own.text}>{r.seeded ? `${r.sourceNote} (${t('seeded')})` : r.sourceNote}</td></tr>)}</tbody></table>
    </div>
    <form className={styles.form} onSubmit={submit} data-tax-add="">
      <h3>{t('addTitle')}</h3>
      <div className={own.grid}>
        <label>{t('addKind')}<select value={kind} onChange={e => setKind(e.target.value as HqCaTaxRateKind)}>
          {(['CITY', 'POSTAL_CODE', 'STATEWIDE'] as const).map(k => <option key={k} value={k}>{t(k)}</option>)}</select></label>
        {kind !== 'STATEWIDE' && <label>{t('addValue')}<input value={value} maxLength={100} onChange={e => setValue(e.target.value)}
          inputMode={kind === 'POSTAL_CODE' ? 'numeric' : 'text'}/></label>}
        <label>{t('addLabel')}<input value={label} maxLength={80} onChange={e => setLabel(e.target.value)}/></label>
        <label>{t('addRate')}<input value={pct} inputMode="decimal" placeholder="9.375" onChange={e => setPct(e.target.value)}/></label>
        <label>{t('addFrom')}<input type="date" min="2027-01-01" value={from} onChange={e => setFrom(e.target.value)}/></label>
        <label>{t('addSource')}<input value={source} maxLength={300} placeholder="CDTFA rate list, downloaded 2027-01-02" onChange={e => setSource(e.target.value)}/></label>
      </div>
      <div className={styles.actions}><button type="submit" className={styles.primary} disabled={!ready}>{t(add.state === 'SAVING' ? 'addSaving' : 'addSave')}</button></div>
      {add.state === 'DONE' && <p className={styles.meta} role="status">{t('added')}</p>}
      {add.state === 'ERROR' && <p className={styles.notice} role="alert" data-tax-add-error={add.kind}>
        {t(add.kind === 'DENIED' ? 'addDenied' : add.kind === 'EXISTS' ? 'addExists' : add.kind === 'INVALID' ? 'addInvalid' : 'addUnknown')}</p>}
    </form>
  </article>;
}
