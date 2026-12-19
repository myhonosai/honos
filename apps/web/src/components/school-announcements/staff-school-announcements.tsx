'use client';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ANNOUNCEMENT_PICTURE_LIMIT, ANNOUNCEMENT_PROGRAM_LIMIT, SCHOOL_ANNOUNCEMENT_LIMITS, isSchoolAnnouncementBody, isSchoolAnnouncementTitle,
  type AnnouncementAudience, type AnnouncementProgram, type SchoolAnnouncementV2, type SchoolMediaAsset,
} from '@hon/contracts';
import { useSchoolShell } from '../school-shell/context';
import { onShellPrivacyEvent } from '../school-shell/privacy';
import {
  AnnouncementsAccessError, AnnouncementsRefusal, attemptFor, loadSchoolAnnouncementsV2, pinSchoolAnnouncement, publishSchoolAnnouncementV2,
  withdrawSchoolAnnouncement, type AnnouncementsScope,
} from './http';
import { readOrganizationMarketing, schoolOrganizationMarketingApi, type SchoolOrganizationMarketingApi } from '../organization-crm/http';
import { MediaError, mediaApi, type MediaApi } from '../school-media/http';
import s from '../comms-kit/comms.module.css';

function when(value: string) { return new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(value)); }
function failure(error: unknown) { return error instanceof Error ? error.message : 'Announcements are unavailable right now.'; }
const DAY = 86_400_000;
/** A datetime-local value (the computer's own clock) as an instant, or null when it is not from now up to 60 days ahead. */
export function scheduledInstant(local: string, now = Date.now()): string | null {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(local)) return null;
  const at = new Date(local).getTime();
  if (!Number.isFinite(at) || at <= now + 60_000 || at > now + 60 * DAY) return null;
  return new Date(at).toISOString();
}
type AudienceKind = AnnouncementAudience['kind'];
type Picture = Readonly<{ assetId: string; title: string; linkToken: string | null }>;
type Pictures = { state: 'IDLE' | 'LOADING' | 'DENIED' | 'UNAVAILABLE' } | { state: 'READY'; assets: Picture[] };

export function audienceText(audience: AnnouncementAudience, programs: readonly AnnouncementProgram[]): string {
  if (audience.kind === 'ALL') return 'Every family';
  if (audience.kind === 'MEMBERS') return 'Families with a current membership';
  const names = audience.programIds.map(id => programs.find(p => p.programId === id)?.name ?? 'a removed program');
  return `Members of ${names.join(', ')}`;
}

/**
 * Parent app > Announcements (David 2026-11-19 "announcement that we can push out from crm"; 2026-12-15 "page to set up
 * notification or announcement to parent app"). 0576: staff with family_messages.manage post a note families see on the HON
 * Family app's Home screen for 60 days; a post never changes and can be taken down once. 0658: a phone alert only when ticked.
 * 0799: up to 4 pictures from the media library, who sees it (everyone, members, or members of some programs), a later time,
 * and pinning (at most 3) to the top of the family's list.
 */
