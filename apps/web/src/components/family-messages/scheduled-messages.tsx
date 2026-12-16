'use client';
import React, { useEffect, useRef, useState } from 'react';
import { ComposeRefusal, cancelMessage, listScheduled, rescheduleMessage, sendLaterOk, type ComposeChannel, type ComposeScope, type ScheduledList, type ScheduledMessage } from './compose-http';
import s from '../comms-kit/comms.module.css';

type Busy = Readonly<{ messageId: string; kind: 'CANCEL' | 'MOVE'; key: string; at: string | null }>;
type Flash = Readonly<{ tone: 'ok' | 'bad'; text: string }>;
const CHANNEL: Record<ComposeChannel, string> = { SMS: 'text', EMAIL: 'email' };

/** The local wall time for a datetime-local box ("2026-12-16T09:30"), from an instant. */
export function localInputValue(at: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}T${pad(at.getHours())}:${pad(at.getMinutes())}`;
}
/** A datetime-local value read as this browser's local time; null when it is not a real time. */
export function fromLocalInput(value: string): Date | null {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value)) return null;
  const at = new Date(value);
  return Number.isNaN(at.getTime()) ? null : at;
}
export const whenText = (iso: string) => new Date(iso).toLocaleString(undefined, { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

/**
 * Send later (Manus gap 8): this contact's messages that are waiting for their time on this channel, soonest first. Staff
 * change the time or cancel; both are human commands at the version shown, so a message that started sending meanwhile is
 * refused, never changed. An unanswered change keeps its key, so trying again cannot change it twice.
 */
export function ScheduledMessages({ scope, personId, personName, channel, refresh }: { scope: ComposeScope; personId: string; personName: string; channel: ComposeChannel;
  /** Changes when the composer schedules a new message, so the list reads again. */ refresh: number }): React.ReactElement | null {
  const [list, setList] = useState<ScheduledList | null>(null);
  const [editing, setEditing] = useState<{ messageId: string; value: string } | null>(null);
  const [busy, setBusy] = useState<Busy | null>(null);
  const [flash, setFlash] = useState<Flash | null>(null);
  const [reads, setReads] = useState(0);
  const retained = useRef<Busy | null>(null);
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useEffect(() => {
    const controller = new AbortController();
    setList(null);
    void listScheduled(scope, personId, channel, controller.signal).then(next => { if (!controller.signal.aborted) setList(next); });
    return () => controller.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the scope's ids, not its object identity, decide what to read
  }, [scope.organizationId, scope.schoolId, personId, channel, refresh, reads]);

  async function act(item: ScheduledMessage, kind: Busy['kind'], at: string | null): Promise<void> {
    if (busy) return;
    const same = retained.current && retained.current.messageId === item.messageId && retained.current.kind === kind && retained.current.at === at ? retained.current : null;
    const step: Busy = same ?? { messageId: item.messageId, kind, key: crypto.randomUUID(), at };
    retained.current = step; setBusy(step); setFlash(null);
    try {
      if (kind === 'CANCEL') await cancelMessage(scope, item, step.key);
      else await rescheduleMessage(scope, item, at!, step.key);
      retained.current = null;
      if (!mounted.current) return;
      setEditing(null);
      setFlash({ tone: 'ok', text: kind === 'CANCEL' ? `Cancelled. Nothing will be sent to ${personName}.` : `Moved to ${whenText(at!)}.` });
      setReads(n => n + 1);
    } catch (error) {
      if (!mounted.current) return;
      if (error instanceof ComposeRefusal) {
        retained.current = null;
        setFlash({ tone: 'bad', text: error.reason === 'NOT_SCHEDULED' ? 'This message has already started sending or was cancelled, so it can no longer change.'
          : error.reason === 'CONFLICT' ? 'This message changed since the list loaded. The list now shows it as it is.'
          : error.reason === 'ACCESS' ? 'Not available for your role: you need permission to send messages at this school.'
          : 'That time could not be used. Pick a time at least 5 minutes ahead and within 60 days.' });
        setReads(n => n + 1);
      } else setFlash({ tone: 'bad', text: 'Not sure the change went through. Press the same button again: it cannot change the message twice.' });
    } finally { if (mounted.current) setBusy(null); }
  }
  function move(item: ScheduledMessage): void {
    if (!editing || editing.messageId !== item.messageId) return;
    const at = fromLocalInput(editing.value);
    if (!at || !sendLaterOk(at)) { setFlash({ tone: 'bad', text: 'Pick a time at least 5 minutes ahead and within 60 days.' }); return; }
    void act(item, 'MOVE', at.toISOString());
  }

  if (list === null) return <p className={s.muted} role="status" data-scheduled="loading">Checking scheduled messages…</p>;
  if (list.state === 'DENIED') return null;
  if (list.state !== 'READY') return <p className={s.muted} data-scheduled="unavailable">Scheduled messages could not be loaded.{' '}
    <button type="button" className={s.ghost} onClick={() => setReads(n => n + 1)}>Try again</button></p>;
  return <section className={s.stack} aria-label={`Scheduled ${CHANNEL[channel]}s to ${personName}`} data-scheduled="ready">
    <h3 style={{ margin: 0 }}>{`Scheduled ${CHANNEL[channel]}s to ${personName}`}</h3>
    {list.items.length === 0 ? <p className={s.muted}>{`Nothing scheduled. Choose "Send later" to pick a time.`}</p>
      : <ul className={s.stack} style={{ listStyle: 'none', margin: 0, padding: 0 }}>{list.items.map(item => {
        const open = editing?.messageId === item.messageId;
        const working = busy?.messageId === item.messageId;
        return <li key={item.messageId} className={s.panel} data-scheduled-message={item.messageId}>
          <p style={{ margin: 0 }}><strong>{whenText(item.scheduledAt)}</strong></p>
          {item.subject && <p className={s.muted}>{item.subject}</p>}
          <p className={s.muted} style={{ whiteSpace: 'pre-wrap' }}>{item.content.length > 160 ? `${item.content.slice(0, 160)}…` : item.content}</p>
          {open
            ? <p className={s.actions}><label className={s.label}>New time<input className={s.field} type="datetime-local" value={editing?.value ?? ''} disabled={working}
                onChange={event => setEditing({ messageId: item.messageId, value: event.target.value })} /></label>
              <button type="button" className={s.button} disabled={Boolean(busy)} onClick={() => move(item)}>{working ? 'Saving…' : 'Save time'}</button>
              <button type="button" className={s.ghost} disabled={Boolean(busy)} onClick={() => setEditing(null)}>Keep the time</button></p>
            : <p className={s.actions}><button type="button" className={s.ghost} disabled={Boolean(busy)}
                onClick={() => { setFlash(null); setEditing({ messageId: item.messageId, value: localInputValue(new Date(item.scheduledAt)) }); }}>Change time</button>
              <button type="button" className={s.ghost} disabled={Boolean(busy)} onClick={() => void act(item, 'CANCEL', null)}>{working && busy?.kind === 'CANCEL' ? 'Cancelling…' : 'Cancel'}</button></p>}
        </li>;
      })}</ul>}
    {flash && <p className={s.flash} data-tone={flash.tone} role={flash.tone === 'ok' ? 'status' : 'alert'}>{flash.text}</p>}
  </section>;
}
