'use client';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  BELT_TEST_KINDS, BELT_TEST_LIMITS, validateBeltTestCommand, type BeltTestCommand, type BeltTestCurriculum, type BeltTestDetail, type BeltTestKind,
  type BeltTestPage, type BeltTestStudent, type BeltTestSummary,
} from '@hon/contracts';
import { useLocale } from '../localization/provider';
import { useSchoolShell } from '../school-shell/context';
import { concealShellPrivateNow, onShellPrivacyEvent } from '../school-shell/privacy';
import { HON_SCHOOL_CONTEXT_CHANGED_EVENT, HON_SESSION_INVALIDATED_EVENT } from '../session-invalidation';
import { BeltTestError, beltTestApi, type BeltTestApi, type BeltTestScope } from './http';
import { beltText, type BeltKey } from './copy';
import base from '../school-calendar/school-calendar.module.css';
import s from './belt-tests.module.css';

/**
 * Belt tests (0757), one page like the owner's Manus CRM: pick a test (or make one with a kind, fee, payment item, location
 * and dates), see Eligible / Registered / Paid / Potential revenue, and work the roster: test date, Testing or Won't test,
 * Mark paid, next rank, belt size and Promote. Export Excel downloads the roster as a CSV file Excel opens. The page decides
 * nothing: the server re-proves every read and command for this school (testing.manage; Promote also needs
 * testing.promotion.decide).
 */
export type T = (key: BeltKey, vars?: Record<string, string | number>) => string;
export type BeltView = Readonly<{ state: 'LOADING' | 'DENIED' | 'UNAVAILABLE' | 'NO_SCHOOL' } | { state: 'READY'; page: BeltTestPage }>;
export interface BeltForm {
  testId: string | null; revision: number; curriculumId: string; name: string; kind: BeltTestKind; fee: string; paymentItem: string; location: string; dates: string[];
}

