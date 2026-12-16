'use client';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { PROGRAM_NAME_MAX_LENGTH, type CalendarSettings, type ManagedProgram, type SchoolOrganizationProgram, type UpdateProgramInput } from '@hon/contracts';
import { onShellPrivacyEvent } from '../school-shell/privacy';
import { HON_SCHOOL_CONTEXT_CHANGED_EVENT, HON_SESSION_INVALIDATED_EVENT } from '../session-invalidation';
import type { CardScope } from './cards-http';
import { ProgramError, programsApi, type ProgramsApi } from './programs-http';
import { agesText, settingsText, type SettingsKey } from './settings-copy';
import styles from './school-calendar.module.css';

/**
 * Calendar settings → Programs: add a program, change its name, description and ages, move it up or down, archive it and restore
 * it, right in the tab. Every program list and picker follows the order set here. Every change is a protected command; the page decides nothing on its own and reads the list again after each answer.
 */
type T = (key: SettingsKey, vars?: Record<string, string | number>) => string;
export type ProgramsRead = Readonly<{ state: 'LOADING' | 'DENIED' | 'UNAVAILABLE' } | { state: 'READY'; programs: readonly ManagedProgram[] }>;
export type ProgramDraft = Readonly<{
  programId: string | null; version: number | null; name: string; description: string; minText: string; maxText: string;
  /** The stored months and the text first shown for them, so an untouched age that is not whole years is kept exactly. */
  minMonths: number | null; maxMonths: number | null; minShown: string; maxShown: string;
}>;

const yearsText = (months: number | null) => months === null ? '' : months % 12 === 0 ? String(months / 12) : (Math.round(months / 1.2) / 10).toString();
export function emptyProgramDraft(): ProgramDraft {
  return { programId: null, version: null, name: '', description: '', minText: '', maxText: '', minMonths: null, maxMonths: null, minShown: '', maxShown: '' };
}
export function programDraftOf(p: ManagedProgram): ProgramDraft {
  const minText = yearsText(p.minimumAgeMonths), maxText = yearsText(p.maximumAgeMonths);
  return { programId: p.programId, version: p.version, name: p.name, description: p.description ?? '', minText, maxText,
    minMonths: p.minimumAgeMonths, maxMonths: p.maximumAgeMonths, minShown: minText, maxShown: maxText };
}
/** The update body for a draft, or null while a field is not acceptable. The server checks everything again. */
export function programInput(d: ProgramDraft): UpdateProgramInput | null {
  const months = (text: string, shown: string, stored: number | null): number | null | undefined => {
    const v = text.trim();
    if (v === shown.trim()) return stored;
    if (!v) return null;
    if (!/^\d{1,2}$/.test(v)) return undefined;
    return Number(v) * 12;
  };
  const name = d.name.trim(), description = d.description.trim();
  const min = months(d.minText, d.minShown, d.minMonths), max = months(d.maxText, d.maxShown, d.maxMonths);
  if (!name || name.length > 140 || /[\r\n]/.test(name) || description.length > 2000 || min === undefined || max === undefined
    || (min !== null && max !== null && max < min) || d.version === null) return null;
  return { expectedVersion: d.version, name, description: description || null, minimumAgeMonths: min, maximumAgeMonths: max };
}
/** The active programs with the one at index moved one place up (-1) or down (1); null when it cannot move that way. */
/** Duplicate (David, 2026-12-11): "<name> copy", then "<name> copy 2"…, unique among the school's programs and within the name limit. */
export function programCopyName(name: string, taken: readonly string[]): string {
  const used = new Set(taken.map((n) => n.toLowerCase()));
  for (let n = 1; n < 100; n += 1) {
    const tail = n === 1 ? ' copy' : ` copy ${n}`, candidate = `${name.slice(0, PROGRAM_NAME_MAX_LENGTH - tail.length).trimEnd()}${tail}`;
    if (!used.has(candidate.toLowerCase())) return candidate;
  }
  return `${name.slice(0, PROGRAM_NAME_MAX_LENGTH - 12).trimEnd()} copy ${Date.now() % 1000}`;
}

