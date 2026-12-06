'use client';
import React, { useState } from 'react';
import {
  ORGANIZATION_AI_LANGUAGES, ORGANIZATION_AI_LIMITS, ORGANIZATION_AI_TRAINING_KINDS, ORGANIZATION_LEAD_FORM_FIELDS,
  validateOrganizationAiSettingsContent, validateOrganizationAiTrainingContent, validateOrganizationLeadFormContent,
  type OrganizationAiSettingsContent, type OrganizationAiTrainingContent, type OrganizationAiTrainingKind, type OrganizationCrm,
  type OrganizationCrmAiSettingsItem, type OrganizationCrmAiTrainingItem, type OrganizationCrmCommand, type OrganizationCrmLeadFormItem,
  type OrganizationCrmMode, type OrganizationLeadFormContent,
} from '@hon/contracts';
import type { OrganizationCrmKey } from './copy';
import styles from '../school-calendar/school-calendar.module.css';

/**
 * Organization CRM AI team and lead forms (0754): AI training cards and AI reply rules sent to every location's AI team
 * (Locked or Starting point; the reply rules never turn a location's AI on or change its channels), and lead forms that
 * arrive at each location as a draft the location publishes itself. Website look comes from the 0752 brand kit.
 */
type T = (key: OrganizationCrmKey, vars?: Record<string, string | number>) => string;
type OnCommand = ((input: OrganizationCrmCommand, label: string) => Promise<boolean>) | undefined;
const all = (crm: OrganizationCrm, ids: readonly string[]) => ids.length === crm.locations.length ? 'ALL' as const : [...ids];

function Targets({ t, crm, busy, ids, setIds, later, setLater }: {
  t: T; crm: OrganizationCrm; busy: boolean; ids: readonly string[]; setIds: (f: (s: readonly string[]) => readonly string[]) => void;
  later: boolean; setLater: (v: boolean) => void;
}): React.ReactElement {
  return <fieldset className={styles.field} data-wide="true"><legend>{t('sendTo')}</legend>
    {crm.locations.map((l) => <label key={l.schoolId}><input type="checkbox" checked={ids.includes(l.schoolId)} disabled={busy}
      onChange={() => setIds((s) => s.includes(l.schoolId) ? s.filter((x) => x !== l.schoolId) : [...s, l.schoolId])}/> {l.name}</label>)}
    <label><input type="checkbox" name="ai-later" checked={later} disabled={busy} onChange={(e) => setLater(e.target.checked)}/> {t('newLocations')}</label>
  </fieldset>;
}
function Mode({ t, busy, mode, setMode, name, lockedHelp, startingHelp }: {
  t: T; busy: boolean; mode: OrganizationCrmMode; setMode: (m: OrganizationCrmMode) => void; name: string; lockedHelp: OrganizationCrmKey; startingHelp: OrganizationCrmKey;
}): React.ReactElement {
  return <fieldset className={styles.field} data-wide="true"><legend>{t('mode')}</legend>
    <label><input type="radio" name={name} value="STARTING_POINT" checked={mode === 'STARTING_POINT'} disabled={busy} onChange={() => setMode('STARTING_POINT')}/> {t('starting')}: {t(startingHelp)}</label>
    <label><input type="radio" name={name} value="LOCKED" checked={mode === 'LOCKED'} disabled={busy} onChange={() => setMode('LOCKED')}/> {t('locked')}: {t(lockedHelp)}</label>
  </fieldset>;
}
function Actions({ t, busy, onDone }: { t: T; busy: boolean; onDone: () => void }): React.ReactElement {
  return <div className={styles.actions} data-wide="true">
    <button type="submit" className={styles.primary} disabled={busy}>{busy ? t('saving') : t('save')}</button>
    <button type="button" className={styles.secondary} disabled={busy} onClick={onDone}>{t('cancel')}</button>
  </div>;
}

// ---------- AI training cards ----------
export interface AiTrainingForm { kind: OrganizationAiTrainingKind; title: string; question: string; body: string; staffNote: string }
export const aiTrainingForm = (item: OrganizationCrmAiTrainingItem | null): AiTrainingForm => item
  ? { kind: item.content.kind, title: item.content.title, question: item.content.question ?? '', body: item.content.body, staffNote: item.content.staffNote ?? '' }
  : { kind: 'FAQ', title: '', question: '', body: '', staffNote: '' };
