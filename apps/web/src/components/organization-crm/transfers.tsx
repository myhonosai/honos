'use client';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import type { OrganizationCrmLocation, OrganizationStudentSearch, OrganizationStudentTransfer, OrganizationStudentTransferInput, OrganizationTransferMembership } from '@hon/contracts';
import { OrganizationCrmError, organizationTransfersApi, type OrganizationGroupScope, type OrganizationTransfersApi } from './http';
import type { OrganizationCrmKey } from './copy';
import styles from '../school-calendar/school-calendar.module.css';

/**
 * Organization CRM: move a student (0755). The group owner picks the location the student is at, finds the student by name,
 * picks the location they move to and whether the membership stays where it is or a new one starts there. Belts and history
 * move; consents, messages, payment methods and billing never do, and HON never cancels, refunds or charges as part of a move.
 */
type T = (key: OrganizationCrmKey, vars?: Record<string, string | number>) => string;
export type TransfersRead = { state: 'LOADING' } | { state: 'UNAVAILABLE' } | { state: 'READY'; transfers: readonly OrganizationStudentTransfer[] };
export type StudentsRead = { state: 'IDLE' } | { state: 'LOADING' } | { state: 'UNAVAILABLE' } | { state: 'READY'; search: OrganizationStudentSearch };
export interface TransferForm { fromSchoolId: string; toSchoolId: string; text: string; studentProfileId: string; membership: OrganizationTransferMembership | '' }
export const EMPTY_TRANSFER_FORM: TransferForm = Object.freeze({ fromSchoolId: '', toSchoolId: '', text: '', studentProfileId: '', membership: '' });

/** The move for the form, or null while it is not complete. */
export function transferInput(form: TransferForm): OrganizationStudentTransferInput | null {
  if (!form.fromSchoolId || !form.toSchoolId || form.fromSchoolId === form.toSchoolId || !form.studentProfileId || !form.membership) return null;
  return { fromSchoolId: form.fromSchoolId, studentProfileId: form.studentProfileId, toSchoolId: form.toSchoolId, membership: form.membership };
}

/** What moved with a student, as the lines both locations see. */
export function transferLines(t: T, transfer: OrganizationStudentTransfer, where: (schoolId: string) => string): string[] {
  const from = where(transfer.fromSchoolId), to = where(transfer.toSchoolId), s = transfer.summary;
  const lines = [transfer.membership === 'KEEP'
    ? `${t('transferKept', { from })}${s.memberships.length ? `: ${s.memberships.map((m) => m.planCode).join(', ')}` : ''}`
    : t('transferNew', { to })];
  lines.push(s.attendance.classes ? t('transferClasses', { count: s.attendance.classes, first: s.attendance.first ?? '', last: s.attendance.last ?? '' }) : t('transferNoClasses'));
  const moved = s.beltsMoved.filter((b) => b.result !== 'NOT_MATCHED');
  if (moved.length) lines.push(moved.map((b) => `${b.program}: ${b.belt}`).join(', '));
  const missing = s.beltsMoved.filter((b) => b.result === 'NOT_MATCHED');
  if (missing.length) lines.push(t('transferBeltsNotMatched', { to, belts: missing.map((b) => `${b.program} ${b.belt}`).join(', ') }));
  if (s.achievements.length) lines.push(s.achievements.map((a) => `${a.name} (${a.on})`).join(', '));
  return lines;
}

export function TransferList({ t, transfers, where }: { t: T; transfers: readonly OrganizationStudentTransfer[]; where: (schoolId: string) => string }): React.ReactElement {
  if (!transfers.length) return <p className={styles.notice}>{t('transferHistoryNone')}</p>;
  return <ul className={styles.settingsList}>{transfers.map((x) => <li key={x.transferId} data-testid="organization-transfer">
    <strong>{t('transferLine', { name: x.studentName, from: where(x.fromSchoolId), to: where(x.toSchoolId), date: x.createdAt.slice(0, 10) })}</strong>
    <ul>{transferLines(t, x, where).map((line, i) => <li key={i} className={styles.meta}>{line}</li>)}</ul>
  </li>)}</ul>;
}

