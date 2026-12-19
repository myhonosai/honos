'use client';
import { LocationChanges } from '../location-changes/location-changes';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  OrganizationCrm, OrganizationCrmAgreementItem, OrganizationCrmCommand, OrganizationCrmCommandResult, OrganizationCrmItem, OrganizationCrmMode, OrganizationCrmPlanItem, OrganizationCrmRankChartItem, OrganizationCrmSopItem,
  OrganizationCrmBrandKitItem, OrganizationCrmTemplateItem, OrganizationCrmDesignItem, OrganizationCrmAiTrainingItem, OrganizationCrmAiSettingsItem,
  OrganizationCrmProgramItem, OrganizationProgramContent, OrganizationCrmMonthlyGoalsItem, OrganizationSopProgress,
} from '@hon/contracts';
import { useLocale } from '../localization/provider';
import { useOrganizationLayer } from '../organization-shell/context';
import { useSchoolShell } from '../school-shell/context';
import { concealShellPrivateNow, onShellPrivacyEvent } from '../school-shell/privacy';
import { HON_SCHOOL_CONTEXT_CHANGED_EVENT, HON_SESSION_INVALIDATED_EVENT } from '../session-invalidation';
import { OrganizationCrmError, organizationCrmApi, organizationSopApi, type OrganizationCrmApi, type OrganizationSopApi } from './http';
import { organizationCrmText, type OrganizationCrmKey } from './copy';
import { PlanEditorPanel, PlanSummary } from './plans';
import { AgreementEditorPanel, AgreementSummary } from './agreement';
import { RankChartEditorPanel, RankChartSummary } from './rank-chart';
import { OrganizationStaffSection } from './staff';
import { OrganizationTransfersSection } from './transfers';
import { OrganizationPeopleSection } from './people';
import { OrganizationCalendarSection } from './calendar';
import { OrganizationLocationSettings } from './location-settings';
import { OrganizationSopProgressSection, SopEditorPanel, SopSummary } from './sop';
import { MonthlyGoalsEditorPanel, MonthlyGoalsSummary } from './goals';
import { AnnouncementEditorPanel, AnnouncementSummary, BrandKitEditorPanel, BrandKitSummary, TemplateEditorPanel, TemplateSummary } from './marketing';
import { DesignEditorPanel, DesignSummary, SocialPostEditorPanel, SocialPostSummary, type SourceDesign } from './social';
import { AiSettingsEditorPanel, AiSettingsSummary, AiTrainingEditorPanel, AiTrainingSummary, LeadFormEditorPanel, LeadFormSummary } from './ai';
import { loadDesigns } from '../design-editor/http';
import { schoolShellHref, SCHOOL_SHELL_NAV } from '../school-shell/catalog';
import { ReportsError, schoolReportsApi, type SchoolReportsApi } from '../school-reports/http';
import { LocationsSideBySide, OrganizationTodoList, organizationTodos, type DashboardReport, type OrganizationArea } from './dashboard';
import styles from '../school-calendar/school-calendar.module.css';

/**
 * Organization CRM (0746): the level over a group's School CRMs, for the owner of the whole group. Shows the locations and the
 * group program library; each program goes to locations as Locked or Starting point. The page decides nothing on its own: every
 * change is one protected command and the page reads the library again after each answer.
 */
type T = (key: OrganizationCrmKey, vars?: Record<string, string | number>) => string;
const AREA_TITLE: Record<OrganizationArea, OrganizationCrmKey> = {
  dashboard: 'areaDashboard', calendar: 'areaCalendar', locations: 'areaLocations', people: 'areaPeople', leads: 'areaLeads', staff: 'areaStaff', programs: 'areaPrograms', policies: 'areaPolicies', marketing: 'areaMarketing', ai: 'areaAi', settings: 'areaSettings',
};
export type OrganizationCrmRead = Readonly<{ state: 'LOADING' | 'DENIED' | 'UNAVAILABLE' | 'NO_SCHOOL' } | { state: 'READY'; crm: OrganizationCrm }>;
export type ProgramForm = Readonly<{
  itemId: string | null; revision: number | null; name: string; description: string; minText: string; maxText: string;
  mode: OrganizationCrmMode; sendToNewLocations: boolean; schoolIds: readonly string[];
}>;

const years = (months: number | null) => months === null ? '' : months % 12 === 0 ? String(months / 12) : (Math.round(months / 1.2) / 10).toString();
export function newProgramForm(crm: OrganizationCrm): ProgramForm {
  return { itemId: null, revision: null, name: '', description: '', minText: '', maxText: '', mode: 'STARTING_POINT', sendToNewLocations: true,
    schoolIds: crm.locations.map((l) => l.schoolId) };
}
export function editProgramForm(item: OrganizationCrmProgramItem): ProgramForm {
  return { itemId: item.itemId, revision: item.revision, name: item.content.name, description: item.content.description ?? '',
    minText: years(item.content.minimumAgeMonths), maxText: years(item.content.maximumAgeMonths), mode: item.mode,
    sendToNewLocations: item.sendToNewLocations, schoolIds: [] };
}
/** The content for a form, or null while a field is not acceptable; an untouched non-whole-year age keeps its stored months. */
export function programContent(f: ProgramForm, original?: OrganizationProgramContent): OrganizationProgramContent | null {
  const months = (text: string, stored: number | null | undefined): number | null | undefined => {
    const v = text.trim();
    if (stored !== undefined && v === years(stored)) return stored;
    if (!v) return null;
    if (!/^\d{1,2}$/.test(v)) return undefined;
    return Number(v) * 12;
  };
  const name = f.name.trim();
  const min = months(f.minText, original?.minimumAgeMonths), max = months(f.maxText, original?.maximumAgeMonths);
  if (!name || name.length > 140 || f.description.length > 2000 || min === undefined || max === undefined || (min !== null && max !== null && max < min)) return null;
  return { name, description: f.description.trim() || null, minimumAgeMonths: min, maximumAgeMonths: max };
}
/** One line per location about what a command did there. */
export function resultLines(t: T, crm: OrganizationCrm, result: OrganizationCrmCommandResult): string[] {
  const names = new Map(crm.locations.map((l) => [l.schoolId, l.name]));
  return result.locations.map((r) => `${names.get(r.schoolId) ?? r.schoolId}: ${t(`result${r.result}` as OrganizationCrmKey)}`
    + (r.reason ? ` (${t(`reason${r.reason}` as OrganizationCrmKey)})` : ''));
}

