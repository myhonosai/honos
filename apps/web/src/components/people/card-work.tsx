'use client';
import React, { useCallback, useEffect, useId, useRef, useState } from 'react';
import { CONTACT_NOTE_MAX, CONTACT_TASK_PRIORITIES, CONTACT_TASK_TITLE_MAX, type ContactNote, type ContactNoteAction, type ContactTask,
  type ContactTaskAction, type ContactTaskPriority, type ContactWork } from '@hon/contracts';
import { onShellPrivacyEvent } from '../school-shell/privacy';
import { PersonRecordError } from './http';
import { Fold } from './fold';
import { dueFromLocal, workApi, type WorkApi } from './card-work-http';
import { workText, type WorkKey } from './card-work-copy';
import styles from './people.module.css';
import own from './card-work.module.css';

/** 0730: one read of a contact's notes and tasks, shared by the Notes tab, the Follow-ups tab and the Overview. */
export type WorkState = Readonly<{ state: 'NONE' | 'LOADING' | 'DENIED' | 'UNAVAILABLE' }> | Readonly<{ state: 'READY'; work: ContactWork }>;
export type NoteChange = Readonly<{ action: ContactNoteAction; note?: ContactNote; body?: string }>;
export type TaskChange = Readonly<{ action: ContactTaskAction; task?: ContactTask; title?: string; dueAt?: string | null; priority?: ContactTaskPriority }>;
export type ContactWorkHandle = Readonly<{ personId: string | null; state: WorkState; busy: boolean; notice: WorkKey | null;
  note: (change: NoteChange) => Promise<boolean>; task: (change: TaskChange) => Promise<boolean>;
  assign?: ((task: ContactTask, assigneeId: string | null) => Promise<boolean>) | undefined }>;
const lower = (v: string) => v.toLowerCase();
const newKey = () => crypto.randomUUID();

/**
 * Reads the open contact's notes and tasks and makes changes through the 0730 commands, one idempotency key per change.
 * The server re-proves the human, school, person and permission every time; ids here are selectors only.
 */
export function useContactWork(schoolId: string | null, personId: string | null, api: WorkApi = workApi): ContactWorkHandle {
  const [state, setState] = useState<WorkState>({ state: 'NONE' });
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<WorkKey | null>(null);
  const [refresh, setRefresh] = useState(0);
  const current = useRef<string | null>(null);
  current.current = schoolId && personId ? `${lower(schoolId)}:${lower(personId)}` : null;
  useEffect(() => {
    setNotice(null); setBusy(false);
    if (!schoolId || !personId) { setState({ state: 'NONE' }); return; }
    const control = new AbortController();
    const stop = onShellPrivacyEvent(() => control.abort());
    setState(prior => prior.state === 'READY' && lower(prior.work.personId) === lower(personId) ? prior : { state: 'LOADING' });
    api.read(schoolId, personId, control.signal).then(
      work => { if (!control.signal.aborted) setState({ state: 'READY', work }); },
      e => { if (!control.signal.aborted) setState({ state: e instanceof PersonRecordError && e.kind === 'DENIED' ? 'DENIED' : 'UNAVAILABLE' }); });
    return () => { control.abort(); stop(); };
  }, [schoolId, personId, refresh, api]);

  const run = useCallback(async (send: (signal: AbortSignal, owned: () => boolean) => Promise<ContactWork>) => {
    const target = current.current;
    if (!target || busy) return false;
    const owned = () => current.current === target;
    setBusy(true); setNotice(null);
    try {
      const work = await send(new AbortController().signal, owned);
      if (owned()) setState({ state: 'READY', work });
      return true;
    } catch (e) {
      if (!owned()) return false;
      const kind = e instanceof PersonRecordError ? e.kind : 'UNKNOWN';
      if (kind === 'DENIED' || kind === 'SESSION') {
        setNotice('deniedChange');
        setState(prior => prior.state === 'READY' ? { state: 'READY', work: { ...prior.work, canEdit: false } } : prior);
      } else if (kind === 'CONFLICT' || kind === 'UNCHANGED' || kind === 'MISSING') { setNotice('changed'); setRefresh(n => n + 1); }
      else if (kind === 'INVALID') setNotice('failed');
      else { setNotice('unknown'); setRefresh(n => n + 1); }
      return false;
    } finally { if (owned()) setBusy(false); }
  }, [busy]);

  const note = useCallback((c: NoteChange) => run((signal, owned) => api.note({ schoolId: lower(schoolId!), personId: lower(personId!), action: c.action,
    noteId: c.note?.noteId ?? null, expectedVersion: c.note?.version ?? null, body: c.action === 'ADD' ? c.body ?? '' : null }, newKey(), signal, owned)), [run, api, schoolId, personId]);
  const task = useCallback((c: TaskChange) => run((signal, owned) => api.task({ schoolId: lower(schoolId!), personId: lower(personId!), action: c.action,
    taskId: c.task?.taskId ?? null, expectedVersion: c.task?.version ?? null,
    title: c.action === 'ADD' || c.action === 'EDIT' ? c.title ?? '' : null, dueAt: c.action === 'ADD' || c.action === 'EDIT' ? c.dueAt ?? null : null,
    priority: c.action === 'ADD' || c.action === 'EDIT' ? c.priority ?? 'NORMAL' : null }, newKey(), signal, owned)), [run, api, schoolId, personId]);
  const assign = useCallback((x: ContactTask, assigneeId: string | null) => run((signal, owned) => api.assign({ schoolId: lower(schoolId!), personId: lower(personId!),
    taskId: x.taskId, expectedVersion: x.version, assigneeId }, newKey(), signal, owned)), [run, api, schoolId, personId]);
  return { personId, state, busy, notice, note, task, assign };
}

