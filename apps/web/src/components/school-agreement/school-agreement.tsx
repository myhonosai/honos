'use client';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  MEMBERSHIP_AGREEMENT_BODY_MAX, MEMBERSHIP_AGREEMENT_LANGUAGES, MEMBERSHIP_AGREEMENT_TITLE_MAX, membershipAgreementBodyOk, membershipAgreementTitleOk,
  type MembershipAgreementLanguage, type MembershipAgreementRead, type SchoolOrganizationAgreement,
} from '@hon/contracts';
import { useLocale } from '../localization/provider';
import { useSchoolShell } from '../school-shell/context';
import { concealShellPrivateNow, onShellPrivacyEvent } from '../school-shell/privacy';
import { HON_SCHOOL_CONTEXT_CHANGED_EVENT, HON_SESSION_INVALIDATED_EVENT } from '../session-invalidation';
import { OrganizationCrmError, schoolOrganizationAgreementApi } from '../organization-crm/http';
import { AgreementError, schoolAgreementApi, type SchoolAgreementApi } from './http';
import { schoolAgreementText, type SchoolAgreementKey } from './copy';
import styles from '../school-calendar/school-calendar.module.css';

/**
 * Settings > Membership agreement (0463 + 0748). A location writes the agreement families sign: one draft per language, then
 * Publish (English required, the saved drafts by version, "our school is responsible"). When the agreement came from the
 * organization (Organization CRM), LOCKED shows it read-only and STARTING_POINT may take a newer group version.
 */
type T = (key: SchoolAgreementKey, vars?: Record<string, string | number>) => string;
type Edits = Partial<Record<MembershipAgreementLanguage, { title: string; body: string }>>;
export type SchoolAgreementState = Readonly<{ state: 'LOADING' | 'DENIED' | 'UNAVAILABLE' | 'NO_SCHOOL' }
  | { state: 'READY'; read: MembershipAgreementRead; org: SchoolOrganizationAgreement | null }>;
type OrgApi = Pick<typeof schoolOrganizationAgreementApi, 'read' | 'takeUpdate'>;

/** The text shown for a language: the unsaved edit, else the saved draft, else empty. */
export function shownText(read: MembershipAgreementRead, edits: Edits, l: MembershipAgreementLanguage) {
  const d = read.drafts.find((x) => x.language === l);
  return edits[l] ?? { title: d?.title ?? '', body: d?.body ?? '' };
}
/** A language has unsaved changes when its edit differs from its saved draft. */
export function unsaved(read: MembershipAgreementRead, edits: Edits, l: MembershipAgreementLanguage): boolean {
  const e = edits[l]; if (!e) return false;
  const d = read.drafts.find((x) => x.language === l);
  return e.title !== (d?.title ?? '') || e.body !== (d?.body ?? '');
}
/** The drafts to publish (every saved draft, English first), or null when English has none or a change is unsaved. */
export function publishDrafts(read: MembershipAgreementRead, edits: Edits): { language: MembershipAgreementLanguage; version: number }[] | null {
  if (MEMBERSHIP_AGREEMENT_LANGUAGES.some((l) => unsaved(read, edits, l)) || !read.drafts.some((d) => d.language === 'en')) return null;
  return read.drafts.map((d) => ({ language: d.language, version: d.version }));
}

export type SchoolAgreementViewProps = Readonly<{
  t: T; view: SchoolAgreementState; busy: boolean; edits: Edits; responsible: boolean;
  message?: Readonly<{ text: string; error?: boolean }> | null;
  onRetry?: () => void; onEdit?: (l: MembershipAgreementLanguage, patch: { title?: string; body?: string }) => void;
  onSave?: (l: MembershipAgreementLanguage) => void; onResponsible?: (v: boolean) => void; onPublish?: () => void; onTakeUpdate?: () => void;
}>;

