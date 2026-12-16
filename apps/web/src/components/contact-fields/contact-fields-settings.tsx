'use client';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  SCHOOL_CONTACT_FIELD_KINDS, SCHOOL_CONTACT_FIELD_LIMITS, schoolContactFieldKeyFrom, validateSaveSchoolContactField,
  type SaveSchoolContactFieldInput, type SchoolContactField, type SchoolContactFieldKind, type SchoolContactFieldList,
} from '@hon/contracts';
import { useLocale } from '../localization/provider';
import { useSchoolShell } from '../school-shell/context';
import { concealShellPrivateNow, onShellPrivacyEvent } from '../school-shell/privacy';
import { HON_SCHOOL_CONTEXT_CHANGED_EVENT, HON_SESSION_INVALIDATED_EVENT } from '../session-invalidation';
import { ContactFieldError, contactFieldsApi, keepContactFieldForRetry, type ContactFieldErrorKind, type ContactFieldsApi } from './http';
import { contactFieldsText, type ContactFieldsKey } from './copy';
import type { PeopleScope } from '../people/http';
import styles from '../membership-changes/membership-changes.module.css';

export type FieldsRead = { state: 'LOADING' | 'DENIED' | 'UNAVAILABLE' } | { state: 'READY'; read: SchoolContactFieldList };
export type FieldForm = null | Readonly<{ kind: 'create' }> | Readonly<{ kind: 'edit'; fieldId: string }>;
export type FieldOutcome = null | Readonly<{ kind: 'SENDING' | 'DONE' | ContactFieldErrorKind }>;
export type FieldDraft = Readonly<{ label: string; kind: SchoolContactFieldKind; choices: string; position: string }>;
type T = (key: ContactFieldsKey, vars?: Readonly<Record<string, string | number>>) => string;
type Pending = Readonly<{ key: string; scope: PeopleScope; input: SaveSchoolContactFieldInput }>;
type Lock = 'NONE' | 'SENDING' | 'KEPT';
const textFor = (language: string): T => (key, vars) => contactFieldsText(language, key, vars);
/** Failures the person can fix in the open form; every other answer closes it and reads again. */
const FIXABLE: readonly ContactFieldErrorKind[] = ['INVALID', 'KEY_TAKEN', 'LABEL_TAKEN', 'CHOICE_IN_USE', 'FULL', 'UNKNOWN'];
const readState = (error: unknown): { state: 'DENIED' | 'UNAVAILABLE' } => ({ state: error instanceof ContactFieldError && error.kind === 'DENIED' ? 'DENIED' : 'UNAVAILABLE' });

export function fieldDraftFor(field: SchoolContactField | null, list: SchoolContactFieldList | null): FieldDraft {
  if (field) return { label: field.label, kind: field.kind, choices: field.choices.join('\n'), position: String(field.position) };
  const active = list ? list.fields.filter((f) => !f.archived).length : 0;
  return { label: '', kind: 'TEXT', choices: '', position: String(Math.min(SCHOOL_CONTACT_FIELD_LIMITS.active, active + 1)) };
}

/** A key that no field of this school (retired ones too) already uses: from the label, then _2, _3, … */
export function freeFieldKey(label: string, list: SchoolContactFieldList): string {
  const taken = new Set(list.fields.map((f) => f.key));
  const base = schoolContactFieldKeyFrom(label);
  if (!taken.has(base)) return base;
  for (let n = 2; n < 100; n += 1) { const k = `${base.slice(0, 30 - String(n).length - 1)}_${n}`; if (!taken.has(k)) return k; }
  throw new ContactFieldError('INVALID');
}

/** The request body for the open form, or for a retire/restore, from the last verified read. Throws when not acceptable. */
export function contactFieldBody(form: NonNullable<FieldForm>, draft: FieldDraft, list: SchoolContactFieldList, archived?: boolean): SaveSchoolContactFieldInput {
  const field = form.kind === 'edit' ? list.fields.find((f) => f.fieldId === form.fieldId) : undefined;
  if (form.kind === 'edit' && !field) throw new ContactFieldError('INVALID');
  const kind = field ? field.kind : draft.kind;
  const choices = kind === 'CHOICE' ? draft.choices.split('\n').map((c) => c.trim()).filter(Boolean) : [];
  const position = draft.position.trim();
  if (!/^\d{1,2}$/.test(position)) throw new ContactFieldError('INVALID');
  try {
    return validateSaveSchoolContactField({
      fieldId: field ? field.fieldId : null, expectedVersion: field ? field.version : 0, key: field ? field.key : freeFieldKey(draft.label.trim(), list),
      label: draft.label.trim(), kind, choices, position: Number(position), archived: archived ?? (field ? field.archived : false),
    });
  } catch { throw new ContactFieldError('INVALID'); }
}

