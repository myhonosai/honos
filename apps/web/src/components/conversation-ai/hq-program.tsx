'use client';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { CONVERSATION_AI_LIMITS, CONVERSATION_AI_PROGRAM_STATUSES, type ConversationAiProgram, type ConversationAiProgramStatus } from '@hon/contracts';
import { useLocale } from '../localization/provider';
import { trainAiCopy } from './copy';
import { TrainAiAccessError, TrainAiRefusal, commandAttempt, loadProgram, setProgram } from './http';
// HQ look (QA 2026-12-10): this page used a school light stylesheet and showed pale text on white inside dark HQ.
import s from '../hq-access/hq-access.module.css';

/**
 * HQ: the one Conversation AI program switch (OFF, TEST_MODE, LIVE). The database decides who may read it (HQ readers)
 * and who may change it (a human HQ owner), and keeps every change with its reason. It starts OFF; LIVE is an owner decision.
 */
/** What goes in the history: the typed note (spaces and control characters tidied), led by the default line when short. */
export function programReason(typed: string, fallback: string): string {
  const note = typed.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!note) return fallback;
  return note.length >= CONVERSATION_AI_LIMITS.reasonMin ? note : `${fallback} ${note}`;
}

export function HqConversationAiProgram(): React.ReactElement {
  const { preferences, date } = useLocale();
  const copy = trainAiCopy(preferences.language);
  const [program, setProgramState] = useState<ConversationAiProgram | null>(null);
  const [next, setNext] = useState<ConversationAiProgramStatus>('OFF'), [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false), [error, setError] = useState(''), [notice, setNotice] = useState('');
  const attempt = useRef<{ fingerprint: string; key: string } | null>(null), mounted = useRef(true);

  const refresh = useCallback(async () => {
    setBusy(true);
    try {
      const value = await loadProgram();
      if (!mounted.current) return;
      setProgramState(value); setNext(CONVERSATION_AI_PROGRAM_STATUSES.find(x => x !== value.status) ?? 'OFF'); setError('');
    } catch (problem) {
      if (!mounted.current) return;
      setProgramState(null);
      setError(problem instanceof TrainAiAccessError ? (problem.reason === 'SESSION' ? copy.sessionEnded : copy.hqDenied) : copy.unavailable);
    } finally { if (mounted.current) setBusy(false); }
  }, [copy]);
  useEffect(() => { mounted.current = true; void refresh(); return () => { mounted.current = false; }; }, []); // eslint-disable-line react-hooks/exhaustive-deps -- load once

  // The note is optional (David, 2026-12-11: HQ's own switch needs no reason). The database keeps a 10 to 500 character
  // reason in the history, so an empty or short note is sent with a plain "Changed to … in HQ." line.
  const sentReason = programReason(reason, copy.hqDefaultReason(copy.program[next]));
  const reasonOk = sentReason.length <= CONVERSATION_AI_LIMITS.reasonMax;
  async function change(event: React.FormEvent) {
    event.preventDefault();
    if (!program || !reasonOk || next === program.status) return;
    const input = { status: next, expectedVersion: program.version, reason: sentReason };
    attempt.current = commandAttempt(JSON.stringify(input), attempt.current, () => crypto.randomUUID());
    setBusy(true); setError(''); setNotice('');
    try {
      const receipt = await setProgram(input, attempt.current.key);
      if (!mounted.current) return;
      attempt.current = null; setReason(''); setNotice(copy.hqSaved(copy.program[receipt.status]));
      await refresh();
    } catch (problem) {
      if (!mounted.current) return;
      if (problem instanceof TrainAiRefusal) { attempt.current = null; setError(copy.refusal[problem.code] ?? copy.unavailable); }
      else if (problem instanceof TrainAiAccessError) { attempt.current = null; setError(problem.reason === 'SESSION' ? copy.sessionEnded : copy.hqDenied); }
      else setError(copy.hqUnknown);
    } finally { if (mounted.current) setBusy(false); }
  }

  return <section className={s.access} aria-labelledby="hq-cai-title">
    <header className={s.head}><div><h1 id="hq-cai-title">{copy.hqTitle}</h1><p className={s.intro}>{copy.hqIntro}</p></div></header>
    <div aria-live="polite">{busy && !program && <p role="status">{copy.loading}</p>}
      {error && <div className={s.notice} data-tone="error" role="alert"><strong>{copy.hqTitle}</strong><p>{error}</p></div>}
      {notice && <p className={s.notice} role="status">{notice}</p>}</div>
    {program && <>
      <section className={s.card} aria-labelledby="hq-cai-now"><div className={s.cardHead}><h2 id="hq-cai-now">{copy.hqStatus}</h2><span className={s.status} data-tone={program.status === 'LIVE' ? 'ready' : program.status === 'OFF' ? 'blocked' : 'waiting'}>{copy.program[program.status]}</span></div>
        <p className={s.meta}>{copy.hqSchools(program.schoolsEnabled)} · {date(program.updatedAt)}{program.updatedBy ? ` · ${program.updatedBy}` : ''}</p>
        <div className={s.actions}><button type="button" className={s.secondary} disabled={busy} onClick={() => void refresh()}>{copy.refresh}</button></div>
      </section>
      <section className={s.card} aria-labelledby="hq-cai-change"><h2 id="hq-cai-change">{copy.hqChange}</h2>
        <form className={s.form} onSubmit={e => void change(e)}>
          <fieldset className={s.fields}><legend className={s.hidden}>{copy.hqChange}</legend>
            {CONVERSATION_AI_PROGRAM_STATUSES.filter(x => x !== program.status).map(x => <label key={x}>
              <input type="radio" name="hq-cai-status" value={x} checked={next === x} disabled={busy} onChange={() => setNext(x)} /> {copy.program[x]}</label>)}</fieldset>
          {next === 'LIVE' && <p className={s.notice} role="note">{copy.hqLiveWarning}</p>}
          <label htmlFor="hq-cai-reason">{copy.hqReason}</label>
          <textarea id="hq-cai-reason" rows={3} value={reason} maxLength={CONVERSATION_AI_LIMITS.reasonMax} disabled={busy} aria-describedby="hq-cai-reason-hint" onChange={e => setReason(e.target.value)} />
          <p id="hq-cai-reason-hint" className={s.meta}>{copy.hqReasonHint}</p>
          <div className={s.actions}><button type="submit" className={s.primary} disabled={busy || !reasonOk || next === program.status}>{copy.hqSave}</button></div>
        </form>
      </section>
      <section className={s.card} aria-labelledby="hq-cai-history"><h2 id="hq-cai-history">{copy.hqHistory}</h2>
        {program.recentChanges.length === 0 ? <p className={s.meta}>{copy.hqNoHistory}</p> : <ol className={s.list}>{program.recentChanges.map(c => <li key={c.version}>
          <p><strong>{copy.program[c.from]} → {copy.program[c.to]}</strong> <span className={s.meta}>· {date(c.changedAt)}{c.changedBy ? ` · ${c.changedBy}` : ''}</span></p>
          <p>{c.reason}</p></li>)}</ol>}
      </section>
    </>}
  </section>;
}