export function SchoolAgreementView(p: SchoolAgreementViewProps): React.ReactElement {
  const { t, view } = p;
  const header = <h1 className={styles.title ?? undefined}>{t('title')}</h1>;
  if (view.state !== 'READY') {
    const key: SchoolAgreementKey = view.state === 'LOADING' ? 'loading' : view.state === 'DENIED' ? 'denied' : view.state === 'NO_SCHOOL' ? 'noSchool' : 'unavailable';
    return <section data-testid="school-agreement">{header}<div className={styles.notice} role={view.state === 'LOADING' ? 'status' : 'alert'} data-testid="school-agreement-state">
      <p>{t(key)}</p>{view.state === 'UNAVAILABLE' ? <div><button type="button" className={styles.secondary} onClick={p.onRetry}>{t('retry')}</button></div> : null}</div></section>;
  }
  const { read, org } = view;
  const locked = org?.mode === 'LOCKED';
  const drafts = publishDrafts(read, p.edits);
  const s = read.summary;
  return <section data-testid="school-agreement" data-org-mode={org?.mode ?? 'NONE'}>
    {header}
    <p className={styles.intro}>{t('intro')}</p>
    {p.message ? <div className={styles.notice} role={p.message.error ? 'alert' : 'status'} data-testid="school-agreement-message"><p>{p.message.text}</p></div> : null}
    {org ? <div className={styles.notice} data-testid="school-agreement-org">
      <p>{t(locked ? 'orgLocked' : 'orgStarting')}</p>
      {!locked && org.newerVersion ? <><p>{t('orgNewer', { n: org.latestVersion })}</p><p className={styles.meta}>{t('takeNote')}</p>
        <div><button type="button" className={styles.primary} disabled={p.busy} onClick={p.onTakeUpdate}>{t('takeUpdate')}</button></div></> : null}
    </div> : null}
    <div className={styles.settingsSection} data-testid="school-agreement-current">
      <h2>{read.current ? t('current', { n: read.current.number }) : t('notPublished')}</h2>
      {read.current ? <p className={styles.meta}>{t('summary', { signed: s.signed, covered: s.covered, needs: s.needsNewVersion, not: s.notSigned })}</p> : null}
      {locked && read.current ? read.current.texts.map((x) => <article key={x.language} data-testid="school-agreement-text"><h3>{x.title}</h3>
        <p className={styles.meta} style={{ whiteSpace: 'pre-wrap' }}>{x.body}</p></article>) : null}
    </div>
    {locked ? null : <form className={styles.settingsForm} data-testid="school-agreement-form" onSubmit={(e) => { e.preventDefault(); p.onPublish?.(); }}>
      {MEMBERSHIP_AGREEMENT_LANGUAGES.map((l) => {
        const x = shownText(read, p.edits, l), changed = unsaved(read, p.edits, l), saved = read.drafts.some((d) => d.language === l);
        const ok = membershipAgreementTitleOk(x.title) && membershipAgreementBodyOk(x.body);
        return <fieldset key={l} className={styles.field} data-wide="true" data-testid={`school-agreement-${l}`}><legend>{t(`lang_${l}` as SchoolAgreementKey)}</legend>
          <label className={styles.field} data-wide="true">{t('heading')}<input name={`title-${l}`} value={x.title} maxLength={MEMBERSHIP_AGREEMENT_TITLE_MAX} disabled={p.busy}
            onChange={(e) => p.onEdit?.(l, { title: e.target.value })}/></label>
          <label className={styles.field} data-wide="true">{t('body')}<textarea name={`body-${l}`} value={x.body} maxLength={MEMBERSHIP_AGREEMENT_BODY_MAX} rows={l === 'en' ? 12 : 5}
            disabled={p.busy} onChange={(e) => p.onEdit?.(l, { body: e.target.value })}/></label>
          <div className={styles.actions}><span className={styles.meta}>{changed ? t('unsaved') : saved ? t('draftSaved') : t('noDraft')}</span>
            <button type="button" className={styles.secondary} disabled={p.busy || !changed || !ok} onClick={() => p.onSave?.(l)}>{p.busy ? t('saving') : t('saveDraft')}</button></div>
        </fieldset>;
      })}
      <label data-wide="true"><input type="checkbox" name="responsible" checked={p.responsible} disabled={p.busy} onChange={(e) => p.onResponsible?.(e.target.checked)}/> {t('responsible')}</label>
      <p className={styles.meta}>{drafts ? t('publishNote') : t('publishNeedsSave')}</p>
      <div className={styles.actions} data-wide="true"><button type="submit" className={styles.primary} disabled={p.busy || !drafts || !p.responsible}>{t('publish')}</button></div>
    </form>}
    {read.versions.length ? <div className={styles.settingsSection} data-testid="school-agreement-versions"><h2>{t('versions')}</h2>
      <ul className={styles.settingsList}>{read.versions.map((v) => <li key={v.versionId} className={styles.settingsRow}>
        {t('versionRow', { n: v.number, langs: v.languages.map((l) => l.toUpperCase()).join(' · '), count: v.signatures })}</li>)}</ul></div> : null}
  </section>;
}

/** Only a refused organization read (for example HQ viewing the school) means "not from the organization"; any other failure makes
 * the page unavailable, so a transient error never shows a LOCKED agreement as editable or hides Take update. */
export function organizationReadFallback(error: unknown): { agreement: null } {
  if (error instanceof OrganizationCrmError && error.kind === 'DENIED') return { agreement: null };
  throw error instanceof OrganizationCrmError && error.kind === 'SESSION' ? new AgreementError('SESSION') : new AgreementError('UNKNOWN');
}