export type ContactFieldsViewProps = Readonly<{
  language: string; waiting: boolean; concealed: boolean; hasSchool: boolean;
  list: FieldsRead; form: FieldForm; outcome: FieldOutcome; locked: boolean; canRetry: boolean;
  onRefresh?: () => void; onOpen?: (form: FieldForm) => void; onClose?: () => void; onSubmit?: (draft: FieldDraft) => void;
  onArchive?: (field: SchoolContactField, archived: boolean) => void; onTryAgain?: () => void;
}>;

function Form({ p, t }: { p: ContactFieldsViewProps; t: T }) {
  const form = p.form, list = p.list.state === 'READY' ? p.list.read : null;
  const field = form?.kind === 'edit' && list ? list.fields.find((f) => f.fieldId === form.fieldId) ?? null : null;
  const [draft, setDraft] = useState<FieldDraft>(() => fieldDraftFor(field, list));
  if (!form || !list || (form.kind === 'edit' && !field)) return null;
  const set = (patch: Partial<FieldDraft>) => setDraft((d) => ({ ...d, ...patch }));
  const submit = (ev: React.FormEvent<HTMLFormElement>) => { ev.preventDefault(); p.onSubmit?.(draft); };
  return <article className={styles.card} aria-labelledby="field-form-title" data-testid="field-form">
    <h2 id="field-form-title">{field ? `${t('edit')}: ${field.label}` : t('newField')}</h2>
    <form className={styles.form} onSubmit={submit}><fieldset disabled={p.locked} className={styles.form}>
      <label className={styles.field}>{t('fLabel')}<input name="label" required maxLength={SCHOOL_CONTACT_FIELD_LIMITS.label} value={draft.label} onChange={(e) => set({ label: e.target.value })}/></label>
      {field ? <p className={styles.meta}>{t('fKindFixed')} {t(`k${field.kind}`)}.</p>
        : <label className={styles.field}>{t('fKind')}<select name="kind" value={draft.kind} onChange={(e) => set({ kind: e.target.value as SchoolContactFieldKind })}>
          {SCHOOL_CONTACT_FIELD_KINDS.map((k) => <option key={k} value={k}>{t(`k${k}`)}</option>)}</select></label>}
      {(field ? field.kind : draft.kind) === 'CHOICE' ? <label className={styles.field}>{t('fChoices')}
        <textarea name="choices" rows={5} required value={draft.choices} onChange={(e) => set({ choices: e.target.value })}/></label> : null}
      <label className={styles.field}>{t('fPosition')}<input name="position" type="number" required min={1} max={SCHOOL_CONTACT_FIELD_LIMITS.active} value={draft.position} onChange={(e) => set({ position: e.target.value })}/></label>
      <div className={styles.actions}>
        <button type="submit" className={styles.primary}>{t('save')}</button>
        <button type="button" className={styles.secondary} onClick={p.onClose}>{t('cancelForm')}</button>
      </div>
    </fieldset></form>
  </article>;
}

function Row({ f, p, t, canEdit }: { f: SchoolContactField; p: ContactFieldsViewProps; t: T; canEdit: boolean }) {
  return <li className={styles.row} data-testid="field-row">
    <span><strong>{f.label}</strong> <span className={styles.chip}>{t(`k${f.kind}`)}</span>
      {f.kind === 'CHOICE' ? <span className={styles.meta}> {f.choices.join(', ')}</span> : null}</span>
    {canEdit ? <span className={styles.actions}>
      {!f.archived ? <button type="button" className={styles.secondary} disabled={p.locked} onClick={() => p.onOpen?.({ kind: 'edit', fieldId: f.fieldId })}>{t('edit')}</button> : null}
      <button type="button" className={f.archived ? styles.primary : styles.danger} disabled={p.locked} onClick={() => p.onArchive?.(f, !f.archived)}>{t(f.archived ? 'restore' : 'retire')}</button>
    </span> : null}
  </li>;
}

