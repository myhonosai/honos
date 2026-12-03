'use client';
import React, { useCallback, useEffect, useId, useRef, useState } from 'react';
import { CREATIVE_FREE_SCHOOL_MODES, type CreativeFreeSchoolInput, type CreativeFreeSchoolList, type CreativeFreeSchoolMode, type CreativeFreeSchoolStatus } from '@hon/contracts';
import { creativeFreeText, type CreativeFreeKey } from './creative-free-copy';
import { CreativeFreeError, creativeFreeApi, creativeFreeInput, type CreativeFreeApi } from './creative-free-http';
import styles from './hq-access.module.css';

type T = (key: CreativeFreeKey, vars?: Record<string, string>) => string;
export type CreativeFreeState = Readonly<{ state: 'LOADING' | 'DENIED' | 'UNAVAILABLE' }> | Readonly<{ state: 'READY'; list: CreativeFreeSchoolList }>;
export type CreativeFreeOutcome = null | Readonly<{ kind: 'SENDING' | 'DONE' | 'UNKNOWN' | 'CHANGED' | 'DENIED' | 'INVALID' | 'LOCAL_INVALID'; school: string }>;
export type CreativeFreeForm = Readonly<{ mode: CreativeFreeSchoolMode; exceptionId: string }> | null;
export type CreativeFreeViewProps = Readonly<{
  language: string; state: CreativeFreeState; owner: boolean; outcome: CreativeFreeOutcome; locked: boolean; canRetry: boolean; form: CreativeFreeForm;
  onOpenForm?: (form: CreativeFreeForm) => void; onSet?: (row: CreativeFreeSchoolStatus, mode: CreativeFreeSchoolMode, reason: string) => void; onTryAgain?: () => void;
}>;

export function creativeFreeOutcomeText(language: string, outcome: CreativeFreeOutcome): Readonly<{ tone: 'ok' | 'waiting' | 'blocked'; text: string }> | null {
  const t: T = (key, vars) => creativeFreeText(language, key, vars);
  if (!outcome) return null;
  const p = `${outcome.school}: `;
  switch (outcome.kind) {
    case 'SENDING': return { tone: 'waiting', text: p + t('sending') };
    case 'DONE': return { tone: 'ok', text: p + t('done') };
    case 'UNKNOWN': return { tone: 'waiting', text: p + t('unknown') };
    case 'CHANGED': return { tone: 'blocked', text: p + t('changed') };
    case 'DENIED': return { tone: 'blocked', text: p + t('notAllowed') };
    case 'INVALID': return { tone: 'blocked', text: p + t('invalid') };
    case 'LOCAL_INVALID': return { tone: 'blocked', text: p + t('localInvalid') };
  }
}

/** Pure view. Every fact is from the HQ read; mode changes appear only for the HQ owner. */
export function CreativeFreeView(props: CreativeFreeViewProps): React.ReactElement {
  const { language, state, owner, outcome, canRetry, onTryAgain } = props;
  const t: T = (key, vars) => creativeFreeText(language, key, vars);
  const status = creativeFreeOutcomeText(language, outcome);
  return <section className={styles.policy} aria-labelledby="hq-creative-free-title" data-testid="hq-creative-free">
    <h2 id="hq-creative-free-title" style={{ margin: 0, fontSize: 17 }}>{t('title')}</h2>
    <p className={styles.meta}>{t('intro')}</p>
    {state.state === 'LOADING' ? <p role="status">{t('loading')}</p> : state.state === 'DENIED' ? <p role="status">{t('denied')}</p>
      : state.state === 'UNAVAILABLE' ? <p role="status">{t('unavailable')}</p> : null}
    {status ? <div className={styles.outcome} data-tone={status.tone} role="status"><p>{status.text}</p>
      {outcome?.kind === 'UNKNOWN' && canRetry && onTryAgain ? <button type="button" className={styles.primary} onClick={onTryAgain}>{t('tryAgain')}</button> : null}</div> : null}
    {state.state === 'READY' ? <>
      {state.list.schools.length && !state.list.schools[0]!.programActive ? <p data-testid="hq-creative-free-program-off">{t('programOff')}</p> : null}
      {!owner ? <p data-testid="hq-creative-free-owner-only">{t('ownerOnly')}</p> : null}
      {state.list.schools.length ? <ul className={styles.list}>{state.list.schools.map(row => <li key={row.exceptionId}><Row {...props} row={row} t={t}/></li>)}</ul>
        : <p>{t('none')}</p>}
    </> : null}
  </section>;
}