/** Duplicate: add "<name> copy", then give it the original's description and ages (its version comes from a fresh list, never a guess). */
export async function duplicateProgram(api: Pick<ProgramsApi, 'create' | 'list' | 'update'>, scope: CardScope, g: ManagedProgram, taken: readonly string[], key: string,
  signal: AbortSignal, owned: () => boolean, nextKey: () => string = () => crypto.randomUUID()): Promise<{ programId: string; name: string }> {
  const made = await api.create(scope, programCopyName(g.name, taken), key, signal, owned);
  if (g.description === null && g.minimumAgeMonths === null && g.maximumAgeMonths === null) return made;
  const fresh = (await api.list(scope, signal, owned)).programs.find((x) => x.programId === made.programId);
  if (!fresh) throw new ProgramError('UNKNOWN');
  return api.update(scope, made.programId, { expectedVersion: fresh.version, name: fresh.name, description: g.description, minimumAgeMonths: g.minimumAgeMonths,
    maximumAgeMonths: g.maximumAgeMonths }, nextKey(), signal, owned);
}

export function movedProgramOrder(active: readonly ManagedProgram[], index: number, by: -1 | 1): ManagedProgram[] | null {
  const to = index + by;
  if (index < 0 || index >= active.length || to < 0 || to >= active.length) return null;
  const order = [...active], [g] = order.splice(index, 1);
  order.splice(to, 0, g as ManagedProgram);
  return order;
}
const yearsOrNull = (months: number | null) => months === null ? null : Math.floor(months / 12);

export type ProgramsViewProps = Readonly<{
  t: T; read: ProgramsRead; busy: boolean; settings: CalendarSettings;
  onRetry?: (() => void) | undefined;
  onAdd?: ((name: string) => Promise<boolean>) | undefined;
  onSave?: ((d: ProgramDraft) => Promise<boolean>) | undefined;
  onArchive?: ((p: ManagedProgram) => Promise<boolean>) | undefined;
  /** Makes a new program with this one's details and "copy" in its name. */
  onDuplicate?: ((p: ManagedProgram) => Promise<boolean>) | undefined;
  onRestore?: ((p: ManagedProgram) => Promise<boolean>) | undefined;
  /** The active programs in their new order. */
  onMove?: ((order: readonly ManagedProgram[]) => Promise<boolean>) | undefined;
  /** 0746: programs that came from the organization, by program id. Locked ones cannot be edited or archived here. */
  organization?: ReadonlyMap<string, SchoolOrganizationProgram> | undefined;
  onTakeUpdate?: ((p: ManagedProgram) => Promise<boolean>) | undefined;
  /** Tests open a form or the archive question without clicking. */
  initialDraft?: ProgramDraft | null; initialArchiving?: ManagedProgram | null; initialAdding?: boolean;
}>;