/** The card for the command (a question only for FAQ and coaching, a staff note only for coaching), or null when the server would refuse it. */
export function aiTrainingContent(f: AiTrainingForm): OrganizationAiTrainingContent | null {
  const asks = f.kind === 'FAQ' || f.kind === 'COACHING';
  try {
    return validateOrganizationAiTrainingContent({ kind: f.kind, title: f.title.trim(), question: asks ? f.question : null, body: f.body,
      staffNote: f.kind === 'COACHING' && f.staffNote.trim() ? f.staffNote : null });
  } catch { return null; }
}
export function AiTrainingSummary({ t, item }: { t: T; item: OrganizationCrmAiTrainingItem }): React.ReactElement {
  const c = item.content;
  return <div data-testid="organization-ai-training-summary">
    <p className={styles.meta}>{t(`aiKind${c.kind}` as OrganizationCrmKey)}{c.question ? ` · ${c.question}` : ''}</p>
    <p className={styles.meta} style={{ whiteSpace: 'pre-wrap' }}>{c.body.length > 280 ? `${c.body.slice(0, 280)}…` : c.body}</p>
  </div>;
}
export function AiTrainingEditorPanel({ t, crm, item, busy, onCommand, onDone }: {
  t: T; crm: OrganizationCrm; item: OrganizationCrmAiTrainingItem | null; busy: boolean; onCommand?: OnCommand; onDone: () => void;
}): React.ReactElement {
  const [form, setForm] = useState<AiTrainingForm>(() => aiTrainingForm(item));
  const [mode, setMode] = useState<OrganizationCrmMode>('LOCKED');
  const [ids, setIds] = useState<readonly string[]>(crm.locations.map((l) => l.schoolId));
  const [later, setLater] = useState(true);
  const [invalid, setInvalid] = useState(false);
  const set = (patch: Partial<AiTrainingForm>) => setForm((f) => ({ ...f, ...patch }));
  const L = ORGANIZATION_AI_LIMITS;
  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const content = aiTrainingContent(form);
    if (!content || (!item && !ids.length)) { setInvalid(true); return; }
    setInvalid(false);
    const command: OrganizationCrmCommand = item ? { operation: 'UPDATE', itemId: item.itemId, expectedRevision: item.revision, content }
      : { operation: 'CREATE', kind: 'AI_TRAINING', mode, sendToNewLocations: later, content, schoolIds: all(crm, ids) };
    void onCommand?.(command, content.title).then((ok) => { if (ok) onDone(); });
  };
  const asks = form.kind === 'FAQ' || form.kind === 'COACHING';
  return <form className={styles.settingsForm} onSubmit={submit} data-testid="organization-ai-training-form" aria-label={item ? `${t('edit')}: ${item.name}` : t('addAiTraining')}>
    <label className={styles.field}>{t('aiKind')}<select name="ai-kind" value={form.kind} disabled={busy || !!item} onChange={(e) => set({ kind: e.target.value as OrganizationAiTrainingKind })}>
      {ORGANIZATION_AI_TRAINING_KINDS.map((k) => <option key={k} value={k}>{t(`aiKind${k}` as OrganizationCrmKey)}</option>)}</select></label>
    <label className={styles.field}>{t('aiTitle')}<input name="ai-title" value={form.title} maxLength={L.title} required disabled={busy} onChange={(e) => set({ title: e.target.value })}/></label>
    {asks ? <label className={styles.field} data-wide="true">{t(form.kind === 'FAQ' ? 'aiQuestion' : 'aiSituation')}<input name="ai-question" value={form.question}
      maxLength={L.question} required disabled={busy} onChange={(e) => set({ question: e.target.value })}/></label> : null}
    <label className={styles.field} data-wide="true">{t(form.kind === 'FAQ' ? 'aiAnswer' : 'aiBody')}<textarea name="ai-body" value={form.body} maxLength={L.body} rows={6}
      required disabled={busy} onChange={(e) => set({ body: e.target.value })}/></label>
    {form.kind === 'COACHING' ? <label className={styles.field} data-wide="true">{t('aiStaffNote')}<input name="ai-staff-note" value={form.staffNote}
      maxLength={L.staffNote} disabled={busy} onChange={(e) => set({ staffNote: e.target.value })}/></label> : null}
    {item ? null : <>
      <Mode t={t} busy={busy} mode={mode} setMode={setMode} name="ai-training-mode" lockedHelp="aiTrainingLockedHelp" startingHelp="aiTrainingStartingHelp"/>
      <Targets t={t} crm={crm} busy={busy} ids={ids} setIds={setIds} later={later} setLater={setLater}/></>}
    {invalid ? <p className={styles.meta} role="alert">{t('aiTrainingCheck')}</p> : null}
    <Actions t={t} busy={busy} onDone={onDone}/>
  </form>;
}

