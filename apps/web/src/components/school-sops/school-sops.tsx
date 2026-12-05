'use client';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  SOP_BODY_MAX, SOP_CATEGORY_MAX, SOP_TITLE_MAX, validateSopContent, type SchoolSopCommand, type SchoolSopDetail, type SchoolSopList,
  type SchoolSopSummary, type SopContent,
} from '@hon/contracts';
import { useLocale } from '../localization/provider';
import { useSchoolShell } from '../school-shell/context';
import { concealShellPrivateNow, onShellPrivacyEvent } from '../school-shell/privacy';
import { HON_SCHOOL_CONTEXT_CHANGED_EVENT, HON_SESSION_INVALIDATED_EVENT } from '../session-invalidation';
import { SopError, schoolSopApi, type SchoolSopApi } from './http';
import { sopText, type SopKey } from './copy';
import styles from '../school-calendar/school-calendar.module.css';

/**
 * Staff SOPs (0751), School CRM: every staff member reads the location's SOPs and acknowledges the current version; people
 * with sop.manage write, edit (a new version everyone reads again), archive and restore them and see who has read each one.
 * A SOP the organization sends is shown locked. The page decides nothing: the server re-proves every call.
 */
type T = (key: SopKey, vars?: Record<string, string | number>) => string;
export type SopView = Readonly<{ state: 'LOADING' | 'DENIED' | 'UNAVAILABLE' | 'NO_SCHOOL' } | { state: 'READY'; list: SchoolSopList }>;
export interface SopForm { sopId: string | null; revision: number; title: string; category: string; body: string }

export const newSopForm = (): SopForm => ({ sopId: null, revision: 1, title: '', category: '', body: '' });
export const editSopForm = (s: SchoolSopDetail): SopForm => ({ sopId: s.sopId, revision: s.revision, title: s.title, category: s.category, body: s.body });
/** The command for the form, or null while a field is not acceptable. */
export function sopCommand(form: SopForm): SchoolSopCommand | null {
  let content: SopContent;
  try { content = validateSopContent({ title: form.title, category: form.category, body: form.body }); } catch { return null; }
  return form.sopId ? { operation: 'UPDATE', sopId: form.sopId, expectedRevision: form.revision, ...content } : { operation: 'CREATE', ...content };
}
/** Active SOPs by category (in the server's order), archived ones last. */
export function byCategory(sops: readonly SchoolSopSummary[]): { category: string; sops: SchoolSopSummary[] }[] {
  const groups = new Map<string, SchoolSopSummary[]>();
  for (const s of sops) if (s.status === 'ACTIVE') groups.set(s.category, [...(groups.get(s.category) ?? []), s]);
  return [...groups].map(([category, list]) => ({ category, sops: list }));
}

export type SchoolSopsViewProps = Readonly<{
  t: T; view: SopView; busy: boolean; open?: SchoolSopDetail | null; form?: SopForm | null;
  message?: Readonly<{ text: string; error?: boolean }> | null;
  onRetry?: () => void; onOpen?: (sopId: string) => void; onClose?: () => void; onForm?: (form: SopForm | null) => void;
  onSave?: (form: SopForm) => void; onArchive?: (s: SchoolSopSummary, restore: boolean) => void; onAcknowledge?: (s: SchoolSopDetail) => void;
}>;