export function ProgramsView(p: ProgramsViewProps): React.ReactElement {
  const { t, read } = p;
  const [adding, setAdding] = useState(p.initialAdding ?? false);
  const [newName, setNewName] = useState('');
  const [draft, setDraft] = useState<ProgramDraft | null>(p.initialDraft ?? null);
  const [archiving, setArchiving] = useState<ManagedProgram | null>(p.initialArchiving ?? null);
  const [invalid, setInvalid] = useState(false);
  const shared = (programId: string) => p.settings.shareCalendars.filter((c) => c.programId === programId);
  if (read.state !== 'READY') {
    return <div className={styles.notice} role={read.state === 'LOADING' ? 'status' : 'alert'} data-testid="programs-state">
      <p>{t(read.state === 'LOADING' ? 'progLoading' : read.state === 'DENIED' ? 'progDenied' : 'progUnavailable')}</p>
      {read.state === 'UNAVAILABLE' ? <div><button type="button" className={styles.secondary} onClick={p.onRetry}>{t('retry')}</button></div> : null}</div>;
  }
  const active = read.programs.filter((g) => g.status === 'ACTIVE'), archived = read.programs.filter((g) => g.status === 'ARCHIVED');
  const submitNew = (e: React.FormEvent) => {
    e.preventDefault();
    const name = newName.trim();
    if (!name || name.length > 140) { setInvalid(true); return; }
    setInvalid(false);
    void p.onAdd?.(name).then((ok) => { if (ok) { setNewName(''); setAdding(false); } });
  };
  const submitEdit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!draft || !programInput(draft)) { setInvalid(true); return; }
    setInvalid(false);
    void p.onSave?.(draft).then((ok) => { if (ok) setDraft(null); });
  };
  const set = (patch: Partial<ProgramDraft>) => setDraft((d) => d ? { ...d, ...patch } : d);
  const editForm = (d: ProgramDraft) => <form className={styles.settingsForm} onSubmit={submitEdit} data-testid="program-edit-form" aria-label={`${t('progEdit')}: ${d.name}`}>
    <label className={styles.field} data-wide="true">{t('progName')}<input value={d.name} maxLength={140} required disabled={p.busy} onChange={(e) => set({ name: e.target.value })}/></label>
    <label className={styles.field} data-wide="true">{t('progDescription')}<textarea value={d.description} maxLength={2000} rows={2} disabled={p.busy} onChange={(e) => set({ description: e.target.value })}/></label>
    <label className={styles.field}>{t('progMinAge')}<input value={d.minText} inputMode="numeric" maxLength={4} disabled={p.busy} onChange={(e) => set({ minText: e.target.value })}/></label>
    <label className={styles.field}>{t('progMaxAge')}<input value={d.maxText} inputMode="numeric" maxLength={4} disabled={p.busy} onChange={(e) => set({ maxText: e.target.value })}/></label>
    {invalid ? <p className={styles.meta} role="alert">{t('progCheck')}</p> : null}
    <div className={styles.actions} data-wide="true">
      <button type="submit" className={styles.primary} disabled={p.busy}>{p.busy ? t('saving') : t('progSave')}</button>
      <button type="button" className={styles.secondary} disabled={p.busy} onClick={() => { setDraft(null); setInvalid(false); }}>{t('progCancel')}</button>
    </div>
  </form>;
  const move = (index: number, by: -1 | 1) => { const order = movedProgramOrder(active, index, by); if (order) void p.onMove?.(order); };
  const row = (g: ManagedProgram, index: number) => {
    if (draft?.programId === g.programId) return <li key={g.programId} className={styles.settingsRow} data-testid="program">{editForm(draft)}</li>;
    const ages = agesText(t, yearsOrNull(g.minimumAgeMonths), yearsOrNull(g.maximumAgeMonths));
    const calendars = shared(g.programId).map((c) => `${c.name}: ${t('upcoming', { n: c.upcomingCount ?? 0 })}`).join(' · ');
    const isArchived = g.status === 'ARCHIVED';
    const org = p.organization?.get(g.programId), locked = org?.mode === 'LOCKED';
    return <li key={g.programId} className={styles.settingsRow} data-testid="program" data-archived={isArchived ? 'true' : undefined} data-organization={org?.mode}>
      <div><strong>{g.name}</strong>{isArchived ? <span className={styles.meta}> · {t('progArchivedTag')}</span> : null}
        {org ? <span className={styles.meta} data-testid="program-organization"> · {t(locked ? 'progOrgLocked' : 'progOrgStarting')}</span> : null}
        {org?.newerVersion ? <p className={styles.meta} role="note">{t('progOrgNewer')}</p> : null}
        {g.description ? <p className={styles.meta}>{g.description}</p> : null}
        {[ages, isArchived ? '' : calendars].filter(Boolean).length ? <p className={styles.meta}>{[ages, isArchived ? '' : calendars].filter(Boolean).join(' · ')}</p> : null}</div>
      <div className={styles.actions}>
        {isArchived
          ? <button type="button" className={styles.secondary} disabled={p.busy} onClick={() => void p.onRestore?.(g)} aria-label={`${t('progRestore')}: ${g.name}`}>{t('progRestore')}</button>
          : <>
            {active.length > 1 ? <>
              <button type="button" className={styles.secondary} disabled={p.busy || draft !== null || index === 0} onClick={() => move(index, -1)}
                aria-label={`${t('progMoveUp')}: ${g.name}`} title={t('progMoveUp')}>↑</button>
              <button type="button" className={styles.secondary} disabled={p.busy || draft !== null || index === active.length - 1} onClick={() => move(index, 1)}
                aria-label={`${t('progMoveDown')}: ${g.name}`} title={t('progMoveDown')}>↓</button>
            </> : null}
            {org?.newerVersion ? <button type="button" className={styles.primary} disabled={p.busy || draft !== null} onClick={() => void p.onTakeUpdate?.(g)}
              aria-label={`${t('progOrgTake')}: ${g.name}`}>{t('progOrgTake')}</button> : null}
            {locked ? null : <>
              <button type="button" className={styles.secondary} disabled={p.busy || draft !== null} onClick={() => { setDraft(programDraftOf(g)); setInvalid(false); setAdding(false); }}
                aria-label={`${t('progEdit')}: ${g.name}`}>{t('progEdit')}</button>
              <button type="button" className={styles.secondary} disabled={p.busy} onClick={() => setArchiving(g)} aria-label={`${t('progArchive')}: ${g.name}`}>{t('progArchive')}</button>
            </>}
            {p.onDuplicate ? <button type="button" className={styles.secondary} disabled={p.busy || draft !== null} onClick={() => void p.onDuplicate?.(g)}
              aria-label={`${t('progDuplicate')}: ${g.name}`}>{t('progDuplicate')}</button> : null}
          </>}
      </div>
    </li>;
  };
  return <div className={styles.settingsSection} data-testid="settings-programs">
    <p className={styles.intro}>{t('programsIntro')}</p>
    {archiving ? <div className={styles.notice} role="alertdialog" aria-label={t('progArchive')} data-testid="program-archive-ask">
      <p>{t('progArchiveAsk', { name: archiving.name })}</p>
      <div className={styles.actions}>
        <button type="button" className={styles.primary} disabled={p.busy} onClick={() => { const g = archiving; void p.onArchive?.(g).then(() => setArchiving(null)); }}>{t('progArchiveYes')}</button>
        <button type="button" className={styles.secondary} disabled={p.busy} onClick={() => setArchiving(null)}>{t('progKeep')}</button>
      </div></div> : null}
    {active.length ? <ul className={styles.settingsList}>{active.map((g, i) => row(g, i))}</ul> : <p className={styles.notice}>{t('programsNone')}</p>}
    {adding ? <form className={styles.settingsForm} onSubmit={submitNew} data-testid="program-add-form" aria-label={t('progAdd')}>
      <label className={styles.field} data-wide="true">{t('progName')}<input value={newName} maxLength={140} required autoComplete="off" disabled={p.busy} onChange={(e) => setNewName(e.target.value)}/></label>
      {invalid && draft === null ? <p className={styles.meta} role="alert">{t('progCheck')}</p> : null}
      <div className={styles.actions}>
        <button type="submit" className={styles.primary} disabled={p.busy || !newName.trim()}>{p.busy ? t('saving') : t('progAdd')}</button>
        <button type="button" className={styles.secondary} disabled={p.busy} onClick={() => { setAdding(false); setNewName(''); setInvalid(false); }}>{t('progCancel')}</button>
      </div></form>
      : <div><button type="button" className={styles.primary} disabled={p.busy} onClick={() => { setAdding(true); setDraft(null); setInvalid(false); }}>{t('progAdd')}</button></div>}
    {archived.length ? <>
      <h3 className={styles.meta}>{t('progArchivedTitle')}</h3>
      <ul className={styles.settingsList} data-testid="programs-archived">{archived.map((g, i) => row(g, i))}</ul></> : null}
  </div>;
}

