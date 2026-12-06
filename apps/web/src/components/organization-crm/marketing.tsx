'use client';
import React, { useState } from 'react';
import {
  SCHOOL_ANNOUNCEMENT_LIMITS, SCHOOL_BRANDING_LIMITS, SCHOOL_TEMPLATE_LIMITS, SCHOOL_TEMPLATE_MERGE_TAGS, schoolTemplateBodyMax,
  validateOrganizationAnnouncementContent, validateOrganizationBrandKitContent, validateOrganizationTemplateContent,
  type OrganizationAnnouncementContent, type OrganizationBrandKitContent, type OrganizationCrm, type OrganizationCrmAnnouncementItem,
  type OrganizationCrmBrandKitItem, type OrganizationCrmCommand, type OrganizationCrmMode, type OrganizationCrmTemplateItem, type OrganizationTemplateContent,
  type SchoolTemplateChannel,
} from '@hon/contracts';
import type { OrganizationCrmKey } from './copy';
import styles from '../school-calendar/school-calendar.module.css';

/**
 * Organization CRM marketing (0752): the group brand kit (always Locked: logo, cover and accent colour of every location's pages;
 * each location keeps its own contact line), group text and email templates (Starting point by default, owner decision
 * 2026-12-05) and group announcements (a one-time post to families at the chosen locations; never edited afterwards).
 */
type T = (key: OrganizationCrmKey, vars?: Record<string, string | number>) => string;
type OnCommand = ((input: OrganizationCrmCommand, label: string) => Promise<boolean>) | undefined;
const all = (crm: OrganizationCrm, ids: readonly string[]) => ids.length === crm.locations.length ? 'ALL' as const : [...ids];

/** Location checkboxes plus "also later" (left out for announcements, which never go to locations added later). */
function Targets({ t, crm, busy, ids, setIds, later, setLater }: {
  t: T; crm: OrganizationCrm; busy: boolean; ids: readonly string[]; setIds: (f: (s: readonly string[]) => readonly string[]) => void;
  later?: boolean; setLater?: (v: boolean) => void;
}): React.ReactElement {
  return <fieldset className={styles.field} data-wide="true"><legend>{t('sendTo')}</legend>
    {crm.locations.map((l) => <label key={l.schoolId}><input type="checkbox" checked={ids.includes(l.schoolId)} disabled={busy}
      onChange={() => setIds((s) => s.includes(l.schoolId) ? s.filter((x) => x !== l.schoolId) : [...s, l.schoolId])}/> {l.name}</label>)}
    {setLater ? <label><input type="checkbox" name="marketingSendToNewLocations" checked={!!later} disabled={busy} onChange={(e) => setLater(e.target.checked)}/> {t('newLocations')}</label> : null}
  </fieldset>;
}
function Actions({ t, busy, onDone, label }: { t: T; busy: boolean; onDone: () => void; label?: string }): React.ReactElement {
  return <div className={styles.actions} data-wide="true">
    <button type="submit" className={styles.primary} disabled={busy}>{busy ? t('saving') : label ?? t('save')}</button>
    <button type="button" className={styles.secondary} disabled={busy} onClick={onDone}>{t('cancel')}</button>
  </div>;
}

// ---------- brand kit ----------
export interface BrandForm { logoUrl: string; coverUrl: string; accentColor: string }
export const brandForm = (item: OrganizationCrmBrandKitItem | null): BrandForm =>
  ({ logoUrl: item?.content.logoUrl ?? '', coverUrl: item?.content.coverUrl ?? '', accentColor: item?.content.accentColor ?? '' });