const when = (language: string, at: string) => new Intl.DateTimeFormat(language, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(at));
type Tr = (key: WorkKey, vars?: Readonly<Record<string, string | number>>) => string;
const tr = (language: string): Tr => (key, vars) => workText(language, key, vars);

function Status({ t, state, notice }: { t: Tr; state: WorkState; notice: WorkKey | null }): React.ReactElement | null {
  if (state.state === 'LOADING') return <p className={styles.meta} role="status">{t('loading')}</p>;
  if (state.state === 'DENIED') return <p className={styles.meta} role="note">{t('denied')}</p>;
  if (state.state === 'UNAVAILABLE') return <p className={styles.meta} role="status">{t('unavailable')}</p>;
  if (state.state === 'READY' && !state.work.canEdit && notice !== 'deniedChange') return <p className={styles.meta} role="note">{t('readOnly')}</p>;
  return null;
}
const Notice = ({ t, notice }: { t: Tr; notice: WorkKey | null }) =>
  notice ? <p className={own.notice} data-tone={notice === 'changed' ? 'info' : 'blocked'} role="status">{t(notice)}</p> : null;

/** Notes tab: an add box on top (when the role may change notes), then pinned notes first and the newest first. */
export function CardNotesView({ language, state, busy = false, notice = null, onChange }: { language: string; state: WorkState; busy?: boolean;
  notice?: WorkKey | null; onChange?: ((change: NoteChange) => Promise<boolean>) | undefined }): React.ReactElement {
  const t = tr(language), base = useId();
  const [draft, setDraft] = useState('');
  const [asking, setAsking] = useState<string | null>(null);
  const work = state.state === 'READY' ? state.work : null;
  const edit = work?.canEdit && onChange ? onChange : undefined;
  const length = draft.trim().length;
  return <div className={own.work} data-testid="card-notes">
    <Status t={t} state={state} notice={notice}/>
    {edit ? <form className={own.addNote} onSubmit={e => { e.preventDefault(); if (length >= 1 && length <= CONTACT_NOTE_MAX) void edit({ action: 'ADD', body: draft }).then(saved => { if (saved) setDraft(''); }); }}>
      <label htmlFor={`${base}-note`} className={own.label}>{t('noteLabel')}</label>
      <textarea id={`${base}-note`} className={own.textarea} rows={3} value={draft} placeholder={t('notePlaceholder')} disabled={busy}
        aria-describedby={`${base}-count`} aria-invalid={length > CONTACT_NOTE_MAX ? true : undefined} onChange={e => setDraft(e.currentTarget.value)}/>
      <span className={own.formRow}>
        <small id={`${base}-count`} className={styles.meta} role={length > CONTACT_NOTE_MAX ? 'alert' : undefined}>
          {length > CONTACT_NOTE_MAX ? t('noteTooLong') : t('noteCount', { n: length.toLocaleString(language) })}</small>
        <button type="submit" className={styles.primary} disabled={busy || length < 1 || length > CONTACT_NOTE_MAX}>{t('noteAdd')}</button>
      </span>
    </form> : null}
    <Notice t={t} notice={notice}/>
    {work ? <Fold id="notes" title={t('notesTitle')} count={work.notes.length}>
      {work.notes.length ? <ul className={own.list}>{work.notes.map(n => <li key={n.noteId} className={own.note} data-pinned={n.pinned ? 'true' : 'false'} data-testid="card-note">
        {n.pinned ? <span className={own.pin}>{t('pinned')}</span> : null}
        <p className={own.body}>{n.body}</p>
        <span className={own.formRow}>
          <small className={styles.meta}>{t('by', { name: n.mine ? `${n.authorName} (${t('you')})` : n.authorName, when: when(language, n.createdAt) })}</small>
          {edit && asking !== n.noteId ? <span className={own.actions}>
            <button type="button" className={own.small} disabled={busy} onClick={() => void edit({ action: n.pinned ? 'UNPIN' : 'PIN', note: n })}>{t(n.pinned ? 'noteUnpin' : 'notePin')}</button>
            <button type="button" className={own.small} disabled={busy} onClick={() => setAsking(n.noteId)}>{t('noteRemove')}</button>
          </span> : null}
        </span>
        {edit && asking === n.noteId ? <div className={own.confirm} role="group" aria-label={t('noteRemoveAsk')}>
          <span>{t('noteRemoveAsk')}</span>
          <button type="button" className={styles.danger} disabled={busy} onClick={() => void edit({ action: 'REMOVE', note: n }).then(() => setAsking(null))}>{t('noteRemoveYes')}</button>
          <button type="button" className={styles.secondary} disabled={busy} onClick={() => setAsking(null)}>{t('noteKeep')}</button>
        </div> : null}
      </li>)}</ul> : <p className={styles.meta}>{t('notesNone')}</p>}
    </Fold> : null}
  </div>;
}

