'use client';
import React, { useState } from 'react';
import {
  ORGANIZATION_RANK_CHART_CLASSES_MAX, ORGANIZATION_RANK_CHART_DAYS_MAX, ORGANIZATION_RANK_CHART_MAX_BELTS, ORGANIZATION_RANK_CHART_NAME_MAX,
  validateOrganizationRankChartContent, type OrganizationCrm, type OrganizationCrmCommand, type OrganizationCrmMode, type OrganizationCrmRankChartItem,
  type OrganizationRankChartContent,
} from '@hon/contracts';
import type { OrganizationCrmKey } from './copy';
import styles from '../school-calendar/school-calendar.module.css';

/**
 * Organization CRM belt chart (0749): a program's belts in order, written once for the group. Locked by default (owner decision
 * 2026-12-05). Each belt keeps a stable key, so a rename or move keeps the location's belt and its students.
 */
type T = (key: OrganizationCrmKey, vars?: Record<string, string | number>) => string;
export interface BeltRow { key: string; name: string; color: string; classes: string; days: string }
export interface ChartForm { name: string; belts: BeltRow[] }

const newKey = (): string => globalThis.crypto.randomUUID();
export const emptyBelt = (): BeltRow => ({ key: newKey(), name: '', color: '', classes: '0', days: '0' });
export function chartForm(item: OrganizationCrmRankChartItem | null): ChartForm {
  if (!item) return { name: '', belts: [emptyBelt()] };
  return { name: item.content.name, belts: item.content.ranks.map((b) => ({ key: b.key, name: b.name, color: b.color ?? '', classes: String(b.classes), days: String(b.days) })) };
}
const whole = (s: string): number | null => /^(0|[1-9][0-9]{0,3})$/.test(s.trim()) ? Number(s.trim()) : null;
/** The chart for the command, or null while it is not acceptable. */
export function chartContent(form: ChartForm): OrganizationRankChartContent | null {
  const ranks = form.belts.map((b) => ({ key: b.key, name: b.name.trim(), color: b.color.trim() ? b.color.trim() : null, classes: whole(b.classes), days: whole(b.days) }));
  if (ranks.some((r) => r.classes === null || r.days === null)) return null;
  try { return validateOrganizationRankChartContent({ name: form.name.trim(), ranks }); } catch { return null; }
}
/** Move a belt one place up (-1) or down (+1); the first cannot go up nor the last down. */
export function moveBelt(belts: readonly BeltRow[], index: number, by: -1 | 1): BeltRow[] {
  const to = index + by, out = [...belts];
  if (to < 0 || to >= out.length) return out;
  [out[index], out[to]] = [out[to]!, out[index]!];
  return out;
}

export function RankChartSummary({ item }: { item: OrganizationCrmRankChartItem }): React.ReactElement {
  return <p className={styles.meta} data-testid="organization-rank-chart-belts">
    {item.content.ranks.map((b) => <span key={b.key} style={b.color ? { borderLeft: `0.75em solid ${b.color}`, paddingLeft: '0.3em', marginRight: '0.6em' } : { marginRight: '0.6em' }}>{b.name}</span>)}
  </p>;
}

