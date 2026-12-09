'use client';
import React, { useState } from 'react';
import {
  ONBOARDING_DISCIPLINES, ONBOARDING_GOALS, ONBOARDING_IMPORT_WISHES, ONBOARDING_PATHS, ONBOARDING_PREVIOUS_SOFTWARE, ONBOARDING_SITUATIONS,
  type OnboardingAnswers, type OnboardingSkippableStep, type OnboardingStep, type SchoolOnboarding,
} from '@hon/contracts';
import type { OnboardingKey } from './copy';
import { chatText, type ChatKey } from './chat-copy';
import { STEP_HREF, canSkip, nextStep, progressOf, textProblem, toggle } from './plan';
import base from './school-onboarding.module.css';
import styles from './chat.module.css';

type T = (key: OnboardingKey, vars?: Record<string, string>) => string;
/** The question shown and the furthest one reached (a changed earlier answer jumps back to it). */
export type ChatPlace = Readonly<{ at: number; reached: number }>;
export const chatStart = (saved: boolean): ChatPlace => saved ? { at: Number.MAX_SAFE_INTEGER, reached: Number.MAX_SAFE_INTEGER } : { at: 0, reached: 0 };
/**
 * After answering question `i`: the next one, or straight back to the furthest point reached when changing an earlier answer.
 * When the answer adds questions (path changed to Switching), the new ones come next, so nothing new is skipped.
 */
export const chatAfter = (place: ChatPlace, i: number, grew = false): ChatPlace => { const at = grew ? i + 1 : Math.max(i + 1, place.reached); return { at, reached: at }; };
export type ChatQuestion = 'situation' | 'disciplines' | 'goals' | 'path' | 'previous' | 'imports';

/** The welcome questions in the form's order; previous software and imports only when moving from other software. */
export function chatQuestions(a: OnboardingAnswers): ChatQuestion[] {
  return ['situation', 'disciplines', 'goals', 'path', ...(a.path === 'SWITCHING' ? ['previous', 'imports'] as const : [])];
}
const QUESTION_KEY: Record<ChatQuestion, OnboardingKey> = { situation: 'q_situation', disciplines: 'q_disciplines', goals: 'q_goals', path: 'q_path', previous: 'q_previous', imports: 'q_imports' };

/** The owner's answer to one question as one line (what the form's summary shows). */
export function chatAnswer(q: ChatQuestion, a: OnboardingAnswers, t: T, none: string): string {
  const list = (items: string[]) => items.length ? items.join(', ') : none;
  switch (q) {
    case 'situation': return a.situation ? t(`sit_${a.situation}`) : none;
    case 'disciplines': return list(a.disciplines.map((d) => d === 'OTHER' && a.customDiscipline?.trim() ? a.customDiscipline.trim() : t(`dis_${d}`)));
    case 'goals': return list(a.goals.map((g) => t(`goal_${g}`)));
    case 'path': return a.path ? t(`path_${a.path}`) : none;
    case 'previous': return a.previousSoftware === 'OTHER' && a.previousSoftwareOther?.trim() ? a.previousSoftwareOther.trim() : a.previousSoftware ? t(`sw_${a.previousSoftware}`) : none;
    case 'imports': return list(a.importWishes.map((w) => t(`imp_${w}`)));
  }
}

function Hon({ name, children, testid }: { name: string; children: React.ReactNode; testid?: string }): React.ReactElement {
  return <div className={styles.row} data-from="hon" data-chat={testid}><span className={styles.avatar} aria-hidden="true">{name}</span><div className={styles.bubble}>{children}</div></div>;
}
function You({ label, children, testid }: { label: string; children: React.ReactNode; testid?: string }): React.ReactElement {
  return <div className={styles.row} data-from="you" data-chat={testid}><div className={styles.bubble} aria-label={label}>{children}</div></div>;
}

export type WelcomeChatProps = Readonly<{
  language: string; t: T; onboarding: SchoolOnboarding; draft: OnboardingAnswers; editing: boolean; locked: boolean;
  summary: React.ReactNode; askSlot?: React.ReactNode | undefined; initialAt?: number | undefined;
  /** Where the questions are, kept by the page so Chat -> Form -> Chat comes back to the same place. Uncontrolled when absent. */
  place?: ChatPlace | undefined; onPlace?: ((place: ChatPlace) => void) | undefined;
  onDraft?: ((next: OnboardingAnswers) => void) | undefined; onSave?: (() => void) | undefined; onEdit?: ((editing: boolean) => void) | undefined;
  onSkip?: ((key: OnboardingSkippableStep, skip: boolean) => void) | undefined;
}>;

