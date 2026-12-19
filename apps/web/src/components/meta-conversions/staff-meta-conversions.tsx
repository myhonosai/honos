'use client';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { META_ACCESS_TOKEN, META_DATASET_ID, type MetaCapiPage, type SaveMetaCapiInput } from '@hon/contracts';
import { useSchoolShell } from '../school-shell/context';
import { onShellPrivacyEvent } from '../school-shell/privacy';
import { attemptFor } from '../school-announcements/http';
import { MetaCapiAccessError, MetaCapiRefusal, loadMetaCapi, saveMetaCapi, type MetaCapiScope } from './http';
import s from '../comms-kit/comms.module.css';

/** Plain words for the closed failure codes the sender records. */
export const META_FAILURE_TEXT: Readonly<Record<string, string>> = {
  META_TOKEN_INVALID: 'Meta did not accept the access token. Make a new token in Events Manager and save it here.',
  META_PERMISSION_DENIED: 'The token cannot send to this dataset. Check that it was made for this dataset.',
  META_REFUSED: 'Meta refused the event.',
  META_NOT_RECEIVED: 'Meta answered but did not take the event.',
  META_RATE_LIMITED: 'Meta asked HON to slow down. It was tried again later.',
  META_SERVER_ERROR: 'Meta had a problem. It was tried again later.',
  NO_ANSWER: 'Meta did not answer. It was tried again later.',
  TOKEN_NOT_OPENED: 'The saved token could not be used. Save the token again.',
  LEASE_EXPIRED: 'Sending stopped part way. It was tried again.',
  UNVERIFIED_CLAIM: 'HON could not check this event, so it was not sent.',
};
function when(value: string) { return new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(value)); }
function failure(error: unknown) { return error instanceof Error ? error.message : 'Meta conversions are unavailable right now.'; }
type Draft = { datasetId: string; enabled: boolean; token: string; removeToken: boolean };
const draftOf = (page: MetaCapiPage): Draft => ({ datasetId: page.settings.datasetId ?? '', enabled: page.settings.enabled, token: '', removeToken: false });

/** The save body, or a message saying what to fix. Never sends a token field unless a new one was typed or removal was ticked. */
export function metaSaveInput(draft: Draft, page: MetaCapiPage): SaveMetaCapiInput | string {
  const datasetId = draft.datasetId.trim(), token = draft.token.trim();
  if (datasetId && !META_DATASET_ID.test(datasetId)) return 'The dataset ID is numbers only (5 to 20 digits).';
  if (token && !META_ACCESS_TOKEN.test(token)) return 'That does not look like a Meta access token. Copy the whole token from Events Manager.';
  if (token && !datasetId) return 'Enter the dataset ID with the token.';
  const input: SaveMetaCapiInput = { datasetId: datasetId || null, enabled: draft.enabled, expectedVersion: page.settings.version };
  if (token) input.accessToken = token;
  else if (draft.removeToken) input.accessToken = null;
  const tokenAfter = token ? true : draft.removeToken ? false : page.settings.tokenSaved;
  if (draft.enabled && (!input.datasetId || !tokenAfter)) return 'Enter the dataset ID and the access token to turn this on.';
  if (!token && page.settings.tokenSaved && !draft.removeToken && input.datasetId !== page.settings.datasetId) return 'A new dataset ID needs its access token entered again.';
  return input;
}

/**
 * Marketing > Meta conversions (Manus gap item 13, David 2026-12-15). Tells Meta which leads from the school's Facebook and
 * Instagram lead ads became members, so Meta can find more people like them. One "Joined" event per lead, with Meta's own
 * lead id only: no names, emails or phone numbers. Off until staff save a dataset ID and access token and turn it on, and
 * nothing is sent until HON's owner turns sending on for the server.
 */