export function StaffSchoolAnnouncements({ organizationApi = schoolOrganizationMarketingApi, media = mediaApi }:
  { organizationApi?: SchoolOrganizationMarketingApi; media?: Pick<MediaApi, 'library'> } = {}): React.ReactElement {
  const shell = useSchoolShell();
  const selection = shell.phase === 'READY' ? shell.selection : null;
  const scope: AnnouncementsScope | null = selection ? { organizationId: selection.organizationId, schoolId: selection.schoolId } : null;
  const scopeKey = scope ? `${scope.organizationId}/${scope.schoolId}` : '';
  const [items, setItems] = useState<SchoolAnnouncementV2[] | null>(null), [programs, setPrograms] = useState<AnnouncementProgram[]>([]);
  const [title, setTitle] = useState(''), [body, setBody] = useState(''), [phoneAlert, setPhoneAlert] = useState(false), [pinned, setPinned] = useState(false);
  const [audienceKind, setAudienceKind] = useState<AudienceKind>('ALL'), [programIds, setProgramIds] = useState<string[]>([]);
  const [later, setLater] = useState(false), [laterAt, setLaterAt] = useState('');
  const [pictureIds, setPictureIds] = useState<string[]>([]), [pictures, setPictures] = useState<Pictures>({ state: 'IDLE' });
  const [confirming, setConfirming] = useState<'publish' | string | null>(null);
  const [busy, setBusy] = useState(false), [acting, setActing] = useState(false), [error, setError] = useState(''), [notice, setNotice] = useState(''), [denied, setDenied] = useState(false);
  const [hidden, setHidden] = useState(false);
  /** 0752: posts the organization sent to this location (a badge only; the location can still take one down). */
  const [fromOrganization, setFromOrganization] = useState<ReadonlySet<string>>(new Set());
  const generation = useRef(0), attempt = useRef<{ identity: string; key: string } | null>(null);

  const resetForm = useCallback(() => {
    setTitle(''); setBody(''); setPhoneAlert(false); setPinned(false); setAudienceKind('ALL'); setProgramIds([]); setLater(false); setLaterAt(''); setPictureIds([]);
  }, []);
  const clear = useCallback(() => { ++generation.current; setItems(null); setPrograms([]); setConfirming(null); setFromOrganization(new Set()); setPictures({ state: 'IDLE' }); attempt.current = null; }, []);
  const refresh = useCallback(async () => {
    const [organizationId, schoolId] = scopeKey.split('/');
    if (!organizationId || !schoolId) return;
    const token = ++generation.current;
    setBusy(true); setDenied(false);
    try {
      const [list, marketing] = await Promise.all([loadSchoolAnnouncementsV2({ organizationId, schoolId }),
        readOrganizationMarketing({ organizationId, schoolId }, AbortSignal.timeout(15000), organizationApi)]);
      if (generation.current !== token) return;
      setItems(list.announcements); setPrograms(list.programs); setError(''); setHidden(false);
      setFromOrganization(new Set((marketing?.announcements ?? []).map((a) => a.announcementId.toLowerCase())));
    } catch (problem) {
      if (generation.current !== token) return;
      setItems(null); setError(failure(problem)); setDenied(problem instanceof AnnouncementsAccessError);
    } finally { if (generation.current === token) setBusy(false); }
  }, [scopeKey, organizationApi]);
  useEffect(() => { clear(); void refresh(); }, [scopeKey, clear, refresh]);
  useEffect(() => onShellPrivacyEvent(() => { clear(); resetForm(); setError(''); setNotice(''); setHidden(true); }), [clear, resetForm]);

  function loadPictures() {
    const [organizationId, schoolId] = scopeKey.split('/');
    if (!organizationId || !schoolId || pictures.state === 'LOADING' || pictures.state === 'READY') return;
    const token = generation.current, owned = () => generation.current === token;
    setPictures({ state: 'LOADING' });
    media.library({ organizationId, schoolId }, AbortSignal.timeout(15000), owned).then(
      (library) => { if (owned()) setPictures({ state: 'READY', assets: library.assets.filter((a: SchoolMediaAsset) => a.kind === 'IMAGE' && a.state === 'READY' && a.linkToken)
        .map((a: SchoolMediaAsset) => ({ assetId: a.assetId, title: a.title, linkToken: a.linkToken })) }); },
      (problem) => { if (owned()) setPictures({ state: problem instanceof MediaError && problem.kind === 'DENIED' ? 'DENIED' : 'UNAVAILABLE' }); });
  }

  async function command(identity: string, run: (key: string) => Promise<unknown>, done: string): Promise<boolean> {
    attempt.current = attemptFor(identity, attempt.current, () => crypto.randomUUID());
    const key = attempt.current.key;
    setActing(true); setError(''); setNotice('');
    try { await run(key); attempt.current = null; setConfirming(null); setNotice(done); await refresh(); return true; }
    catch (problem) {
      setError(failure(problem));
      if (problem instanceof AnnouncementsRefusal) { attempt.current = null; setConfirming(null); }
      if (problem instanceof AnnouncementsAccessError) { clear(); setDenied(true); }
      return false;
    } finally { setActing(false); }
  }
  const audience: AnnouncementAudience = audienceKind === 'PROGRAMS' ? { kind: 'PROGRAMS', programIds } : { kind: audienceKind };
  const visibleFrom = later ? scheduledInstant(laterAt) : null;
  const pinnedLive = (items ?? []).filter(i => i.pinned && i.status === 'PUBLISHED' && i.state !== 'EXPIRED').length;
  const ready = isSchoolAnnouncementTitle(title) && isSchoolAnnouncementBody(body) && (!later || visibleFrom !== null)
    && (audienceKind !== 'PROGRAMS' || (programIds.length >= 1 && programIds.length <= ANNOUNCEMENT_PROGRAM_LIMIT)) && (!pinned || pinnedLive < 3);
  async function publish() {
    if (!scope || !ready || acting) return;
    const done = `${visibleFrom ? `Scheduled for ${when(visibleFrom)}.` : 'Posted.'} ${audienceText(audience, programs)} will see it on the HON Family app Home screen`
      + `${phoneAlert ? ', and a phone alert goes to those who allowed notifications' : ''}.`;
    const identity = `publish:${JSON.stringify([title, body, phoneAlert, visibleFrom, audience, pictureIds, pinned])}`;
    if (await command(identity, key => publishSchoolAnnouncementV2(scope, title, body, key, { phoneAlert, ...(visibleFrom ? { visibleFrom } : {}), audience, pictureIds, pinned }), done)) resetForm();
  }
  async function withdraw(item: SchoolAnnouncementV2) {
    if (!scope || acting) return;
    await command(`withdraw:${item.announcementId}:${item.version}`, key => withdrawSchoolAnnouncement(scope, item.announcementId, item.version, key), 'Taken down. Families no longer see it.');
  }
  async function togglePin(item: SchoolAnnouncementV2) {
    if (!scope || acting) return;
    const next = !item.pinned;
    await command(`pin:${item.announcementId}:${item.version}:${next}`, key => pinSchoolAnnouncement(scope, item.announcementId, item.version, next, key),
      next ? 'Pinned. It shows first in the family app.' : 'Unpinned.');
  }
  const edit = (apply: () => void) => { apply(); setConfirming(null); };
  const togglePicture = (id: string) => edit(() => setPictureIds(list => list.includes(id) ? list.filter(x => x !== id) : list.length >= ANNOUNCEMENT_PICTURE_LIMIT ? list : [...list, id]));
  const toggleProgram = (id: string) => edit(() => setProgramIds(list => list.includes(id) ? list.filter(x => x !== id) : list.length >= ANNOUNCEMENT_PROGRAM_LIMIT ? list : [...list, id]));
  const chosen = pictures.state === 'READY' ? pictureIds.map(id => pictures.assets.find(a => a.assetId === id)).filter((x): x is Picture => !!x) : [];

  if (!scope) return <p role="status">Choose a school to see announcements.</p>;
  const scheduled = (items ?? []).filter(i => i.state === 'SCHEDULED');
  const live = (items ?? []).filter(i => i.state === 'LIVE').sort((a, b) => Number(b.pinned) - Number(a.pinned));
  const earlier = (items ?? []).filter(i => i.state === 'EXPIRED' || i.state === 'TAKEN_DOWN');
  const row = (item: SchoolAnnouncementV2) => <li key={item.announcementId} data-announcement={item.status} data-announcement-state={item.state}>
    <div className={s.actions}><strong>{item.title}</strong>
      {item.state === 'LIVE' ? <span className={s.badge} data-tone="ok">Live</span> : item.state === 'SCHEDULED' ? <span className={s.badge}>Scheduled</span>
        : item.state === 'EXPIRED' ? <span className={s.badge}>Ended</span> : <span className={s.badge}>Taken down</span>}
      {item.pinned && item.status === 'PUBLISHED' ? <span className={s.badge} data-announcement-pinned="">Pinned</span> : null}
      {item.phoneAlert ? <span className={s.badge}>Phone alert</span> : null}
      {fromOrganization.has(item.announcementId.toLowerCase()) ? <span className={s.badge} data-announcement-organization="">From your organization</span> : null}
      <span className={s.muted}>{item.state === 'SCHEDULED' ? `Shows ${when(item.visibleFrom)}` : `Posted ${when(item.visibleFrom)}`}{item.withdrawnAt ? ` · taken down ${when(item.withdrawnAt)}` : ''}
        {' · '}{audienceText(item.audience, programs)}</span></div>
    <p style={{ whiteSpace: 'pre-wrap' }}>{item.body}</p>
    {item.pictures.length > 0 && <div className={s.chips}>{item.pictures.map(p => p.linkToken
      ? <img key={p.mediaId} src={`/m/${p.linkToken}`} alt={p.title} width={96} height={72} style={{ objectFit: 'cover', borderRadius: 8 }} />
      : <span key={p.mediaId} className={s.chip}>{p.title} (deleted)</span>)}</div>}
    {item.status === 'PUBLISHED' && item.state !== 'EXPIRED' && <div className={s.actions}>{confirming === item.announcementId
      ? <><span className={s.muted}>Families will no longer see it. This cannot be undone.</span>
        <button type="button" className={s.button} disabled={acting} onClick={() => void withdraw(item)}>{acting ? 'Taking down…' : 'Take it down'}</button>
        <button type="button" className={s.ghost} disabled={acting} onClick={() => setConfirming(null)}>Cancel</button></>
      : <><button type="button" className={s.ghost} disabled={acting || (!item.pinned && pinnedLive >= 3)} onClick={() => void togglePin(item)}
          title={!item.pinned && pinnedLive >= 3 ? 'Up to 3 can be pinned. Unpin one first.' : undefined}>{item.pinned ? 'Unpin' : 'Pin to top'}</button>
        <button type="button" className={s.ghost} disabled={acting} onClick={() => setConfirming(item.announcementId)}>Take down…</button></>}</div>}
  </li>;
  return <main className={s.page} data-school-announcements="">
    <header className={s.head}><div><h1>Announcements</h1>
      <p>Post a note to families at {shell.schoolName ?? 'your school'}. It shows on the Home screen of the HON Family app for 60 days. You can add pictures, choose who sees it,
        post it later and pin it to the top. It is not texted or emailed, and it goes out as a phone alert only if you tick the box.</p></div>
      {items && <button type="button" className={s.ghost} disabled={busy} onClick={() => void refresh()}>Refresh</button>}</header>
    {hidden && !items && <p className={s.actions}><button type="button" className={s.button} onClick={() => void refresh()}>Show announcements</button></p>}
    <div aria-live="polite">{busy && !items && <p className={s.muted} role="status">Loading announcements…</p>}
      {error && <div className={s.flash} data-tone="bad" role="alert"><strong>{denied ? 'Not available for your role' : 'Announcements'}</strong><p>{denied ? 'You need the family messages permission at this school.' : error}</p></div>}
      {notice && <p className={s.flash} data-tone="ok" role="status">{notice}</p>}</div>
    {items && <>
      <section className={s.panel} aria-label="New announcement">
        <h2>New announcement</h2>
        <label className={s.label} htmlFor="announcement-title">Title
          <input id="announcement-title" className={s.field} value={title} maxLength={SCHOOL_ANNOUNCEMENT_LIMITS.title + 1} disabled={acting}
            onChange={e => edit(() => setTitle(e.target.value.replace(/[\r\n]+/g, ' ')))} placeholder="Closed Monday for the holiday" /></label>
        <label className={s.label} htmlFor="announcement-body">Message
          <textarea id="announcement-body" className={s.field} rows={4} value={body} maxLength={SCHOOL_ANNOUNCEMENT_LIMITS.body + 1} disabled={acting}
            onChange={e => edit(() => setBody(e.target.value))} /></label>

        <fieldset className={s.stack} disabled={acting} data-announcement-pictures="">
          <legend>Pictures (up to {ANNOUNCEMENT_PICTURE_LIMIT})</legend>
          {pictures.state === 'IDLE' && <button type="button" className={s.ghost} onClick={loadPictures}>Add pictures from the media library</button>}
          {pictures.state === 'LOADING' && <p className={s.muted} role="status">Loading pictures…</p>}
          {pictures.state === 'DENIED' && <p className={s.muted}>You need media library access to add pictures.</p>}
          {pictures.state === 'UNAVAILABLE' && <p className={s.muted}>Pictures could not be loaded. <button type="button" className={s.linkButton} onClick={() => { setPictures({ state: 'IDLE' }); }}>Try again</button></p>}
          {pictures.state === 'READY' && (pictures.assets.length === 0
            ? <p className={s.muted}>No pictures yet. Upload them under Marketing &gt; Media library.</p>
            : <div className={s.chips}>{pictures.assets.map(a => <label key={a.assetId} className={s.check} data-picked={pictureIds.includes(a.assetId) ? '' : undefined}>
                <input type="checkbox" checked={pictureIds.includes(a.assetId)} disabled={!pictureIds.includes(a.assetId) && pictureIds.length >= ANNOUNCEMENT_PICTURE_LIMIT}
                  onChange={() => togglePicture(a.assetId)} />
                {a.linkToken ? <img src={`/m/${a.linkToken}`} alt="" width={64} height={48} style={{ objectFit: 'cover', borderRadius: 6 }} /> : null} {a.title}</label>)}</div>)}
        </fieldset>

        <fieldset className={s.stack} disabled={acting} data-announcement-audience="">
          <legend>Who sees it</legend>
          {([['ALL', 'Every family'], ['MEMBERS', 'Families with a current membership'], ['PROGRAMS', 'Families with a membership in these programs']] as const).map(([kind, text]) =>
            <label key={kind} className={s.check}><input type="radio" name="announcement-audience" checked={audienceKind === kind} onChange={() => edit(() => setAudienceKind(kind))} /> {text}</label>)}
          {audienceKind === 'PROGRAMS' && (programs.length === 0 ? <p className={s.muted}>No programs yet. Add them under Programs.</p>
            : <div className={s.chips}>{programs.map(p => <label key={p.programId} className={s.check}>
                <input type="checkbox" checked={programIds.includes(p.programId)} onChange={() => toggleProgram(p.programId)} /> {p.name}</label>)}</div>)}
        </fieldset>

        <fieldset className={s.stack} disabled={acting} data-announcement-when="">
          <legend>When</legend>
          <label className={s.check}><input type="radio" name="announcement-when" checked={!later} onChange={() => edit(() => setLater(false))} /> Now</label>
          <label className={s.check}><input type="radio" name="announcement-when" checked={later} onChange={() => edit(() => setLater(true))} /> Later</label>
          {later && <label className={s.label} htmlFor="announcement-later">Show it from (your computer's time, up to 60 days ahead)
            <input id="announcement-later" type="datetime-local" className={s.field} value={laterAt} onChange={e => edit(() => setLaterAt(e.target.value))} /></label>}
          {later && laterAt && !visibleFrom && <p className={s.muted} role="alert">Pick a time from now up to 60 days ahead.</p>}
        </fieldset>

        <label className={s.check} htmlFor="announcement-pinned">
          <input id="announcement-pinned" type="checkbox" checked={pinned} disabled={acting || (!pinned && pinnedLive >= 3)} onChange={e => edit(() => setPinned(e.target.checked))} />
          Pin to the top of the family app{pinnedLive >= 3 ? ' (3 are pinned already; unpin one first)' : ''}</label>
        <label className={s.check} htmlFor="announcement-phone-alert">
          <input id="announcement-phone-alert" type="checkbox" checked={phoneAlert} disabled={acting} onChange={e => edit(() => setPhoneAlert(e.target.checked))} />
          Also send as a phone alert</label>
        <p className={s.muted}>The alert shows your school's name and the title, to the families who see it and allowed notifications{later ? ', at the time it shows' : ''}.</p>

        {(title || body) && <div className={s.card} aria-label="Preview" data-announcement-preview="">
          <p className={s.eyebrow}>Preview in the family app{pinned ? ' · Pinned' : ''}</p>
          <strong>{title || 'Title'}</strong>
          {chosen.length > 0 && <div className={s.chips}>{chosen.map(p => p.linkToken ? <img key={p.assetId} src={`/m/${p.linkToken}`} alt={p.title} width={120} height={90} style={{ objectFit: 'cover', borderRadius: 8 }} /> : null)}</div>}
          <p style={{ whiteSpace: 'pre-wrap' }}>{body}</p>
          <p className={s.muted}>{audienceText(audience, programs)} · {visibleFrom ? `shows ${when(visibleFrom)}` : 'shows now'}</p>
        </div>}

        <div className={s.actions}>
          <span className={s.muted}>{title.length} / {SCHOOL_ANNOUNCEMENT_LIMITS.title} · {body.length} / {SCHOOL_ANNOUNCEMENT_LIMITS.body}</span>
          {confirming === 'publish'
            ? <><span className={s.muted}>{audienceText(audience, programs)} will see this{visibleFrom ? ` from ${when(visibleFrom)}` : ''}{phoneAlert ? ', and their phones get an alert' : ''}. A post cannot be edited, only taken down.</span>
              <button type="button" className={s.primary} disabled={acting || !ready} onClick={() => void publish()}>{acting ? 'Posting…' : visibleFrom ? 'Schedule it' : 'Post it'}</button>
              <button type="button" className={s.ghost} disabled={acting} onClick={() => setConfirming(null)}>Cancel</button></>
            : <button type="button" className={s.primary} disabled={acting || !ready} onClick={() => setConfirming('publish')}>{later ? 'Schedule…' : 'Post…'}</button>}
        </div>
      </section>
      {scheduled.length > 0 && <section className={s.panel} aria-label="Scheduled announcements"><h2>Scheduled</h2><ul className={s.rows}>{scheduled.map(row)}</ul></section>}
      <section className={s.panel} aria-label="Posted announcements">
        <h2>Live now</h2>
        {live.length === 0 ? <p className={s.empty}>Nothing live right now.</p> : <ul className={s.rows}>{live.map(row)}</ul>}
      </section>
      {earlier.length > 0 && <section className={s.panel} aria-label="Earlier announcements"><h2>Earlier</h2><ul className={s.rows}>{earlier.map(row)}</ul></section>}
    </>}
  </main>;
}