function List({ p, t }: { p: ContactFieldsViewProps; t: T }) {
  const list = p.list;
  const ready = list.state === 'READY' ? list.read : null;
  const active = ready ? ready.fields.filter((f) => !f.archived) : [], retired = ready ? ready.fields.filter((f) => f.archived) : [];
  return <article className={styles.card} aria-labelledby="fields-title" data-testid="contact-fields">
    <div className={styles.cardHead}><h2 id="fields-title">{t('pageTitle')}</h2>
      <div className={styles.actions}>
        {ready?.canEdit ? <button type="button" className={styles.primary} disabled={p.locked || active.length >= SCHOOL_CONTACT_FIELD_LIMITS.active} onClick={() => p.onOpen?.({ kind: 'create' })}>{t('newField')}</button> : null}
        <button type="button" className={styles.secondary} disabled={p.locked} onClick={p.onRefresh}>{t('refresh')}</button>
      </div></div>
    {list.state === 'LOADING' ? <p className={styles.meta} role="status">{t('loading')}</p>
      : list.state !== 'READY' ? <p className={styles.meta} role="alert">{t(list.state === 'DENIED' ? 'denied' : 'unavailable')}</p>
      : <>
        {!list.read.canEdit ? <p className={styles.meta}>{t('readOnly')}</p> : null}
        {!active.length ? <p className={styles.meta}>{t('none')}</p>
          : <ul className={styles.list}>{active.map((f) => <Row key={f.fieldId} f={f} p={p} t={t} canEdit={list.read.canEdit}/>)}</ul>}
        {list.read.canEdit && active.length ? <p className={styles.meta}>{t('retireHelp')}</p> : null}
        {retired.length ? <><h3>{t('retiredTitle')}</h3>
          <ul className={styles.list}>{retired.map((f) => <Row key={f.fieldId} f={f} p={p} t={t} canEdit={list.read.canEdit}/>)}</ul></> : null}
      </>}
  </article>;
}

export function ContactFieldsView(p: ContactFieldsViewProps): React.ReactElement {
  const o = p.outcome, t = textFor(p.language);
  const formKey = p.form ? (p.form.kind === 'edit' ? `edit:${p.form.fieldId}` : 'create') : 'none';
  return <main className={styles.page} aria-labelledby="contact-fields-title">
    <header className={styles.head}><h1 id="contact-fields-title">{t('pageTitle')}</h1>
      <p className={styles.intro}>{t('pageIntro')}</p></header>
    {p.concealed ? <p className={styles.meta} role="status">{t('concealed')}</p>
      : p.waiting ? <p className={styles.meta} role="status">{t('waiting')}</p>
      : !p.hasSchool ? <p className={styles.meta} role="status">{t('noSchool')}</p>
      : <>
        {o ? <div className={styles.notice} role={o.kind === 'SENDING' ? 'status' : 'alert'} data-testid="field-outcome">
          <p>{t(`o${o.kind}`)}</p>
          {p.canRetry ? <button type="button" className={styles.primary} onClick={p.onTryAgain}>{t('tryAgain')}</button> : null}
        </div> : null}
        <Form key={formKey} p={p} t={t}/>
        <List p={p} t={t}/>
      </>}
  </main>;
}

/**
 * Settings › Contact fields (0793). Lists the school's fields and sends one change at a time with a kept key, so an unknown
 * outcome can be sent again unchanged. Blur, a hidden tab, a school change or a session end hide the page and drop any kept
 * change. Every answer is followed by a fresh read.
 */