const pad = (n: number) => String(n).padStart(2, '0');
/** An instant as the value of a datetime-local input, in this browser's time zone. */
export function localInput(iso: string): string {
  const d = new Date(iso);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
export function newBeltForm(curricula: readonly BeltTestCurriculum[]): BeltForm {
  return { testId: null, revision: 0, curriculumId: curricula.length === 1 ? curricula[0]!.curriculumId : '', name: '', kind: 'REGULAR', fee: '', paymentItem: '', location: '', dates: [''] };
}
export function editBeltForm(test: BeltTestSummary): BeltForm {
  return { testId: test.testId, revision: test.revision, curriculumId: test.curriculumId, name: test.name, kind: test.kind,
    fee: test.feeCents ? (test.feeCents / 100).toFixed(2) : '', paymentItem: test.paymentItem ?? '', location: test.location ?? '', dates: test.dates.map(localInput) };
}
/** Dollars typed by a person as cents, or null when it is not a plain amount. Blank is 0. */
export function feeCents(value: string): number | null {
  const v = value.trim().replace(/^\$/, '').replace(/,/g, '');
  if (!v) return 0;
  if (!/^\d{1,6}(\.\d{1,2})?$/.test(v)) return null;
  const cents = Math.round(Number(v) * 100);
  return cents <= BELT_TEST_LIMITS.feeCents ? cents : null;
}
/** The command the form sends, or null while a field is not acceptable. */
export function beltFormCommand(form: BeltForm): BeltTestCommand | null {
  const cents = feeCents(form.fee);
  if (cents === null) return null;
  const dates: string[] = [];
  for (const d of form.dates) {
    if (!d.trim()) continue;
    const at = new Date(d);
    if (Number.isNaN(at.getTime())) return null;
    dates.push(at.toISOString());
  }
  const fields = { name: form.name, kind: form.kind, feeCents: cents, paymentItem: form.paymentItem.trim() || null, location: form.location.trim() || null, dates };
  try {
    return validateBeltTestCommand(form.testId
      ? { operation: 'UPDATE_TEST', testId: form.testId, expectedRevision: form.revision, ...fields }
      : { operation: 'CREATE_TEST', curriculumId: form.curriculumId, ...fields });
  } catch { return null; }
}
export const fullName = (x: Pick<BeltTestStudent, 'givenName' | 'familyName'>) => `${x.givenName} ${x.familyName}`.trim();
export const initials = (x: Pick<BeltTestStudent, 'givenName' | 'familyName'>) => `${x.givenName.trim().charAt(0)}${x.familyName.trim().charAt(0)}`.toUpperCase();
export function matches(student: BeltTestStudent, query: string): boolean {
  const q = query.trim().toLowerCase();
  return !q || fullName(student).toLowerCase().includes(q) || (student.currentRankName ?? '').toLowerCase().includes(q);
}
export function money(cents: number, language: string): string {
  return new Intl.NumberFormat(language, { style: 'currency', currency: 'USD' }).format(cents / 100);
}
export function dateLabel(iso: string, language: string): string {
  return new Intl.DateTimeFormat(language, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(iso));
}
export function shortDates(test: BeltTestSummary, language: string): string {
  return test.dates.map((d) => new Intl.DateTimeFormat(language, { dateStyle: 'medium' }).format(new Date(d))).join(', ');
}
/** The chip on a student card. */
export function statusOf(st: BeltTestStudent): { key: BeltKey; tone: 'good' | 'off' | 'plain' } {
  if (st.decision === 'PROMOTED') return { key: 'promoted', tone: 'good' };
  if (st.candidateId === null) return { key: 'notOnList', tone: 'plain' };
  if (!st.testing) return { key: 'wontTest', tone: 'off' };
  if (st.result === 'DEFERRED') return { key: 'statusDeferred', tone: 'off' };
  if (st.result === 'NOT_PASSED') return { key: 'statusNotPassed', tone: 'off' };
  return { key: 'statusPending', tone: 'plain' };
}
export const canPromoteStudent = (st: BeltTestStudent) => st.testing && st.nextRankId !== null && st.decision !== 'PROMOTED'
  && (st.result === 'PENDING' || st.result === 'PASSED');

/** One spreadsheet cell: quoted, and text that a spreadsheet would run as a formula starts with an apostrophe. */
export function csvCell(value: string): string {
  const safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return `"${safe.replace(/"/g, '""')}"`;
}
/** The roster as CSV (with a byte-order mark, so Excel reads the names right). */
export function rosterCsv(test: BeltTestDetail, t: T, language: string): string {
  const rank = new Map(test.ranks.map((r) => [r.rankId, r.name]));
  const rows = [[t('csvStudent'), t('csvCurrent'), t('csvStatus'), t('csvDate'), t('csvPaid'), t('csvNext'), t('csvSize')]];
  for (const st of test.students) {
    rows.push([fullName(st), st.currentRankName ?? '', t(statusOf(st).key), st.testDate ? dateLabel(st.testDate, language) : '',
      st.testing ? t(st.paid ? 'yes' : 'no') : '', st.nextRankId ? rank.get(st.nextRankId) ?? '' : '', st.beltSize ?? '']);
  }
  return '﻿' + rows.map((r) => r.map(csvCell).join(',')).join('\r\n') + '\r\n';
}
const open = (test: BeltTestSummary) => test.status === 'OPEN' || test.status === 'DRAFT';

export type BeltTestsViewProps = Readonly<{
  t: T; language: string; view: BeltView; busy: boolean; form?: BeltForm | null; query?: string; confirming?: string | null;
  message?: Readonly<{ text: string; error?: boolean }> | null;
  onRetry?: () => void; onPick?: (testId: string) => void; onForm?: (form: BeltForm | null) => void; onSaveTest?: (form: BeltForm) => void;
  onQuery?: (q: string) => void; onAddAll?: (test: BeltTestDetail) => void; onExport?: (test: BeltTestDetail) => void;
  onCommand?: (input: BeltTestCommand, done: string) => void; onConfirm?: (enrollmentId: string | null) => void;
}>;

export function BeltTestsView(p: BeltTestsViewProps): React.ReactElement {
  const { t, view, language } = p;
  const [invalid, setInvalid] = useState(false);
  const header = <h1 className={base.title ?? undefined}>{t('title')}</h1>;
  if (view.state !== 'READY') {
    const key: BeltKey = view.state === 'LOADING' ? 'loading' : view.state === 'DENIED' ? 'denied' : view.state === 'NO_SCHOOL' ? 'noSchool' : 'unavailable';
    return <section data-testid="belt-tests">{header}<div className={base.notice} role={view.state === 'LOADING' ? 'status' : 'alert'} data-testid="belt-tests-state">
      <p>{t(key)}</p>{view.state === 'UNAVAILABLE' ? <div><button type="button" className={base.secondary} onClick={p.onRetry}>{t('retry')}</button></div> : null}</div></section>;
  }
  const { page } = view, test = page.test, form = p.form ?? null, query = p.query ?? '';
  const set = (patch: Partial<BeltForm>) => { if (form) p.onForm?.({ ...form, ...patch }); };

  const editor = (f: BeltForm) => <form className={base.settingsForm} data-testid="belt-test-form" aria-label={t(f.testId ? 'formEdit' : 'formNew')}
    onSubmit={(e) => { e.preventDefault(); if (!beltFormCommand(f)) { setInvalid(true); return; } setInvalid(false); p.onSaveTest?.(f); }}>
    <h3>{t(f.testId ? 'formEdit' : 'formNew')}</h3>
    <label className={base.field} data-wide="true">{t('testName')}<input name="belt-test-name" value={f.name} maxLength={BELT_TEST_LIMITS.name} required disabled={p.busy}
      placeholder={t('testNameHint')} onChange={(e) => set({ name: e.target.value })}/></label>
    {f.testId ? null : <label className={base.field}>{t('beltSystem')}<select name="belt-test-curriculum" value={f.curriculumId} required disabled={p.busy}
      onChange={(e) => set({ curriculumId: e.target.value })}><option value="">—</option>
      {page.curricula.map((c) => <option key={c.curriculumId} value={c.curriculumId}>{c.name}</option>)}</select></label>}
    <label className={base.field}>{t('kind')}<select name="belt-test-kind" value={f.kind} disabled={p.busy} onChange={(e) => set({ kind: e.target.value as BeltTestKind })}>
      {BELT_TEST_KINDS.map((k) => <option key={k} value={k}>{t(`kind${k}` as BeltKey)}</option>)}</select></label>
    <label className={base.field}>{t('fee')}<input name="belt-test-fee" inputMode="decimal" value={f.fee} maxLength={12} disabled={p.busy} placeholder="0.00"
      onChange={(e) => set({ fee: e.target.value })}/></label>
    <label className={base.field}>{t('paymentItem')}<input name="belt-test-payment-item" value={f.paymentItem} maxLength={BELT_TEST_LIMITS.text} disabled={p.busy}
      placeholder={t('paymentItemHint')} onChange={(e) => set({ paymentItem: e.target.value })}/></label>
    <label className={base.field}>{t('location')}<input name="belt-test-location" value={f.location} maxLength={BELT_TEST_LIMITS.text} disabled={p.busy}
      placeholder={t('locationHint')} onChange={(e) => set({ location: e.target.value })}/></label>
    <fieldset className={s.dates} style={{ border: 0, margin: 0, padding: 0 }}>
      <legend className={s.label}>{t('dates')}</legend>
      {f.dates.map((d, i) => <div key={i}>
        <input type="datetime-local" name="belt-test-date" aria-label={`${t('dates')} ${i + 1}`} value={d} disabled={p.busy}
          style={{ minHeight: 40, padding: '4px 8px', borderRadius: 10, border: '1px solid #24405a', background: '#0b1828', color: '#eef6fc', colorScheme: 'dark' }}
          onChange={(e) => set({ dates: f.dates.map((x, j) => j === i ? e.target.value : x) })}/>
        {f.dates.length > 1 ? <button type="button" className={base.secondary} disabled={p.busy} onClick={() => set({ dates: f.dates.filter((_, j) => j !== i) })}>{t('removeDate')}</button> : null}
      </div>)}
      {f.dates.length < BELT_TEST_LIMITS.dates ? <div><button type="button" className={base.secondary} disabled={p.busy} onClick={() => set({ dates: [...f.dates, ''] })}>{t('addDate')}</button></div> : null}
    </fieldset>
    {invalid ? <p className={base.meta} role="alert">{t('check')}</p> : null}
    <div className={base.actions} data-wide="true">
      <button type="submit" className={base.primary} disabled={p.busy}>{p.busy ? t('saving') : t(f.testId ? 'save' : 'create')}</button>
      <button type="button" className={base.secondary} disabled={p.busy} onClick={() => { setInvalid(false); p.onForm?.(null); }}>{t('cancel')}</button>
    </div>
  </form>;

  const rankName = (id: string | null) => (id && test ? test.ranks.find((r) => r.rankId === id)?.name : undefined) ?? '';
  const card = (st: BeltTestStudent, d: BeltTestDetail) => {
    const editable = open(d) && !p.busy, status = statusOf(st), onList = st.candidateId !== null, decided = st.decision === 'PROMOTED';
    const entry = (patch: Partial<{ testDate: string | null; nextRankId: string | null; beltSize: string | null }>) => p.onCommand?.({ operation: 'SET_ENTRY', testId: d.testId,
      enrollmentId: st.enrollmentId, testDate: st.testDate, nextRankId: st.nextRankId, beltSize: st.beltSize, ...patch }, t('updated'));
    return <li key={st.enrollmentId} className={s.student} data-testid="belt-test-student" data-testing={st.testing ? 'true' : 'false'}>
      <div className={s.who}>
        <span className={s.avatar} aria-hidden="true">{initials(st)}</span>
        <div><strong>{fullName(st)}</strong><span className={base.meta}>{st.currentRankName ?? t('noBelt')}</span></div>
      </div>
      <div className={s.controls}>
        {st.testing ? <select name="belt-test-entry-date" aria-label={`${t('chooseDate')}: ${fullName(st)}`} value={st.testDate ?? ''} disabled={!editable || decided}
          onChange={(e) => entry({ testDate: e.target.value || null })}>
          <option value="">{t('chooseDate')}</option>
          {d.dates.map((x) => <option key={x} value={x}>{dateLabel(x, language)}</option>)}
        </select> : null}
        <span className={s.toggle} role="group" aria-label={fullName(st)}>
          <button type="button" aria-pressed={st.testing} disabled={!editable || decided || st.testing}
            onClick={() => p.onCommand?.({ operation: 'SET_TESTING', testId: d.testId, enrollmentId: st.enrollmentId, testing: true, nextRankId: st.nextRankId }, t('updated'))}>{t('testing')}</button>
          <button type="button" aria-pressed={onList && !st.testing} disabled={!editable || decided || !st.testing}
            onClick={() => p.onCommand?.({ operation: 'SET_TESTING', testId: d.testId, enrollmentId: st.enrollmentId, testing: false, nextRankId: st.nextRankId }, t('updated'))}>{t('wontTest')}</button>
        </span>
        {st.testing ? <button type="button" className={s.paid} aria-pressed={st.paid} disabled={!editable} aria-label={`${t(st.paid ? 'paidDone' : 'markPaid')}: ${fullName(st)}`}
          onClick={() => p.onCommand?.({ operation: 'SET_PAID', testId: d.testId, enrollmentId: st.enrollmentId, paid: !st.paid }, t('updated'))}>{t(st.paid ? 'paidDone' : 'markPaid')}</button> : null}
      </div>
      <div className={s.controls}>
        <span className={s.label}>{t('nextRank')} / {t('size')}</span>
        <select name="belt-test-next-rank" aria-label={`${t('nextRank')}: ${fullName(st)}`} value={st.nextRankId ?? ''} disabled={!editable || decided || !onList}
          onChange={(e) => entry({ nextRankId: e.target.value || null })}>
          <option value="">—</option>
          {d.ranks.map((r) => <option key={r.rankId} value={r.rankId}>{r.name}</option>)}
        </select>
        <input name="belt-test-size" aria-label={`${t('sizeHint')}: ${fullName(st)}`} placeholder={t('size')} defaultValue={st.beltSize ?? ''} key={`${st.enrollmentId}:${st.beltSize ?? ''}`}
          maxLength={BELT_TEST_LIMITS.beltSize} disabled={!editable || !onList}
          onBlur={(e) => { const v = e.target.value.trim() || null; if (v !== st.beltSize) entry({ beltSize: v }); }}/>
        <span className={s.chip} data-tone={status.tone}>{t(status.key)}</span>
        {page.canPromote && canPromoteStudent(st) ? <button type="button" className={base.primary} disabled={!editable}
          onClick={() => p.onConfirm?.(st.enrollmentId)}>{t('promote')}</button> : null}
      </div>
      {p.confirming === st.enrollmentId ? <div className={s.confirm} role="alertdialog" aria-label={t('promote')}>
        <span>{t('promoteConfirm', { name: fullName(st), rank: rankName(st.nextRankId) })}</span>
        <button type="button" className={base.primary} disabled={p.busy}
          onClick={() => p.onCommand?.({ operation: 'PROMOTE', testId: d.testId, enrollmentId: st.enrollmentId }, t('promotedDone', { name: fullName(st), rank: rankName(st.nextRankId) }))}>{t('confirm')}</button>
        <button type="button" className={base.secondary} disabled={p.busy} onClick={() => p.onConfirm?.(null)}>{t('back')}</button>
      </div> : null}
    </li>;
  };

  const missing = test ? test.students.filter((x) => x.candidateId === null).length : 0;
  const shown = test ? test.students.filter((x) => matches(x, query)) : [];
  return <section data-testid="belt-tests" className={s.page}>
    {header}
    <p className={base.intro}>{t('intro')}</p>
    {p.message ? <div className={base.notice} role={p.message.error ? 'alert' : 'status'} data-testid="belt-tests-message"><p>{p.message.text}</p></div> : null}

    <div className={s.panel} data-testid="belt-test-registration">
      <h2>{t('registration')}</h2>
      {page.curricula.length === 0 ? <p className={base.meta}>{t('noCurricula')} <a className={base.secondary} href="/staff/curriculum/ranks">{t('rankSetup')}</a></p> : null}
      <div className={s.row}>
        {page.tests.length ? <label className={`${base.field} ${s.grow}`}>{t('pickTest')}
          <select name="belt-test-pick" value={test?.testId ?? ''} disabled={p.busy} onChange={(e) => { if (e.target.value) p.onPick?.(e.target.value); }}>
            {test ? null : <option value="">—</option>}
            {page.tests.map((x) => <option key={x.testId} value={x.testId}>{x.name} · {shortDates(x, language)}</option>)}
          </select></label> : <p className={base.meta}>{t('noTests')}</p>}
        <button type="button" className={base.primary} disabled={p.busy || form !== null || page.curricula.length === 0}
          onClick={() => { setInvalid(false); p.onForm?.(newBeltForm(page.curricula)); }}>{t('newTest')}</button>
        {test ? <button type="button" className={base.secondary} disabled={p.busy || form !== null} onClick={() => { setInvalid(false); p.onForm?.(editBeltForm(test)); }}>{t('editTest')}</button> : null}
      </div>
      {form ? editor(form) : null}
      {test ? <div className={s.header} data-testid="belt-test-header">
        <div>
          <h3>{test.name}<span className={s.badge}>{t(`kind${test.kind}` as BeltKey)}</span></h3>
          <p className={base.meta}>{test.curriculumName} · {shortDates(test, language)}{test.location ? ` · ${test.location}` : ''}</p>
          {test.paymentItem ? <p className={base.meta}>{t('paymentItem')}: {test.paymentItem}</p> : null}
        </div>
        <span className={s.fee}>{money(test.feeCents, language)}</span>
      </div> : null}
      {test ? <div className={s.tiles} data-testid="belt-test-tiles">
        <div className={s.tile}><span>{t('eligible')}</span><strong>{test.summary.eligible}</strong><span>{t('eligibleHint')}</span></div>
        <div className={s.tile}><span>{t('registered')}</span><strong>{test.summary.registered}</strong><span>{t('registeredHint')}</span></div>
        <div className={s.tile}><span>{t('paid')}</span><strong>{test.summary.paid}</strong><span>{t('paidHint')}</span></div>
        <div className={s.tile}><span>{t('revenue')}</span><strong>{money(test.summary.unpaidCents, language)}</strong><span>{t('revenueHint')}</span></div>
      </div> : null}
    </div>

    {test ? <div className={s.panel} data-testid="belt-test-roster">
      <div className={s.header}>
        <h2>{t('roster')}</h2>
        <div className={s.links}>
          <button type="button" className={base.secondary} onClick={() => p.onExport?.(test)}>{t('exportExcel')}</button>
          <button type="button" className={base.secondary} disabled={p.busy || !open(test) || missing === 0} onClick={() => p.onAddAll?.(test)}>
            {missing ? t('addAll', { n: missing }) : t('addAllNone')}</button>
          <a className={base.secondary} href={`/staff/testing/certificates?test=${encodeURIComponent(test.testId)}`}>{t('printCertificates')}</a>
        </div>
      </div>
      {open(test) ? null : <p className={base.meta} role="status">{t('closed')}</p>}
      <label className={base.field}>{t('search')}<input name="belt-test-search" type="search" value={query} onChange={(e) => p.onQuery?.(e.target.value)}/></label>
      {test.students.length === 0 ? <p className={base.notice}>{t('noStudents')}</p>
        : shown.length === 0 ? <p className={base.meta}>{t('noMatch')}</p>
        : <ul className={s.roster}>{shown.map((st) => card(st, test))}</ul>}
      {page.canPromote ? null : <p className={base.meta}>{t('noPromote')}</p>}
    </div> : null}

    <div className={s.links} aria-label={t('moreTools')}>
      <span className={s.label}>{t('moreTools')}</span>
      <a className={base.secondary} href="/staff/testing/readiness">{t('toolReady')}</a>
      <a className={base.secondary} href="/staff/testing/registrations">{t('toolSignups')}</a>
      <a className={base.secondary} href="/staff/testing/candidates/register">{t('toolRegister')}</a>
      <a className={base.secondary} href="/staff/testing/candidates/grade">{t('toolGrade')}</a>
      <a className={base.secondary} href="/staff/testing/scorecards">{t('toolScores')}</a>
    </div>
  </section>;
}

function download(name: string, text: string): void {
  const url = URL.createObjectURL(new Blob([text], { type: 'text/csv;charset=utf-8' }));
  const a = document.createElement('a');
  a.href = url; a.download = `${name.replace(/[^\p{L}\p{N} _-]+/gu, '').trim().slice(0, 80) || 'belt-test'}.csv`;
  document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 10000);
}

