'use client';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { PARENT_AUTO_ALERT_KINDS, type ParentAutoAlertKind, type ParentAutoAlertSettings, type ParentAutoAlertSwitches } from '@hon/contracts';
import { useSchoolShell } from '../school-shell/context';
import { onShellPrivacyEvent } from '../school-shell/privacy';
import { attemptFor } from '../school-announcements/http';
import { ParentAlertsAccessError, ParentAlertsRefusal, loadParentAlerts, saveParentAlerts, type ParentAlertsScope } from './http';
import s from '../comms-kit/comms.module.css';

/** What each switch sends: the exact phone text (after the school's name) and when. */
export const PARENT_ALERT_ROWS: Readonly<Record<ParentAutoAlertKind, { label: string; text: string; when: string }>> = {
  invoiceIssued: { label: 'New invoice', text: 'You have a new invoice in the app.', when: 'When an invoice for the family\'s membership is issued.' },
  paymentReceived: { label: 'Payment received', text: 'Your payment was received. Thank you!', when: 'When staff record a payment on the family\'s invoice.' },
  beltResult: { label: 'Belt test result', text: 'A belt test result is ready in the app.', when: 'When a student\'s belt test is marked passed, not passed or deferred.' },
  classReminder: { label: 'Class reminder', text: 'Reminder: you have a class in the next 2 hours.', when: 'About 2 hours before a class the student is booked into.' },
};
function when(value: string) { return new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(value)); }
function failure(error: unknown) { return error instanceof Error ? error.message : 'Parent app notifications are unavailable right now.'; }
const switchesOf = (v: ParentAutoAlertSettings): ParentAutoAlertSwitches =>
  ({ invoiceIssued: v.invoiceIssued, paymentReceived: v.paymentReceived, beltResult: v.beltResult, classReminder: v.classReminder });

/**
 * Parent app > Notifications (David 2026-12-15: "page to set up notification or announcement to parent app"). 0800: four
 * automatic phone alerts, each off until turned on here. 0658/0799: announcements and message replies are alerted only when
 * staff tick the box on each one, so they are listed here as "you choose each time".
 */