function Row(props: CreativeFreeViewProps & { row: CreativeFreeSchoolStatus; t: T }) {
  const { row, t, language, owner, locked, form, onOpenForm } = props;
  const base = useId();
  const date = new Intl.DateTimeFormat(language, { dateStyle: 'medium' }).format(new Date(row.exceptionExpiresAt));
  const open = form?.exceptionId === row.exceptionId ? form.mode : null;
  const tone = row.modeLive ? 'ready' : row.mode !== 'OFF' ? 'waiting' : 'blocked';
  const label = row.mode !== 'OFF' && !row.modeLive ? t('scheduled') : t(row.mode);
  return <article className={styles.card} aria-labelledby={`${base}-name`} data-creative-free={row.mode}>
    <div className={styles.cardHead}><h3 id={`${base}-name`} style={{ margin: '0 auto 0 0', fontSize: 16 }}>{row.schoolName}</h3>
      <span className={styles.status} data-tone={tone}>{label}</span></div>
    <dl className={styles.facts}>
      <div><dt>{t('mode')}</dt><dd>{t(row.mode)}</dd></div>
      <div><dt>{t('credits')}</dt><dd>{row.mode === 'HON_OWN' ? t('unlimited') : new Intl.NumberFormat(language).format(row.grantedCreditsAvailable)}</dd></div>
      <div><dt>{t('ends', { date })}</dt><dd></dd></div>
    </dl>
    {owner ? <div className={styles.actions}>
      {CREATIVE_FREE_SCHOOL_MODES.filter(m => m !== row.mode && m !== open && (m !== 'OFF' || row.version > 0)).map(m =>
        <button key={m} type="button" className={styles.secondary} disabled={locked} onClick={() => onOpenForm?.({ mode: m, exceptionId: row.exceptionId })}>{t(`setOpen_${m}`)}</button>)}
      {row.mode === 'HQ_CREDITS' ? <a className={styles.secondary} href="/hq/creative-credits" style={{ display: 'inline-flex', alignItems: 'center', textDecoration: 'none' }}>{t('grantLink')}</a> : null}
    </div> : null}
    {owner && open ? <ModeForm {...props} mode={open}/> : null}
  </article>;
}

function ModeForm({ row, t, locked, onSet, onOpenForm, mode }: CreativeFreeViewProps & { row: CreativeFreeSchoolStatus; t: T; mode: CreativeFreeSchoolMode }) {
  const base = useId();
  return <form className={styles.form} aria-labelledby={`${base}-title`} noValidate data-creative-free-form={mode} onSubmit={e => {
    e.preventDefault(); onSet?.(row, mode, String(new FormData(e.currentTarget).get('reason') ?? ''));
  }}>
    <h4 id={`${base}-title`} style={{ margin: 0 }}>{t(`setTitle_${mode}`, { school: row.schoolName })}</h4>
    <p className={styles.meta}>{t(`note_${mode}`)}</p>
    <fieldset disabled={locked} className={styles.fields}>
      <legend className={styles.hidden}>{t(`setTitle_${mode}`, { school: row.schoolName })}</legend>
      <label htmlFor={`${base}-reason`}>{t('reason')}</label>
      <textarea id={`${base}-reason`} name="reason" rows={2} minLength={10} maxLength={500} aria-describedby={`${base}-reason-help`}/>
      <small id={`${base}-reason-help`} className={styles.meta}>{t('reasonHelp')}</small>
    </fieldset>
    <div className={styles.actions}>
      <button type="submit" className={mode === 'OFF' ? styles.danger : styles.primary} disabled={locked}>{t('save')}</button>
      <button type="button" className={styles.secondary} disabled={locked} onClick={() => onOpenForm?.(null)}>{t('cancel')}</button>
    </div>
  </form>;
}