export function SchoolSopsView(p: SchoolSopsViewProps): React.ReactElement {
  const { t, view } = p;
  const [invalid, setInvalid] = useState(false);
  const header = <h1 className={styles.title ?? undefined}>{t('title')}</h1>;
  if (view.state !== 'READY') {
    const key: SopKey = view.state === 'LOADING' ? 'loading' : view.state === 'DENIED' ? 'denied' : view.state === 'NO_SCHOOL' ? 'noSchool' : 'unavailable';
    return <section data-testid="school-sops">{header}<div className={styles.notice} role={view.state === 'LOADING' ? 'status' : 'alert'} data-testid="school-sops-state">
      <p>{t(key)}</p>{view.state === 'UNAVAILABLE' ? <div><button type="button" className={styles.secondary} onClick={p.onRetry}>{t('retry')}</button></div> : null}</div></section>;
  }
  const { list } = view, manage = list.canManage, form = p.form ?? null, open = p.open ?? null;
  const set = (patch: Partial<SopForm>) => { if (form) p.onForm?.({ ...form, ...patch }); };
  const editor = (f: SopForm) => <form className={styles.settingsForm} data-testid="school-sop-form" aria-label={f.sopId ? `${t('edit')}: ${f.title}` : t('add')}
    onSubmit={(e) => { e.preventDefault(); if (!sopCommand(f)) { setInvalid(true); return; } setInvalid(false); p.onSave?.(f); }}>
    <label className={styles.field} data-wide="true">{t('sopTitle')}<input name="sop-title" value={f.title} maxLength={SOP_TITLE_MAX} required disabled={p.busy}
      onChange={(e) => set({ title: e.target.value })}/></label>
    <label className={styles.field} data-wide="true">{t('category')}<input name="sop-category" value={f.category} maxLength={SOP_CATEGORY_MAX} required disabled={p.busy}
      placeholder={t('categoryHint')} list="school-sop-categories" onChange={(e) => set({ category: e.target.value })}/></label>
    <datalist id="school-sop-categories">{[...new Set(list.sops.map((s) => s.category))].map((c) => <option key={c} value={c}/>)}</datalist>
    <label className={styles.field} data-wide="true">{t('body')}<textarea name="sop-body" value={f.body} maxLength={SOP_BODY_MAX} rows={12} required disabled={p.busy}
      onChange={(e) => set({ body: e.target.value })}/></label>
    {invalid ? <p className={styles.meta} role="alert">{t('check')}</p> : null}
    <div className={styles.actions} data-wide="true">
      <button type="submit" className={styles.primary} disabled={p.busy}>{p.busy ? t('saving') : t('save')}</button>
      <button type="button" className={styles.secondary} disabled={p.busy} onClick={() => { setInvalid(false); p.onForm?.(null); }}>{t('cancel')}</button>
    </div>
  </form>;
  const row = (s: SchoolSopSummary) => {
    const locked = s.organization !== null, archived = s.status === 'ARCHIVED';
    if (form?.sopId === s.sopId) return <li key={s.sopId} className={styles.settingsRow} data-testid="school-sop">{editor(form)}</li>;
    return <li key={s.sopId} className={styles.settingsRow} data-testid="school-sop" data-status={s.status} data-read={s.acknowledgedAt ? 'yes' : 'no'}>
      <div>
        <strong>{s.title}</strong> <span className={styles.meta}>· {t('version', { n: s.version })}{archived ? ` · ${t('archived')}` : ''}{locked ? ` · ${t('fromOrg')}` : ''}</span>
        {archived ? null : <p className={styles.meta} data-testid="school-sop-read-state">{s.acknowledgedAt ? t('readDone', { n: s.version }) : t('readNew')}</p>}
        {manage && s.staffCount !== undefined && !archived
          ? <p className={styles.meta} data-testid="school-sop-counts">{t('counts', { read: s.acknowledgedCount ?? 0, staff: s.staffCount, n: s.version })}</p> : null}
      </div>
      <div className={styles.actions}>
        {archived ? null : <button type="button" className={styles.secondary} disabled={p.busy} onClick={() => p.onOpen?.(s.sopId)} aria-label={`${t('open')}: ${s.title}`}>{t('open')}</button>}
        {manage && !locked ? <button type="button" className={styles.secondary} disabled={p.busy || form !== null} aria-label={`${t(archived ? 'restore' : 'archive')}: ${s.title}`}
          onClick={() => p.onArchive?.(s, archived)}>{t(archived ? 'restore' : 'archive')}</button> : null}
      </div>
    </li>;
  };
  const archived = list.sops.filter((s) => s.status === 'ARCHIVED');
  return <section data-testid="school-sops">
    {header}
    <p className={styles.intro}>{t('intro')}</p>
    {p.message ? <div className={styles.notice} role={p.message.error ? 'alert' : 'status'} data-testid="school-sops-message"><p>{p.message.text}</p></div> : null}
    {open ? <article className={styles.settingsSection} data-testid="school-sop-open" aria-label={open.title}>
      <h2>{open.title}</h2>
      <p className={styles.meta}>{open.category} · {t('version', { n: open.version })}{open.organization ? ` · ${t('fromOrg')}` : ''}</p>
      {open.organization && manage ? <p className={styles.meta}>{t('fromOrgNote')}</p> : null}
      <div style={{ whiteSpace: 'pre-wrap' }} data-testid="school-sop-body">{open.body}</div>
      <div className={styles.actions}>
        {open.acknowledgedAt ? <span className={styles.meta}>{t('readDone', { n: open.version })}</span>
          : <button type="button" className={styles.primary} disabled={p.busy} onClick={() => p.onAcknowledge?.(open)}>{t('readIt')}</button>}
        {manage && !open.organization && open.status === 'ACTIVE'
          ? <button type="button" className={styles.secondary} disabled={p.busy || form !== null} onClick={() => p.onForm?.(editSopForm(open))}>{t('edit')}</button> : null}
        <button type="button" className={styles.secondary} disabled={p.busy} onClick={p.onClose}>{t('close')}</button>
      </div>
      {form?.sopId === open.sopId ? editor(form) : null}
      {open.staff ? <div data-testid="school-sop-staff"><h3>{t('staffHeading', { n: open.version })}</h3>
        <ul className={styles.settingsList}>{open.staff.map((x) => <li key={x.principalId} data-read={x.acknowledgedAt ? 'yes' : 'no'}>
          {x.name}: {x.acknowledgedAt ? t('staffRead') : t('staffNotYet')}</li>)}</ul></div> : null}
    </article> : null}
    {list.sops.some((s) => s.status === 'ACTIVE') ? byCategory(list.sops).map((g) => <div key={g.category} className={styles.settingsSection} data-testid="school-sop-category">
      <h2>{g.category}</h2><ul className={styles.settingsList}>{g.sops.map(row)}</ul></div>)
      : <p className={styles.notice}>{t('none')}</p>}
    {manage ? form && !form.sopId ? editor(form)
      : <div><button type="button" className={styles.primary} disabled={p.busy || form !== null} onClick={() => { setInvalid(false); p.onForm?.(newSopForm()); }}>{t('add')}</button></div> : null}
    {manage && archived.length ? <div className={styles.settingsSection} data-testid="school-sops-archived"><h2>{t('archivedHeading')}</h2>
      <ul className={styles.settingsList}>{archived.map(row)}</ul></div> : null}
  </section>;
}