export type OrganizationCrmViewProps = Readonly<{
  t: T; read: OrganizationCrmRead; busy: boolean; message?: Readonly<{ text: string; lines?: readonly string[]; error?: boolean }> | null;
  onRetry?: () => void; onCommand?: (input: OrganizationCrmCommand, label: string) => Promise<boolean>; reportsHref?: string | undefined;
  initialForm?: ProgramForm | null; initialStopping?: OrganizationCrmItem | null; initialSending?: OrganizationCrmItem | null;
  initialPlanEdit?: { item: OrganizationCrmPlanItem | null } | null;
  initialAgreementEdit?: { item: OrganizationCrmAgreementItem | null } | null;
  initialRankChartEdit?: { item: OrganizationCrmRankChartItem | null } | null;
  initialSopEdit?: { item: OrganizationCrmSopItem | null } | null;
  initialBrandEdit?: { item: OrganizationCrmBrandKitItem | null } | null;
  initialTemplateEdit?: { item: OrganizationCrmTemplateItem | null } | null;
  initialAnnouncementEdit?: boolean;
  initialSocialEdit?: boolean; initialDesignEdit?: boolean;
  initialAiTrainingEdit?: { item: OrganizationCrmAiTrainingItem | null } | null;
  initialAiSettingsEdit?: { item: OrganizationCrmAiSettingsItem | null } | null;
  initialLeadFormEdit?: boolean;
  /** 0767: the goals editor open (tests), and the language month names use. */
  initialGoalsEdit?: { item: OrganizationCrmMonthlyGoalsItem | null } | null; language?: string;
  /** 0753: active designs at the current location, the sources a design share can copy from (null while loading or unreadable). */
  sourceDesigns?: readonly SourceDesign[] | null; sourceSchoolId?: string | null;
  staffSlot?: React.ReactNode; sopProgressSlot?: React.ReactNode; transferSlot?: React.ReactNode;
  /** One page of the Organization CRM (owner 2026-12-09); absent shows every section (one long page, the 0746 layout). */
  area?: OrganizationArea; dashboardSlot?: React.ReactNode; peopleSlot?: React.ReactNode; calendarSlot?: React.ReactNode;
  /** Settings (owner 2026-12-09): per-location settings with the location picked right here. */
  settingsSlot?: React.ReactNode;
}>;