/** Write or change a group belt chart. A new one also chooses Locked or Starting point and its locations. */
export function RankChartEditorPanel({ t, crm, item, busy, onCommand, onDone }: {
  t: T; crm: OrganizationCrm; item: OrganizationCrmRankChartItem | null; busy: boolean;
  onCommand?: ((input: OrganizationCrmCommand, label: string) => Promise<boolean>) | undefined; onDone: () => void;
}): React.ReactElement {
  const [form, setForm] = useState<ChartForm>(() => chartForm(item));
  const [mode, setMode] = useState<OrganizationCrmMode>('LOCKED');
  const [later, setLater] = useState(true);
  const [schoolIds, setSchoolIds] = useState<readonly string[]>(crm.locations.map((l) => l.schoolId));
  const [invalid, setInvalid] = useState(false);
  const setBelt = (i: number, patch: Partial<BeltRow>) => setForm((f) => ({ ...f, belts: f.belts.map((b, j) => j === i ? { ...b, ...patch } : b) }));
  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const content = chartContent(form);
    if (!content || (!item && !schoolIds.length)) { setInvalid(true); return; }
    setInvalid(false);
    const input: OrganizationCrmCommand = item
      ? { operation: 'UPDATE', itemId: item.itemId, expectedRevision: item.revision, content }
      : { operation: 'CREATE', kind: 'RANK_CHART', mode, sendToNewLocations: later, content, schoolIds: schoolIds.length === crm.locations.length ? 'ALL' : [...schoolIds] };
    void onCommand?.(input, content.name).then((ok) => { if (ok) onDone(); });
  };
  const n = form.belts.length;
  return <form className={styles.settingsForm} onSubmit={submit} data-testid="organization-rank-chart-form" aria-label={item ? `${t('edit')}: ${item.name}` : t('addRankChart')}>
    <label className={styles.field} data-wide="true">{t('rankChartName')}<input name="rank-chart-name" value={form.name} maxLength={ORGANIZATION_RANK_CHART_NAME_MAX} required disabled={busy}
      onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}/></label>
    <fieldset className={styles.field} data-wide="true"><legend>{t('rankBelts')}</legend>
      <ol data-testid="organization-rank-chart-belt-list">
        {form.belts.map((b, i) => <li key={b.key} data-testid="organization-rank-chart-belt">
          <label>{t('beltName')} <input name={`belt-name-${i}`} value={b.name} maxLength={ORGANIZATION_RANK_CHART_NAME_MAX} required disabled={busy} onChange={(e) => setBelt(i, { name: e.target.value })}/></label>
          {' '}<label>{t('beltColor')} <input name={`belt-color-${i}`} value={b.color} placeholder="#RRGGBB" maxLength={7} disabled={busy} onChange={(e) => setBelt(i, { color: e.target.value })}/></label>
          {' '}<label>{t('beltClasses')} <input name={`belt-classes-${i}`} value={b.classes} inputMode="numeric" maxLength={4} disabled={busy} onChange={(e) => setBelt(i, { classes: e.target.value })}/></label>
          {' '}<label>{t('beltDays')} <input name={`belt-days-${i}`} value={b.days} inputMode="numeric" maxLength={4} disabled={busy} onChange={(e) => setBelt(i, { days: e.target.value })}/></label>
          {' '}<button type="button" className={styles.secondary} disabled={busy || i === 0} aria-label={`${t('moveUp')}: ${b.name || i + 1}`}
            onClick={() => setForm((f) => ({ ...f, belts: moveBelt(f.belts, i, -1) }))}>↑</button>
          <button type="button" className={styles.secondary} disabled={busy || i === n - 1} aria-label={`${t('moveDown')}: ${b.name || i + 1}`}
            onClick={() => setForm((f) => ({ ...f, belts: moveBelt(f.belts, i, 1) }))}>↓</button>
          <button type="button" className={styles.secondary} disabled={busy || n === 1} aria-label={`${t('removeBelt')}: ${b.name || i + 1}`}
            onClick={() => setForm((f) => ({ ...f, belts: f.belts.filter((_, j) => j !== i) }))}>{t('removeBelt')}</button>
        </li>)}
      </ol>
      <div><button type="button" className={styles.secondary} disabled={busy || n >= ORGANIZATION_RANK_CHART_MAX_BELTS}
        onClick={() => setForm((f) => ({ ...f, belts: [...f.belts, emptyBelt()] }))}>{t('addBelt')}</button></div>
    </fieldset>
    {item ? null : <>
      <fieldset className={styles.field} data-wide="true"><legend>{t('mode')}</legend>
        {(['LOCKED', 'STARTING_POINT'] as const).map((m) => <label key={m}><input type="radio" name="rank-chart-mode" value={m} checked={mode === m} disabled={busy} onChange={() => setMode(m)}/>
          {' '}<strong>{t(m === 'LOCKED' ? 'locked' : 'starting')}</strong> <span className={styles.meta}>{t(m === 'LOCKED' ? 'rankLockedHelp' : 'rankStartingHelp')}</span></label>)}
      </fieldset>
      <fieldset className={styles.field} data-wide="true"><legend>{t('sendTo')}</legend>
        {crm.locations.map((l) => <label key={l.schoolId}><input type="checkbox" checked={schoolIds.includes(l.schoolId)} disabled={busy}
          onChange={() => setSchoolIds((s) => s.includes(l.schoolId) ? s.filter((x) => x !== l.schoolId) : [...s, l.schoolId])}/> {l.name}</label>)}
        <label><input type="checkbox" name="rankChartSendToNewLocations" checked={later} disabled={busy} onChange={(e) => setLater(e.target.checked)}/> {t('newLocations')}</label>
      </fieldset>
    </>}
    <p className={styles.meta}>{t('rankRemoveNote', { classes: ORGANIZATION_RANK_CHART_CLASSES_MAX, days: ORGANIZATION_RANK_CHART_DAYS_MAX })}</p>
    {invalid ? <p className={styles.meta} role="alert">{t('rankCheck')}</p> : null}
    <div className={styles.actions} data-wide="true">
      <button type="submit" className={styles.primary} disabled={busy}>{busy ? t('saving') : t('save')}</button>
      <button type="button" className={styles.secondary} disabled={busy} onClick={onDone}>{t('cancel')}</button>
    </div>
  </form>;
}