/** Container: reads the tests and the chosen test's roster; each command keeps its key for Try again while its outcome is unknown. */
export function BeltTestsPage({ api = beltTestApi, initialTestId = null }: { api?: BeltTestApi; initialTestId?: string | null }): React.ReactElement {
  const { preferences } = useLocale();
  const language = preferences.language;
  const t: T = (key, vars) => beltText(language, key, vars);
  const shell = useSchoolShell();
  const selection = shell.phase === 'READY' ? shell.selection : null;
  const orgId = selection?.organizationId ?? null, schoolId = selection?.schoolId ?? null;
  const [view, setView] = useState<BeltView>({ state: 'LOADING' });
  const [testId, setTestId] = useState<string | null>(initialTestId);
  const [form, setForm] = useState<BeltForm | null>(null);
  const [query, setQuery] = useState('');
  const [confirming, setConfirming] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ text: string; error?: boolean } | null>(null);
  const [refresh, setRefresh] = useState(0);
  const gen = useRef(0), privacy = useRef(0), mounted = useRef(false), kept = useRef<{ what: string; key: string } | null>(null);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; gen.current++; privacy.current++; }; }, []);
  useEffect(() => onShellPrivacyEvent(() => {
    concealShellPrivateNow(); gen.current++; privacy.current++; kept.current = null;
    setForm(null); setMessage(null); setConfirming(null); setQuery(''); setTestId(null); setView({ state: 'LOADING' });
  }, [HON_SESSION_INVALIDATED_EVENT, HON_SCHOOL_CONTEXT_CHANGED_EVENT]), []);

  useEffect(() => {
    const current = ++gen.current, shown = privacy.current;
    if (!orgId || !schoolId) { setView({ state: shell.phase === 'READY' ? 'NO_SCHOOL' : 'LOADING' }); return; }
    setView((v) => v.state === 'READY' ? v : { state: 'LOADING' });
    const owned = () => mounted.current && current === gen.current && shown === privacy.current;
    const abort = new AbortController(), signal = AbortSignal.any([abort.signal, AbortSignal.timeout(20000)]), scope = { organizationId: orgId, schoolId };
    api.read(scope, testId, signal, owned).catch((e: unknown) => {
      if (testId && e instanceof BeltTestError && e.kind === 'GONE') return api.read(scope, null, signal, owned);
      throw e;
    }).then((page) => {
      if (!owned()) return;
      // No test chosen yet: open the newest one.
      if (!page.test && page.tests.length && (!testId || page.tests.every((x) => x.testId !== testId))) { setTestId(page.tests[0]!.testId); setView({ state: 'READY', page }); return; }
      setView({ state: 'READY', page });
    }, (error) => { if (owned() && !abort.signal.aborted) setView({ state: error instanceof BeltTestError && error.kind === 'DENIED' ? 'DENIED' : 'UNAVAILABLE' }); });
    return () => abort.abort();
  }, [api, orgId, schoolId, testId, refresh, shell.phase]);

  const keyFor = (what: string) => { if (kept.current?.what !== what) kept.current = { what, key: globalThis.crypto.randomUUID() }; return kept.current.key; };
  const scope: BeltTestScope | null = orgId && schoolId ? { organizationId: orgId, schoolId } : null;
  const run = useCallback(async (input: BeltTestCommand, done: (added?: number) => string, after?: (testId: string) => void) => {
    if (busy || !scope) return;
    const shown = privacy.current, owned = () => mounted.current && shown === privacy.current;
    setBusy(true); setMessage(null);
    try {
      const r = await api.command(scope, input, keyFor(JSON.stringify(input)), AbortSignal.timeout(30000), owned);
      kept.current = null;
      if (owned()) { setConfirming(null); after?.(r.testId); setMessage({ text: done(r.added) }); }
    } catch (error) {
      const kind = error instanceof BeltTestError ? error.kind : 'UNKNOWN';
      if (kind !== 'UNKNOWN') kept.current = null;
      if (owned()) setMessage({ text: t(`err${kind}` as BeltKey), error: true });
    } finally { if (owned()) { setBusy(false); setRefresh((n) => n + 1); } }
  }, [busy, scope?.organizationId, scope?.schoolId, api, language]); // eslint-disable-line react-hooks/exhaustive-deps

  return <BeltTestsView t={t} language={language} view={view} busy={busy} form={form} query={query} confirming={confirming} message={message}
    onRetry={() => setRefresh((n) => n + 1)}
    onPick={(id) => { setForm(null); setMessage(null); setConfirming(null); setQuery(''); setTestId(id); }}
    onForm={setForm} onQuery={setQuery} onConfirm={setConfirming}
    onSaveTest={(f) => { const input = beltFormCommand(f); if (!input) return;
      void run(input, () => t(f.testId ? 'saved' : 'created', { name: f.name.trim() }), (id) => { setForm(null); setTestId(id); }); }}
    onAddAll={(test) => void run({ operation: 'ADD_ALL', testId: test.testId }, (n) => n ? t('added', { n }) : t('addedNone'))}
    onExport={(test) => download(test.name, rosterCsv(test, t, language))}
    onCommand={(input, done) => void run(input, () => done)}/>;
}