export function StaffParentAlerts(): React.ReactElement {
  const shell = useSchoolShell();
  const selection = shell.phase === 'READY' ? shell.selection : null;
  const scopeKey = selection ? `${selection.organizationId}/${selection.schoolId}` : '';
  const [settings, setSettings] = useState<ParentAutoAlertSettings | null>(null), [draft, setDraft] = useState<ParentAutoAlertSwitches | null>(null);
  const [busy, setBusy] = useState(false), [saving, setSaving] = useState(false), [error, setError] = useState(''), [notice, setNotice] = useState('');
  const [denied, setDenied] = useState(false), [hidden, setHidden] = useState(false);
  const generation = useRef(0), attempt = useRef<{ identity: string; key: string } | null>(null);

  const clear = useCallback(() => { ++generation.current; setSettings(null); setDraft(null); attempt.current = null; }, []);
  const refresh = useCallback(async () => {
    const [organizationId, schoolId] = scopeKey.split('/');
    if (!organizationId || !schoolId) return;
    const token = ++generation.current;
    setBusy(true); setDenied(false);
    try {
      const read = await loadParentAlerts({ organizationId, schoolId });
      if (generation.current !== token) return;
      setSettings(read); setDraft(switchesOf(read)); setError(''); setHidden(false);
    } catch (problem) {
      if (generation.current !== token) return;
      setSettings(null); setDraft(null); setError(failure(problem)); setDenied(problem instanceof ParentAlertsAccessError);
    } finally { if (generation.current === token) setBusy(false); }
  }, [scopeKey]);
  useEffect(() => { clear(); void refresh(); }, [scopeKey, clear, refresh]);
  useEffect(() => onShellPrivacyEvent(() => { clear(); setError(''); setNotice(''); setHidden(true); }), [clear]);

  const changed = !!settings && !!draft && PARENT_AUTO_ALERT_KINDS.some(k => draft[k] !== settings[k]);
  async function save() {
    if (!selection || !settings || !draft || !changed || saving) return;
    const scope: ParentAlertsScope = { organizationId: selection.organizationId, schoolId: selection.schoolId };
    attempt.current = attemptFor(`save:${settings.version}:${JSON.stringify(draft)}`, attempt.current, () => crypto.randomUUID());
    setSaving(true); setError(''); setNotice('');
    try {
      const saved = await saveParentAlerts(scope, draft, settings.version, attempt.current.key);
      attempt.current = null;
      setSettings(saved); setDraft(switchesOf(saved));
      const on = PARENT_AUTO_ALERT_KINDS.filter(k => saved[k]).map(k => PARENT_ALERT_ROWS[k].label.toLowerCase());
      setNotice(on.length ? `Saved. Families' phones now get: ${on.join(', ')}. Only things from now on are alerted.` : 'Saved. No automatic alerts are sent.');
    } catch (problem) {
      setError(failure(problem));
      if (problem instanceof ParentAlertsRefusal) attempt.current = null;
      if (problem instanceof ParentAlertsAccessError) { clear(); setDenied(true); }
    } finally { setSaving(false); }
  }

  if (!selection) return <p role="status">Choose a school to see parent app notifications.</p>;
  return <main className={s.page} data-parent-alerts="">
    <header className={s.head}><div><h1>Parent app notifications</h1>
      <p>Choose which phone alerts families at {shell.schoolName ?? 'your school'} get from the HON Family app. An alert shows your school's name and one short line,
        never an amount, a name or a result. It goes only to the student's own family, on phones where they allowed notifications.</p></div>
      {settings && <button type="button" className={s.ghost} disabled={busy || saving} onClick={() => void refresh()}>Refresh</button>}</header>
    {hidden && !settings && <p className={s.actions}><button type="button" className={s.button} onClick={() => void refresh()}>Show notifications</button></p>}
    <div aria-live="polite">{busy && !settings && <p className={s.muted} role="status">Loading notifications…</p>}
      {error && <div className={s.flash} data-tone="bad" role="alert"><strong>{denied ? 'Not available for your role' : 'Parent app notifications'}</strong><p>{denied ? 'You need the family messages permission at this school.' : error}</p></div>}
      {notice && <p className={s.flash} data-tone="ok" role="status">{notice}</p>}</div>
    {settings && draft && <>
      <section className={s.panel} aria-label="Automatic alerts">
        <h2>Automatic alerts</h2>
        <p className={s.muted}>Each one is off until you turn it on. Only things that happen after you turn it on are alerted.</p>
        <ul className={s.rows}>{PARENT_AUTO_ALERT_KINDS.map(kind => <li key={kind} data-parent-alert={kind}>
          <label className={s.check} htmlFor={`parent-alert-${kind}`}>
            <input id={`parent-alert-${kind}`} type="checkbox" checked={draft[kind]} disabled={saving} onChange={e => { const on = e.target.checked; setDraft(d => d && { ...d, [kind]: on }); setNotice(''); }} />
            <strong>{PARENT_ALERT_ROWS[kind].label}</strong>
            {settings[kind] ? <span className={s.badge} data-tone="ok">On</span> : <span className={s.badge}>Off</span>}</label>
          <p className={s.muted}>{PARENT_ALERT_ROWS[kind].when} The phone shows: “{PARENT_ALERT_ROWS[kind].text}”
            {settings.sentLast7Days[kind] > 0 ? ` Sent ${settings.sentLast7Days[kind]} in the last 7 days.` : ''}</p>
        </li>)}</ul>
        <div className={s.actions}>
          <span className={s.muted}>{settings.updatedAt ? `Last saved ${when(settings.updatedAt)}` : 'Never saved: every alert is off.'}</span>
          <button type="button" className={s.primary} disabled={!changed || saving} onClick={() => void save()}>{saving ? 'Saving…' : 'Save'}</button>
          {changed && <button type="button" className={s.ghost} disabled={saving} onClick={() => { setDraft(switchesOf(settings)); attempt.current = null; }}>Undo changes</button>}
        </div>
      </section>
      <section className={s.panel} aria-label="Alerts you choose each time">
        <h2>Alerts you choose each time</h2>
        <ul className={s.rows}>
          <li data-parent-alert="announcement"><strong>Announcements</strong> <span className={s.badge}>You choose each time</span>
            <p className={s.muted}>Tick “Also send as a phone alert” when you post. The alert shows the title. <Link href="/staff/family-messages/announcements">Go to Announcements</Link></p></li>
          <li data-parent-alert="message"><strong>Message replies</strong> <span className={s.badge}>You choose each time</span>
            <p className={s.muted}>Tick the phone alert box when you reply in Messages. The alert says “You have a new message from the school.” <Link href="/staff/family-messages">Go to Messages</Link></p></li>
        </ul>
      </section>
    </>}
  </main>;
}
