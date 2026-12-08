'use client';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import type { SaveSchoolMonthlyGoalInput, SchoolGoalMetric, SchoolMonthlyGoal, SchoolMonthlyGoals } from '@hon/contracts';
import { goalText, type GoalKey } from './copy';
import { MonthlyGoalsError, monthlyGoalsApi, type MonthlyGoalsApi, type MonthlyGoalsScope } from './http';
import styles from './monthly-goals.module.css';
import { currencyDigits, parseGoal, shiftMonth } from './goal-math';

export { currencyDigits, parseGoal, shiftMonth };

const LOCALES: Record<string, string> = { en: 'en-US', ko: 'ko-KR', es: 'es-US' };
const COUNT_METRICS = ['APPOINTMENTS', 'RENEWALS', 'UPGRADES'] as const satisfies readonly SchoolGoalMetric[];

/**
 * Monthly goals on School Home (0767), shaped like the Manus "Monthly Revenue Goal" card: the revenue goal with what has been
 * collected from completed payments, what is still needed per remaining week and pace against today's target; and, if the
 * school wants them, appointments, renewals and upgrades goals. Goals an organization sent show who set them; locked ones
 * cannot be changed here. The server decides every permission; a person without reports access sees nothing.
 */
export function MonthlyGoalsCard({ scope, language, api = monthlyGoalsApi }: Readonly<{ scope: MonthlyGoalsScope; language: string; api?: MonthlyGoalsApi }>): React.ReactElement | null {
  const [month, setMonth] = useState<string | null>(null);
  const [load, setLoad] = useState<GoalsLoad>({ state: 'LOADING' });
  const [editing, setEditing] = useState<SchoolGoalMetric | null>(null);
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<GoalsNotice>(null);
  const [reload, setReload] = useState(0);
  const generation = useRef(0);
  const live = useRef(true);
  const kept = useRef<{ what: string; key: string } | null>(null);
  useEffect(() => { live.current = true; return () => { live.current = false; }; }, []);
  const owned = useCallback(() => live.current, []);
  const t = (key: GoalKey, vars?: Record<string, string | number>) => goalText(language, key, vars);

  useEffect(() => {
    const current = ++generation.current;
    const abort = new AbortController();
    setLoad(prior => (prior.state === 'READY' && prior.value.month === month ? prior : { state: 'LOADING' }));
    api.read(scope, month, abort.signal, () => live.current && current === generation.current).then(
      value => { if (current === generation.current) setLoad({ state: 'READY', value }); },
      error => {
        if (current !== generation.current || abort.signal.aborted) return;
        setLoad(error instanceof MonthlyGoalsError && (error.kind === 'DENIED' || error.kind === 'SESSION') ? { state: 'DENIED' } : { state: 'UNAVAILABLE' });
      });
    return () => { abort.abort(); };
  }, [scope.organizationId, scope.schoolId, month, reload, api]); // eslint-disable-line react-hooks/exhaustive-deps

  async function save(input: SaveSchoolMonthlyGoalInput) {
    const what = JSON.stringify(input);
    if (kept.current?.what !== what) kept.current = { what, key: globalThis.crypto.randomUUID() };
    setBusy(true); setNotice(null);
    try {
      const result = await api.save(scope, input, kept.current.key, new AbortController().signal, owned);
      if (!live.current) return;
      kept.current = null; setEditing(null); setDraft('');
      setNotice({ tone: 'ok', text: t(result.action === 'REMOVED' ? 'removed' : 'saved') });
    } catch (error) {
      if (!live.current) return;
      const kind = error instanceof MonthlyGoalsError ? error.kind : 'UNKNOWN';
      if (kind === 'CHANGED' || kind === 'NO_CHANGE' || kind === 'LOCKED') { kept.current = null; setEditing(null); }
      setNotice({ tone: 'error', text: t(`err${kind}` as GoalKey) });
    } finally {
      if (live.current) { setBusy(false); setReload(n => n + 1); }
    }
  }

  return <MonthlyGoalsView language={language} load={load} editing={editing} draft={draft} busy={busy} notice={notice}
    onMonth={next => { setEditing(null); setNotice(null); setMonth(next); }}
    onEdit={(metric, text) => { setEditing(metric); setDraft(text); setNotice(null); }}
    onDraft={setDraft} onCancel={() => { setEditing(null); setNotice(null); }} onRetry={() => setReload(n => n + 1)}
    onInvalid={() => setNotice({ tone: 'error', text: t('errINVALID') })} onSave={input => void save(input)} />;
}

