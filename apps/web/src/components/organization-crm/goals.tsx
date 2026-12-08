'use client';
import React, { useState } from 'react';
import {
  validateOrganizationMonthlyGoalsContent,
  type OrganizationCrm, type OrganizationCrmCommand, type OrganizationCrmMode, type OrganizationCrmMonthlyGoalsItem, type OrganizationMonthlyGoalsContent,
} from '@hon/contracts';
import { currencyDigits, parseGoal, shiftMonth } from '../monthly-goals/goal-math';
import type { OrganizationCrmKey } from './copy';
import styles from '../school-calendar/school-calendar.module.css';

/**
 * Organization CRM monthly goals (0767): the group sets a month's revenue, appointments, renewals and upgrades goals and sends
 * them to its locations, where they show on each School Home goal card. Locked goals cannot be changed at the location;
 * Starting point goals can. The month is fixed once sent; a later month is a new goal set.
 */
type T = (key: OrganizationCrmKey, vars?: Record<string, string | number>) => string;
type OnCommand = ((input: OrganizationCrmCommand, label: string) => Promise<boolean>) | undefined;
const all = (crm: OrganizationCrm, ids: readonly string[]) => ids.length === crm.locations.length ? 'ALL' as const : [...ids];
const COUNTS = ['appointments', 'renewals', 'upgrades'] as const;