// ---------- AI reply rules ----------
export interface AiSettingsForm { handoffWords: string; afterHoursText: string; smsMaxChars: string; chatMaxChars: string; languages: readonly string[] }
export const aiSettingsForm = (item: OrganizationCrmAiSettingsItem | null): AiSettingsForm => item
  ? { handoffWords: item.content.handoffWords.join(', '), afterHoursText: item.content.afterHoursText ?? '', smsMaxChars: String(item.content.smsMaxChars),
    chatMaxChars: String(item.content.chatMaxChars), languages: item.content.languages }
  : { handoffWords: 'human, manager, cancel, refund, billing', afterHoursText: '', smsMaxChars: '500', chatMaxChars: '900', languages: ['en'] };
/** The reply rules for the command (words lowercased, blank after-hours text is none), or null when the server would refuse them. */
export function aiSettingsContent(f: AiSettingsForm): OrganizationAiSettingsContent | null {
  const words = [...new Set(f.handoffWords.split(',').map((w) => w.trim().toLowerCase()).filter(Boolean))];
  if (!/^\d{3,4}$/.test(f.smsMaxChars.trim()) || !/^\d{3,4}$/.test(f.chatMaxChars.trim())) return null;
  try {
    return validateOrganizationAiSettingsContent({ handoffWords: words, afterHoursText: f.afterHoursText.trim() ? f.afterHoursText : null,
      smsMaxChars: Number(f.smsMaxChars.trim()), chatMaxChars: Number(f.chatMaxChars.trim()),
      languages: ORGANIZATION_AI_LANGUAGES.filter((l) => f.languages.includes(l)) });
  } catch { return null; }
}
export function AiSettingsSummary({ t, item }: { t: T; item: OrganizationCrmAiSettingsItem }): React.ReactElement {
  const c = item.content;
  return <div data-testid="organization-ai-settings-summary">
    <p className={styles.meta}>{t('aiSettingsSummary', { words: c.handoffWords.join(', ') || '—', sms: c.smsMaxChars, chat: c.chatMaxChars, languages: c.languages.join(', ') })}</p>
    {c.afterHoursText ? <p className={styles.meta}>{c.afterHoursText}</p> : null}
  </div>;
}
export function AiSettingsEditorPanel({ t, crm, item, busy, onCommand, onDone }: {
  t: T; crm: OrganizationCrm; item: OrganizationCrmAiSettingsItem | null; busy: boolean; onCommand?: OnCommand; onDone: () => void;
}): React.ReactElement {
  const [form, setForm] = useState<AiSettingsForm>(() => aiSettingsForm(item));
  const [mode, setMode] = useState<OrganizationCrmMode>('STARTING_POINT');
  const [ids, setIds] = useState<readonly string[]>(crm.locations.map((l) => l.schoolId));
  const [later, setLater] = useState(true);
  const [invalid, setInvalid] = useState(false);
  const set = (patch: Partial<AiSettingsForm>) => setForm((f) => ({ ...f, ...patch }));
  const L = ORGANIZATION_AI_LIMITS;
  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const content = aiSettingsContent(form);
    if (!content || (!item && !ids.length)) { setInvalid(true); return; }
    setInvalid(false);
    const command: OrganizationCrmCommand = item ? { operation: 'UPDATE', itemId: item.itemId, expectedRevision: item.revision, content }
      : { operation: 'CREATE', kind: 'AI_REPLY_SETTINGS', mode, sendToNewLocations: later, content, schoolIds: all(crm, ids) };
    void onCommand?.(command, t('aiSettings')).then((ok) => { if (ok) onDone(); });
  };
  return <form className={styles.settingsForm} onSubmit={submit} data-testid="organization-ai-settings-form" aria-label={item ? `${t('edit')}: ${item.name}` : t('addAiSettings')}>
    <label className={styles.field} data-wide="true">{t('aiHandoffWords')}<input name="ai-handoff" value={form.handoffWords} maxLength={700} disabled={busy}
      onChange={(e) => set({ handoffWords: e.target.value })}/></label>
    <label className={styles.field} data-wide="true">{t('aiAfterHours')}<textarea name="ai-after-hours" value={form.afterHoursText} maxLength={L.afterHoursText} rows={2}
      disabled={busy} onChange={(e) => set({ afterHoursText: e.target.value })}/></label>
    <label className={styles.field}>{t('aiSmsMax')}<input name="ai-sms-max" inputMode="numeric" value={form.smsMaxChars} maxLength={4} disabled={busy}
      onChange={(e) => set({ smsMaxChars: e.target.value })}/></label>
    <label className={styles.field}>{t('aiChatMax')}<input name="ai-chat-max" inputMode="numeric" value={form.chatMaxChars} maxLength={4} disabled={busy}
      onChange={(e) => set({ chatMaxChars: e.target.value })}/></label>
    <fieldset className={styles.field} data-wide="true"><legend>{t('aiLanguages')}</legend>
      {ORGANIZATION_AI_LANGUAGES.map((l) => <label key={l}><input type="checkbox" name="ai-language" value={l} checked={form.languages.includes(l)} disabled={busy}
        onChange={() => set({ languages: form.languages.includes(l) ? form.languages.filter((x) => x !== l) : [...form.languages, l] })}/> {t(`aiLanguage${l}` as OrganizationCrmKey)}</label>)}
    </fieldset>
    <p className={styles.meta} data-wide="true">{t('aiSettingsNote')}</p>
    {item ? null : <>
      <Mode t={t} busy={busy} mode={mode} setMode={setMode} name="ai-settings-mode" lockedHelp="aiSettingsLockedHelp" startingHelp="aiSettingsStartingHelp"/>
      <Targets t={t} crm={crm} busy={busy} ids={ids} setIds={setIds} later={later} setLater={setLater}/></>}
    {invalid ? <p className={styles.meta} role="alert">{t('aiSettingsCheck')}</p> : null}
    <Actions t={t} busy={busy} onDone={onDone}/>
  </form>;
}

