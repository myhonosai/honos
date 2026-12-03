'use client';

import React, { useRef, useState, type FormEvent } from 'react';
import { CrmEnrollmentDiscard } from './crm-enrollment-discard';
import { leadStatusLabel } from './crm-lead-status-label';
import type { LeadListItem } from '@hon/contracts';
import { CrmLeadCloseUncertainError, prepareCrmLeadClose, submitCrmLeadClose, type CrmLeadCloseResult, type PreparedCrmLeadClose } from './crm-lead-close-http';

/** Mounted only by an independently loaded live OPEN row, never by query selectors. */
export function CrmLeadClosePanel({ row, currentRow = row, organizationId, schoolId, onStarted, onBusy, onCancel }: {
  row: LeadListItem; currentRow?: LeadListItem; organizationId: string; schoolId: string;
  onStarted: () => void; onBusy: (busy: boolean) => void; onCancel: () => void;
}): React.ReactElement {
  const [choice, setChoice] = useState<'' | 'WON' | 'LOST'>('');
  const [note, setNote] = useState('');
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const active = useRef(false);
  const [attempted, setAttempted] = useState(false);
  const [retry, setRetry] = useState<PreparedCrmLeadClose | null>(null);
  const [result, setResult] = useState<CrmLeadCloseResult | null>(null);
  const [error, setError] = useState('');

  async function send(request: PreparedCrmLeadClose): Promise<void> {
    if (active.current) return;
    active.current = true; setBusy(true); onBusy(true); onStarted(); setAttempted(true); setRetry(null); setError('');
    try { setResult(await submitCrmLeadClose(request)); }
    catch (e) { setError(e instanceof Error ? e.message : 'No verified close receipt.'); if (e instanceof CrmLeadCloseUncertainError) setRetry(request); }
    finally { active.current = false; setBusy(false); onBusy(false); }
  }
  const snapshotCurrent = currentRow.id === row.id && currentRow.primaryPersonId === row.primaryPersonId && currentRow.status === 'OPEN' && currentRow.version === row.version;
  function submit(event: FormEvent): void {
    event.preventDefault();
    if (active.current || !snapshotCurrent || busy || attempted || !confirmed || !choice || row.status !== 'OPEN') return;
    try {
      const request = prepareCrmLeadClose(organizationId,schoolId,row,{ status: choice, expectedVersion: row.version, ...(note.trim() ? { closeNote: note.trim() } : {}) },crypto.randomUUID());
      void send(request);
    } catch (e) { setError(e instanceof Error ? e.message : 'Invalid close command.'); }
  }
  return <section aria-label="Close selected CRM lead">
    <h2 id="crm-close-title" tabIndex={-1}>Mark {row.givenName} {row.familyName} won or lost</h2>
    <p>This only changes the lead's status. It does not enroll them, start a membership or take a payment, and nothing is sent to them.</p>
    {!snapshotCurrent && !attempted && <p role="alert">This lead changed since the list loaded. Cancel, then press Refresh list and try again.</p>}
    <form onSubmit={submit}><fieldset disabled={busy || attempted || !snapshotCurrent}>
      <label>Outcome<select required value={choice} onChange={e => { setChoice(e.target.value as '' | 'WON' | 'LOST'); setConfirmed(false); setError(''); }}><option value="">Choose won or lost</option><option value="WON">Won</option><option value="LOST">Lost</option></select></label>
      <label>Note for staff (optional)<textarea maxLength={2000} value={note} onChange={e => { setNote(e.target.value); setConfirmed(false); setError(''); }} /></label>
      <label><input type="checkbox" checked={confirmed} onChange={e => setConfirmed(e.target.checked)} />I confirm {row.givenName} {row.familyName} should be marked {choice ? leadStatusLabel(choice).toLowerCase() : 'won or lost'}.</label>
      <button disabled={!choice || !confirmed}>Save outcome</button>
    </fieldset></form><button type="button" disabled={busy || retry !== null} onClick={onCancel}>Cancel</button>
    {busy && <p role="status">Saving…</p>}
    {error && <p role="alert">{error}</p>}
    {retry && <div><button disabled={busy} type="button" onClick={() => void send(retry)}>Try saving again</button><CrmEnrollmentDiscard label="Discard" disabled={busy} onDiscard={() => { if (active.current) return; setRetry(null); onCancel(); }} /></div>}
    {result && <section aria-label="Saved outcome"><h3>Saved</h3><p>{row.givenName} {row.familyName} is now marked {leadStatusLabel(result.receipt.status).toLowerCase()}.{result.replayed ? ' This was already saved.' : ''}</p><p>Note: {result.receipt.closeNote ?? 'None'}</p></section>}
    {attempted && <p>The list above doesn't update by itself. Press Refresh list to see the change. If saving didn't finish, try again or discard it before closing this panel. Reloading the page can't undo a saved outcome.</p>}
  </section>;
}