/** The brand kit for the command (blank fields are "none"; the colour is lower case like School CRM saves it), or null. */
export function brandContent(form: BrandForm): OrganizationBrandKitContent | null {
  const v = (s: string) => s.trim() ? s.trim() : null;
  try { return validateOrganizationBrandKitContent({ logoUrl: v(form.logoUrl), coverUrl: v(form.coverUrl), accentColor: v(form.accentColor.toLowerCase()) }); } catch { return null; }
}
export function BrandKitSummary({ t, item }: { t: T; item: OrganizationCrmBrandKitItem }): React.ReactElement {
  const c = item.content;
  return <p className={styles.meta} data-testid="organization-brand-summary">
    {c.accentColor ? <><span aria-hidden="true" style={{ display: 'inline-block', width: 12, height: 12, borderRadius: 3, background: c.accentColor, verticalAlign: 'middle' }}/> {c.accentColor}</> : t('brandAccentNone')}
    {c.logoUrl ? ` · ${t('brandLogoSet')}` : ''}{c.coverUrl ? ` · ${t('brandCoverSet')}` : ''}
  </p>;
}
export function BrandKitEditorPanel({ t, crm, item, busy, onCommand, onDone }: {
  t: T; crm: OrganizationCrm; item: OrganizationCrmBrandKitItem | null; busy: boolean; onCommand?: OnCommand; onDone: () => void;
}): React.ReactElement {
  const [form, setForm] = useState<BrandForm>(() => brandForm(item));
  const [ids, setIds] = useState<readonly string[]>(crm.locations.map((l) => l.schoolId));
  const [later, setLater] = useState(true);
  const [invalid, setInvalid] = useState(false);
  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const content = brandContent(form);
    if (!content || (!item && !ids.length)) { setInvalid(true); return; }
    setInvalid(false);
    const input: OrganizationCrmCommand = item ? { operation: 'UPDATE', itemId: item.itemId, expectedRevision: item.revision, content }
      : { operation: 'CREATE', kind: 'BRAND_KIT', mode: 'LOCKED', sendToNewLocations: later, content, schoolIds: all(crm, ids) };
    void onCommand?.(input, t('brandKit')).then((ok) => { if (ok) onDone(); });
  };
  const set = (k: keyof BrandForm) => (e: React.ChangeEvent<HTMLInputElement>) => setForm((f) => ({ ...f, [k]: e.target.value }));
  return <form className={styles.settingsForm} onSubmit={submit} data-testid="organization-brand-form" aria-label={t('brandKit')}>
    <label className={styles.field} data-wide="true">{t('brandLogo')}<input name="brand-logo" type="url" inputMode="url" value={form.logoUrl}
      maxLength={SCHOOL_BRANDING_LIMITS.imageUrl} placeholder="https://" disabled={busy} onChange={set('logoUrl')}/></label>
    <label className={styles.field} data-wide="true">{t('brandCover')}<input name="brand-cover" type="url" inputMode="url" value={form.coverUrl}
      maxLength={SCHOOL_BRANDING_LIMITS.imageUrl} placeholder="https://" disabled={busy} onChange={set('coverUrl')}/></label>
    <label className={styles.field}>{t('brandAccent')}<input name="brand-accent" value={form.accentColor} maxLength={7} placeholder="#aa0000" disabled={busy} onChange={set('accentColor')}/></label>
    <p className={styles.meta} data-wide="true">{t('brandKitHelp')}</p>
    {item ? <p className={styles.meta} data-wide="true">{t('brandUpdateNote')}</p> : <Targets t={t} crm={crm} busy={busy} ids={ids} setIds={setIds} later={later} setLater={setLater}/>}
    {invalid ? <p className={styles.meta} role="alert">{t('brandCheck')}</p> : null}
    <Actions t={t} busy={busy} onDone={onDone}/>
  </form>;
}

// ---------- templates ----------
export interface TemplateForm { channel: SchoolTemplateChannel; name: string; emailSubject: string; body: string }
export const templateForm = (item: OrganizationCrmTemplateItem | null): TemplateForm =>
  ({ channel: item?.content.channel ?? 'SMS', name: item?.content.name ?? '', emailSubject: item?.content.emailSubject ?? '', body: item?.content.body ?? '' });