// ---------- lead forms ----------
export interface LeadFormForm { title: string; description: string; optionalFields: readonly string[] }
export const emptyLeadFormForm = (): LeadFormForm => ({ title: '', description: '', optionalFields: [] });
export function leadFormContent(f: LeadFormForm): OrganizationLeadFormContent | null {
  try {
    return validateOrganizationLeadFormContent({ title: f.title.trim(), description: f.description.trim(),
      optionalFields: ORGANIZATION_LEAD_FORM_FIELDS.filter((x) => f.optionalFields.includes(x)) });
  } catch { return null; }
}
export function LeadFormSummary({ t, item }: { t: T; item: OrganizationCrmLeadFormItem }): React.ReactElement {
  const c = item.content;
  return <div data-testid="organization-lead-form-summary">
    {c.description ? <p className={styles.meta}>{c.description}</p> : null}
    <p className={styles.meta}>{c.optionalFields.length ? c.optionalFields.map((f) => t(`leadField${f}` as OrganizationCrmKey)).join(', ') : t('leadFieldsNone')}</p>
  </div>;
}
export function LeadFormEditorPanel({ t, crm, busy, onCommand, onDone }: {
  t: T; crm: OrganizationCrm; busy: boolean; onCommand?: OnCommand; onDone: () => void;
}): React.ReactElement {
  const [form, setForm] = useState<LeadFormForm>(emptyLeadFormForm);
  const [ids, setIds] = useState<readonly string[]>(crm.locations.map((l) => l.schoolId));
  const [later, setLater] = useState(true);
  const [invalid, setInvalid] = useState(false);
  const set = (patch: Partial<LeadFormForm>) => setForm((f) => ({ ...f, ...patch }));
  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const content = leadFormContent(form);
    if (!content || !ids.length) { setInvalid(true); return; }
    setInvalid(false);
    void onCommand?.({ operation: 'CREATE', kind: 'LEAD_FORM', mode: 'STARTING_POINT', sendToNewLocations: later, content, schoolIds: all(crm, ids) }, content.title)
      .then((ok) => { if (ok) onDone(); });
  };
  return <form className={styles.settingsForm} onSubmit={submit} data-testid="organization-lead-form-form" aria-label={t('addLeadForm')}>
    <label className={styles.field} data-wide="true">{t('leadFormTitle')}<input name="lead-form-title" value={form.title} maxLength={120} required disabled={busy}
      onChange={(e) => set({ title: e.target.value })}/></label>
    <label className={styles.field} data-wide="true">{t('leadFormDescription')}<textarea name="lead-form-description" value={form.description} maxLength={500} rows={3}
      disabled={busy} onChange={(e) => set({ description: e.target.value })}/></label>
    <fieldset className={styles.field} data-wide="true"><legend>{t('leadFormFields')}</legend>
      {ORGANIZATION_LEAD_FORM_FIELDS.map((f) => <label key={f}><input type="checkbox" name="lead-form-field" value={f} checked={form.optionalFields.includes(f)} disabled={busy}
        onChange={() => set({ optionalFields: form.optionalFields.includes(f) ? form.optionalFields.filter((x) => x !== f) : [...form.optionalFields, f] })}/> {t(`leadField${f}` as OrganizationCrmKey)}</label>)}
    </fieldset>
    <p className={styles.meta} data-wide="true">{t('leadFormNote')}</p>
    <Targets t={t} crm={crm} busy={busy} ids={ids} setIds={setIds} later={later} setLater={setLater}/>
    {invalid ? <p className={styles.meta} role="alert">{t('leadFormCheck')}</p> : null}
    <Actions t={t} busy={busy} onDone={onDone}/>
  </form>;
}
