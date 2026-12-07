'use client';
import React, { useState } from 'react';
import {
  ORGANIZATION_SOCIAL_POST_LIMITS, validateOrganizationSocialPostContent,
  type OrganizationCrm, type OrganizationCrmCommand, type OrganizationCrmDesignItem, type OrganizationCrmMode, type OrganizationCrmSocialPostItem,
  type OrganizationSocialPostContent, type OrganizationSocialPostPublish,
} from '@hon/contracts';
import type { OrganizationCrmKey } from './copy';
import styles from '../school-calendar/school-calendar.module.css';

/**
 * Organization CRM social (0753): group social posts on each location's own Facebook Pages and Google Business Profiles (the
 * group picks per post: publish now everywhere, or a draft each location approves; owner decision 2026-12-05) with an optional
 * suggested boost (data only: each location boosts from its own ad account), and designs shared from this location into the
 * others' design libraries (Starting point by default).
 */
type T = (key: OrganizationCrmKey, vars?: Record<string, string | number>) => string;
type OnCommand = ((input: OrganizationCrmCommand, label: string) => Promise<boolean>) | undefined;
const all = (crm: OrganizationCrm, ids: readonly string[]) => ids.length === crm.locations.length ? 'ALL' as const : [...ids];
export const money = (cents: number) => `$${(cents / 100).toLocaleString('en-US', { minimumFractionDigits: cents % 100 ? 2 : 0, maximumFractionDigits: 2 })}`;

function Locations({ t, crm, busy, ids, setIds }: {
  t: T; crm: OrganizationCrm; busy: boolean; ids: readonly string[]; setIds: (f: (s: readonly string[]) => readonly string[]) => void;
}): React.ReactElement {
  return <>{crm.locations.map((l) => <label key={l.schoolId}><input type="checkbox" checked={ids.includes(l.schoolId)} disabled={busy}
    onChange={() => setIds((s) => s.includes(l.schoolId) ? s.filter((x) => x !== l.schoolId) : [...s, l.schoolId])}/> {l.name}</label>)}</>;
}
function Actions({ t, busy, onDone, label }: { t: T; busy: boolean; onDone: () => void; label?: string }): React.ReactElement {
  return <div className={styles.actions} data-wide="true">
    <button type="submit" className={styles.primary} disabled={busy}>{busy ? t('saving') : label ?? t('save')}</button>
    <button type="button" className={styles.secondary} disabled={busy} onClick={onDone}>{t('cancel')}</button>
  </div>;
}

// ---------- social posts ----------
export interface SocialPostForm { text: string; linkUrl: string; publish: OrganizationSocialPostPublish; boost: boolean; boostDollars: string; boostDays: string }
export const emptySocialPostForm = (): SocialPostForm => ({ text: '', linkUrl: '', publish: 'LOCATION_APPROVES', boost: false, boostDollars: '50', boostDays: '7' });
/** The post for the command (blank link is none; whole or cent dollar amounts), or null when the server would refuse it. */
export function socialPostContent(form: SocialPostForm): OrganizationSocialPostContent | null {
  let suggestedBoost = null;
  if (form.boost) {
    if (!/^\d{1,5}(\.\d{1,2})?$/.test(form.boostDollars.trim()) || !/^\d{1,2}$/.test(form.boostDays.trim())) return null;
    suggestedBoost = { budgetCents: Math.round(Number(form.boostDollars.trim()) * 100), days: Number(form.boostDays.trim()) };
  }
  try {
    return validateOrganizationSocialPostContent({ text: form.text, linkUrl: form.linkUrl.trim() ? form.linkUrl.trim() : null, publish: form.publish, suggestedBoost });
  } catch { return null; }
}
export function SocialPostSummary({ t, item }: { t: T; item: OrganizationCrmSocialPostItem }): React.ReactElement {
  const c = item.content;
  return <div data-testid="organization-social-post-summary">
    <p className={styles.meta} style={{ whiteSpace: 'pre-wrap' }}>{c.text}</p>
    {c.linkUrl ? <p className={styles.meta}>{c.linkUrl}</p> : null}
    <p className={styles.meta}>{t(c.publish === 'NOW' ? 'socialNowSummary' : 'socialDraftSummary')}
      {c.suggestedBoost ? ` · ${t('socialBoostSummary', { amount: money(c.suggestedBoost.budgetCents), days: c.suggestedBoost.days })}` : ''}</p>
  </div>;
}
export function SocialPostEditorPanel({ t, crm, busy, onCommand, onDone, initial }: {
  t: T; crm: OrganizationCrm; busy: boolean; onCommand?: OnCommand; onDone: () => void; initial?: SocialPostForm;
}): React.ReactElement {
  const [form, setForm] = useState<SocialPostForm>(() => initial ?? emptySocialPostForm());
  const [ids, setIds] = useState<readonly string[]>(crm.locations.map((l) => l.schoolId));
  const [invalid, setInvalid] = useState(false);
  const set = (patch: Partial<SocialPostForm>) => setForm((f) => ({ ...f, ...patch }));
  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const content = socialPostContent(form);
    if (!content || !ids.length) { setInvalid(true); return; }
    setInvalid(false);
    void onCommand?.({ operation: 'CREATE', kind: 'SOCIAL_POST', mode: 'STARTING_POINT', sendToNewLocations: false, content, schoolIds: all(crm, ids) },
      content.text.slice(0, 40)).then((ok) => { if (ok) onDone(); });
  };
  return <form className={styles.settingsForm} onSubmit={submit} data-testid="organization-social-post-form" aria-label={t('addSocialPost')}>
    <label className={styles.field} data-wide="true">{t('socialText')}<textarea name="social-text" value={form.text} maxLength={ORGANIZATION_SOCIAL_POST_LIMITS.text} rows={5}
      required disabled={busy} onChange={(e) => set({ text: e.target.value })}/></label>
    <p className={styles.meta} data-wide="true">{form.text.length} / {ORGANIZATION_SOCIAL_POST_LIMITS.text}
      {form.text.length > ORGANIZATION_SOCIAL_POST_LIMITS.googleBusinessText ? ` · ${t('socialGoogleNote')}` : ''}</p>
    <label className={styles.field} data-wide="true">{t('socialLink')}<input name="social-link" inputMode="url" value={form.linkUrl} placeholder="https://"
      maxLength={ORGANIZATION_SOCIAL_POST_LIMITS.linkUrl} disabled={busy} onChange={(e) => set({ linkUrl: e.target.value })}/></label>
    <fieldset className={styles.field} data-wide="true"><legend>{t('socialPublish')}</legend>
      {(['LOCATION_APPROVES', 'NOW'] as const).map((m) => <label key={m}><input type="radio" name="social-publish" value={m} checked={form.publish === m} disabled={busy}
        onChange={() => set({ publish: m })}/> {t(m === 'NOW' ? 'socialPublishNOW' : 'socialPublishLOCATION_APPROVES')}</label>)}
    </fieldset>
    <fieldset className={styles.field} data-wide="true"><legend>{t('socialBoost')}</legend>
      <label><input type="checkbox" name="social-boost" checked={form.boost} disabled={busy} onChange={(e) => set({ boost: e.target.checked })}/> {t('socialBoost')}</label>
      {form.boost ? <>
        <label>{t('socialBoostBudget')}<input name="social-boost-dollars" inputMode="decimal" value={form.boostDollars} maxLength={8} disabled={busy}
          onChange={(e) => set({ boostDollars: e.target.value })}/></label>
        <label>{t('socialBoostDays')}<input name="social-boost-days" inputMode="numeric" value={form.boostDays} maxLength={2} disabled={busy}
          onChange={(e) => set({ boostDays: e.target.value })}/></label>
        <span className={styles.meta}>{t('socialBoostNote')}</span></> : null}
    </fieldset>
    <fieldset className={styles.field} data-wide="true"><legend>{t('sendTo')}</legend><Locations t={t} crm={crm} busy={busy} ids={ids} setIds={setIds}/></fieldset>
    {invalid ? <p className={styles.meta} role="alert">{t('socialCheck')}</p> : null}
    <Actions t={t} busy={busy} onDone={onDone} label={t('socialSend')}/>
  </form>;
}