/** Container: reads the agreement and whether it came from the organization; each command is one key kept for Try again when its outcome is unknown. */
export function SchoolAgreementSettings({ api = schoolAgreementApi, orgApi = schoolOrganizationAgreementApi }: { api?: SchoolAgreementApi; orgApi?: OrgApi }): React.ReactElement {
  const { preferences } = useLocale();
  const t: T = (key, vars) => schoolAgreementText(preferences.language, key, vars);
  const shell = useSchoolShell();
  const selection = shell.phase === 'READY' ? shell.selection : null;
  const orgId = selection?.organizationId ?? null, schoolId = selection?.schoolId ?? null;
  const [view, setView] = useState<SchoolAgreementState>({ state: 'LOADING' });
  const [edits, setEdits] = useState<Edits>({});
  const [responsible, setResponsible] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ text: string; error?: boolean } | null>(null);
  const [refresh, setRefresh] = useState(0);
  const gen = useRef(0), privacy = useRef(0), mounted = useRef(false), kept = useRef<{ what: string; key: string } | null>(null);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; gen.current++; privacy.current++; }; }, []);
  useEffect(() => onShellPrivacyEvent(() => {
    concealShellPrivateNow(); gen.current++; privacy.current++; kept.current = null;
    setEdits({}); setMessage(null); setResponsible(false); setView({ state: 'LOADING' });
  }, [HON_SESSION_INVALIDATED_EVENT, HON_SCHOOL_CONTEXT_CHANGED_EVENT]), []);

  useEffect(() => {
    const current = ++gen.current, shown = privacy.current;
    if (!orgId || !schoolId) { setView({ state: shell.phase === 'READY' ? 'NO_SCHOOL' : 'LOADING' }); return; }
    setView((v) => v.state === 'READY' ? v : { state: 'LOADING' });
    const owned = () => mounted.current && current === gen.current && shown === privacy.current;
    const abort = new AbortController(), signal = AbortSignal.any([abort.signal, AbortSignal.timeout(15000)]);
    Promise.all([api.read(schoolId, signal, owned), orgApi.read({ organizationId: orgId, schoolId }, signal, owned).catch(organizationReadFallback)]).then(
      ([read, org]) => { if (owned()) setView({ state: 'READY', read, org: org.agreement }); },
      (error) => { if (owned() && !abort.signal.aborted) setView({ state: error instanceof AgreementError && error.kind === 'DENIED' ? 'DENIED' : 'UNAVAILABLE' }); });
    return () => abort.abort();
  }, [api, orgApi, orgId, schoolId, refresh, shell.phase]);

  const keyFor = (what: string) => { if (kept.current?.what !== what) kept.current = { what, key: globalThis.crypto.randomUUID() }; return kept.current.key; };
  const run = useCallback(async (what: string, work: (key: string, signal: AbortSignal, owned: () => boolean) => Promise<string>, after?: () => void) => {
    if (busy) return;
    const shown = privacy.current, owned = () => mounted.current && shown === privacy.current;
    setBusy(true); setMessage(null);
    try {
      const text = await work(keyFor(what), AbortSignal.timeout(30000), owned);
      kept.current = null; if (owned()) { after?.(); setMessage({ text }); }
    } catch (error) {
      const kind = error instanceof AgreementError ? error.kind : 'UNKNOWN';
      if (kind !== 'UNKNOWN' && kind !== 'BUSY') kept.current = null;
      if (owned()) setMessage({ text: t(`err${kind}` as SchoolAgreementKey), error: true });
    } finally { if (owned()) { setBusy(false); setRefresh((n) => n + 1); } }
  }, [busy, t]);

  if (view.state !== 'READY') return <SchoolAgreementView t={t} view={view} busy={busy} edits={edits} responsible={responsible} onRetry={() => setRefresh((n) => n + 1)}/>;
  const read = view.read;
  return <SchoolAgreementView t={t} view={view} busy={busy} edits={edits} responsible={responsible} message={message}
    onRetry={() => setRefresh((n) => n + 1)}
    onEdit={(l, patch) => setEdits((e) => ({ ...e, [l]: { ...shownText(read, e, l), ...patch } }))}
    onResponsible={setResponsible}
    onSave={(l) => { const x = shownText(read, edits, l), expectedVersion = read.drafts.find((d) => d.language === l)?.version ?? 0;
      void run(`draft:${l}:${expectedVersion}:${x.title}:${x.body}`, async (key, signal, owned) => {
        await api.saveDraft({ schoolId: schoolId!, language: l, title: x.title, body: x.body, expectedVersion }, key, signal, owned); return t('draftSaved'); },
      () => setEdits((e) => { const n = { ...e }; delete n[l]; return n; })); }}
    onPublish={() => { const drafts = publishDrafts(read, edits); if (!drafts || !responsible) return;
      const expectedNumber = read.current?.number ?? 0;
      void run(`publish:${expectedNumber}:${JSON.stringify(drafts)}`, async (key, signal, owned) => {
        const r = await api.publish({ schoolId: schoolId!, expectedNumber, drafts, schoolResponsible: true }, key, signal, owned); return t('published', { n: r.number }); },
      () => setResponsible(false)); }}
    onTakeUpdate={() => { const org = view.org; if (!org || !orgId || !schoolId) return;
      void run(`take:${org.itemId}:${org.latestVersion}`, async (key, signal, owned) => {
        try { await orgApi.takeUpdate({ organizationId: orgId, schoolId }, org.itemId, key, signal, owned); } catch (e) {
          const k = e instanceof OrganizationCrmError ? e.kind : 'UNKNOWN';
          throw new AgreementError(k === 'SESSION' || k === 'DENIED' || k === 'INVALID' ? k : k === 'GONE' ? 'CHANGED' : 'UNKNOWN'); }
        return t('taken'); }); }}/>;
}