export function OrganizationTransfersView({ t, locations, read, students, busy, message, onSearch, onMove, onRetry, initialForm }: {
  t: T; locations: readonly OrganizationCrmLocation[]; read: TransfersRead; students: StudentsRead; busy: boolean;
  message?: { text: string; lines?: string[]; error?: boolean } | null;
  onSearch?: (schoolId: string, text: string) => void; onMove?: (input: OrganizationStudentTransferInput, name: string) => Promise<boolean>; onRetry?: () => void;
  initialForm?: TransferForm;
}): React.ReactElement {
  const [form, setForm] = useState<TransferForm>(initialForm ?? EMPTY_TRANSFER_FORM);
  const where = (schoolId: string) => locations.find((l) => l.schoolId === schoolId)?.name ?? '';
  const found = students.state === 'READY' && students.search.schoolId === form.fromSchoolId ? students.search.students : [];
  const picked = found.find((s) => s.studentProfileId === form.studentProfileId);
  const input = transferInput(form);
  const from = where(form.fromSchoolId), to = where(form.toSchoolId);
  return <div className={styles.settingsSection} data-testid="organization-transfers">
    <h2>{t('transfers')}</h2>
    <p className={styles.intro}>{t('transfersIntro')}</p>
    {message ? <div role={message.error ? 'alert' : 'status'}><p className={styles.meta}>{message.text}</p>
      {message.lines?.length ? <ul>{message.lines.map((line, i) => <li key={i} className={styles.meta}>{line}</li>)}</ul> : null}</div> : null}
    <div data-testid="organization-transfer-form" className={styles.settingsSection}>
      <div className={styles.fields}>
        <label className={styles.field}>{t('transferFrom')}<select value={form.fromSchoolId} disabled={busy}
          onChange={(e) => { setForm({ ...form, fromSchoolId: e.target.value, studentProfileId: '' }); if (e.target.value) onSearch?.(e.target.value, form.text); }}>
          <option value="">{t('transferChoose')}</option>{locations.map((l) => <option key={l.schoolId} value={l.schoolId}>{l.name}</option>)}</select></label>
        <label className={styles.field}>{t('transferTo')}<select value={form.toSchoolId} disabled={busy} onChange={(e) => setForm({ ...form, toSchoolId: e.target.value })}>
          <option value="">{t('transferChoose')}</option>{locations.filter((l) => l.schoolId !== form.fromSchoolId).map((l) => <option key={l.schoolId} value={l.schoolId}>{l.name}</option>)}</select></label>
        <label className={styles.field}>{t('transferSearch')}<input value={form.text} maxLength={80} disabled={busy || !form.fromSchoolId} onChange={(e) => setForm({ ...form, text: e.target.value })}
          onKeyDown={(e) => { if (e.key === 'Enter' && form.fromSchoolId) onSearch?.(form.fromSchoolId, form.text.trim()); }}/></label>
        <div className={styles.field}><span aria-hidden="true">&nbsp;</span><button type="button" className={styles.secondary} disabled={busy || !form.fromSchoolId} onClick={() => onSearch?.(form.fromSchoolId, form.text.trim())}>{t('transferFind')}</button></div>
        {form.fromSchoolId ? (students.state === 'LOADING' ? <p className={styles.meta}>…</p>
          : students.state === 'UNAVAILABLE' ? <p className={styles.notice} role="alert">{t('transferErrOTHER')}</p>
          : students.state === 'READY' && !found.length ? <p className={styles.meta}>{t('transferNoStudents')}</p>
          : found.length ? <label className={styles.field} data-wide="true">{t('transferPick')}<select value={form.studentProfileId} disabled={busy} onChange={(e) => setForm({ ...form, studentProfileId: e.target.value })}>
            <option value="">{t('transferChoose')}</option>{found.map((s) => <option key={s.studentProfileId} value={s.studentProfileId}>{s.name}</option>)}</select></label> : null) : null}
      </div>
      <fieldset disabled={busy} className={styles.field}><legend>{t('transferMembership')}</legend>
        <label><input type="radio" name="transfer-membership" value="KEEP" checked={form.membership === 'KEEP'} onChange={() => setForm({ ...form, membership: 'KEEP' })}/>
          {from ? t('transferKeep', { from }) : t('transferKeepAny')}</label>
        <label><input type="radio" name="transfer-membership" value="START_NEW" checked={form.membership === 'START_NEW'} onChange={() => setForm({ ...form, membership: 'START_NEW' })}/>
          {to && from ? t('transferStartNew', { to, from }) : t('transferStartNewAny')}</label>
      </fieldset>
      <p className={styles.meta}>{t('transferBillingNote')}</p>
      <div><button type="button" className={styles.primary} disabled={busy || !input || !picked}
        onClick={() => { if (input && picked) void onMove?.(input, picked.name).then((ok) => { if (ok) setForm(EMPTY_TRANSFER_FORM); }); }}>
        {picked && to ? t('transferGo', { name: picked.name, to }) : t('transferGoEmpty')}</button></div>
    </div>
    <h3>{t('transferHistory')}</h3>
    {read.state === 'LOADING' ? <p className={styles.meta}>…</p>
      : read.state === 'UNAVAILABLE' ? <p className={styles.notice} role="alert">{t('transfersUnavailable')} <button type="button" className={styles.secondary} onClick={onRetry}>{t('retry')}</button></p>
      : <TransferList t={t} transfers={read.transfers} where={where}/>}
  </div>;
}