export function OrganizationCrmView(p: OrganizationCrmViewProps): React.ReactElement {
  const { t, read } = p;
  const [form, setForm] = useState<ProgramForm | null>(p.initialForm ?? null);
  const [stopping, setStopping] = useState<OrganizationCrmItem | null>(p.initialStopping ?? null);
  const [sending, setSending] = useState<{ item: OrganizationCrmItem; schoolIds: readonly string[] } | null>(p.initialSending ? { item: p.initialSending, schoolIds: [] } : null);
  const [invalid, setInvalid] = useState(false);
  const [planEdit, setPlanEdit] = useState<{ item: OrganizationCrmPlanItem | null } | null>(p.initialPlanEdit ?? null);
  const [agreementEdit, setAgreementEdit] = useState<{ item: OrganizationCrmAgreementItem | null } | null>(p.initialAgreementEdit ?? null);
  const [chartEdit, setChartEdit] = useState<{ item: OrganizationCrmRankChartItem | null } | null>(p.initialRankChartEdit ?? null);
  const [sopEdit, setSopEdit] = useState<{ item: OrganizationCrmSopItem | null } | null>(p.initialSopEdit ?? null);
  const [brandEdit, setBrandEdit] = useState<{ item: OrganizationCrmBrandKitItem | null } | null>(p.initialBrandEdit ?? null);
  const [templateEdit, setTemplateEdit] = useState<{ item: OrganizationCrmTemplateItem | null } | null>(p.initialTemplateEdit ?? null);
  const [announcementEdit, setAnnouncementEdit] = useState(p.initialAnnouncementEdit ?? false);
  const [goalsEdit, setGoalsEdit] = useState<{ item: OrganizationCrmMonthlyGoalsItem | null } | null>(p.initialGoalsEdit ?? null);
  const [socialEdit, setSocialEdit] = useState(p.initialSocialEdit ?? false);
  const [designEdit, setDesignEdit] = useState(p.initialDesignEdit ?? false);
  const [aiTrainingEdit, setAiTrainingEdit] = useState<{ item: OrganizationCrmAiTrainingItem | null } | null>(p.initialAiTrainingEdit ?? null);
  const [aiSettingsEdit, setAiSettingsEdit] = useState<{ item: OrganizationCrmAiSettingsItem | null } | null>(p.initialAiSettingsEdit ?? null);
  const [leadFormEdit, setLeadFormEdit] = useState(p.initialLeadFormEdit ?? false);
  const area = p.area, show = (a: OrganizationArea) => !area || area === a;
  const header = <><h1 className={styles.title ?? undefined}>{area ? t(AREA_TITLE[area]) : t('title')}</h1></>;
  if (read.state !== 'READY') {
    const key: OrganizationCrmKey = read.state === 'LOADING' ? 'loading' : read.state === 'DENIED' ? 'denied' : read.state === 'NO_SCHOOL' ? 'noSchool' : 'unavailable';
    return <section data-testid="organization-crm">{header}<div className={styles.notice} role={read.state === 'LOADING' ? 'status' : 'alert'} data-testid="organization-crm-state">
      <p>{t(key)}</p>{read.state === 'UNAVAILABLE' ? <div><button type="button" className={styles.secondary} onClick={p.onRetry}>{t('retry')}</button></div> : null}</div></section>;
  }
  const crm = read.crm;
  const names = new Map(crm.locations.map((l) => [l.schoolId, l.name]));
  const set = (patch: Partial<ProgramForm>) => setForm((f) => f ? { ...f, ...patch } : f);
  const toggle = (list: readonly string[], schoolId: string) => list.includes(schoolId) ? list.filter((s) => s !== schoolId) : [...list, schoolId];
  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!form) return;
    const found = form.itemId ? crm.items.find((i) => i.itemId === form.itemId) : undefined;
    const original = found?.kind === 'PROGRAM' ? found.content : undefined;
    const content = programContent(form, original);
    if (!content) { setInvalid(true); return; }
    setInvalid(false);
    const allChosen = form.schoolIds.length === crm.locations.length;
    const input: OrganizationCrmCommand = form.itemId && form.revision
      ? { operation: 'UPDATE', itemId: form.itemId, expectedRevision: form.revision, content }
      : { operation: 'CREATE', kind: 'PROGRAM', mode: form.mode, sendToNewLocations: form.sendToNewLocations, content, schoolIds: allChosen ? 'ALL' : [...form.schoolIds] };
    void p.onCommand?.(input, content.name).then((ok) => { if (ok) setForm(null); });
  };
  const programForm = (f: ProgramForm) => <form className={styles.settingsForm} onSubmit={submit} data-testid="organization-program-form" aria-label={f.itemId ? `${t('edit')}: ${f.name}` : t('add')}>
    <label className={styles.field} data-wide="true">{t('name')}<input value={f.name} maxLength={140} required disabled={p.busy} onChange={(e) => set({ name: e.target.value })}/></label>
    <label className={styles.field} data-wide="true">{t('description')}<textarea value={f.description} maxLength={2000} rows={2} disabled={p.busy} onChange={(e) => set({ description: e.target.value })}/></label>
    <label className={styles.field}>{t('minAge')}<input value={f.minText} inputMode="numeric" maxLength={4} disabled={p.busy} onChange={(e) => set({ minText: e.target.value })}/></label>
    <label className={styles.field}>{t('maxAge')}<input value={f.maxText} inputMode="numeric" maxLength={4} disabled={p.busy} onChange={(e) => set({ maxText: e.target.value })}/></label>
    {f.itemId ? null : <>
      <fieldset className={styles.field} data-wide="true"><legend>{t('mode')}</legend>
        {(['STARTING_POINT', 'LOCKED'] as const).map((m) => <label key={m}><input type="radio" name="mode" value={m} checked={f.mode === m} disabled={p.busy} onChange={() => set({ mode: m })}/>
          {' '}<strong>{t(m === 'LOCKED' ? 'locked' : 'starting')}</strong> <span className={styles.meta}>{t(m === 'LOCKED' ? 'lockedHelp' : 'startingHelp')}</span></label>)}
      </fieldset>
      <fieldset className={styles.field} data-wide="true"><legend>{t('sendTo')}</legend>
        {crm.locations.map((l) => <label key={l.schoolId}><input type="checkbox" checked={f.schoolIds.includes(l.schoolId)} disabled={p.busy}
          onChange={() => set({ schoolIds: toggle(f.schoolIds, l.schoolId) })}/> {l.name}</label>)}
        <label><input type="checkbox" name="sendToNewLocations" checked={f.sendToNewLocations} disabled={p.busy} onChange={(e) => set({ sendToNewLocations: e.target.checked })}/> {t('newLocations')}</label>
      </fieldset>
    </>}
    {invalid ? <p className={styles.meta} role="alert">{t('check')}</p> : null}
    <div className={styles.actions} data-wide="true">
      <button type="submit" className={styles.primary} disabled={p.busy}>{p.busy ? t('saving') : t('save')}</button>
      <button type="button" className={styles.secondary} disabled={p.busy} onClick={() => { setForm(null); setInvalid(false); }}>{t('cancel')}</button>
    </div>
  </form>;
  const ages = (c: OrganizationProgramContent) => [c.minimumAgeMonths, c.maximumAgeMonths].some((m) => m !== null)
    ? `${years(c.minimumAgeMonths) || '0'}–${years(c.maximumAgeMonths) || '∞'}` : '';
  const editing = form !== null || planEdit !== null || agreementEdit !== null || chartEdit !== null || sopEdit !== null || brandEdit !== null || templateEdit !== null || announcementEdit || socialEdit || designEdit
    || aiTrainingEdit !== null || aiSettingsEdit !== null || leadFormEdit || goalsEdit !== null;
  const row = (item: OrganizationCrmItem) => {
    const testid = item.kind === 'PROGRAM' ? 'organization-program' : item.kind === 'MEMBERSHIP_PLAN' ? 'organization-plan'
      : item.kind === 'RANK_CHART' ? 'organization-rank-chart' : item.kind === 'SOP' ? 'organization-sop' : item.kind === 'BRAND_KIT' ? 'organization-brand-kit'
      : item.kind === 'MESSAGE_TEMPLATE' ? 'organization-template' : item.kind === 'ANNOUNCEMENT' ? 'organization-announcement'
      : item.kind === 'SOCIAL_POST' ? 'organization-social-post' : item.kind === 'CREATIVE_DESIGN' ? 'organization-design'
      : item.kind === 'AI_TRAINING' ? 'organization-ai-training' : item.kind === 'AI_REPLY_SETTINGS' ? 'organization-ai-settings' : item.kind === 'LEAD_FORM' ? 'organization-lead-form' : item.kind === 'MONTHLY_GOALS' ? 'organization-goals' : 'organization-agreement';
    if (item.kind === 'PROGRAM' && form?.itemId === item.itemId) return <li key={item.itemId} className={styles.settingsRow} data-testid={testid}>{programForm(form)}</li>;
    if (item.kind === 'MEMBERSHIP_PLAN' && planEdit?.item?.itemId === item.itemId) return <li key={item.itemId} className={styles.settingsRow} data-testid={testid}>
      <PlanEditorPanel t={t} crm={crm} item={item} busy={p.busy} onCommand={p.onCommand} onDone={() => setPlanEdit(null)}/></li>;
    if (item.kind === 'MEMBERSHIP_AGREEMENT' && agreementEdit?.item?.itemId === item.itemId) return <li key={item.itemId} className={styles.settingsRow} data-testid={testid}>
      <AgreementEditorPanel t={t} crm={crm} item={item} busy={p.busy} onCommand={p.onCommand} onDone={() => setAgreementEdit(null)}/></li>;
    if (item.kind === 'RANK_CHART' && chartEdit?.item?.itemId === item.itemId) return <li key={item.itemId} className={styles.settingsRow} data-testid={testid}>
      <RankChartEditorPanel t={t} crm={crm} item={item} busy={p.busy} onCommand={p.onCommand} onDone={() => setChartEdit(null)}/></li>;
    if (item.kind === 'SOP' && sopEdit?.item?.itemId === item.itemId) return <li key={item.itemId} className={styles.settingsRow} data-testid={testid}>
      <SopEditorPanel t={t} crm={crm} item={item} busy={p.busy} onCommand={p.onCommand} onDone={() => setSopEdit(null)}/></li>;
    if (item.kind === 'BRAND_KIT' && brandEdit?.item?.itemId === item.itemId) return <li key={item.itemId} className={styles.settingsRow} data-testid={testid}>
      <BrandKitEditorPanel t={t} crm={crm} item={item} busy={p.busy} onCommand={p.onCommand} onDone={() => setBrandEdit(null)}/></li>;
    if (item.kind === 'MESSAGE_TEMPLATE' && templateEdit?.item?.itemId === item.itemId) return <li key={item.itemId} className={styles.settingsRow} data-testid={testid}>
      <TemplateEditorPanel t={t} crm={crm} item={item} busy={p.busy} onCommand={p.onCommand} onDone={() => setTemplateEdit(null)}/></li>;
    if (item.kind === 'AI_TRAINING' && aiTrainingEdit?.item?.itemId === item.itemId) return <li key={item.itemId} className={styles.settingsRow} data-testid={testid}>
      <AiTrainingEditorPanel t={t} crm={crm} item={item} busy={p.busy} onCommand={p.onCommand} onDone={() => setAiTrainingEdit(null)}/></li>;
    if (item.kind === 'AI_REPLY_SETTINGS' && aiSettingsEdit?.item?.itemId === item.itemId) return <li key={item.itemId} className={styles.settingsRow} data-testid={testid}>
      <AiSettingsEditorPanel t={t} crm={crm} item={item} busy={p.busy} onCommand={p.onCommand} onDone={() => setAiSettingsEdit(null)}/></li>;
    if (item.kind === 'MONTHLY_GOALS' && goalsEdit?.item?.itemId === item.itemId) return <li key={item.itemId} className={styles.settingsRow} data-testid={testid}>
      <MonthlyGoalsEditorPanel t={t} crm={crm} item={item} busy={p.busy} onCommand={p.onCommand} onDone={() => setGoalsEdit(null)} language={p.language ?? 'en'}/></li>;
    const delivered = new Map(item.deliveries.map((d) => [d.schoolId, d]));
    const notSent = crm.locations.filter((l) => !delivered.has(l.schoolId));
    const live = item.status === 'ACTIVE';
    return <li key={item.itemId} className={styles.settingsRow} data-testid={testid} data-mode={item.mode} data-status={item.status}>
      <div><strong>{item.name}</strong> <span className={styles.meta}>· {t(item.mode === 'LOCKED' ? 'locked' : 'starting')} · {t('version', { n: item.contentVersion })}
        {live ? '' : ` · ${t('stopped')}`}</span>
        {(item.kind === 'PROGRAM' || item.kind === 'MEMBERSHIP_PLAN') && item.content.description ? <p className={styles.meta}>{item.content.description}</p> : null}
        {item.kind === 'PROGRAM' && ages(item.content) ? <p className={styles.meta}>{ages(item.content)}</p> : null}
        {item.kind === 'MEMBERSHIP_PLAN' ? <PlanSummary item={item} crm={crm}/> : null}
        {item.kind === 'MEMBERSHIP_AGREEMENT' ? <AgreementSummary item={item}/> : null}
        {item.kind === 'RANK_CHART' ? <RankChartSummary item={item}/> : null}
        {item.kind === 'SOP' ? <SopSummary item={item}/> : null}
        {item.kind === 'BRAND_KIT' ? <BrandKitSummary t={t} item={item}/> : null}
        {item.kind === 'MESSAGE_TEMPLATE' ? <TemplateSummary t={t} item={item}/> : null}
        {item.kind === 'ANNOUNCEMENT' ? <AnnouncementSummary t={t} item={item}/> : null}
        {item.kind === 'SOCIAL_POST' ? <SocialPostSummary t={t} item={item}/> : null}
        {item.kind === 'CREATIVE_DESIGN' ? <DesignSummary t={t} item={item}/> : null}
        {item.kind === 'AI_TRAINING' ? <AiTrainingSummary t={t} item={item}/> : null}
        {item.kind === 'AI_REPLY_SETTINGS' ? <AiSettingsSummary t={t} item={item}/> : null}
        {item.kind === 'LEAD_FORM' ? <LeadFormSummary t={t} item={item}/> : null}
        {item.kind === 'MONTHLY_GOALS' ? <MonthlyGoalsSummary t={t} item={item} language={p.language ?? 'en'}/> : null}
        <ul className={styles.meta} data-testid="organization-program-locations">
          {crm.locations.map((l) => { const d = delivered.get(l.schoolId);
            return <li key={l.schoolId} data-state={d?.state ?? 'NOT_SENT'}>{l.name}: {d ? t(`state${d.state}` as OrganizationCrmKey) : t('notSent')}</li>; })}
          {item.deliveries.filter((d) => !names.has(d.schoolId)).map((d) => <li key={d.schoolId} data-state={d.state}>{d.schoolId}: {t(`state${d.state}` as OrganizationCrmKey)}</li>)}
        </ul>
        {sending?.item.itemId === item.itemId ? <form className={styles.settingsForm} data-testid="organization-program-send" aria-label={`${t('sendMore')}: ${item.name}`}
          onSubmit={(e) => { e.preventDefault(); if (!sending.schoolIds.length) return;
            void p.onCommand?.({ operation: 'SEND', itemId: item.itemId, expectedRevision: item.revision, schoolIds: [...sending.schoolIds] }, item.name).then((ok) => { if (ok) setSending(null); }); }}>
          {notSent.map((l) => <label key={l.schoolId}><input type="checkbox" checked={sending.schoolIds.includes(l.schoolId)} disabled={p.busy}
            onChange={() => setSending({ item, schoolIds: toggle(sending.schoolIds, l.schoolId) })}/> {l.name}</label>)}
          <div className={styles.actions}><button type="submit" className={styles.primary} disabled={p.busy || !sending.schoolIds.length}>{t('sendMore')}</button>
            <button type="button" className={styles.secondary} disabled={p.busy} onClick={() => setSending(null)}>{t('cancel')}</button></div>
        </form> : null}
      </div>
      {live ? <div className={styles.actions}>
        {item.kind === 'CREATIVE_DESIGN' ? <button type="button" className={styles.secondary} disabled={p.busy || editing}
          onClick={() => { void p.onCommand?.({ operation: 'UPDATE', itemId: item.itemId, expectedRevision: item.revision,
            content: { sourceSchoolId: item.content.sourceSchoolId, sourceDesignId: item.content.sourceDesignId } }, item.name); }}
          aria-label={`${t('designRefresh')}: ${item.name}`}>{t('designRefresh')}</button>
        : item.kind === 'ANNOUNCEMENT' || item.kind === 'SOCIAL_POST' || item.kind === 'LEAD_FORM' ? null : <button type="button" className={styles.secondary} disabled={p.busy || editing}
          onClick={() => { if (item.kind === 'PROGRAM') { setForm(editProgramForm(item)); setInvalid(false); } else if (item.kind === 'MEMBERSHIP_PLAN') setPlanEdit({ item }); else if (item.kind === 'RANK_CHART') setChartEdit({ item }); else if (item.kind === 'SOP') setSopEdit({ item });
            else if (item.kind === 'BRAND_KIT') setBrandEdit({ item }); else if (item.kind === 'MESSAGE_TEMPLATE') setTemplateEdit({ item }); else if (item.kind === 'MEMBERSHIP_AGREEMENT') setAgreementEdit({ item });
            else if (item.kind === 'AI_TRAINING') setAiTrainingEdit({ item }); else if (item.kind === 'AI_REPLY_SETTINGS') setAiSettingsEdit({ item }); else if (item.kind === 'MONTHLY_GOALS') setGoalsEdit({ item }); }}
          aria-label={`${t('edit')}: ${item.name}`}>{t('edit')}</button>}
        {notSent.length ? <button type="button" className={styles.secondary} disabled={p.busy} onClick={() => setSending({ item, schoolIds: notSent.map((l) => l.schoolId) })}
          aria-label={`${t('sendMore')}: ${item.name}`}>{t('sendMore')}</button> : null}
        <button type="button" className={styles.secondary} disabled={p.busy} onClick={() => setStopping(item)} aria-label={`${t('stop')}: ${item.name}`}>{t('stop')}</button>
      </div> : null}
    </li>;
  };
  const programItems = crm.items.filter((i) => i.kind === 'PROGRAM'), planItems = crm.items.filter((i) => i.kind === 'MEMBERSHIP_PLAN');
  const agreementItems = crm.items.filter((i) => i.kind === 'MEMBERSHIP_AGREEMENT');
  const liveAgreement = agreementItems.some((i) => i.status === 'ACTIVE');
  const chartItems = crm.items.filter((i) => i.kind === 'RANK_CHART'), sopItems = crm.items.filter((i) => i.kind === 'SOP');
  const brandItems = crm.items.filter((i) => i.kind === 'BRAND_KIT'), liveBrand = brandItems.some((i) => i.status === 'ACTIVE');
  const templateItems = crm.items.filter((i) => i.kind === 'MESSAGE_TEMPLATE'), announcementItems = crm.items.filter((i) => i.kind === 'ANNOUNCEMENT');
  const aiTrainingItems = crm.items.filter((i) => i.kind === 'AI_TRAINING'), aiSettingsItems = crm.items.filter((i) => i.kind === 'AI_REPLY_SETTINGS');
  const liveAiSettings = aiSettingsItems.some((i) => i.status === 'ACTIVE'), leadFormItems = crm.items.filter((i) => i.kind === 'LEAD_FORM');
  const goalItems = crm.items.filter((i) => i.kind === 'MONTHLY_GOALS');
  const socialItems = crm.items.filter((i) => i.kind === 'SOCIAL_POST'), designItems = crm.items.filter((i): i is OrganizationCrmDesignItem => i.kind === 'CREATIVE_DESIGN');
  return <section data-testid="organization-crm">
    {header}
    {show('dashboard') ? <p className={styles.intro}>{t('intro', { org: crm.organizationName })}</p> : null}
    {show('dashboard') ? <p className={styles.meta}><a href="/staff/settings/ai-assistants" data-testid="organization-assistants-link">{t('assistantsLink')}</a></p> : null}
    {p.message ? <div className={styles.notice} role={p.message.error ? 'alert' : 'status'} data-testid="organization-crm-message"><p>{p.message.text}</p>
      {p.message.lines?.length ? <ul>{p.message.lines.map((l) => <li key={l}>{l}</li>)}</ul> : null}</div> : null}
    {p.dashboardSlot && show('dashboard') ? p.dashboardSlot : null}
    {show('locations') ? <div className={styles.settingsSection} data-testid="organization-locations">
      <h2>{t('locations')}</h2>
      <ul className={styles.settingsList}>{crm.locations.map((l) => <li key={l.schoolId} className={styles.settingsRow}>{area === 'locations'
        ? <><strong>{l.name}</strong> <small className={styles.meta}>{t('locationTimezone', { zone: l.timezone })}</small>{' '}
          <a href={schoolShellHref(SCHOOL_SHELL_NAV[0]!.routes[0]!, { organizationId: crm.organizationId, schoolId: l.schoolId })}>{t('locationOpen')}</a></> : l.name}</li>)}</ul>
      {area === 'locations' ? <p className={styles.meta}>{t('locationsHqNote')}</p> : null}
      {p.reportsHref ? <p><a href={p.reportsHref}>{t('allReports')}</a></p> : null}
    </div> : null}
    {show('dashboard') ? <div className={styles.settingsSection} data-testid="organization-monthly-goals">
      <h2>{t('monthlyGoals')}</h2>
      <p className={styles.intro}>{t('monthlyGoalsIntro')}</p>
      {goalItems.length ? <ul className={styles.settingsList}>{goalItems.map(row)}</ul> : <p className={styles.notice}>{t('monthlyGoalsNone')}</p>}
      {goalsEdit && !goalsEdit.item ? <MonthlyGoalsEditorPanel t={t} crm={crm} item={null} busy={p.busy} onCommand={p.onCommand} onDone={() => setGoalsEdit(null)} language={p.language ?? 'en'}/>
        : <div><button type="button" className={styles.primary} disabled={p.busy || editing} onClick={() => setGoalsEdit({ item: null })}>{t('addGoals')}</button></div>}
    </div> : null}
    {show('programs') ? <div className={styles.settingsSection} data-testid="organization-programs">
      <h2>{t('programs')}</h2>
      <p className={styles.intro}>{t('programsIntro')}</p>
      {stopping ? <div className={styles.notice} role="alertdialog" aria-label={t('stop')} data-testid="organization-program-stop-ask">
        <p>{t('stopAsk', { name: stopping.name })}</p>
        <div className={styles.actions}>
          <button type="button" className={styles.primary} disabled={p.busy} onClick={() => { const s = stopping;
            void p.onCommand?.({ operation: 'STOP', itemId: s.itemId, expectedRevision: s.revision }, s.name).then(() => setStopping(null)); }}>{t('stopYes')}</button>
          <button type="button" className={styles.secondary} disabled={p.busy} onClick={() => setStopping(null)}>{t('keep')}</button>
        </div></div> : null}
      {programItems.length ? <ul className={styles.settingsList}>{programItems.map(row)}</ul> : <p className={styles.notice}>{t('none')}</p>}
      {form && !form.itemId ? programForm(form)
        : <div><button type="button" className={styles.primary} disabled={p.busy || editing} onClick={() => { setForm(newProgramForm(crm)); setInvalid(false); }}>{t('add')}</button></div>}
    </div> : null}
    {show('programs') ? <div className={styles.settingsSection} data-testid="organization-plans">
      <h2>{t('plans')}</h2>
      <p className={styles.intro}>{t('plansIntro')}</p>
      {planItems.length ? <ul className={styles.settingsList}>{planItems.map(row)}</ul> : <p className={styles.notice}>{t('plansNone')}</p>}
      {planEdit && !planEdit.item ? <PlanEditorPanel t={t} crm={crm} item={null} busy={p.busy} onCommand={p.onCommand} onDone={() => setPlanEdit(null)}/>
        : <div><button type="button" className={styles.primary} disabled={p.busy || editing} onClick={() => setPlanEdit({ item: null })}>{t('addPlan')}</button></div>}
    </div> : null}
    {show('programs') ? <div className={styles.settingsSection} data-testid="organization-rank-charts">
      <h2>{t('rankCharts')}</h2>
      <p className={styles.intro}>{t('rankChartsIntro')}</p>
      {chartItems.length ? <ul className={styles.settingsList}>{chartItems.map(row)}</ul> : <p className={styles.notice}>{t('rankChartsNone')}</p>}
      {chartEdit && !chartEdit.item ? <RankChartEditorPanel t={t} crm={crm} item={null} busy={p.busy} onCommand={p.onCommand} onDone={() => setChartEdit(null)}/>
        : <div><button type="button" className={styles.primary} disabled={p.busy || editing} onClick={() => setChartEdit({ item: null })}>{t('addRankChart')}</button></div>}
    </div> : null}
    {show('policies') ? <div className={styles.settingsSection} data-testid="organization-agreements">
      <h2>{t('agreement')}</h2>
      <p className={styles.intro}>{t('agreementIntro')}</p>
      {agreementItems.length ? <ul className={styles.settingsList}>{agreementItems.map(row)}</ul> : <p className={styles.notice}>{t('agreementNone')}</p>}
      {agreementEdit && !agreementEdit.item ? <AgreementEditorPanel t={t} crm={crm} item={null} busy={p.busy} onCommand={p.onCommand} onDone={() => setAgreementEdit(null)}/>
        : liveAgreement ? null
        : <div><button type="button" className={styles.primary} disabled={p.busy || editing} onClick={() => setAgreementEdit({ item: null })}>{t('addAgreement')}</button></div>}
    </div> : null}
    {show('staff') ? p.staffSlot ?? null : null}
    {area === 'calendar' ? p.calendarSlot ?? null : null}
    {area === 'settings' ? p.settingsSlot ?? null : null}
    {area === 'people' || area === 'leads' ? p.peopleSlot ?? null : null}
    {show('people') ? p.transferSlot ?? null : null}
    {show('policies') ? <div className={styles.settingsSection} data-testid="organization-sops">
      <h2>{t('sops')}</h2>
      <p className={styles.intro}>{t('sopsIntro')}</p>
      {sopItems.length ? <ul className={styles.settingsList}>{sopItems.map(row)}</ul> : <p className={styles.notice}>{t('sopsNone')}</p>}
      {sopEdit && !sopEdit.item ? <SopEditorPanel t={t} crm={crm} item={null} busy={p.busy} onCommand={p.onCommand} onDone={() => setSopEdit(null)}/>
        : <div><button type="button" className={styles.primary} disabled={p.busy || editing} onClick={() => setSopEdit({ item: null })}>{t('addSop')}</button></div>}
    </div> : null}
    {show('policies') ? p.sopProgressSlot ?? null : null}
    {show('marketing') ? <div className={styles.settingsSection} data-testid="organization-brand-kits">
      <h2>{t('brandKit')}</h2>
      <p className={styles.intro}>{t('brandKitIntro')}</p>
      {brandItems.length ? <ul className={styles.settingsList}>{brandItems.map(row)}</ul> : <p className={styles.notice}>{t('brandKitNone')}</p>}
      {brandEdit && !brandEdit.item ? <BrandKitEditorPanel t={t} crm={crm} item={null} busy={p.busy} onCommand={p.onCommand} onDone={() => setBrandEdit(null)}/>
        : liveBrand ? null
        : <div><button type="button" className={styles.primary} disabled={p.busy || editing} onClick={() => setBrandEdit({ item: null })}>{t('addBrandKit')}</button></div>}
    </div> : null}
    {show('marketing') ? <div className={styles.settingsSection} data-testid="organization-templates">
      <h2>{t('templates')}</h2>
      <p className={styles.intro}>{t('templatesIntro')}</p>
      {templateItems.length ? <ul className={styles.settingsList}>{templateItems.map(row)}</ul> : <p className={styles.notice}>{t('templatesNone')}</p>}
      {templateEdit && !templateEdit.item ? <TemplateEditorPanel t={t} crm={crm} item={null} busy={p.busy} onCommand={p.onCommand} onDone={() => setTemplateEdit(null)}/>
        : <div><button type="button" className={styles.primary} disabled={p.busy || editing} onClick={() => setTemplateEdit({ item: null })}>{t('addTemplate')}</button></div>}
    </div> : null}
    {show('marketing') ? <div className={styles.settingsSection} data-testid="organization-announcements">
      <h2>{t('announcements')}</h2>
      <p className={styles.intro}>{t('announcementsIntro')}</p>
      {announcementItems.length ? <ul className={styles.settingsList}>{announcementItems.map(row)}</ul> : <p className={styles.notice}>{t('announcementsNone')}</p>}
      {announcementEdit ? <AnnouncementEditorPanel t={t} crm={crm} busy={p.busy} onCommand={p.onCommand} onDone={() => setAnnouncementEdit(false)}/>
        : <div><button type="button" className={styles.primary} disabled={p.busy || editing} onClick={() => setAnnouncementEdit(true)}>{t('addAnnouncement')}</button></div>}
    </div> : null}
    {show('marketing') ? <div className={styles.settingsSection} data-testid="organization-social-posts">
      <h2>{t('socialPosts')}</h2>
      <p className={styles.intro}>{t('socialPostsIntro')}</p>
      {socialItems.length ? <ul className={styles.settingsList}>{socialItems.map(row)}</ul> : <p className={styles.notice}>{t('socialPostsNone')}</p>}
      {socialEdit ? <SocialPostEditorPanel t={t} crm={crm} busy={p.busy} onCommand={p.onCommand} onDone={() => setSocialEdit(false)}/>
        : <div><button type="button" className={styles.primary} disabled={p.busy || editing} onClick={() => setSocialEdit(true)}>{t('addSocialPost')}</button></div>}
    </div> : null}
    {show('marketing') ? <div className={styles.settingsSection} data-testid="organization-designs">
      <h2>{t('designs')}</h2>
      <p className={styles.intro}>{t('designsIntro')}</p>
      {designItems.length ? <ul className={styles.settingsList}>{designItems.map(row)}</ul> : <p className={styles.notice}>{t('designsNone')}</p>}
      {designEdit && p.sourceSchoolId ? <DesignEditorPanel t={t} crm={crm} busy={p.busy} onCommand={p.onCommand} onDone={() => setDesignEdit(false)}
        schoolId={p.sourceSchoolId} designs={p.sourceDesigns ?? []}/>
        : <div><button type="button" className={styles.primary} disabled={p.busy || editing || !p.sourceSchoolId || !p.sourceDesigns} onClick={() => setDesignEdit(true)}>{t('addDesign')}</button></div>}
    </div> : null}
    {show('ai') ? <div className={styles.settingsSection} data-testid="organization-ai-team">
      <h2>{t('aiTeam')}</h2>
      <p className={styles.intro}>{t('aiTeamIntro')}</p>
      <h3>{t('aiSettings')}</h3>
      {aiSettingsItems.length ? <ul className={styles.settingsList}>{aiSettingsItems.map(row)}</ul> : <p className={styles.notice}>{t('aiSettingsNone')}</p>}
      {aiSettingsEdit && !aiSettingsEdit.item ? <AiSettingsEditorPanel t={t} crm={crm} item={null} busy={p.busy} onCommand={p.onCommand} onDone={() => setAiSettingsEdit(null)}/>
        : liveAiSettings ? null
        : <div><button type="button" className={styles.primary} disabled={p.busy || editing} onClick={() => setAiSettingsEdit({ item: null })}>{t('addAiSettings')}</button></div>}
      <h3>{t('aiTrainingTitle')}</h3>
      {aiTrainingItems.length ? <ul className={styles.settingsList}>{aiTrainingItems.map(row)}</ul> : <p className={styles.notice}>{t('aiTrainingNone')}</p>}
      {aiTrainingEdit && !aiTrainingEdit.item ? <AiTrainingEditorPanel t={t} crm={crm} item={null} busy={p.busy} onCommand={p.onCommand} onDone={() => setAiTrainingEdit(null)}/>
        : <div><button type="button" className={styles.primary} disabled={p.busy || editing} onClick={() => setAiTrainingEdit({ item: null })}>{t('addAiTraining')}</button></div>}
    </div> : null}
    {show('marketing') ? <div className={styles.settingsSection} data-testid="organization-lead-forms">
      <h2>{t('leadForms')}</h2>
      <p className={styles.intro}>{t('leadFormsIntro')}</p>
      {leadFormItems.length ? <ul className={styles.settingsList}>{leadFormItems.map(row)}</ul> : <p className={styles.notice}>{t('leadFormsNone')}</p>}
      {leadFormEdit ? <LeadFormEditorPanel t={t} crm={crm} busy={p.busy} onCommand={p.onCommand} onDone={() => setLeadFormEdit(false)}/>
        : <div><button type="button" className={styles.primary} disabled={p.busy || editing} onClick={() => setLeadFormEdit(true)}>{t('addLeadForm')}</button></div>}
    </div> : null}
  </section>;
}