export type GoalsLoad = { state: 'LOADING' } | { state: 'READY'; value: SchoolMonthlyGoals } | { state: 'DENIED' } | { state: 'UNAVAILABLE' };
export type GoalsNotice = { tone: 'ok' | 'error'; text: string } | null;
export type MonthlyGoalsViewProps = Readonly<{
  language: string; load: GoalsLoad; editing: SchoolGoalMetric | null; draft: string; busy: boolean; notice: GoalsNotice;
  onMonth: (month: string) => void; onEdit: (metric: SchoolGoalMetric, draft: string) => void; onDraft: (draft: string) => void;
  onCancel: () => void; onRetry: () => void; onInvalid: () => void; onSave: (input: SaveSchoolMonthlyGoalInput) => void;
}>;

/** The card itself, pure: everything it shows comes from the verified read and the props. */
export function MonthlyGoalsView({ language, load, editing, draft, busy, notice, onMonth, onEdit, onDraft, onCancel, onRetry, onInvalid, onSave }: MonthlyGoalsViewProps): React.ReactElement | null {
  const t = (key: GoalKey, vars?: Record<string, string | number>) => goalText(language, key, vars);
  const locale = LOCALES[language.slice(0, 2)] ?? 'en-US';
  if (load.state === 'DENIED') return null;
  if (load.state !== 'READY') {
    return <article className={styles.card} aria-labelledby="monthly-goals-title" data-state={load.state}>
      <header className={styles.head}><h3 id="monthly-goals-title">{t('revenueTitle')}</h3></header>
      {load.state === 'LOADING' ? <p className={styles.muted} role="status">{t('loading')}</p>
        : <p className={styles.muted}>{t('unavailable')} <button type="button" className={styles.link} onClick={onRetry}>{t('retry')}</button></p>}
    </article>;
  }

  const data = load.value;
  const goalOf = (metric: SchoolGoalMetric) => data.goals.find(g => g.metric === metric) ?? null;
  const revenue = goalOf('REVENUE');
  const currency = revenue?.currency ?? data.suggestedRevenue[0]?.currency ?? data.done.revenue[0]?.currency ?? 'USD';
  const digits = currencyDigits(currency);
  const money = (minor: number) => new Intl.NumberFormat(locale, { style: 'currency', currency, maximumFractionDigits: 0, minimumFractionDigits: 0 }).format(minor / 10 ** digits);
  const count = (n: number) => new Intl.NumberFormat(locale).format(n);
  const collected = data.done.revenue.find(r => r.currency === currency)?.collectedMinor ?? 0;
  const suggestion = data.suggestedRevenue.find(s => s.currency === currency)?.monthlyMinor ?? null;
  const monthName = new Intl.DateTimeFormat(locale, { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${data.month}-01T00:00:00Z`));
  const earliest = shiftMonth(data.currentMonth, -1), latest = shiftMonth(data.currentMonth, 12);
  const editable = (g: SchoolMonthlyGoal | null) => data.canEdit && g?.mode !== 'LOCKED';
  const fmt = (metric: SchoolGoalMetric, n: number) => (metric === 'REVENUE' ? money(n) : count(n));
  const asDraft = (metric: SchoolGoalMetric, n: number) => (metric === 'REVENUE' ? String(n / 10 ** digits) : String(n));

  function paceLine(g: SchoolMonthlyGoal): string {
    switch (g.status) {
      case 'MET': return t('met');
      case 'NOT_STARTED': return t('notStarted');
      case 'MISSED': return t('missedBy', { amount: fmt(g.metric, g.remaining) });
      case 'BEHIND': return t('behindBy', { amount: fmt(g.metric, -g.difference) });
      default: return g.difference > 0 ? t('aheadBy', { amount: fmt(g.metric, g.difference) }) : t('onTarget');
    }
  }

  function startEdit(metric: SchoolGoalMetric, value: number | null) { onEdit(metric, value === null ? '' : asDraft(metric, value)); }
  function save(metric: SchoolGoalMetric, target: number | null) {
    const g = goalOf(metric);
    onSave({ month: data.month, metric, target, currency: metric === 'REVENUE' && target !== null ? currency : null, expectedVersion: g?.version ?? null });
  }
  function submit(event: React.FormEvent, metric: SchoolGoalMetric) {
    event.preventDefault();
    const target = parseGoal(draft, metric, currency);
    if (target === null) { onInvalid(); return; }
    save(metric, target);
  }

  const editor = (metric: SchoolGoalMetric) => <form className={styles.editor} onSubmit={event => submit(event, metric)}>
    <label className={styles.field}><span>{metric === 'REVENUE' ? t('goal') : t('countTarget')}</span>
      <input inputMode={metric === 'REVENUE' ? 'decimal' : 'numeric'} value={draft} onChange={event => onDraft(event.target.value)} disabled={busy}
        aria-label={metric === 'REVENUE' ? t('goalHint', { currency }) : `${t(`metric${metric}` as GoalKey)}: ${t('countTarget')}`} autoFocus={editing === metric} /></label>
    <button type="submit" className={styles.primary} disabled={busy}>{busy ? t('saving') : t('save')}</button>
    {goalOf(metric) || metric !== 'REVENUE' ? <button type="button" className={styles.ghost} disabled={busy} onClick={onCancel}>{t('cancel')}</button> : null}
  </form>;

  const origin = (g: SchoolMonthlyGoal) => g.source === 'ORGANIZATION'
    ? <p className={styles.origin} data-mode={g.mode}>
      <span className={styles.badge}>{t('setBy', { org: data.organizationName })} · {t(g.mode === 'LOCKED' ? 'locked' : 'startingPoint')}</span>
      <small>{g.mode === 'LOCKED' ? t('lockedHint') : g.organizationTarget !== null && g.organizationTarget !== g.target ? t('startingHint', { target: fmt(g.metric, g.organizationTarget) }) : null}</small>
    </p> : null;

  const bar = (g: SchoolMonthlyGoal, label: string) => {
    const pct = Math.min(100, Math.max(0, Math.round((g.done / g.target) * 100)));
    const mark = Math.min(100, Math.round((g.expectedByNow / g.target) * 100));
    return <div className={styles.bar} role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct} data-status={g.status}>
      <span style={{ width: `${pct}%` }} />{data.month === data.currentMonth ? <i style={{ left: `${mark}%` }} aria-hidden="true" /> : null}
    </div>;
  };

  const others = COUNT_METRICS.map(goalOf).filter((g): g is SchoolMonthlyGoal => g !== null);
  const missing = COUNT_METRICS.filter(m => !goalOf(m));

  return <article className={styles.card} aria-labelledby="monthly-goals-title" data-state="READY">
    <header className={styles.head}>
      <h3 id="monthly-goals-title">{t('revenueTitle')}</h3>
      <div className={styles.months}>
        <button type="button" className={styles.ghost} aria-label={t('prevMonth')} disabled={busy || data.month <= earliest} onClick={() => onMonth(shiftMonth(data.month, -1))}>‹</button>
        <strong aria-live="polite">{monthName}</strong>
        <button type="button" className={styles.ghost} aria-label={t('nextMonth')} disabled={busy || data.month >= latest} onClick={() => onMonth(shiftMonth(data.month, 1))}>›</button>
      </div>
    </header>

    <section className={styles.revenue} aria-label={t('revenueTitle')}>
      {revenue && origin(revenue)}
      {editing === 'REVENUE' || (!revenue && data.canEdit)
        ? <>{!revenue && <p className={styles.muted}>{t('noRevenueGoal')}</p>}{editor('REVENUE')}
          {suggestion !== null && !revenue && <p className={styles.muted}>{t('suggested', { amount: money(suggestion) })} <button type="button" className={styles.link} disabled={busy}
            onClick={() => onEdit('REVENUE', asDraft('REVENUE', suggestion))}>{t('useSuggested', { amount: money(suggestion) })}</button></p>}</>
        : revenue
          ? <div className={styles.goalLine}><span>{t('goal')}</span><strong>{money(revenue.target)}</strong>
            {editable(revenue) && <><button type="button" className={styles.link} disabled={busy} onClick={() => startEdit('REVENUE', revenue.target)}>{t('edit')}</button>
              {revenue.source === 'SCHOOL' && <button type="button" className={styles.link} disabled={busy} onClick={() => save('REVENUE', null)}>{t('remove')}</button>}</>}</div>
          : <p className={styles.muted}>{t('noRevenueGoal')} {t('readOnly')}</p>}

      <dl className={styles.stats}>
        <div><dt>{t(data.month === data.currentMonth ? 'collected' : 'collectedPast')}</dt><dd><strong>{money(collected)}</strong>{revenue && <small>{t('ofGoal', { goal: money(revenue.target) })}</small>}</dd></div>
        {revenue && <div><dt>{t('stillNeeded')}</dt><dd><strong>{money(revenue.remaining)}</strong>{revenue.perWeek !== null && revenue.remaining > 0 && <small>{t('perWeek', { amount: money(revenue.perWeek) })}</small>}</dd></div>}
        {revenue && <div><dt>{t('pace')}</dt><dd><strong data-status={revenue.status}>{paceLine(revenue)}</strong></dd></div>}
      </dl>
      {revenue && bar(revenue, t('revenueTitle'))}
      <p className={styles.source}><span className={styles.badge}>{t('completedPayments')}</span></p>
    </section>

    {(others.length > 0 || (data.canEdit && missing.length > 0)) && <section className={styles.others} aria-label={t('title')}>
      <ul>{others.map(g => <li key={g.metric} data-metric={g.metric}>
        <div className={styles.row}>
          <div><strong>{t(`metric${g.metric}` as GoalKey)}</strong><small>{t(`help${g.metric}` as GoalKey)}</small></div>
          <div className={styles.figures}><strong>{t('countOf', { done: count(g.done), target: count(g.target) })}</strong>
            <small data-status={g.status}>{paceLine(g)}{g.perWeek !== null && g.remaining > 0 && g.status !== 'NOT_STARTED' ? ` · ${t('perWeek', { amount: count(g.perWeek) })}` : ''}</small></div>
        </div>
        {bar(g, t(`metric${g.metric}` as GoalKey))}
        {origin(g)}
        {editing === g.metric ? editor(g.metric) : editable(g) && <p className={styles.actions}>
          <button type="button" className={styles.link} disabled={busy} onClick={() => startEdit(g.metric, g.target)}>{t('edit')}</button>
          {g.source === 'SCHOOL' && <button type="button" className={styles.link} disabled={busy} onClick={() => save(g.metric, null)}>{t('remove')}</button>}
        </p>}
      </li>)}</ul>
      {data.canEdit && missing.length > 0 && <div className={styles.add}>
        {missing.includes(editing as typeof missing[number]) ? <><strong>{t(`metric${editing}` as GoalKey)}</strong>{editor(editing as SchoolGoalMetric)}</>
          : <><span>{t('addHint')}</span>{missing.map(m => <button key={m} type="button" className={styles.chip} disabled={busy} onClick={() => startEdit(m, null)}>+ {t(`metric${m}` as GoalKey)}</button>)}</>}
      </div>}
    </section>}

    {notice && <p className={styles.notice} data-tone={notice.tone} role={notice.tone === 'error' ? 'alert' : 'status'}>{notice.text}</p>}
  </article>;
}