export function StaffMetaConversions(): React.ReactElement {
  const shell = useSchoolShell();
  const selection = shell.phase === 'READY' ? shell.selection : null;
  const scopeKey = selection ? `${selection.organizationId}/${selection.schoolId}` : '';
  const [page, setPage] = useState<MetaCapiPage | null>(null), [draft, setDraft] = useState<Draft | null>(null);
  const [busy, setBusy] = useState(false), [saving, setSaving] = useState(false), [error, setError] = useState(''), [notice, setNotice] = useState('');
  const [denied, setDenied] = useState(false), [hidden, setHidden] = useState(false);
  const generation = useRef(0), attempt = useRef<{ identity: string; key: string } | null>(null);

  const clear = useCallback(() => { ++generation.current; setPage(null); setDraft(null); attempt.current = null; }, []);
  const refresh = useCallback(async () => {
    const [organizationId, schoolId] = scopeKey.split('/');
    if (!organizationId || !schoolId) return;
    const token = ++generation.current;
    setBusy(true); setDenied(false);
    try {
      const read = await loadMetaCapi({ organizationId, schoolId });
      if (generation.current !== token) return;
      setPage(read); setDraft(draftOf(read)); setError(''); setHidden(false);
    } catch (problem) {
      if (generation.current !== token) return;
      setPage(null); setDraft(null); setError(failure(problem)); setDenied(problem instanceof MetaCapiAccessError);
    } finally { if (generation.current === token) setBusy(false); }
  }, [scopeKey]);
  useEffect(() => { clear(); void refresh(); }, [scopeKey, clear, refresh]);
  useEffect(() => onShellPrivacyEvent(() => { clear(); setError(''); setNotice(''); setHidden(true); }), [clear]);

  const settings = page?.settings;
  const changed = !!settings && !!draft && (draft.token.trim() !== '' || draft.removeToken || draft.enabled !== settings.enabled
    || (draft.datasetId.trim() || null) !== settings.datasetId);
  async function save() {
    if (!selection || !page || !draft || !changed || saving) return;
    const input = metaSaveInput(draft, page);
    if (typeof input === 'string') { setError(input); setNotice(''); return; }
    const scope: MetaCapiScope = { organizationId: selection.organizationId, schoolId: selection.schoolId };
    attempt.current = attemptFor(`save:${JSON.stringify(input)}`, attempt.current, () => crypto.randomUUID());
    setSaving(true); setError(''); setNotice('');
    try {
      const saved = await saveMetaCapi(scope, input, attempt.current.key);
      attempt.current = null;
      const next = { ...page, settings: saved };
      setPage(next); setDraft(draftOf(next));
      setNotice(saved.enabled ? (page.sending ? 'Saved. New members from your Meta lead ads are reported to Meta from now on.'
        : 'Saved and turned on. HON will start reporting once sending is switched on for your account.') : 'Saved. Nothing is reported to Meta.');
    } catch (problem) {
      setError(failure(problem));
      if (problem instanceof MetaCapiRefusal) attempt.current = null;
      if (problem instanceof MetaCapiAccessError) { clear(); setDenied(true); }
    } finally { setSaving(false); }
  }

  if (!selection) return <p role="status">Choose a school to see Meta conversions.</p>;
  return <main className={s.page} data-meta-conversions="">
    <header className={s.head}><div><h1>Meta conversions</h1>
      <p>Tell Meta which people from your Facebook and Instagram lead ads became members at {shell.schoolName ?? 'your school'}, so your ads find more people like them.
        HON sends one “Joined” event per member, with Meta's own lead number only: never a name, email, phone number or amount.</p></div>
      {page && <button type="button" className={s.ghost} disabled={busy || saving} onClick={() => void refresh()}>Refresh</button>}</header>
    {hidden && !page && <p className={s.actions}><button type="button" className={s.button} onClick={() => void refresh()}>Show settings</button></p>}
    <div aria-live="polite">{busy && !page && <p className={s.muted} role="status">Loading Meta conversions…</p>}
      {error && <div className={s.flash} data-tone="bad" role="alert"><strong>{denied ? 'Not available for your role' : 'Meta conversions'}</strong><p>{denied ? 'You need the ads permission at this school.' : error}</p></div>}
      {notice && <p className={s.flash} data-tone="ok" role="status">{notice}</p>}</div>
    {page && settings && draft && <>
      {!page.sending && <p className={s.flash} data-tone="warn" role="note" data-meta-sending="off">Sending to Meta is not switched on for HON yet. You can save your settings now; nothing is sent until it is.</p>}
      <section className={s.panel} aria-label="Connection">
        <h2>Connection {settings.enabled ? <span className={s.badge} data-tone="ok">On</span> : <span className={s.badge}>Off</span>}</h2>
        <div className={s.rows}>
          <label htmlFor="meta-dataset">Dataset ID</label>
          <input id="meta-dataset" inputMode="numeric" autoComplete="off" spellCheck={false} maxLength={20} value={draft.datasetId} disabled={saving}
            onChange={e => { const v = e.target.value; setDraft(d => d && { ...d, datasetId: v }); setNotice(''); }} />
          <label htmlFor="meta-token">Access token</label>
          <input id="meta-token" type="password" autoComplete="off" spellCheck={false} maxLength={1000} value={draft.token} disabled={saving || draft.removeToken}
            placeholder={settings.tokenSaved ? `Saved, ends in ${settings.tokenHint}. Type a new one to replace it.` : 'Paste the token from Events Manager'}
            onChange={e => { const v = e.target.value; setDraft(d => d && { ...d, token: v }); setNotice(''); }} />
          <p className={s.muted}>The token is locked away as soon as you save. Nobody, including you, can see it again: only its last four characters.</p>
          {settings.tokenSaved && <label className={s.check} htmlFor="meta-remove-token">
            <input id="meta-remove-token" type="checkbox" checked={draft.removeToken} disabled={saving}
              onChange={e => { const on = e.target.checked; setDraft(d => d && { ...d, removeToken: on, token: on ? '' : d.token, enabled: on ? false : d.enabled }); }} /> Remove the saved token</label>}
          <label className={s.check} htmlFor="meta-enabled">
            <input id="meta-enabled" type="checkbox" checked={draft.enabled} disabled={saving}
              onChange={e => { const on = e.target.checked; setDraft(d => d && { ...d, enabled: on }); setNotice(''); }} /> Report new members to Meta</label>
          <p className={s.muted}>Only people who become members after you turn this on are reported, within 7 days of joining.</p>
        </div>
        <div className={s.actions}>
          <span className={s.muted}>{settings.updatedAt ? `Last saved ${when(settings.updatedAt)}` : 'Never saved.'}</span>
          <button type="button" className={s.primary} disabled={!changed || saving} onClick={() => void save()}>{saving ? 'Saving…' : 'Save'}</button>
          {changed && <button type="button" className={s.ghost} disabled={saving} onClick={() => { setDraft(draftOf(page)); attempt.current = null; setError(''); }}>Undo changes</button>}
        </div>
      </section>
      <section className={s.panel} aria-label="Last 7 days">
        <h2>Last 7 days</h2>
        <ul className={s.rows} data-meta-counts="">
          <li>Reported to Meta: <strong>{settings.last7Days.sent}</strong></li>
          <li>Waiting to send: <strong>{settings.waiting}</strong></li>
          <li>Not sent (turned off, no longer a member or too old): <strong>{settings.last7Days.skipped}</strong></li>
          <li>Failed: <strong>{settings.last7Days.failed}</strong></li>
        </ul>
        {settings.lastFailure && <p className={s.flash} data-tone="bad" data-meta-last-failure={settings.lastFailure.code}>
          Last problem, {when(settings.lastFailure.at)}: {META_FAILURE_TEXT[settings.lastFailure.code] ?? 'Meta refused the event.'}</p>}
      </section>
      <section className={s.panel} aria-label="How to set it up">
        <h2>How to set it up</h2>
        <ol className={s.rows}>
          <li>Connect your Facebook lead forms in <Link href="/staff/marketing/intake">Lead intake</Link>, so new leads arrive in HON with Meta's lead number.</li>
          <li>In Meta Events Manager, open the dataset (pixel) your ads use and copy its ID.</li>
          <li>In that dataset's Settings, under Conversions API, choose “Generate access token” and copy it.</li>
          <li>Paste both here, tick “Report new members to Meta” and save. When a lead is marked as joined in HON, Meta hears about it.</li>
        </ol>
      </section>
    </>}
  </main>;
}