const signalFor = (abort: AbortController) => AbortSignal.any([abort.signal, AbortSignal.timeout(30000)]);

export function OrganizationCrmPage({ api = organizationCrmApi, reportsHref = '/org/reports', loadDesignsFn = loadDesigns, area, reportsApi = schoolReportsApi, sopApi = organizationSopApi }: {
  api?: OrganizationCrmApi; reportsHref?: string; loadDesignsFn?: typeof loadDesigns | null; area?: OrganizationArea; reportsApi?: Pick<SchoolReportsApi, 'locations'>; sopApi?: OrganizationSopApi;
}): React.ReactElement {
  const { preferences } = useLocale();
  const t: T = (key, vars) => organizationCrmText(preferences.language, key, vars);
  const shell = useSchoolShell();
  // At /org (0785) the group comes from the Organization CRM shell and group calls name no location; inside School CRM they go
  // through the location in use. `schoolId` is only for per-location reads (reports, design sources, settings).
  const layer = useOrganizationLayer();
  const selection = shell.phase === 'READY' ? shell.selection : null;
  const orgId = layer?.organizationId ?? selection?.organizationId ?? null;
  const schoolId = layer ? layer.locations[0]?.schoolId ?? null : selection?.schoolId ?? null;
  const groupSchoolId: string | null = layer ? null : schoolId;
  const groupReady = !!orgId && (!!layer || !!schoolId);
  const [read, setRead] = useState<OrganizationCrmRead>({ state: 'LOADING' });
  const [refresh, setRefresh] = useState(0);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ text: string; lines?: string[]; error?: boolean } | null>(null);
  const [sourceDesigns, setSourceDesigns] = useState<readonly SourceDesign[] | null>(null);
  const mounted = useRef(false), privacy = useRef(0);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; privacy.current++; }; }, []);
  useEffect(() => onShellPrivacyEvent(() => { concealShellPrivateNow(); privacy.current++; setRead({ state: 'LOADING' }); setMessage(null); },
    [HON_SESSION_INVALIDATED_EVENT, HON_SCHOOL_CONTEXT_CHANGED_EVENT]), []);
  useEffect(() => {
    // CHOICE (no location chosen yet) is not loading: say so, the shell chooser is right above.
    if (!layer && shell.phase !== 'READY') { setRead({ state: shell.phase === 'CHOICE' ? 'NO_SCHOOL' : 'LOADING' }); return; }
    if (!orgId || !groupReady) { setRead({ state: 'NO_SCHOOL' }); return; }
    const shown = privacy.current, abort = new AbortController();
    const owned = () => mounted.current && shown === privacy.current && !abort.signal.aborted;
    api.read({ organizationId: orgId, schoolId: groupSchoolId }, signalFor(abort), owned).then((crm) => { if (owned()) setRead({ state: 'READY', crm }); },
      (error) => { if (owned()) setRead({ state: error instanceof OrganizationCrmError && error.kind === 'DENIED' ? 'DENIED' : 'UNAVAILABLE' }); });
    return () => abort.abort();
  }, [api, orgId, schoolId, groupReady, groupSchoolId, refresh, shell.phase, layer]);
  // 0753: this location's active designs are the sources a design share copies from; read only once the group read proved a group owner.
  const ready = read.state === 'READY';
  const wants = (a: OrganizationArea) => !area || area === a;
  // Dashboard (owner 2026-12-09): every location side by side (0332 report read) and what needs attention (SOP progress read).
  const [report, setReport] = useState<DashboardReport>({ state: 'LOADING' });
  const [sops, setSops] = useState<OrganizationSopProgress | null>(null);
  useEffect(() => {
    setReport({ state: 'LOADING' }); setSops(null);
    if (!ready || !orgId || !schoolId || area !== 'dashboard') return;
    const shown = privacy.current, abort = new AbortController();
    const owned = () => mounted.current && shown === privacy.current && !abort.signal.aborted;
    reportsApi.locations({ organizationId: orgId, schoolId }, 3, signalFor(abort), owned).then((r) => { if (owned()) setReport({ state: 'READY', read: r }); },
      (error) => { if (owned()) setReport({ state: error instanceof ReportsError && error.kind === 'DENIED' ? 'DENIED' : 'UNAVAILABLE' }); });
    sopApi.progress({ organizationId: orgId, schoolId: groupSchoolId }, signalFor(abort), owned).then((r) => { if (owned()) setSops(r); }, () => { /* to-dos from the library only */ });
    return () => abort.abort();
  }, [ready, orgId, schoolId, refresh, area, sopApi, reportsApi]);
  useEffect(() => {
    setSourceDesigns(null);
    if (!ready || !orgId || !schoolId || !loadDesignsFn || !wants('marketing')) return;
    const shown = privacy.current, abort = new AbortController();
    loadDesignsFn({ organizationId: orgId, schoolId }, { status: 'ACTIVE' }, signalFor(abort)).then(
      (list) => { if (mounted.current && shown === privacy.current && !abort.signal.aborted) setSourceDesigns(list.designs.map((d) => ({ designId: d.designId, name: d.name }))); },
      () => { /* no sources: Add design stays disabled */ });
    return () => abort.abort();
  }, [ready, orgId, schoolId, refresh, loadDesignsFn, area]); // eslint-disable-line react-hooks/exhaustive-deps
  const onCommand = useCallback((input: OrganizationCrmCommand, label: string) => {
    if (busy || !orgId || !groupReady || read.state !== 'READY') return Promise.resolve(false);
    const crm = read.crm, shown = privacy.current, abort = new AbortController();
    const owned = () => mounted.current && shown === privacy.current;
    setBusy(true); setMessage(null);
    return api.command({ organizationId: orgId, schoolId: groupSchoolId }, input, crypto.randomUUID(), signalFor(abort), owned).then((result) => {
      if (!owned()) return false;
      setBusy(false);
      setMessage({ text: t(input.operation === 'STOP' ? 'doneStop' : 'done', { name: label }), lines: resultLines(t, crm, result) });
      setRefresh((n) => n + 1); return true;
    }, (error) => {
      if (!owned()) return false;
      const kind = error instanceof OrganizationCrmError ? error.kind : 'UNKNOWN';
      setBusy(false); setMessage({ text: t(`err${kind}` as OrganizationCrmKey), error: true });
      if (['CHANGED', 'GONE', 'UNKNOWN', 'STOPPED'].includes(kind)) setRefresh((n) => n + 1);
      return false;
    });
  }, [busy, orgId, groupReady, groupSchoolId, read, api, preferences.language]); // eslint-disable-line react-hooks/exhaustive-deps
  // Staff loads only once the group read proved a live group owner, and reloads after a privacy event.
  const staffSlot = read.state === 'READY' && orgId && groupReady && wants('staff')
    ? <OrganizationStaffSection t={t} scope={{ organizationId: orgId, schoolId: groupSchoolId }} privacy={privacy.current}/> : null;
  const sopProgressSlot = read.state === 'READY' && orgId && groupReady && wants('policies')
    ? <OrganizationSopProgressSection t={t} scope={{ organizationId: orgId, schoolId: groupSchoolId }} privacy={privacy.current} version={refresh}/> : null;
  const transferSlot = read.state === 'READY' && orgId && groupReady && wants('people')
    ? <OrganizationTransfersSection t={t} scope={{ organizationId: orgId, schoolId: groupSchoolId }} locations={read.crm.locations} privacy={privacy.current}/> : null;
  const peopleScope = useMemo(() => orgId && groupReady ? { organizationId: orgId, schoolId: groupSchoolId } : null, [orgId, groupReady, groupSchoolId]);
  const peopleSlot = read.state === 'READY' && peopleScope && (area === 'people' || area === 'leads')
    ? <OrganizationPeopleSection t={t} scope={peopleScope} privacy={privacy.current} language={preferences.language} initialTab={area === 'leads' ? 'LEADS' : 'PEOPLE'}/> : null;
  const calendarSlot = read.state === 'READY' && peopleScope && area === 'calendar'
    ? <OrganizationCalendarSection t={t} scope={peopleScope} privacy={privacy.current} language={preferences.language}/> : null;
  const settingsSlot = read.state === 'READY' && area === 'settings'
    ? <OrganizationLocationSettings t={t} organizationId={read.crm.organizationId} locations={read.crm.locations} initialSchoolId={schoolId}/> : null;
  const dashboardSlot = read.state === 'READY' && area === 'dashboard' ? <>
    <div className={styles.settingsSection} data-testid="organization-dashboard-todos"><h2>{t('todos')}</h2>
      <OrganizationTodoList t={t} todos={organizationTodos(t, read.crm, sops)}/></div>
    <div className={styles.settingsSection} data-testid="organization-dashboard-locations"><h2>{t('sideBySide')}</h2>
      <LocationsSideBySide t={t} report={report} language={preferences.language}/>
      <p><a href={reportsHref}>{t('allReports')}</a></p></div>
  </> : null;
  // 0812 (owner 2026-12-19): the owner adds or closes a location here; the list above reloads once it is done.
  const locationChanges = read.state === 'READY' && area === 'locations' ? <LocationChanges schoolId={schoolId} onChanged={() => setRefresh((n) => n + 1)}/> : null;
  return <><OrganizationCrmView t={t} read={read} busy={busy} message={message} onRetry={() => setRefresh((n) => n + 1)} onCommand={onCommand} reportsHref={area === 'dashboard' ? undefined : reportsHref} language={preferences.language}
    {...(area ? { area } : {})} dashboardSlot={dashboardSlot} peopleSlot={peopleSlot} calendarSlot={calendarSlot} settingsSlot={settingsSlot}
    staffSlot={staffSlot} sopProgressSlot={sopProgressSlot} transferSlot={transferSlot} sourceDesigns={sourceDesigns} sourceSchoolId={schoolId}/>{locationChanges}</>;
}