export function ContactFieldsPage({ api = contactFieldsApi }: { api?: ContactFieldsApi }): React.ReactElement {
  const { preferences } = useLocale();
  const shell = useSchoolShell();
  const selection = shell.phase === 'READY' ? shell.selection : null;
  const orgId = selection?.organizationId ?? null, schoolId = selection?.schoolId ?? null;
  const [list, setList] = useState<FieldsRead>({ state: 'LOADING' });
  const [form, setForm] = useState<FieldForm>(null);
  const [outcome, setOutcome] = useState<FieldOutcome>(null);
  const [lock, setLock] = useState<Lock>('NONE');
  const [refresh, setRefresh] = useState(0);
  const gen = useRef(0), privacy = useRef(0), mounted = useRef(false);
  const pending = useRef<Pending | null>(null), sending = useRef(false);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; privacy.current++; gen.current++; pending.current = null; }; }, []);

  useEffect(() => onShellPrivacyEvent(() => {
    concealShellPrivateNow(); gen.current++; privacy.current++; pending.current = null;
    setLock(sending.current ? 'SENDING' : 'NONE'); setForm(null); setOutcome(null); setList({ state: 'LOADING' });
  }, [HON_SESSION_INVALIDATED_EVENT, HON_SCHOOL_CONTEXT_CHANGED_EVENT]), []);

  useEffect(() => {
    const current = ++gen.current, shown = privacy.current;
    setList({ state: 'LOADING' });
    if (!orgId || !schoolId) return;
    const owned = () => mounted.current && current === gen.current && shown === privacy.current;
    const abort = new AbortController(), signal = AbortSignal.any([abort.signal, AbortSignal.timeout(15000)]);
    api.list({ organizationId: orgId, schoolId }, signal).then(
      (read) => { if (owned()) setList({ state: 'READY', read }); },
      (error) => { if (owned() && !abort.signal.aborted) setList(readState(error)); });
    return () => { abort.abort(); };
  }, [api, orgId, schoolId, refresh]);

  const send = useCallback(async () => {
    const p = pending.current;
    if (!p || sending.current) return;
    sending.current = true; const shown = privacy.current;
    setLock('SENDING'); setOutcome({ kind: 'SENDING' });
    let next: FieldOutcome, keep = false;
    try {
      const owned = () => mounted.current && shown === privacy.current && pending.current?.key === p.key;
      await api.save(p.scope, p.input, p.key, AbortSignal.timeout(30000), owned);
      next = { kind: 'DONE' };
    } catch (error) {
      keep = keepContactFieldForRetry(error);
      next = { kind: error instanceof ContactFieldError ? error.kind : 'UNKNOWN' };
    } finally { sending.current = false; }
    if (pending.current?.key === p.key) pending.current = keep ? p : null;
    setLock(pending.current ? 'KEPT' : 'NONE');
    if (shown !== privacy.current || !mounted.current) return;
    setOutcome(next);
    if (next.kind === 'DONE' || !FIXABLE.includes(next.kind as ContactFieldErrorKind)) setForm(null);
    setRefresh((n) => n + 1);
  }, [api]);

  const start = useCallback((input: SaveSchoolContactFieldInput) => {
    if (!orgId || !schoolId) return;
    pending.current = { key: `contact-field-${globalThis.crypto.randomUUID()}`, scope: { organizationId: orgId, schoolId }, input };
    void send();
  }, [orgId, schoolId, send]);
  const idle = () => lock === 'NONE' && !pending.current && !sending.current;

  const onSubmit = useCallback((draft: FieldDraft) => {
    if (!idle() || list.state !== 'READY' || !form) return;
    let input: SaveSchoolContactFieldInput;
    try { input = contactFieldBody(form, draft, list.read); } catch { setOutcome({ kind: 'INVALID' }); return; }
    start(input);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lock, list, form, start]);
  const onArchive = useCallback((field: SchoolContactField, archived: boolean) => {
    if (!idle() || list.state !== 'READY') return;
    let input: SaveSchoolContactFieldInput;
    try { input = contactFieldBody({ kind: 'edit', fieldId: field.fieldId }, fieldDraftFor(field, list.read), list.read, archived); } catch { setOutcome({ kind: 'INVALID' }); return; }
    setOutcome(null); start(input);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lock, list, start]);
  const onOpen = useCallback((next: FieldForm) => { if (lock === 'NONE') { setForm(next); setOutcome(null); } }, [lock]);
  const onClose = useCallback(() => { if (lock === 'NONE') setForm(null); }, [lock]);
  const onRefresh = useCallback(() => setRefresh((n) => n + 1), []);
  const onTryAgain = useCallback(() => { void send(); }, [send]);

  // Keyed by the shell phase: a concealed node is replaced, never un-hidden in place.
  return <div key={shell.phase} data-shell-private="">
    <ContactFieldsView language={preferences.language} waiting={shell.phase === 'IDLE' || shell.phase === 'LOADING'} concealed={shell.phase === 'CONCEALED'}
      hasSchool={!!schoolId} list={list} form={form} outcome={outcome} locked={lock !== 'NONE'} canRetry={lock === 'KEPT'}
      onRefresh={onRefresh} onOpen={onOpen} onClose={onClose} onSubmit={onSubmit} onArchive={onArchive} onTryAgain={onTryAgain}/>
  </div>;
}