/** Container: reads the list (and one open SOP); each command keeps its key for Try again while its outcome is unknown. */
export function SchoolSopsPage({ api = schoolSopApi }: { api?: SchoolSopApi }): React.ReactElement {
  const { preferences } = useLocale();
  const t: T = (key, vars) => sopText(preferences.language, key, vars);
  const shell = useSchoolShell();
  const selection = shell.phase === 'READY' ? shell.selection : null;
  const orgId = selection?.organizationId ?? null, schoolId = selection?.schoolId ?? null;
  const [view, setView] = useState<SopView>({ state: 'LOADING' });
  const [open, setOpen] = useState<SchoolSopDetail | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  const [form, setForm] = useState<SopForm | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ text: string; error?: boolean } | null>(null);
  const [refresh, setRefresh] = useState(0);
  const gen = useRef(0), privacy = useRef(0), mounted = useRef(false), kept = useRef<{ what: string; key: string } | null>(null);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; gen.current++; privacy.current++; }; }, []);
  useEffect(() => onShellPrivacyEvent(() => {
    concealShellPrivateNow(); gen.current++; privacy.current++; kept.current = null;
    setOpen(null); setOpenId(null); setForm(null); setMessage(null); setView({ state: 'LOADING' });
  }, [HON_SESSION_INVALIDATED_EVENT, HON_SCHOOL_CONTEXT_CHANGED_EVENT]), []);

  useEffect(() => {
    const current = ++gen.current, shown = privacy.current;
    if (!orgId || !schoolId) { setView({ state: shell.phase === 'READY' ? 'NO_SCHOOL' : 'LOADING' }); return; }
    setView((v) => v.state === 'READY' ? v : { state: 'LOADING' });
    const owned = () => mounted.current && current === gen.current && shown === privacy.current;
    const abort = new AbortController(), signal = AbortSignal.any([abort.signal, AbortSignal.timeout(15000)]), scope = { organizationId: orgId, schoolId };
    Promise.all([api.list(scope, signal, owned), openId ? api.read(scope, openId, signal, owned).catch((e: unknown) => {
      if (e instanceof SopError && e.kind === 'GONE') return null; throw e; }) : Promise.resolve(null)]).then(
      ([list, one]) => { if (!owned()) return; setView({ state: 'READY', list }); setOpen(one?.sop ?? null); if (!one) setOpenId(null); },
      (error) => { if (owned() && !abort.signal.aborted) setView({ state: error instanceof SopError && error.kind === 'DENIED' ? 'DENIED' : 'UNAVAILABLE' }); });
    return () => abort.abort();
  }, [api, orgId, schoolId, openId, refresh, shell.phase]);

  const keyFor = (what: string) => { if (kept.current?.what !== what) kept.current = { what, key: globalThis.crypto.randomUUID() }; return kept.current.key; };
  const run = useCallback(async (what: string, work: (key: string, signal: AbortSignal, owned: () => boolean) => Promise<string>, after?: () => void) => {
    if (busy || !orgId || !schoolId) return;
    const shown = privacy.current, owned = () => mounted.current && shown === privacy.current;
    setBusy(true); setMessage(null);
    try {
      const text = await work(keyFor(what), AbortSignal.timeout(30000), owned);
      kept.current = null; if (owned()) { after?.(); setMessage({ text }); }
    } catch (error) {
      const kind = error instanceof SopError ? error.kind : 'UNKNOWN';
      if (kind !== 'UNKNOWN') kept.current = null;
      if (owned()) setMessage({ text: t(`err${kind}` as SopKey), error: true });
    } finally { if (owned()) { setBusy(false); setRefresh((n) => n + 1); } }
  }, [busy, orgId, schoolId, t]);
  const scope = orgId && schoolId ? { organizationId: orgId, schoolId } : null;

  return <SchoolSopsView t={t} view={view} busy={busy} open={open} form={form} message={message}
    onRetry={() => setRefresh((n) => n + 1)}
    onOpen={(sopId) => { setForm(null); setMessage(null); setOpenId(sopId); setRefresh((n) => n + 1); }}
    onClose={() => { setOpen(null); setOpenId(null); setForm(null); }}
    onForm={setForm}
    onSave={(f) => { const input = sopCommand(f); if (!input || !scope) return;
      void run(`save:${JSON.stringify(input)}`, async (key, signal, owned) => {
        const r = await api.command(scope, input, key, signal, owned); return t('saved', { name: r.sop.title }); }, () => setForm(null)); }}
    onArchive={(s, restore) => { if (!scope) return;
      const input: SchoolSopCommand = { operation: restore ? 'RESTORE' : 'ARCHIVE', sopId: s.sopId, expectedRevision: s.revision };
      void run(`state:${JSON.stringify(input)}`, async (key, signal, owned) => {
        await api.command(scope, input, key, signal, owned); return t(restore ? 'restoredDone' : 'archivedDone', { name: s.title }); },
      () => { if (openId === s.sopId) { setOpen(null); setOpenId(null); } }); }}
    onAcknowledge={(s) => { if (!scope) return;
      void run(`ack:${s.sopId}:${s.version}`, async (_key, signal, owned) => {
        await api.acknowledge(scope, s.sopId, s.version, signal, owned); return t('acknowledged', { name: s.title }); }); }}/>;
}
