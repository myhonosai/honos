'use client';
import React, { useState } from 'react';
import {
  ORGANIZATION_AGREEMENT_BODY_MAX, ORGANIZATION_AGREEMENT_LANGUAGES, ORGANIZATION_AGREEMENT_TITLE_MAX, validateOrganizationAgreementContent,
  type OrganizationAgreementContent, type OrganizationAgreementLanguage, type OrganizationCrm, type OrganizationCrmAgreementItem, type OrganizationCrmCommand,
  type OrganizationCrmMode,
} from '@hon/contracts';
import type { OrganizationCrmKey } from './copy';
import styles from '../school-calendar/school-calendar.module.css';

/**
 * Organization CRM membership agreement (0748): the agreement (waiver) families sign, written once for the group. Locked by
 * default (owner decision 2026-12-05). Publishing makes a new 0463 agreement version at each location; HON writes no text.
 */
type T = (key: OrganizationCrmKey, vars?: Record<string, string | number>) => string;
type Texts = Record<OrganizationAgreementLanguage, { title: string; body: string }>;

const empty = (): Texts => ({ en: { title: '', body: '' }, ko: { title: '', body: '' }, es: { title: '', body: '' } });
export function agreementTexts(item: OrganizationCrmAgreementItem | null): Texts {
  const t = empty();
  if (item) for (const l of ORGANIZATION_AGREEMENT_LANGUAGES) { const x = item.content.texts[l]; if (x) t[l] = { ...x }; }
  return t;
}
/** The content for the form, or null while it is not acceptable. A language with neither title nor text is left out. */
export function agreementContent(texts: Texts): OrganizationAgreementContent | null {
  const out: Record<string, { title: string; body: string }> = {};
  for (const l of ORGANIZATION_AGREEMENT_LANGUAGES) {
    const title = texts[l].title.trim(), body = texts[l].body;
    if (l !== 'en' && !title && !body.trim()) continue;
    out[l] = { title, body };
  }
  try { return validateOrganizationAgreementContent({ texts: out }); } catch { return null; }
}

export function AgreementSummary({ item }: { item: OrganizationCrmAgreementItem }): React.ReactElement {
  const langs = ORGANIZATION_AGREEMENT_LANGUAGES.filter((l) => item.content.texts[l]).map((l) => l.toUpperCase()).join(' · ');
  return <p className={styles.meta} data-testid="organization-agreement-languages">{langs}</p>;
}

/** Write or change the group agreement. A new one also chooses Locked or Starting point and its locations. */
export function AgreementEditorPanel({ t, crm, item, busy, onCommand, onDone }: {
  t: T; crm: OrganizationCrm; item: OrganizationCrmAgreementItem | null; busy: boolean;
  onCommand?: ((input: OrganizationCrmCommand, label: string) => Promise<boolean>) | undefined; onDone: () => void;
}): React.ReactElement {
  const [mode, setMode] = useState<OrganizationCrmMode>('LOCKED');
  const [later, setLater] = useState(true);
  const [schoolIds, setSchoolIds] = useState<readonly string[]>(crm.locations.map((l) => l.schoolId));
  const [texts, setTexts] = useState<Texts>(() => agreementTexts(item));
  const [invalid, setInvalid] = useState(false);
  const set = (l: OrganizationAgreementLanguage, patch: Partial<{ title: string; body: string }>) => setTexts((x) => ({ ...x, [l]: { ...x[l], ...patch } }));
  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const content = agreementContent(texts);
    if (!content || (!item && !schoolIds.length)) { setInvalid(true); return; }
    setInvalid(false);
    const input: OrganizationCrmCommand = item
      ? { operation: 'UPDATE', itemId: item.itemId, expectedRevision: item.revision, content }
      : { operation: 'CREATE', kind: 'MEMBERSHIP_AGREEMENT', mode, sendToNewLocations: later, content,
        schoolIds: schoolIds.length === crm.locations.length ? 'ALL' : [...schoolIds] };
    void onCommand?.(input, content.texts.en.title).then((ok) => { if (ok) onDone(); });
  };
  return <form className={styles.settingsForm} onSubmit={submit} data-testid="organization-agreement-form" aria-label={t('agreement')}>
    {ORGANIZATION_AGREEMENT_LANGUAGES.map((l) => <fieldset key={l} className={styles.field} data-wide="true"><legend>{t(`agreementLanguage_${l}` as OrganizationCrmKey)}</legend>
      <label className={styles.field} data-wide="true">{t('agreementHeading')}<input name={`agreement-title-${l}`} value={texts[l].title} maxLength={ORGANIZATION_AGREEMENT_TITLE_MAX}
        required={l === 'en'} disabled={busy} onChange={(e) => set(l, { title: e.target.value })}/></label>
      <label className={styles.field} data-wide="true">{t('agreementBody')}<textarea name={`agreement-body-${l}`} value={texts[l].body} maxLength={ORGANIZATION_AGREEMENT_BODY_MAX}
        rows={l === 'en' ? 10 : 4} required={l === 'en'} disabled={busy} onChange={(e) => set(l, { body: e.target.value })}/></label>
    </fieldset>)}
    {item ? null : <>
      <fieldset className={styles.field} data-wide="true"><legend>{t('mode')}</legend>
        {(['LOCKED', 'STARTING_POINT'] as const).map((m) => <label key={m}><input type="radio" name="agreement-mode" value={m} checked={mode === m} disabled={busy} onChange={() => setMode(m)}/>
          {' '}<strong>{t(m === 'LOCKED' ? 'locked' : 'starting')}</strong> <span className={styles.meta}>{t(m === 'LOCKED' ? 'agreementLockedHelp' : 'agreementStartingHelp')}</span></label>)}
      </fieldset>
      <fieldset className={styles.field} data-wide="true"><legend>{t('sendTo')}</legend>
        {crm.locations.map((l) => <label key={l.schoolId}><input type="checkbox" checked={schoolIds.includes(l.schoolId)} disabled={busy}
          onChange={() => setSchoolIds((s) => s.includes(l.schoolId) ? s.filter((x) => x !== l.schoolId) : [...s, l.schoolId])}/> {l.name}</label>)}
        <label><input type="checkbox" name="agreementSendToNewLocations" checked={later} disabled={busy} onChange={(e) => setLater(e.target.checked)}/> {t('newLocations')}</label>
      </fieldset>
    </>}
    <p className={styles.meta}>{t('agreementSignNote')}</p>
    {invalid ? <p className={styles.meta} role="alert">{t('check')}</p> : null}
    <div className={styles.actions} data-wide="true">
      <button type="submit" className={styles.primary} disabled={busy}>{busy ? t('saving') : t('save')}</button>
      <button type="button" className={styles.secondary} disabled={busy} onClick={onDone}>{t('cancel')}</button>
    </div>
  </form>;
}