// ---------- designs ----------
export interface SourceDesign { designId: string; name: string }
export function DesignSummary({ t, item }: { t: T; item: OrganizationCrmDesignItem }): React.ReactElement {
  return <p className={styles.meta} data-testid="organization-design-summary">{t('designSummary', { size: item.content.sizeCode, photos: item.content.photoCount })}</p>;
}
export function DesignEditorPanel({ t, crm, busy, onCommand, onDone, schoolId, designs }: {
  t: T; crm: OrganizationCrm; busy: boolean; onCommand?: OnCommand; onDone: () => void; schoolId: string; designs: readonly SourceDesign[];
}): React.ReactElement {
  const [designId, setDesignId] = useState(designs[0]?.designId ?? '');
  const [mode, setMode] = useState<OrganizationCrmMode>('STARTING_POINT');
  const [ids, setIds] = useState<readonly string[]>(crm.locations.filter((l) => l.schoolId !== schoolId).map((l) => l.schoolId));
  const [later, setLater] = useState(true);
  const [invalid, setInvalid] = useState(false);
  const chosen = designs.find((d) => d.designId === designId);
  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!chosen || !ids.length) { setInvalid(true); return; }
    setInvalid(false);
    void onCommand?.({ operation: 'CREATE', kind: 'CREATIVE_DESIGN', mode, sendToNewLocations: later, schoolIds: all(crm, ids),
      content: { sourceSchoolId: schoolId, sourceDesignId: chosen.designId } }, chosen.name).then((ok) => { if (ok) onDone(); });
  };
  if (!designs.length) return <div className={styles.notice} data-testid="organization-design-form"><p>{t('designSourceNone')}</p>
    <div><button type="button" className={styles.secondary} onClick={onDone}>{t('cancel')}</button></div></div>;
  return <form className={styles.settingsForm} onSubmit={submit} data-testid="organization-design-form" aria-label={t('addDesign')}>
    <label className={styles.field} data-wide="true">{t('designSource')}<select name="design-source" value={designId} disabled={busy} onChange={(e) => setDesignId(e.target.value)}>
      {designs.map((d) => <option key={d.designId} value={d.designId}>{d.name}</option>)}</select></label>
    <fieldset className={styles.field} data-wide="true"><legend>{t('mode')}</legend>
      <label><input type="radio" name="design-mode" value="STARTING_POINT" checked={mode === 'STARTING_POINT'} disabled={busy} onChange={() => setMode('STARTING_POINT')}/> {t('starting')}: {t('designStartingHelp')}</label>
      <label><input type="radio" name="design-mode" value="LOCKED" checked={mode === 'LOCKED'} disabled={busy} onChange={() => setMode('LOCKED')}/> {t('locked')}: {t('designLockedHelp')}</label>
    </fieldset>
    <fieldset className={styles.field} data-wide="true"><legend>{t('sendTo')}</legend><Locations t={t} crm={crm} busy={busy} ids={ids} setIds={setIds}/>
      <label><input type="checkbox" name="design-later" checked={later} disabled={busy} onChange={(e) => setLater(e.target.checked)}/> {t('newLocations')}</label></fieldset>
    {invalid ? <p className={styles.meta} role="alert">{t('designCheck')}</p> : null}
    <Actions t={t} busy={busy} onDone={onDone}/>
  </form>;
}
