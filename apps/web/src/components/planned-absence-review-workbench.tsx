'use client';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import type { PlannedAbsenceReviewDecision, PlannedAbsenceReviewQueue, PlannedAbsenceReviewQueueItem } from '@hon/contracts';
import { createReviewAttempt, decidePlannedAbsence, loadPlannedAbsenceReviewQueue, PlannedAbsenceReviewAccessError, type ReviewAttempt } from './planned-absence-review-http';
import styles from './attendance-workbench.module.css';
import { useShellAutoLoad, useShellSchool } from './school-shell/page-school';
import { searchApiPath } from './staff-search-http';

const STUDENT_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** One queued student's name, through the staff search record read (re-checked by the server). Null when it can't be read. */
export async function readStudentName(scope: { organizationId: string; schoolId: string }, studentProfileId: string, signal: AbortSignal): Promise<string | null> {
  if (!STUDENT_ID.test(studentProfileId)) return null;
  const id = studentProfileId.toLowerCase();
  try {
    const response = await fetch(`${searchApiPath(scope.organizationId, scope.schoolId)}/results/STUDENT/${id}`, { cache: 'no-store', credentials: 'same-origin', signal });
    if (!response.ok) return null;
    const result = ((await response.json()) as { data?: { result?: { kind?: unknown; entityId?: unknown; title?: unknown } } })?.data?.result;
    return result?.kind === 'STUDENT' && result.entityId === id && typeof result.title === 'string' && result.title.trim() && result.title.length <= 200 ? result.title.trim() : null;
  } catch { return null; }
}

/** A request's days in the viewer's calendar: "Sun, Oct 18" or "Sun, Oct 18 – Tue, Oct 20". */
export function absenceDays(startsAt: string, endsAt: string, locale = 'en-US'): string {
  const day = (value: number) => new Intl.DateTimeFormat(locale, { weekday: 'short', month: 'short', day: 'numeric' }).format(new Date(value));
  const first = day(Date.parse(startsAt)), last = day(Date.parse(endsAt) - 1);
  return first === last ? first : `${first} – ${last}`;
}