export interface GoalsForm { name: string; month: string; currency: string; revenue: string; appointments: string; renewals: string; upgrades: string }
const thisMonth = (now: Date) => `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
const typed = (minor: number | null, currency: string | null) => (minor === null || !currency ? '' : String(minor / 10 ** currencyDigits(currency)));

export function goalsForm(item: OrganizationCrmMonthlyGoalsItem | null, now = new Date()): GoalsForm {
  const c = item?.content;
  const month = c?.month ?? shiftMonth(thisMonth(now), 1);
  return { name: c?.name ?? '', month, currency: c?.currency ?? 'USD', revenue: typed(c?.revenueMinor ?? null, c?.currency ?? null),
    appointments: c?.appointments ? String(c.appointments) : '', renewals: c?.renewals ? String(c.renewals) : '', upgrades: c?.upgrades ? String(c.upgrades) : '' };
}

/** The goal set for the command (blank goals are "not set"), or null when something typed is not a whole number above zero. */
export function goalsContent(form: GoalsForm): OrganizationMonthlyGoalsContent | null {
  const currency = form.currency.trim().toUpperCase();
  const count = (text: string, metric: 'APPOINTMENTS' | 'RENEWALS' | 'UPGRADES') => (text.trim() ? parseGoal(text, metric, currency) ?? NaN : null);
  const revenueMinor = form.revenue.trim() ? parseGoal(form.revenue, 'REVENUE', currency) ?? NaN : null;
  const values = { revenueMinor, appointments: count(form.appointments, 'APPOINTMENTS'), renewals: count(form.renewals, 'RENEWALS'), upgrades: count(form.upgrades, 'UPGRADES') };
  if (Object.values(values).some((v) => Number.isNaN(v))) return null;
  try {
    return validateOrganizationMonthlyGoalsContent({ name: form.name.trim(), month: form.month, currency: values.revenueMinor === null ? null : currency, ...values });
  } catch { return null; }
}

export function MonthlyGoalsEditorPanel({ t, crm, item, busy, onCommand, onDone, language = 'en', now = new Date() }: {
  t: T; crm: OrganizationCrm; item: OrganizationCrmMonthlyGoalsItem | null; busy: boolean; onCommand?: OnCommand; onDone: () => void; language?: string; now?: Date;
}): React.ReactElement {
  const [form, setForm] = useState<GoalsForm>(() => goalsForm(item, now));
  const [mode, setMode] = useState<OrganizationCrmMode>('LOCKED');
  const [ids, setIds] = useState<readonly string[]>(crm.locations.map((l) => l.schoolId));
  const [later, setLater] = useState(true);
  const [invalid, setInvalid] = useState(false);
  const set = (patch: Partial<GoalsForm>) => setForm((f) => ({ ...f, ...patch }));
  const months = Array.from({ length: 13 }, (_, i) => shiftMonth(thisMonth(now), i));
  const monthName = (m: string) => new Intl.DateTimeFormat(language, { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${m}-01T00:00:00Z`));
  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const content = goalsContent(form);
    if (!content || (!item && !ids.length)) { setInvalid(true); return; }
    setInvalid(false);
    const input: OrganizationCrmCommand = item ? { operation: 'UPDATE', itemId: item.itemId, expectedRevision: item.revision, content }
      : { operation: 'CREATE', kind: 'MONTHLY_GOALS', mode, sendToNewLocations: later, content, schoolIds: all(crm, ids) };
    void onCommand?.(input, content.name).then((ok) => { if (ok) onDone(); });
  };
  return <form className={styles.settingsForm} onSubmit={submit} data-testid="organization-goals-form" aria-label={item ? `${t('edit')}: ${item.name}` : t('addGoals')}>
    <label className={styles.field}>{t('goalsName')}<input name="goals-name" value={form.name} maxLength={80} required disabled={busy} placeholder={t('goalsNameHint')}
      onChange={(e) => set({ name: e.target.value })}/></label>
    <label className={styles.field}>{t('goalsMonth')}<select name="goals-month" value={form.month} disabled={busy || !!item} onChange={(e) => set({ month: e.target.value })}>
      {(months.includes(form.month) ? months : [form.month, ...months]).map((m) => <option key={m} value={m}>{monthName(m)}</option>)}</select></label>
    {item ? <p className={styles.meta} data-wide="true">{t('goalsMonthFixed')}</p> : null}
    <label className={styles.field}>{t('goalsRevenue')}<input name="goals-revenue" value={form.revenue} inputMode="decimal" disabled={busy}
      onChange={(e) => set({ revenue: e.target.value })}/></label>
    <label className={styles.field}>{t('goalsCurrency')}<input name="goals-currency" value={form.currency} maxLength={3} disabled={busy}
      onChange={(e) => set({ currency: e.target.value.toUpperCase() })}/></label>
    {COUNTS.map((k) => <label key={k} className={styles.field}>{t(k === 'appointments' ? 'goalsAppointments' : k === 'renewals' ? 'goalsRenewals' : 'goalsUpgrades')}
      <input name={`goals-${k}`} value={form[k]} inputMode="numeric" disabled={busy} onChange={(e) => set({ [k]: e.target.value } as Partial<GoalsForm>)}/></label>)}
    <p className={styles.meta} data-wide="true">{t('goalsBlankHelp')}</p>
    {item ? <p className={styles.meta} data-wide="true">{t(item.mode === 'LOCKED' ? 'goalsLockedUpdate' : 'goalsStartingUpdate')}</p> : <>
      <fieldset className={styles.field} data-wide="true"><legend>{t('mode')}</legend>
        <label><input type="radio" name="goals-mode" value="LOCKED" checked={mode === 'LOCKED'} disabled={busy} onChange={() => setMode('LOCKED')}/> {t('locked')}: {t('goalsLockedHelp')}</label>
        <label><input type="radio" name="goals-mode" value="STARTING_POINT" checked={mode === 'STARTING_POINT'} disabled={busy} onChange={() => setMode('STARTING_POINT')}/> {t('starting')}: {t('goalsStartingHelp')}</label>
      </fieldset>
      <fieldset className={styles.field} data-wide="true"><legend>{t('sendTo')}</legend>
        {crm.locations.map((l) => <label key={l.schoolId}><input type="checkbox" checked={ids.includes(l.schoolId)} disabled={busy}
          onChange={() => setIds((s) => s.includes(l.schoolId) ? s.filter((x) => x !== l.schoolId) : [...s, l.schoolId])}/> {l.name}</label>)}
        <label><input type="checkbox" name="goalsSendToNewLocations" checked={later} disabled={busy} onChange={(e) => setLater(e.target.checked)}/> {t('newLocations')}</label>
      </fieldset></>}
    {invalid ? <p className={styles.meta} role="alert">{t('goalsCheck')}</p> : null}
    <div className={styles.actions} data-wide="true">
      <button type="submit" className={styles.primary} disabled={busy}>{busy ? t('saving') : t('save')}</button>
      <button type="button" className={styles.secondary} disabled={busy} onClick={onDone}>{t('cancel')}</button>
    </div>
  </form>;
}

export function MonthlyGoalsSummary({ t, item, language = 'en' }: { t: T; item: OrganizationCrmMonthlyGoalsItem; language?: string }): React.ReactElement {
  const c = item.content;
  const month = new Intl.DateTimeFormat(language, { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${c.month}-01T00:00:00Z`));
  const parts = [
    c.revenueMinor !== null && c.currency ? `${t('goalsRevenue')} ${new Intl.NumberFormat(language, { style: 'currency', currency: c.currency, maximumFractionDigits: 0 })
      .format(c.revenueMinor / 10 ** currencyDigits(c.currency))}` : null,
    c.appointments !== null ? `${t('goalsAppointments')} ${c.appointments}` : null,
    c.renewals !== null ? `${t('goalsRenewals')} ${c.renewals}` : null,
    c.upgrades !== null ? `${t('goalsUpgrades')} ${c.upgrades}` : null,
  ].filter(Boolean);
  return <p className={styles.meta} data-testid="organization-goals-summary">{month} · {parts.join(' · ')}</p>;
}