export function templateContent(form: TemplateForm): OrganizationTemplateContent | null {
  try {
    return validateOrganizationTemplateContent({ channel: form.channel, name: form.name.trim(), emailSubject: form.channel === 'EMAIL' ? form.emailSubject.trim() : null, body: form.body });
  } catch { return null; }
}
export function TemplateSummary({ t, item }: { t: T; item: OrganizationCrmTemplateItem }): React.ReactElement {
  return <p className={styles.meta} data-testid="organization-template-summary">
    {t(item.content.channel === 'SMS' ? 'channelSMS' : 'channelEMAIL')}{item.content.emailSubject ? ` · ${item.content.emailSubject}` : ''}
  </p>;
}
export function TemplateEditorPanel({ t, crm, item, busy, onCommand, onDone }: {
  t: T; crm: OrganizationCrm; item: OrganizationCrmTemplateItem | null; busy: boolean; onCommand?: OnCommand; onDone: () => void;
}): React.ReactElement {
  const [form, setForm] = useState<TemplateForm>(() => templateForm(item));
  const [mode, setMode] = useState<OrganizationCrmMode>('STARTING_POINT');
  const [ids, setIds] = useState<readonly string[]>(crm.locations.map((l) => l.schoolId));
  const [later, setLater] = useState(true);
  const [invalid, setInvalid] = useState(false);
  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const content = templateContent(form);
    if (!content || (!item && !ids.length)) { setInvalid(true); return; }
    setInvalid(false);
    const input: OrganizationCrmCommand = item ? { operation: 'UPDATE', itemId: item.itemId, expectedRevision: item.revision, content }
      : { operation: 'CREATE', kind: 'MESSAGE_TEMPLATE', mode, sendToNewLocations: later, content, schoolIds: all(crm, ids) };
    void onCommand?.(input, content.name).then((ok) => { if (ok) onDone(); });
  };
  return <form className={styles.settingsForm} onSubmit={submit} data-testid="organization-template-form" aria-label={item ? `${t('edit')}: ${item.name}` : t('addTemplate')}>
    <fieldset className={styles.field}><legend>{t('templateChannel')}</legend>
      {(['SMS', 'EMAIL'] as const).map((c) => <label key={c}><input type="radio" name="template-channel" value={c} checked={form.channel === c} disabled={busy || !!item}
        onChange={() => setForm((f) => ({ ...f, channel: c }))}/> {t(c === 'SMS' ? 'channelSMS' : 'channelEMAIL')}</label>)}
      {item ? <span className={styles.meta}>{t('templateChannelFixed')}</span> : null}
    </fieldset>
    <label className={styles.field}>{t('templateName')}<input name="template-name" value={form.name} maxLength={SCHOOL_TEMPLATE_LIMITS.name} required disabled={busy}
      onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}/></label>
    {form.channel === 'EMAIL' ? <label className={styles.field} data-wide="true">{t('templateSubject')}<input name="template-subject" value={form.emailSubject}
      maxLength={SCHOOL_TEMPLATE_LIMITS.subject} required disabled={busy} onChange={(e) => setForm((f) => ({ ...f, emailSubject: e.target.value }))}/></label> : null}
    <label className={styles.field} data-wide="true">{t('templateBody')}<textarea name="template-body" value={form.body} maxLength={schoolTemplateBodyMax(form.channel)} rows={8}
      required disabled={busy} onChange={(e) => setForm((f) => ({ ...f, body: e.target.value }))}/></label>
    <p className={styles.meta} data-wide="true">{t('templateTags', { tags: SCHOOL_TEMPLATE_MERGE_TAGS.map((x) => `{{${x}}}`).join(' ') })}</p>
    {item ? <p className={styles.meta} data-wide="true">{t(item.mode === 'LOCKED' ? 'templateLockedUpdate' : 'templateStartingUpdate')}</p> : <>
      <fieldset className={styles.field} data-wide="true"><legend>{t('mode')}</legend>
        <label><input type="radio" name="template-mode" value="STARTING_POINT" checked={mode === 'STARTING_POINT'} disabled={busy} onChange={() => setMode('STARTING_POINT')}/> {t('starting')}: {t('templateStartingHelp')}</label>
        <label><input type="radio" name="template-mode" value="LOCKED" checked={mode === 'LOCKED'} disabled={busy} onChange={() => setMode('LOCKED')}/> {t('locked')}: {t('templateLockedHelp')}</label>
      </fieldset>
      <Targets t={t} crm={crm} busy={busy} ids={ids} setIds={setIds} later={later} setLater={setLater}/></>}
    {invalid ? <p className={styles.meta} role="alert">{t('templateCheck')}</p> : null}
    <Actions t={t} busy={busy} onDone={onDone}/>
  </form>;
}