export function PlannedAbsenceReviewWorkbench(): React.ReactElement {
  // Inside the school shell the queue opens by itself and shows student names; outside it stays the manual workbench.
  const shellSchool = useShellSchool();
  const inShell = useRef(false); inShell.current = shellSchool !== null;
  const left = useRef(false);
  const [names, setNames] = useState<ReadonlyMap<string, string | null>>(new Map());
  const namesAbort = useRef<AbortController | null>(null);
  const [queue, setQueue] = useState<PlannedAbsenceReviewQueue | null>(null), [selected, setSelected] = useState<PlannedAbsenceReviewQueueItem | null>(null);
  const [decision, setDecision] = useState<PlannedAbsenceReviewDecision>('APPROVED'), [note, setNote] = useState('');
  const [busy, setBusy] = useState(false), [error, setError] = useState(''), [notice, setNotice] = useState(''), [uncertain, setUncertain] = useState(false);
  const generation = useRef(0), controller = useRef<AbortController | null>(null), retry = useRef<ReviewAttempt | null>(null), running = useRef(false);
  const clear = useCallback(() => {
    ++generation.current; controller.current?.abort(); controller.current = null; running.current = false;
    setQueue(null); setSelected(null); retry.current = null; setUncertain(false); setBusy(false); setNotice(''); setError('');
  }, []);
  useEffect(() => {
    const hide = () => { clear(); setNote(''); setDecision('APPROVED'); left.current = true; namesAbort.current?.abort(); namesAbort.current = null; setNames(new Map()); setError(inShell.current ? '' : 'Review content and retry were cleared. Load explicitly to reverify current human school access.'); };
    const visibility = () => { if (document.visibilityState === 'hidden') hide(); };
    document.addEventListener('visibilitychange', visibility); window.addEventListener('blur', hide); window.addEventListener('pagehide', hide); window.addEventListener('hon:session-changed', hide);
    return () => { ++generation.current; controller.current?.abort(); namesAbort.current?.abort(); retry.current = null; document.removeEventListener('visibilitychange', visibility); window.removeEventListener('blur', hide); window.removeEventListener('pagehide', hide); window.removeEventListener('hon:session-changed', hide); };
  }, [clear]);
  useShellAutoLoad(shellSchool?.organizationId ?? '', shellSchool?.schoolId ?? '', () => { void load(); });
  // Names for exactly the students in the queue (the queue itself carries only their record ids).
  useEffect(() => {
    if (!shellSchool || !queue) return;
    const wanted = [...new Set(queue.items.map(item => item.studentProfileId.toLowerCase()))].filter(id => !names.has(id));
    if (wanted.length === 0) return;
    namesAbort.current?.abort(); const abort = new AbortController(); namesAbort.current = abort;
    void Promise.all(wanted.map(async id => [id, await readStudentName(shellSchool, id, abort.signal)] as const)).then(found => {
      if (!abort.signal.aborted) setNames(current => new Map([...current, ...found]));
    });
  }, [queue, shellSchool?.schoolId]); // eslint-disable-line react-hooks/exhaustive-deps
  // Coming back to the tab reloads the queue in the shell (leaving it cleared everything).
  useEffect(() => {
    if (!shellSchool) return;
    const back = () => { if (left.current && document.visibilityState !== 'hidden') { left.current = false; void load(); } };
    window.addEventListener('focus', back); document.addEventListener('visibilitychange', back);
    return () => { window.removeEventListener('focus', back); document.removeEventListener('visibilitychange', back); };
  }, [shellSchool?.schoolId]); // eslint-disable-line react-hooks/exhaustive-deps
  const nameOf = (item: PlannedAbsenceReviewQueueItem) => names.get(item.studentProfileId.toLowerCase()) ?? null;
  const recordHref = (item: PlannedAbsenceReviewQueueItem) => shellSchool ? `/staff/search/${shellSchool.organizationId}/${shellSchool.schoolId}/STUDENT/${item.studentProfileId.toLowerCase()}` : '';
  async function load(): Promise<void> {
    if (running.current) return;
    clear(); const token = generation.current, abort = new AbortController(); controller.current = abort; running.current = true; setBusy(true);
    try { const value = await loadPlannedAbsenceReviewQueue(abort.signal); if (generation.current === token) setQueue(value); }
    catch (failure) { if (generation.current === token) { clear(); setNote(''); setError(failure instanceof Error ? failure.message : 'No verified queue.'); } }
    finally { if (generation.current === token) { running.current = false; controller.current = null; setBusy(false); } }
  }
  async function send(exactRetry = false, chosen: PlannedAbsenceReviewDecision = decision): Promise<void> {
    if (running.current || !queue || !selected || !note.trim()) return;
    const token = generation.current;
    const who = inShell.current ? nameOf(selected) : null;
    try {
      if (!exactRetry) retry.current = createReviewAttempt(queue, selected, { decision: chosen, reviewNote: note, expectedVersion: selected.version }, crypto.randomUUID());
      const attempt = retry.current;
      if (!attempt) return;
      const abort = new AbortController(); controller.current = abort; running.current = true; setBusy(true); setError(''); setNotice('');
      const receipt = await decidePlannedAbsence(attempt, abort.signal);
      if (generation.current !== token) return;
      clear(); setNote('');
      if (inShell.current) { void load(); setNotice(`${receipt.status === 'APPROVED' ? 'Approved' : 'Declined'} ${who ? `${who}’s request` : 'the request'}.`); return; }
      setNotice(`Request ${receipt.id}: ${receipt.status}, version ${receipt.version}, recorded ${receipt.reviewedAt}. Decision record only. Reload the queue explicitly for another request.`);
    } catch (failure) {
      if (generation.current !== token) return;
      if (failure instanceof PlannedAbsenceReviewAccessError) { clear(); setNote(''); }
      else setUncertain(Boolean(retry.current));
      setError(failure instanceof Error ? failure.message : 'No verified decision.');
    } finally { if (generation.current === token) { running.current = false; controller.current = null; setBusy(false); } }
  }
  if (shellSchool) return <main className={styles.page}>
    <header><h1>Planned absences</h1><p>Families tell you ahead of time when a student will miss class. Approve or decline each request, oldest first.</p></header>
    <aside className={styles.warning} data-plain-note=""><strong>Approving or declining records your decision. It does not change attendance, bookings or makeups.</strong></aside>
    {error && <p role="alert" className={styles.error}>{error}</p>}{notice && <p role="status" className={styles.notice}>{notice}</p>}
    {busy && !queue && <p role="status">Loading requests…</p>}
    {queue && <section aria-label="Requests waiting">
      <h2>Waiting for you ({queue.items.length})</h2>
      {queue.items.length === 0 ? <p className={styles.empty}>No absence requests are waiting. New ones from families show up here.</p>
        : <ul style={{ listStyle: 'none', padding: 0, display: 'grid', gap: 12 }}>{queue.items.map(item => <li key={item.id} className={styles.request}>
          <p><strong>{names.has(item.studentProfileId.toLowerCase()) ? nameOf(item) ?? <a href={recordHref(item)}>Open student record</a> : 'Finding name…'}</strong> · {absenceDays(item.startsAt, item.endsAt)}</p>
          <p>{item.reason ? <>Reason: {item.reason}</> : 'No reason given.'} <small>Sent {new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric' }).format(new Date(item.submittedAt))}</small></p>
          {selected?.id === item.id ? <div>
            <label>Note for your records (families don’t see it)<textarea disabled={busy} autoComplete="off" maxLength={1000} value={note} onChange={event => { retry.current = null; setUncertain(false); setNote(event.target.value); }} /></label>
            <div className={styles.actions}>
              <button type="button" disabled={busy || uncertain || !note.trim()} onClick={() => { setDecision('APPROVED'); void send(false, 'APPROVED'); }}>Approve</button>
              <button type="button" disabled={busy || uncertain || !note.trim()} onClick={() => { setDecision('DECLINED'); void send(false, 'DECLINED'); }}>Decline</button>
              <button type="button" disabled={busy} onClick={() => { setSelected(null); setNote(''); retry.current = null; setUncertain(false); }}>Cancel</button>
            </div>
            {!note.trim() && <p><small>Add a short note to approve or decline.</small></p>}
            {uncertain && retry.current && <p role="alert">We couldn’t confirm that was saved. <button type="button" disabled={busy} onClick={() => void send(true)}>Try again</button></p>}
          </div> : <button type="button" disabled={busy || uncertain} onClick={() => { setSelected(item); setNote(''); retry.current = null; setUncertain(false); }}>Review</button>}
        </li>)}</ul>}
    </section>}
  </main>;
  return <main className={styles.page}>
    <nav aria-label="Staff navigation"><a href="/staff/attendance">Attendance workbench</a><a href="/staff/dashboard">School dashboard</a><a href="/auth/login">Sign in</a></nav>
    <header><p>Attendance</p><h1>Planned absences</h1><p>Approve or decline absence requests that families have sent, oldest first.</p></header>
    <aside className={styles.warning} data-plain-note=""><strong>Approving or declining records your decision. It does not change attendance, bookings or makeups.</strong></aside>
    {error && <p role="alert" className={styles.error}>{error}</p>}{notice && <p role="status" className={styles.notice}>{notice}</p>}
    <section><h2>Prepare a human decision</h2><p>Review the facts before deciding. Changing either draft input clears queue, detail and retry; explicitly reload and select the request again. No decision is submitted by loading or selecting.</p>
      <label>Decision<select disabled={busy} value={decision} onChange={event => { clear(); setDecision(event.target.value as PlannedAbsenceReviewDecision); }}><option value="APPROVED">Approve</option><option value="DECLINED">Decline</option></select></label>
      <label>Private required review note (maximum 1000 characters)<textarea disabled={busy} autoComplete="off" maxLength={1000} value={note} onChange={event => { clear(); setNote(event.target.value); }} /></label>
      <div className={styles.actions}><button disabled={busy} type="button" onClick={() => void load()}>Load current submitted requests</button><button type="button" onClick={() => { clear(); setNote(''); }}>Clear review content</button></div>
    </section>
    {!queue && !busy && <p>No verified review queue is loaded.</p>}{busy && <p role="status">Verifying current human school authority…</p>}
    {queue && <section><h2>Current submitted requests</h2><p>Authorized school <code>{queue.schoolId}</code>. This bounded snapshot is not a count of all requests. Every decision and retry rechecks live authority and the existing submitted-state/version rules.</p>
      {queue.items.length === 0 ? <p>No currently submitted requests returned.</p> : <ul>{queue.items.map(item => <li key={item.id}><dl><dt>Request</dt><dd><code>{item.id}</code></dd><dt>Student profile</dt><dd><code>{item.studentProfileId}</code></dd><dt>Absence (UTC)</dt><dd>{item.startsAt} to {item.endsAt}</dd><dt>Submitted reason</dt><dd>{item.reason ?? 'No reason submitted'}</dd><dt>Current / expected version</dt><dd>{item.version}</dd><dt>Submitted (UTC)</dt><dd>{item.submittedAt}</dd></dl><button type="button" disabled={busy || uncertain} onClick={() => { setSelected(item); retry.current = null; setUncertain(false); setError(''); setNotice(''); }}>Review request {item.id}</button></li>)}</ul>}
    </section>}
    {selected && <section><h2>Confirm one direct-human decision</h2><p>Request <code>{selected.id}</code> · expected version {selected.version} · {decision}. The server is authoritative; the snapshot does not reserve or approve the request.</p><p>Your private note is required and never included in parent history.</p>
      <button type="button" disabled={busy || uncertain || !note.trim() || note.length > 1000} onClick={() => void send()}>Record {decision} decision</button>
      {uncertain && retry.current && <aside><strong>Decision unverified.</strong><p>Only this exact request, version, note, decision and key are retained in memory. Do not create a different decision to resolve uncertainty. Changing inputs, refreshing, hiding or leaving clears this attempt. No automatic retry occurs.</p><button disabled={busy} type="button" onClick={() => void send(true)}>Retry exact retained decision</button></aside>}
    </section>}
  </main>;
}