/**
 * HON guides setup as a chat (0770). Before the answers are saved (or while changing them) HON asks the welcome questions one
 * at a time with tap answers and offers the same save as the form; nothing is saved before Save. After that HON recaps the
 * answers and walks the checklist the server computed from real records. Presentation only: every save, skip and step
 * status is the existing welcome path, and the Ask HON box under it is the existing school conversation.
 */
export function WelcomeChat(p: WelcomeChatProps): React.ReactElement {
  const c = (key: ChatKey, vars?: Record<string, string>) => chatText(p.language, key, vars);
  const o = p.onboarding, saved = o.profile, asking = !saved || p.editing;
  // Changing saved answers opens on the review with every answer and its Change link; a first visit starts at question one.
  const [own, setOwn] = useState<ChatPlace>(p.initialAt !== undefined ? { at: p.initialAt, reached: p.initialAt } : chatStart(!!saved));
  const place = p.place ?? own, at = place.at;
  const move = (next: ChatPlace) => { if (p.onPlace) p.onPlace(next); else setOwn(next); };
  const questions = chatQuestions(p.draft);
  const current = Math.min(at, questions.length);
  const set = (patch: Partial<OnboardingAnswers>) => p.onDraft?.({ ...p.draft, ...patch });
  const advance = (grew = false) => move(chatAfter(place, current, grew));
  const answer = (patch: Partial<OnboardingAnswers>) => { set(patch); advance(chatQuestions({ ...p.draft, ...patch }).length > questions.length); };
  const school = o.schoolName;

  const ask = (q: ChatQuestion): React.ReactNode => {
    const d = p.draft, dis = p.locked;
    if (q === 'situation') return <div className={styles.choices}>{ONBOARDING_SITUATIONS.map((s) =>
      <button key={s} type="button" className={styles.pill} aria-pressed={d.situation === s} disabled={dis} onClick={() => answer({ situation: s })}>{p.t(`sit_${s}`)}</button>)}</div>;
    if (q === 'path') return <div className={styles.choices}>{ONBOARDING_PATHS.map((s) =>
      <button key={s} type="button" className={styles.pill} aria-pressed={d.path === s} disabled={dis} onClick={() => answer({ path: s })}>{p.t(`path_${s}`)}</button>)}</div>;
    if (q === 'previous') {
      const bad = d.previousSoftware === 'OTHER' && (textProblem(d.previousSoftwareOther) || !(d.previousSoftwareOther ?? '').trim());
      return <>
        <div className={styles.choices}>{ONBOARDING_PREVIOUS_SOFTWARE.map((s) =>
          <button key={s} type="button" className={styles.pill} aria-pressed={d.previousSoftware === s} disabled={dis}
            onClick={() => s === 'OTHER' ? set({ previousSoftware: s }) : answer({ previousSoftware: s })}>{p.t(`sw_${s}`)}</button>)}</div>
        {d.previousSoftware === 'OTHER' && <div className={styles.actions}>
          <label className={base.field}>{p.t('previousOther')}
            <input maxLength={60} value={d.previousSoftwareOther ?? ''} aria-invalid={textProblem(d.previousSoftwareOther)} disabled={dis} onChange={(e) => set({ previousSoftwareOther: e.target.value })} /></label>
          <button type="button" className={base.primary} disabled={dis || bad} onClick={() => advance()}>{c('done')}</button></div>}
      </>;
    }
    const multi = q === 'disciplines' ? { all: ONBOARDING_DISCIPLINES, chosen: d.disciplines as string[], key: 'dis_', field: 'disciplines' as const }
      : q === 'goals' ? { all: ONBOARDING_GOALS, chosen: d.goals as string[], key: 'goal_', field: 'goals' as const }
      : { all: ONBOARDING_IMPORT_WISHES, chosen: d.importWishes as string[], key: 'imp_', field: 'importWishes' as const };
    const customBad = q === 'disciplines' && d.disciplines.includes('OTHER') && textProblem(d.customDiscipline);
    return <>
      <p className={base.meta}>{c('pickSeveral')}</p>
      <div className={styles.choices}>{multi.all.map((v) =>
        <button key={v} type="button" className={styles.pill} aria-pressed={multi.chosen.includes(v)} disabled={dis}
          onClick={() => set({ [multi.field]: toggle(multi.chosen, v, !multi.chosen.includes(v)) } as Partial<OnboardingAnswers>)}>{p.t(`${multi.key}${v}` as OnboardingKey)}</button>)}</div>
      {q === 'disciplines' && d.disciplines.includes('OTHER') && <label className={base.field}>{p.t('customDiscipline')}
        <input maxLength={60} value={d.customDiscipline ?? ''} aria-invalid={customBad} disabled={dis} onChange={(e) => set({ customDiscipline: e.target.value })} /></label>}
      {customBad && <p className={base.warnText} role="alert">{p.t('textProblem')}</p>}
      {q === 'imports' && <p className={base.meta}>{p.t('importNote')}</p>}
      <div className={styles.actions}><button type="button" className={base.primary} disabled={dis || customBad} onClick={() => advance()} data-chat-done={q}>{c('done')}</button></div>
    </>;
  };

  const walk = (): React.ReactNode => {
    const next = nextStep(o), progress = progressOf(o);
    const optional = o.steps.filter((s) => s.optional && s.status !== 'COMPLETE' && s.status !== 'UNAVAILABLE');
    const open = (s: OnboardingStep, primary: boolean) => {
      const href = STEP_HREF[s.key];
      return href && !s.skipped ? <a className={primary ? base.primary : base.secondary} href={href}>{c('open')}</a> : null;
    };
    return <>
      <Hon name={c('honName')} testid="recap"><p>{c('recap', { school })}</p>{p.summary}
        <button type="button" className={styles.link} disabled={p.locked} onClick={() => p.onEdit?.(true)}>{c('changeAnswers')}</button></Hon>
      <Hon name={c('honName')} testid="walk"><p>{c('walk')}</p><p className={base.meta}>{p.t('progress', { done: String(progress.done), total: String(progress.total) })}</p></Hon>
      {next ? <Hon name={c('honName')} testid="next"><p><strong>{c('next', { step: p.t(`step_${next.key}`) })}</strong></p>
        <div className={styles.actions}>{open(next, true)}</div></Hon>
        : <Hon name={c('honName')} testid="all-set"><p>{c('allSet')}</p></Hon>}
      {optional.map((s) => <Hon key={s.key} name={c('honName')} testid={`optional-${s.key}`}><p>{c('optional', { step: p.t(`step_${s.key}`) })}</p>
        <div className={styles.actions}>{open(s, false)}
          {canSkip(s) && <button type="button" className={base.secondary} disabled={p.locked} onClick={() => p.onSkip?.(s.key as OnboardingSkippableStep, !s.skipped)}>{s.skipped ? c('unskip') : c('skip')}</button>}</div></Hon>)}
      <Hon name={c('honName')} testid="assistant"><p>{c('assistant')}</p>
        <div className={styles.actions}><a className={base.secondary} href="/staff/settings/ai-assistants" data-onboarding-assistants>{c('assistantOpen')}</a></div></Hon>
    </>;
  };

  const none = c('none');
  return <div className={styles.chat} role="log" aria-label={c('chatLabel')} data-onboarding-chat={asking ? 'asking' : 'walking'}>
    {!saved && <Hon name={c('honName')} testid="hello"><p>{c('hello', { school })}</p></Hon>}
    {asking ? <>
      {questions.slice(0, current).map((q, i) => <React.Fragment key={q}>
        <Hon name={c('honName')}><p>{p.t(QUESTION_KEY[q])}</p></Hon>
        <You label={c('you')} testid={`answer-${q}`}><p>{chatAnswer(q, p.draft, p.t, none)}</p>
          <button type="button" className={styles.link} disabled={p.locked} onClick={() => move({ at: i, reached: Math.max(place.reached, current) })}>{c('change')}</button></You>
      </React.Fragment>)}
      {current < questions.length
        ? <Hon name={c('honName')} testid={`ask-${questions[current]}`}><p><strong>{p.t(QUESTION_KEY[questions[current]!])}</strong></p>{ask(questions[current]!)}</Hon>
        : <Hon name={c('honName')} testid="review"><p>{c('review')}</p><div className={styles.actions}>
          <button type="button" className={base.primary} disabled={p.locked} onClick={p.onSave} data-chat-save>{p.locked ? p.t('saving') : c('saveNow')}</button>
          {saved && <button type="button" className={base.secondary} disabled={p.locked} onClick={() => p.onEdit?.(false)}>{c('keep')}</button>}</div></Hon>}
    </> : walk()}
    {p.askSlot ? <div className={styles.ask}><p className={base.meta}>{c('askTitle')}</p>{p.askSlot}</div> : null}
  </div>;
}