const signalFor = (abort: AbortController) => AbortSignal.any([abort.signal, AbortSignal.timeout(30000)]);

/** Loads the group's moves and runs searches and moves for the view; the server re-proves the group owner on every call. */
export function OrganizationTransfersSection({ t, scope, locations, privacy, api = organizationTransfersApi }: {
  t: T; scope: OrganizationGroupScope; locations: readonly OrganizationCrmLocation[]; privacy: number; api?: OrganizationTransfersApi;
}): React.ReactElement {
  const [read, setRead] = useState<TransfersRead>({ state: 'LOADING' });
  const [students, setStudents] = useState<StudentsRead>({ state: 'IDLE' });
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ text: string; lines?: string[]; error?: boolean } | null>(null);
  const [refresh, setRefresh] = useState(0);
  const mounted = useRef(false), search = useRef<AbortController | null>(null);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; search.current?.abort(); }; }, []);
  useEffect(() => {
    const abort = new AbortController(), owned = () => mounted.current && !abort.signal.aborted;
    api.transfers(scope, signalFor(abort), owned).then((r) => { if (owned()) setRead({ state: 'READY', transfers: r.transfers }); }, () => { if (owned()) setRead({ state: 'UNAVAILABLE' }); });
    return () => abort.abort();
  }, [api, scope.organizationId, scope.schoolId, privacy, refresh]); // eslint-disable-line react-hooks/exhaustive-deps
  const where = (schoolId: string) => locations.find((l) => l.schoolId === schoolId)?.name ?? '';
  const onSearch = useCallback((schoolId: string, text: string) => {
    search.current?.abort();
    const abort = new AbortController(), owned = () => mounted.current && !abort.signal.aborted;
    search.current = abort; setStudents({ state: 'LOADING' });
    api.students(scope, schoolId, text, signalFor(abort), owned).then((r) => { if (owned()) setStudents({ state: 'READY', search: r }); },
      () => { if (owned()) setStudents({ state: 'UNAVAILABLE' }); });
  }, [api, scope]);
  const onMove = useCallback((input: OrganizationStudentTransferInput, name: string) => {
    if (busy) return Promise.resolve(false);
    const abort = new AbortController(), owned = () => mounted.current;
    setBusy(true); setMessage(null);
    return api.transfer(scope, input, crypto.randomUUID(), signalFor(abort), owned).then((result) => {
      if (!owned()) return false;
      setBusy(false); setStudents({ state: 'IDLE' });
      setMessage({ text: t('transferDone', { name, to: where(input.toSchoolId) }), lines: transferLines(t, result.transfer, where) });
      setRefresh((n) => n + 1); return true;
    }, (error) => {
      if (!owned()) return false;
      const kind = error instanceof OrganizationCrmError ? error.kind : 'UNKNOWN';
      const key = (['EXISTS', 'GONE', 'IN_USE', 'INVALID'].includes(kind) ? `transferErr${kind}` : 'transferErrOTHER') as OrganizationCrmKey;
      setBusy(false); setMessage({ text: t(key), error: true });
      return false;
    });
  }, [busy, api, scope, t, locations]); // eslint-disable-line react-hooks/exhaustive-deps
  return <OrganizationTransfersView t={t} locations={locations} read={read} students={students} busy={busy} message={message}
    onSearch={onSearch} onMove={onMove} onRetry={() => setRefresh((n) => n + 1)}/>;
}