// ---------- announcements ----------
export interface AnnouncementForm { title: string; body: string; phoneAlert: boolean }
export function announcementContent(form: AnnouncementForm): OrganizationAnnouncementContent | null {
  try { return validateOrganizationAnnouncementContent({ title: form.title.trim(), body: form.body, phoneAlert: form.phoneAlert }); } catch { return null; }
}
export function AnnouncementSummary({ t, item }: { t: T; item: OrganizationCrmAnnouncementItem }): React.ReactElement {
  return <div data-testid="organization-announcement-summary"><p className={styles.meta}>{item.content.body}</p>
    {item.content.phoneAlert ? <p className={styles.meta}>{t('announcementAlertSent')}</p> : null}</div>;
}
export function AnnouncementEditorPanel({ t, crm, busy, onCommand, onDone }: {
  t: T; crm: OrganizationCrm; busy: boolean; onCommand?: OnCommand; onDone: () => void;
}): React.ReactElement {
  const [form, setForm] = useState<AnnouncementForm>({ title: '', body: '', phoneAlert: false });
  const [ids, setIds] = useState<readonly string[]>(crm.locations.map((l) => l.schoolId));
  const [invalid, setInvalid] = useState(false);
  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const content = announcementContent(form);
    if (!content || !ids.length) { setInvalid(true); return; }
    setInvalid(false);
    void onCommand?.({ operation: 'CREATE', kind: 'ANNOUNCEMENT', mode: 'LOCKED', sendToNewLocations: false, content, schoolIds: all(crm, ids) }, content.title)
      .then((ok) => { if (ok) onDone(); });
  };
  return <form className={styles.settingsForm} onSubmit={submit} data-testid="organization-announcement-form" aria-label={t('addAnnouncement')}>
    <label className={styles.field} data-wide="true">{t('announcementTitle')}<input name="announcement-title" value={form.title} maxLength={SCHOOL_ANNOUNCEMENT_LIMITS.title} required
      disabled={busy} onChange={(e) => setForm((f) => ({ ...f, title: e.target.value }))}/></label>
    <label className={styles.field} data-wide="true">{t('announcementBody')}<textarea name="announcement-body" value={form.body} maxLength={SCHOOL_ANNOUNCEMENT_LIMITS.body} rows={5}
      required disabled={busy} onChange={(e) => setForm((f) => ({ ...f, body: e.target.value }))}/></label>
    <label className={styles.field} data-wide="true"><span><input type="checkbox" name="announcement-alert" checked={form.phoneAlert} disabled={busy}
      onChange={(e) => setForm((f) => ({ ...f, phoneAlert: e.target.checked }))}/> {t('announcementAlert')}</span></label>
    <Targets t={t} crm={crm} busy={busy} ids={ids} setIds={setIds}/>
    <p className={styles.meta} data-wide="true">{t('announcementPostNote')}</p>
    {invalid ? <p className={styles.meta} role="alert">{t('announcementCheck')}</p> : null}
    <Actions t={t} busy={busy} onDone={onDone} label={t('announcementPost')}/>
  </form>;
}