type Pending = Readonly<{ key: string; school: string; input: CreativeFreeSchoolInput }>;

/**
 * Container, mounted by the HQ access overview only while it shows customer facts. Every answer is followed by a fresh
 * read; an unknown answer keeps the exact request and key for Try again, and the version check means nothing applies twice.
 */
export function HqCreativeFree({ language, owner, refresh, api = creativeFreeApi }: { language: string; owner: boolean; refresh: number; api?: CreativeFreeApi }): React.ReactElement {
  const [state, setState] = useState<CreativeFreeState>({ state: 'LOADING' });
  const [outcome, setOutcome] = useState<CreativeFreeOutcome>(null);
  const [form, setForm] = useState<CreativeFreeForm>(null);
  const [kept, setKept] = useState(false), [sendingNow, setSendingNow] = useState(false);
  const [reads, setReads] = useState(0);
  const mounted = useRef(false), generation = useRef(0), pending = useRef<Pending | null>(null), sending = useRef(false);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; generation.current++; pending.current = null; }; }, []);
  useEffect(() => {
    const current = ++generation.current, owned = () => mounted.current && current === generation.current;
    const abort = new AbortController(), signal = AbortSignal.any([abort.signal, AbortSignal.timeout(15000)]);
    api.list(signal, owned).then(list => { if (owned()) setState({ state: 'READY', list }); },
      error => { if (owned()) setState({ state: error instanceof CreativeFreeError && error.kind === 'DENIED' ? 'DENIED' : 'UNAVAILABLE' }); });
    return () => { abort.abort(); };
  }, [api, refresh, reads]);
  const send = useCallback(async () => {
    const request = pending.current;
    if (!request || sending.current) return;
    sending.current = true; setSendingNow(true); setOutcome({ kind: 'SENDING', school: request.school });
    let next: CreativeFreeOutcome, keep = false;
    try {
      await api.command(request.input, request.key, AbortSignal.timeout(30000), () => mounted.current && pending.current?.key === request.key);
      next = { kind: 'DONE', school: request.school };
    } catch (error) {
      if (!(error instanceof CreativeFreeError) || error.kind === 'UNKNOWN') { next = { kind: 'UNKNOWN', school: request.school }; keep = true; }
      else if (error.kind === 'SESSION') next = null;
      else next = { kind: error.kind, school: request.school };
    } finally { sending.current = false; }
    if (!mounted.current) return;
    if (pending.current?.key === request.key) pending.current = keep ? request : null;
    setSendingNow(false); setKept(pending.current !== null); setOutcome(next);
    if (next?.kind === 'DONE' || next?.kind === 'CHANGED') setForm(null);
    setReads(n => n + 1);
  }, [api]);
  const locked = sendingNow || kept;
  const onSet = (row: CreativeFreeSchoolStatus, mode: CreativeFreeSchoolMode, reason: string) => {
    if (!owner || locked || pending.current || sending.current) return;
    const input = creativeFreeInput(row.schoolId, row.version, mode, reason);
    if (!input) { setOutcome({ kind: 'LOCAL_INVALID', school: row.schoolName }); return; }
    pending.current = { key: globalThis.crypto.randomUUID(), school: row.schoolName, input };
    void send();
  };
  const onOpenForm = useCallback((next: CreativeFreeForm) => { if (!locked) { setForm(next); setOutcome(null); } }, [locked]);
  return <CreativeFreeView language={language} state={state} owner={owner} outcome={outcome} locked={locked} canRetry={kept} form={form}
    onOpenForm={onOpenForm} onSet={onSet} onTryAgain={() => { void send(); }}/>;
}