const signalFor = (abort: AbortController) => AbortSignal.any([abort.signal, AbortSignal.timeout(20000)]);

/** Reads the programs and runs each command with a new key. onChanged lets the settings page read its own view again. */
export function ProgramsManager({ language, scope, settings, onChanged, api = programsApi }: {
  language: string; scope: CardScope; settings: CalendarSettings; onChanged: () => void; api?: ProgramsApi;
}): React.ReactElement {
  const t: T = (key, vars) => settingsText(language, key, vars);
  const [read, setRead] = useState<ProgramsRead>({ state: 'LOADING' });
  const [organization, setOrganization] = useState<ReadonlyMap<string, SchoolOrganizationProgram>>(new Map());
  const [refresh, setRefresh] = useState(0);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ text: string; error?: boolean } | null>(null);
  const mounted = useRef(false), privacy = useRef(0);
  const changed = useRef(onChanged); changed.current = onChanged;
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; privacy.current++; }; }, []);
  useEffect(() => onShellPrivacyEvent(() => { privacy.current++; setRead({ state: 'LOADING' }); setMessage(null); }, [HON_SESSION_INVALIDATED_EVENT, HON_SCHOOL_CONTEXT_CHANGED_EVENT]), []);
  useEffect(() => {
    const shown = privacy.current, abort = new AbortController();
    const owned = () => mounted.current && shown === privacy.current && !abort.signal.aborted;
    api.list(scope, signalFor(abort), owned).then((list) => { if (owned()) setRead({ state: 'READY', programs: list.programs }); },
      (error) => { if (owned()) setRead({ state: error instanceof ProgramError && error.kind === 'DENIED' ? 'DENIED' : 'UNAVAILABLE' }); });
    // Which programs came from the organization; without an answer every program shows as the school's own (the server still refuses Locked edits).
    api.organization?.(scope, signalFor(abort), owned).then((o) => { if (owned()) setOrganization(new Map(o.programs.map((x) => [x.programId, x]))); },
      () => { if (owned()) setOrganization(new Map()); });
    return () => abort.abort();
  }, [scope.organizationId, scope.schoolId, refresh, api]); // eslint-disable-line react-hooks/exhaustive-deps

  const run = useCallback(<R,>(send: (key: string, signal: AbortSignal, owned: () => boolean) => Promise<R>, done: (r: R) => string) => {
    if (busy) return Promise.resolve(false);
    const shown = privacy.current, abort = new AbortController();
    const owned = () => mounted.current && shown === privacy.current;
    setBusy(true); setMessage(null);
    return send(crypto.randomUUID(), signalFor(abort), owned).then((r) => {
      if (!owned()) return false;
      setBusy(false); setMessage({ text: done(r) }); setRefresh((n) => n + 1); changed.current(); return true;
    }, (error) => {
      if (!owned()) return false;
      const kind = error instanceof ProgramError ? error.kind : 'UNKNOWN';
      setBusy(false); setMessage({ text: t(`err${kind}` as SettingsKey), error: true });
      if (['CHANGED', 'GONE', 'UNKNOWN'].includes(kind)) setRefresh((n) => n + 1);
      return false;
    });
  }, [busy, language, scope.organizationId, scope.schoolId, api]); // eslint-disable-line react-hooks/exhaustive-deps

  return <div data-testid="programs-manager">
    {message ? <p className={styles.notice} role={message.error ? 'alert' : 'status'} data-testid="programs-message">{message.text}</p> : null}
    <ProgramsView t={t} read={read} busy={busy} settings={settings} onRetry={() => setRefresh((n) => n + 1)}
      onAdd={(name) => run((key, signal, owned) => api.create(scope, name, key, signal, owned), (r) => t('progAdded', { name: r.name }))}
      onSave={(d) => { const input = programInput(d); if (!input || !d.programId) return Promise.resolve(false); const programId = d.programId;
        return run((key, signal, owned) => api.update(scope, programId, input, key, signal, owned), (r) => t('progSaved', { name: r.name })); }}
      onDuplicate={(g) => run((key, signal, owned) => duplicateProgram(api, scope, g, read.state === 'READY' ? read.programs.map((x) => x.name) : [], key, signal, owned),
        (r) => t('progCopied', { name: r.name }))}
      onArchive={(g) => run((key, signal, owned) => api.archive(scope, g.programId, g.version, key, signal, owned), (r) => t('progArchived', { name: r.name }))}
      onRestore={(g) => run((key, signal, owned) => api.restore(scope, g.programId, g.version, key, signal, owned), (r) => t('progRestored', { name: r.name }))}
      onMove={(order) => run((key, signal, owned) => api.reorder(scope, order.map((g) => ({ programId: g.programId, expectedVersion: g.version })), key, signal, owned),
        () => t('progMoved'))}
      organization={organization}
      onTakeUpdate={(g) => run((key, signal, owned) => api.takeOrganizationUpdate ? api.takeOrganizationUpdate(scope, g.programId, key, signal, owned)
        : Promise.reject(new ProgramError('UNKNOWN')), () => t('progOrgTaken', { name: g.name }))}/>
  </div>;
}