const overdue = (task: ContactTask, now: number) => task.status === 'OPEN' && task.dueAt !== null && Date.parse(task.dueAt) < now;
function dueText(t: Tr, language: string, task: ContactTask, now: number): string | null {
  if (!task.dueAt) return null;
  return t(overdue(task, now) ? 'overdue' : 'due', { date: when(language, task.dueAt) });
}

/** Follow-ups tab, top: this contact's own tasks with Add task, Done, Cancel task and Reopen. */
export function CardWorkTasksView({ language, state, busy = false, notice = null, now = Date.now(), onChange, onAssign }: { language: string; state: WorkState; busy?: boolean;
  notice?: WorkKey | null; now?: number; onChange?: ((change: TaskChange) => Promise<boolean>) | undefined;
  onAssign?: ((task: ContactTask, assigneeId: string | null) => Promise<boolean>) | undefined }): React.ReactElement {
  const t = tr(language), base = useId();
  const [title, setTitle] = useState('');
  const [due, setDue] = useState('');
  const [priority, setPriority] = useState<ContactTaskPriority>('NORMAL');
  const work = state.state === 'READY' ? state.work : null;
  const edit = work?.canEdit && onChange ? onChange : undefined;
  // 0769: the Assign box shows only when the role may change tasks and the server listed who can take them.
  const give = work?.canEdit && onAssign && work.assignees.length ? onAssign : undefined;
  const dueAt = dueFromLocal(due);
  const ready = title.trim().length >= 1 && title.trim().length <= CONTACT_TASK_TITLE_MAX && dueAt !== 'INVALID';
  const open = work ? work.tasks.filter(x => x.status === 'OPEN').length : 0;
  return <div className={own.work} data-testid="card-work-tasks">
    <Status t={t} state={state} notice={notice}/>
    {work ? <Fold id="contact-tasks" title={t('tasksTitle')} count={open}>
      {edit ? <form className={own.addTask} onSubmit={e => { e.preventDefault(); if (ready && dueAt !== 'INVALID')
        void edit({ action: 'ADD', title, dueAt, priority }).then(saved => { if (saved) { setTitle(''); setDue(''); setPriority('NORMAL'); } }); }}>
        <span className={own.field}><label htmlFor={`${base}-title`} className={own.label}>{t('taskLabel')}</label>
          <input id={`${base}-title`} className={own.input} value={title} maxLength={CONTACT_TASK_TITLE_MAX} placeholder={t('taskPlaceholder')} disabled={busy}
            onChange={e => setTitle(e.currentTarget.value)}/></span>
        <span className={own.field}><label htmlFor={`${base}-due`} className={own.label}>{t('taskDue')}</label>
          <input id={`${base}-due`} className={own.input} type="datetime-local" value={due} disabled={busy} aria-invalid={dueAt === 'INVALID' ? true : undefined}
            onChange={e => setDue(e.currentTarget.value)}/></span>
        <span className={own.field}><label htmlFor={`${base}-priority`} className={own.label}>{t('taskPriority')}</label>
          <select id={`${base}-priority`} className={own.input} value={priority} disabled={busy} onChange={e => setPriority(e.currentTarget.value as ContactTaskPriority)}>
            {CONTACT_TASK_PRIORITIES.map(p => <option key={p} value={p}>{t(`priority_${p}`)}</option>)}</select></span>
        <button type="submit" className={styles.primary} disabled={busy || !ready}>{t('taskAdd')}</button>
        {dueAt === 'INVALID' ? <p className={styles.meta} role="alert">{t('taskBadDue')}</p> : null}
      </form> : null}
      <Notice t={t} notice={notice}/>
      {work.tasks.length ? <ul className={own.list}>{work.tasks.map(x => <li key={x.taskId} className={own.task} data-status={x.status} data-overdue={overdue(x, now) ? 'true' : 'false'} data-testid="card-task">
        <span className={own.taskHead}>
          <strong className={own.taskTitle}>{x.title}</strong>
          <span className={own.priority} data-priority={x.priority}>{t(`priority_${x.priority}`)}</span>
          {x.status !== 'OPEN' ? <span className={own.state}>{t(`status_${x.status}`)}</span> : null}
        </span>
        <span className={own.formRow}>
          <small className={styles.meta}>{[x.status === 'OPEN' ? dueText(t, language, x, now) : x.closedAt ? t('closedOn', { status: t(`status_${x.status}`), date: when(language, x.closedAt) }) : null,
            t('addedBy', { name: x.createdByName }), x.assigneeId ? t('assignedTo', { name: x.assigneeName || t('someone') }) : null].filter(Boolean).join(' · ')}</small>
          {edit ? <span className={own.actions}>{x.status === 'OPEN' ? <>
            <button type="button" className={own.small} data-action="done" disabled={busy} onClick={() => void edit({ action: 'DONE', task: x })}>{t('taskDone')}</button>
            <button type="button" className={own.small} disabled={busy} onClick={() => void edit({ action: 'CANCEL', task: x })}>{t('taskCancel')}</button></>
            : <button type="button" className={own.small} disabled={busy} onClick={() => void edit({ action: 'REOPEN', task: x })}>{t('taskReopen')}</button>}</span> : null}
        </span>
        {give && x.status === 'OPEN' ? <span className={own.formRow}>
          <label htmlFor={`${base}-assign-${x.taskId}`} className={own.label}>{t('assignLabel')}</label>
          <select id={`${base}-assign-${x.taskId}`} className={own.input} data-testid="card-task-assign" value={x.assigneeId ?? ''} disabled={busy}
            onChange={e => { const next = e.currentTarget.value || null; if (next !== x.assigneeId) void give(x, next); }}>
            <option value="">{t('assignNobody')}</option>
            {x.assigneeId && !work.assignees.some(a => a.assigneeId === x.assigneeId) ? <option value={x.assigneeId}>{x.assigneeName || t('someone')}</option> : null}
            {work.assignees.map(a => <option key={a.assigneeId} value={a.assigneeId}>{a.name || t('someone')}</option>)}
          </select>
        </span> : null}
      </li>)}</ul> : <p className={styles.meta}>{t('tasksNone')}</p>}
    </Fold> : null}
  </div>;
}

/** Overview: the first pinned note and the next open task, when there are any. */
export function CardWorkSummary({ language, state, now = Date.now() }: { language: string; state: WorkState; now?: number }): React.ReactElement | null {
  if (state.state !== 'READY') return null;
  const t = tr(language), pinned = state.work.notes.find(n => n.pinned), open = state.work.tasks.filter(x => x.status === 'OPEN'), next = open[0];
  if (!pinned && !next) return null;
  return <div className={own.summary} data-testid="card-work-summary">
    {pinned ? <div className={own.summaryItem}><span className={own.label}>{t('pinnedNote')}</span><p className={own.body}>{pinned.body}</p></div> : null}
    {next ? <div className={own.summaryItem}><span className={own.label}>{t('nextTask')}{open.length > 1 ? ` · ${t('openTasks', { n: open.length })}` : ''}</span>
      <p className={own.body} data-overdue={overdue(next, now) ? 'true' : 'false'}><strong>{next.title}</strong>{next.dueAt ? ` · ${dueText(t, language, next, now)}` : ''}</p></div> : null}
  </div>;
}

/** The card's pieces for one contact, each showing the shared read only when it is this contact's. */
export function workFor(handle: ContactWorkHandle, personId: string): WorkState {
  return handle.personId && lower(handle.personId) === lower(personId) ? handle.state : { state: 'LOADING' };
}
