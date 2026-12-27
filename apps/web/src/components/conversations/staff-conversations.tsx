'use client';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  CONVERSATION_LIMITS, conversationBodyOk, conversationTagsOk,
  type ChadReplyAction, type ChadReplyView, type ConversationDetail, type ConversationList, type ConversationListQuery, type ConversationRow, type SocialConversation, type SocialConversationDetail,
} from '@hon/contracts';
import { useSchoolShell } from '../school-shell/context';
import { onShellPrivacyEvent } from '../school-shell/privacy';
import { useLocale } from '../localization/provider';
import { conversationsCopy, type ConversationsCopy } from './copy';
import { ContactMessageHistory } from '../contact-history/contact-history';
import { StaffAlertSwitches } from '../staff-alerts/staff-alert-switches';
import { ChatWidgetSettingsPanel } from '../chat-widget/chat-widget-settings';
import { chatWidgetCopy } from '../chat-widget/copy';
import {
  ConversationsAccessError, ConversationsRefusal, commandAttempt, linkConversation, loadChadReply, loadConversation, setChadReply, loadConversations, markConversationRead, replyConversation,
  updateConversation, type ConversationsScope,
} from './http';
import s from '../comms-kit/comms.module.css';
import { initials } from '../comms-kit/initials';
import { smsSegments } from '../comms-kit/sms-segments';
import { shortWhen } from '../comms-kit/short-when';
import { mergeInbox, mergeLive, useLiveRefresh, type InboxChannel } from './live';
import { SocialInboxError, loadSocialConversation, loadSocialInbox } from '../social-inbox/http';
import { socialInboxCopy } from '../social-inbox/copy';
import { SocialThread, socialKindLabel } from '../social-inbox/social-thread';
import m from '../social-inbox/inbox.module.css';

type Filters = { status: 'OPEN' | 'CLOSED' | 'ALL'; unreadOnly: boolean; search: string };
const START: Filters = { status: 'OPEN', unreadOnly: false, search: '' };

function query(filters: Filters, before?: { at: string; id: string }): ConversationListQuery {
  const q: ConversationListQuery = { status: filters.status };
  if (filters.unreadOnly) q.unreadOnly = true;
  const search = filters.search.trim();
  if (search) q.search = search.slice(0, CONVERSATION_LIMITS.searchMax);
  if (before) q.before = before;
  return q;
}
/** The social half of the inbox reads on its own: a refusal or failure there never blanks the texts. */
type SocialRead = { state: 'OK'; rows: SocialConversation[]; more: boolean; enabled: boolean } | { state: 'NONE' } | { state: 'ERROR' };
async function readSocial(scope: ConversationsScope, unreadOnly: boolean, before?: string): Promise<SocialRead> {
  try {
    const list = await loadSocialInbox(scope, before ? { unreadOnly, before } : { unreadOnly });
    return { state: 'OK', rows: list.conversations, more: list.conversations.length >= 50, enabled: list.inboxEnabled };
  } catch (problem) { return problem instanceof SocialInboxError && problem.kind === 'DENIED' ? { state: 'NONE' } : { state: 'ERROR' }; }
}
async function readSocialDetail(scope: ConversationsScope, id: string | undefined): Promise<SocialConversationDetail | null | 'ERROR'> {
  if (!id) return null;
  try { return await loadSocialConversation(scope, id); } catch { return 'ERROR'; }
}
/** 0814: Chad's state reads on its own; a failure (or a server without 0814) just hides the Chad panel. */
async function readChad(scope: ConversationsScope, id: string | undefined): Promise<ChadReplyView | null> {
  if (!id) return null;
  try { return await loadChadReply(scope, id); } catch { return null; }
}
function name(row: ConversationRow, copy: ConversationsCopy): string { return row.contactName ?? `${copy.unknownContact} ${row.contactAddress}`; }
function message(problem: unknown, copy: ConversationsCopy): string {
  if (problem instanceof ConversationsAccessError) return problem.reason === 'SESSION' ? copy.sessionEnded : copy.denied;
  if (problem instanceof ConversationsRefusal) return copy.refusal[problem.code] ?? copy.unavailable;
  return copy.unavailable;
}
/**
 * Whether staff can reply here. Texts: a linked person who agreed to texts and an active school number. A website chat
 * (0733): the reply only shows in the visitor's own chat window, so it needs no link or consent, only the chat still on.
 */
export function canReplyTo(open: ConversationDetail | null): boolean {
  if (!open?.canManage) return false;
  if (open.conversation.channel === 'WEB_CHAT') return Boolean(open.contact.visitor?.chatOn);
  return open.conversation.channel === 'SMS' && Boolean(open.contact.person) && open.contact.person?.smsConsent === 'OPTED_IN' && open.contact.schoolCanText;
}
export function parseTags(text: string): string[] | null {
  const tags = text.split(',').map(t => t.trim()).filter(Boolean);
  return conversationTagsOk(tags) ? tags : null;
}

/**
 * School inbox (0364 texts + 0435 Facebook/Instagram, docs/architecture/SCHOOL_UNIFIED_INBOX.md). Every call carries the
 * shell's school scope, which the server re-checks (conversation.read/manage for texts, marketing.social.inbox for social).
 * Opening a conversation does not mark it read. A text reply only queues a text; delivery re-checks consent, quiet hours
 * and the number. The list and the open conversation read again on their own every 15 seconds while the tab is visible.
 */
const DEEP_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** The conversation id in ?conversation=<uuid>, lower-cased, or null for anything else. */
export function conversationDeepLink(search: string): string | null {
  try { const v = new URLSearchParams(search).getAll('conversation'); return v.length === 1 && DEEP_UUID.test(v[0]!) ? v[0]!.toLowerCase() : null; } catch { return null; }
}

export function StaffConversations(): React.ReactElement {
  const shell = useSchoolShell();
  const { preferences, date, formattingLocale } = useLocale();
  const copy = conversationsCopy(preferences.language);
  const social = socialInboxCopy(preferences.language);
  const selection = shell.phase === 'READY' ? shell.selection : null;
  const scopeKey = selection ? `${selection.organizationId}/${selection.schoolId}` : '';
  const [list, setList] = useState<ConversationList | null>(null), [open, setOpen] = useState<ConversationDetail | null>(null);
  const [chad, setChad] = useState<ChadReplyView | null>(null);
  const [socialRead, setSocialRead] = useState<SocialRead>({ state: 'NONE' }), [openSocial, setOpenSocial] = useState<SocialConversationDetail | null>(null);
  const [channel, setChannel] = useState<InboxChannel>('ALL');
  const [filters, setFilters] = useState<Filters>(START), [draft, setDraft] = useState<Filters>(START);
  const [text, setText] = useState(''), [tagText, setTagText] = useState('');
  const [busy, setBusy] = useState(false), [acting, setActing] = useState(false), [error, setError] = useState(''), [notice, setNotice] = useState('');
  const [denied, setDenied] = useState(false), [hidden, setHidden] = useState(false), [side, setSide] = useState(true);
  const searchTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const generation = useRef(0), polling = useRef(false), socialDenied = useRef(false);
  // One retry key per command kind, so an update never replaces the key an unconfirmed reply must retry with.
  const chadAttempt = useRef<{ fingerprint: string; key: string } | null>(null);
  const attempt = useRef<{ fingerprint: string; key: string } | null>(null), updateAttempt = useRef<{ fingerprint: string; key: string } | null>(null);

  const scopeOf = useCallback((): ConversationsScope | null => {
    const [organizationId, schoolId] = scopeKey.split('/');
    return organizationId && schoolId ? { organizationId, schoolId } : null;
  }, [scopeKey]);
  const searchTimerStop = () => { if (searchTimer.current) { clearTimeout(searchTimer.current); searchTimer.current = null; } };
  // A pending search must never land after a privacy hide or a school change: clearing stops it.
  const clear = useCallback(() => {
    searchTimerStop(); ++generation.current; socialDenied.current = false; setList(null); setOpen(null); setOpenSocial(null); setSocialRead({ state: 'NONE' }); setChad(null);
    setText(''); setTagText(''); attempt.current = null; updateAttempt.current = null;
  }, []);
  /** Reads the texts page, the social page and whichever conversation is open. `socialId` opens a social conversation instead. */
  const refresh = useCallback(async (conversationId?: string, nextFilters?: Filters, socialId?: string) => {
    const scope = scopeOf();
    if (!scope) return;
    const token = ++generation.current, f = nextFilters ?? filters;
    setBusy(true); setDenied(false);
    try {
      const [inbox, detail, socialPage, socialDetail, chadView] = await Promise.all([loadConversations(scope, query(f)),
        conversationId ? loadConversation(scope, conversationId) : Promise.resolve(null), readSocial(scope, f.unreadOnly), readSocialDetail(scope, socialId),
        readChad(scope, conversationId)]);
      if (generation.current !== token) return;
      setList(inbox); setOpen(detail); setChad(chadView); setTagText(detail ? detail.conversation.tags.join(', ') : ''); setError(''); setHidden(false);
      socialDenied.current = socialPage.state === 'NONE';
      setSocialRead(socialPage); setOpenSocial(socialDetail === 'ERROR' ? null : socialDetail);
      if (socialDetail === 'ERROR') setError(social.unavailable);
    } catch (problem) {
      if (generation.current !== token) return;
      setList(null); setOpen(null); setOpenSocial(null); setChad(null); setError(message(problem, copy)); setDenied(problem instanceof ConversationsAccessError);
    } finally { if (generation.current === token) setBusy(false); }
  }, [scopeOf, filters, copy, social]);
  // Deep link /staff/texts?conversation=<id> (0780 alert emails): open that conversation on the first verified load only. The
  // id is never authority: the conversation read re-checks it against the verified school and the person's access.
  const deepLink = useRef<string | null | undefined>(undefined);
  useEffect(() => {
    if (deepLink.current === undefined) deepLink.current = conversationDeepLink(typeof window === 'undefined' ? '' : window.location?.search ?? '');
    const linked = scopeKey ? deepLink.current : null;
    if (scopeKey) deepLink.current = null;
    clear(); void refresh(linked ?? undefined);
  }, [scopeKey]); // eslint-disable-line react-hooks/exhaustive-deps -- reload on a new school only
  useEffect(() => onShellPrivacyEvent(() => { clear(); setError(''); setNotice(''); setHidden(true); }), [clear]);

  /**
   * Live update: the same reads, quietly. Rows paged in with "Show more" and earlier messages stay; anything the person
   * did meanwhile (a command, a filter, a pick, a privacy hide) moves the generation on and this answer is dropped.
   */
  const poll = useCallback(async () => {
    const scope = scopeOf();
    if (!scope || !list || polling.current || busy || acting || searchTimer.current) return;
    const token = generation.current, f = filters, smsId = open?.conversation.conversationId, socialId = openSocial?.conversation.conversationId;
    polling.current = true;
    try {
      const [inbox, detail, socialPage, socialDetail, chadView] = await Promise.all([loadConversations(scope, query(f)),
        smsId ? loadConversation(scope, smsId) : Promise.resolve(null),
        // Someone without the social inbox permission is not asked again every 15 seconds; a full reload asks once more.
        socialDenied.current ? Promise.resolve<SocialRead>({ state: 'NONE' }) : readSocial(scope, f.unreadOnly), readSocialDetail(scope, socialId), readChad(scope, smsId)]);
      if (generation.current !== token) return;
      setList(prev => prev ? { ...inbox, nextCursor: prev.nextCursor && inbox.nextCursor ? prev.nextCursor : inbox.nextCursor,
        conversations: mergeLive(inbox.conversations, prev.conversations, r => r.conversationId, r => r.lastMessageAt, !inbox.nextCursor) } : inbox);
      if (detail) setOpen(prev => prev && prev.conversation.conversationId === detail.conversation.conversationId
        ? { ...detail, hasOlder: prev.messages.length > detail.messages.length ? prev.hasOlder : detail.hasOlder,
          messages: [...prev.messages.filter(x => !detail.messages.some(y => y.messageId === x.messageId) && Date.parse(x.at) < Date.parse(detail.messages[0]?.at ?? x.at)), ...detail.messages] }
        : prev);
      setSocialRead(prev => socialPage.state !== 'OK' || prev.state !== 'OK' ? socialPage
        : { ...socialPage, more: prev.more || socialPage.more, rows: mergeLive(socialPage.rows, prev.rows, r => r.conversationId, r => r.lastMessageAt, !socialPage.more) });
      if (chadView) setChad(prev => prev && prev.conversationId === chadView.conversationId ? chadView : prev);
      if (socialDetail && socialDetail !== 'ERROR') setOpenSocial(prev => prev && prev.conversation.conversationId === socialDetail.conversation.conversationId ? socialDetail : prev);
    } catch (problem) {
      // A failed live read changes nothing on screen, except that an ended session or lost permission is shown at once.
      if (generation.current === token && problem instanceof ConversationsAccessError) { clear(); setError(message(problem, copy)); setDenied(true); }
    } finally { polling.current = false; }
  }, [scopeOf, list, busy, acting, filters, open, openSocial, clear, copy]);
  useLiveRefresh(() => { void poll(); }, Boolean(selection && list && !hidden && !denied));

  async function more() {
    const scope = scopeOf();
    if (!scope || !list) return;
    const token = generation.current;
    const lastSocial = socialRead.state === 'OK' && socialRead.more ? socialRead.rows.at(-1)?.lastMessageAt : undefined;
    try {
      const [page, socialPage] = await Promise.all([list.nextCursor ? loadConversations(scope, query(filters, list.nextCursor)) : Promise.resolve(null),
        lastSocial ? readSocial(scope, filters.unreadOnly, lastSocial) : Promise.resolve(null)]);
      if (generation.current !== token) return;
      if (page) setList({ ...page, conversations: [...list.conversations, ...page.conversations.filter(c => !list.conversations.some(x => x.conversationId === c.conversationId))] });
      if (socialPage?.state === 'OK') setSocialRead(prev => prev.state === 'OK'
        ? { ...socialPage, rows: [...prev.rows, ...socialPage.rows.filter(c => !prev.rows.some(x => x.conversationId === c.conversationId))] } : socialPage);
    } catch (problem) { if (generation.current === token) setError(message(problem, copy)); }
  }
  async function older() {
    const scope = scopeOf();
    const first = open?.messages[0];
    if (!scope || !open || !first) return;
    const token = generation.current;
    try {
      const page = await loadConversation(scope, open.conversation.conversationId, first.messageId);
      if (generation.current !== token) return;
      setOpen({ ...page, messages: [...page.messages, ...open.messages] });
    } catch (problem) { if (generation.current === token) setError(message(problem, copy)); }
  }
  async function command(run: (scope: ConversationsScope) => Promise<unknown>, done: string, conversationId: string): Promise<true | unknown> {
    const scope = scopeOf();
    if (!scope) return false;
    setActing(true); setError(''); setNotice('');
    try { await run(scope); setNotice(done); await refresh(conversationId); return true; }
    catch (problem) {
      setError(message(problem, copy));
      if (problem instanceof ConversationsAccessError) { clear(); setDenied(true); }
      else if (problem instanceof ConversationsRefusal && problem.code === 'CONVERSATION_VERSION_CONFLICT') await refresh(conversationId);
      return problem;
    } finally { setActing(false); }
  }
  async function sendReply(event: React.FormEvent) {
    event.preventDefault();
    if (!open || acting || !conversationBodyOk(text)) return;
    const c = open.conversation;
    attempt.current = commandAttempt(`reply:${c.conversationId}:${c.version}:${text}`, attempt.current, () => crypto.randomUUID());
    const key = attempt.current.key;
    const result = await command(scope => replyConversation(scope, c.conversationId, c.version, text, key), c.channel === 'WEB_CHAT' ? copy.webChatSent : copy.queued, c.conversationId);
    if (result === true) { attempt.current = null; setText(''); }
    else if (result instanceof ConversationsRefusal) attempt.current = null;
    else if (!(result instanceof ConversationsAccessError)) setError(copy.unknownSend);
  }
  async function change(c: ConversationRow, body: { status?: 'OPEN' | 'CLOSED'; tags?: string[] }, done: string) {
    const fingerprint = `update:${c.conversationId}:${c.version}:${JSON.stringify(body)}`;
    updateAttempt.current = commandAttempt(fingerprint, updateAttempt.current, () => crypto.randomUUID());
    const key = updateAttempt.current.key;
    const result = await command(scope => updateConversation(scope, c.conversationId, c.version, body, key), done, c.conversationId);
    if (result === true || result instanceof ConversationsRefusal) updateAttempt.current = null;
    else if (!(result instanceof ConversationsAccessError)) setError(copy.unknownUpdate);
  }
  async function link(c: ConversationRow, personId: string, leadId: string | null) {
    const fingerprint = `link:${c.conversationId}:${c.version}:${personId}:${leadId}`;
    updateAttempt.current = commandAttempt(fingerprint, updateAttempt.current, () => crypto.randomUUID());
    const key = updateAttempt.current.key;
    const result = await command(scope => linkConversation(scope, c.conversationId, c.version, personId, leadId, key), copy.linked, c.conversationId);
    if (result === true || result instanceof ConversationsRefusal) updateAttempt.current = null;
    else if (!(result instanceof ConversationsAccessError)) setError(copy.unknownLink);
  }
  /** 0814: take over, hand back, or dismiss Chad's suggested reply. */
  async function chadAction(c: ConversationRow, action: ChadReplyAction, turnId: string | null, done: string) {
    chadAttempt.current = commandAttempt(`chad:${c.conversationId}:${action}:${turnId}:${chad?.version}`, chadAttempt.current, () => crypto.randomUUID());
    const key = chadAttempt.current.key;
    const result = await command(scope => setChadReply(scope, c.conversationId, action, turnId, key), done, c.conversationId);
    if (result === true || result instanceof ConversationsRefusal) chadAttempt.current = null;
    else if (!(result instanceof ConversationsAccessError)) setError(copy.chad.unknown);
  }
  /** Filters apply at once; typing in search waits a moment so each keystroke is not a request. */
  function filter(next: Filters, wait = 0) {
    setDraft(next);
    searchTimerStop();
    const run = () => { searchTimer.current = null; setFilters(next); void refresh(open?.conversation.conversationId, next, openSocial?.conversation.conversationId); };
    if (wait) searchTimer.current = setTimeout(run, wait); else run();
  }
  useEffect(() => searchTimerStop, []);
  /** Open and Closed are for texts only; leaving Texts goes back to open texts so All never mixes in closed ones. */
  function pickChannel(next: InboxChannel) {
    setChannel(next);
    if (next !== 'SMS' && draft.status !== 'OPEN') filter({ ...draft, status: 'OPEN' });
  }
  function pick(conversationId: string | null, socialId?: string) {
    // A search still waiting to run is applied now, with the thread just picked.
    const pending = searchTimer.current !== null;
    searchTimerStop();
    if (pending) setFilters(draft);
    const next = pending ? draft : undefined;
    setText(''); attempt.current = null; chadAttempt.current = null; setChad(null);
    if (conversationId || socialId) void refresh(conversationId ?? undefined, next, socialId);
    else { ++generation.current; setOpen(null); setOpenSocial(null); void refresh(undefined, next); }
  }

  if (!selection) return <p role="status">{copy.chooseSchool}</p>;
  const canManage = Boolean(open?.canManage);
  const consent = open?.contact.person?.smsConsent;
  const canReply = canReplyTo(open);
  const webChat = open?.conversation.channel === 'WEB_CHAT';
  const visitor = open?.contact.visitor;
  const tags = parseTags(tagText);
  const parts = smsSegments(text).segments;
  const socialRows = socialRead.state === 'OK' ? socialRead.rows : [];
  const items = list ? mergeInbox(list.conversations, socialRows, channel, filters.search) : [];
  const hasMore = Boolean(list?.nextCursor && channel !== 'FACEBOOK' && channel !== 'INSTAGRAM') || (socialRead.state === 'OK' && socialRead.more && channel !== 'SMS');
  const unreadTotal = (list?.unreadConversations ?? 0) + socialRows.filter(r => r.unread > 0).length;
  const statusChip = (value: Filters['status'], label: string) =>
    <li key={value}><button type="button" className={s.chip} aria-pressed={draft.status === value} onClick={() => filter({ ...draft, status: value })}>{label}</button></li>;
  const channelChip = (value: InboxChannel, label: string) =>
    <li key={value}><button type="button" className={s.chip} aria-pressed={channel === value} onClick={() => pickChannel(value)}>{label}</button></li>;
  const channelLabel = (row: ConversationRow) => row.channel === 'WEB_CHAT' ? social.chWebChat : row.channel === 'EMAIL' ? social.chEmail : social.chTexts;
  const anyOpen = Boolean(open || openSocial);
  const emptyText = channel === 'FACEBOOK' || channel === 'INSTAGRAM'
    ? (socialRead.state === 'ERROR' ? social.socialUnavailable : socialRows.length === 0 && !filters.search && !filters.unreadOnly ? social.socialNone : copy.emptyFiltered)
    : JSON.stringify(filters) === JSON.stringify(START) ? copy.empty : copy.emptyFiltered;
  return <main className={s.page} data-texts-conversations="" data-inbox="">
    <header className={s.head}><div><h1>{copy.title}</h1><p>{copy.intro}</p></div>
      {list && <span className={m.live} data-live="">{social.live}</span>}</header>
    {selection && !hidden && <StaffAlertSwitches key={scopeKey} scope={{ organizationId: selection.organizationId, schoolId: selection.schoolId }}/>}
    {hidden && !list && <p className={s.actions}><span className={s.muted}>{copy.hidden}</span> <button type="button" className={s.button} onClick={() => void refresh()}>{copy.show}</button></p>}
    <div aria-live="polite">{busy && !list && <p className={s.muted} role="status">{copy.loading}</p>}
      {error && <div className={s.flash} data-tone="bad" role="alert"><strong>{denied ? copy.deniedTitle : copy.title}</strong><p>{error}</p></div>}
      {notice && <p className={s.flash} data-tone="ok" role="status">{notice}</p>}</div>
    {list && <div className={s.split} data-open={anyOpen ? 'true' : undefined} data-side={open && side ? 'open' : undefined}>
      <section className={s.listPane} aria-label={copy.inbox}>
        <div className={s.listTools}>
          <input className={s.field} type="search" aria-label={copy.search} value={draft.search} maxLength={CONVERSATION_LIMITS.searchMax} placeholder={copy.searchHint}
            onChange={e => filter({ ...draft, search: e.target.value }, 350)} />
          <ul className={s.chips} aria-label={social.channels} data-inbox-channels="">
            {channelChip('ALL', social.chAll)}{channelChip('SMS', social.chTexts)}{channelChip('FACEBOOK', social.chFacebook)}{channelChip('INSTAGRAM', social.chInstagram)}
            {/* Unread sits on the channel line (UX review 2026-12-26: channels and Unread took three wrapped lines). */}
            <li data-inbox-unread=""><button type="button" className={s.chip} aria-pressed={draft.unreadOnly} onClick={() => filter({ ...draft, unreadOnly: !draft.unreadOnly })}>
              {copy.unreadOnly}{unreadTotal ? ` (${unreadTotal})` : ''}</button></li>
          </ul>
          {channel === 'SMS' && <ul className={s.chips} aria-label={copy.filterStatus}>
            {statusChip('OPEN', copy.statusOpen)}{statusChip('CLOSED', copy.statusClosed)}{statusChip('ALL', copy.statusAll)}
          </ul>}
        </div>
        {socialRead.state === 'ERROR' && channel === 'ALL' && <p className={m.note} role="status">{social.socialUnavailable}</p>}
        {items.length === 0 ? <p className={s.empty}>{emptyText}{emptyText === social.socialNone && <a className={s.ghost} href="/staff/marketing/social">{social.socialOpen}</a>}</p> : <ul className={s.rows}>
          {items.map(item => item.kind === 'SMS' ? <li key={`sms:${item.id}`}>
            <button type="button" className={s.row} data-channel={item.row.channel} aria-current={open?.conversation.conversationId === item.id ? 'true' : undefined} onClick={() => pick(item.id)}>
              <span className={m.avatarWrap}><span className={s.avatar} aria-hidden="true">{initials(item.row.contactName ?? '#')}</span><span className={m.avatarMark} data-channel={item.row.channel} aria-hidden="true" /></span>
              <span className={s.rowMain}><span className={s.rowName}>{name(item.row, copy)}</span>
                <span className={s.rowSub}><span className={m.channel} data-channel={item.row.channel}>{channelLabel(item.row)}</span>{item.row.contactName && item.row.channel !== 'WEB_CHAT' ? ` ${item.row.contactAddress}` : ''}</span>
                {item.row.lastMessage && <span className={s.rowPreview}>{item.row.lastMessage.direction === 'INBOUND' ? '' : `${copy.you}: `}{item.row.lastMessage.preview}{item.row.lastMessage.mediaCount ? ` (${copy.media(item.row.lastMessage.mediaCount)})` : ''}</span>}
                {(item.row.status === 'CLOSED' || item.row.tags.length > 0) && <span className={s.rowSub}>{[item.row.status === 'CLOSED' ? copy.closedBadge : '', ...item.row.tags].filter(Boolean).join(' · ')}</span>}</span>
              <span className={s.rowSide}><time dateTime={item.at} title={date(item.at)}>{shortWhen(item.at, { locale: formattingLocale, timeZone: preferences.timeZone })}</time>{item.row.unread ? <span className={s.badge} data-tone="accent">{copy.newBadge(item.row.unread)}</span> : null}</span>
            </button>
          </li> : <li key={`social:${item.id}`}>
            <button type="button" className={s.row} data-channel={item.row.platform} aria-current={openSocial?.conversation.conversationId === item.id ? 'true' : undefined} onClick={() => pick(null, item.id)}>
              <span className={m.avatarWrap}><span className={s.avatar} aria-hidden="true">{initials(item.row.participantName)}</span><span className={m.avatarMark} data-channel={item.row.platform} aria-hidden="true" /></span>
              <span className={s.rowMain}><span className={s.rowName}>{item.row.participantName}</span>
                <span className={s.rowSub}><span className={m.channel} data-channel={item.row.platform}>{socialKindLabel(item.row, social)}</span> {social.onAccount(item.row.accountName)}{item.row.commentHidden ? ` · ${social.hiddenBadge}` : ''}</span>
                {item.row.preview && <span className={s.rowPreview}>{item.row.preview}</span>}</span>
              <span className={s.rowSide}><time dateTime={item.at} title={date(item.at)}>{shortWhen(item.at, { locale: formattingLocale, timeZone: preferences.timeZone })}</time>{item.row.unread ? <span className={s.badge} data-tone="accent">{copy.newBadge(item.row.unread)}</span> : null}</span>
            </button>
          </li>)}
        </ul>}
        {hasMore && <p className={s.more}><button type="button" className={s.ghost} disabled={busy} onClick={() => void more()}>{copy.more}</button></p>}
      </section>
      {openSocial ? <SocialThread key={openSocial.conversation.conversationId} scope={scopeOf()!} detail={openSocial} copy={social} date={date} backLabel={copy.back}
        onBack={() => pick(null)} onReload={() => refresh(undefined, undefined, openSocial.conversation.conversationId)}
        onAccess={kind => { clear(); setDenied(true); setError(kind === 'SESSION' ? copy.sessionEnded : social.denied); }} />
      : open ? <section className={s.thread} aria-label={copy.thread(name(open.conversation, copy))}>
        <header className={s.threadHead}>
          <div className={s.actions}><button type="button" className={`${s.ghost} ${s.back}`} onClick={() => pick(null)}>{copy.back}</button>
            <div><h2>{name(open.conversation, copy)}</h2><p>{webChat ? social.chWebChat : open.conversation.contactAddress}</p></div></div>
          <div className={s.actions}>
            {open.conversation.unread > 0 && open.messages.length > 0 && <button type="button" className={s.button} disabled={acting}
              onClick={() => void command(scope => markConversationRead(scope, open.conversation.conversationId, open.messages.at(-1)!.messageId), copy.markedRead, open.conversation.conversationId)}>
              {copy.markRead(open.conversation.unread)}</button>}
            {canManage && (open.conversation.status === 'OPEN'
              ? <button type="button" className={s.button} disabled={acting} onClick={() => void change(open.conversation, { status: 'CLOSED' }, copy.closed)}>{copy.close}</button>
              : <button type="button" className={s.button} disabled={acting} onClick={() => void change(open.conversation, { status: 'OPEN' }, copy.reopened)}>{copy.reopen}</button>)}
            <button type="button" className={s.ghost} aria-expanded={side} onClick={() => setSide(!side)}>{side ? copy.hideContact : copy.showContact}</button>
          </div>
        </header>
        <ol className={s.messages}>
          {open.hasOlder && <li className={s.actions}><button type="button" className={s.ghost} onClick={() => void older()}>{copy.older}</button></li>}
          {open.messages.length === 0 && <li className={s.empty}>{copy.noMessages}</li>}
          {open.messages.map(m => <li key={m.messageId} className={s.bubble} data-from={m.author === 'CONTACT' ? 'in' : 'out'}>
            {m.body && <p>{m.body}</p>}
            {m.mediaCount > 0 && <p className={s.muted}>{copy.media(m.mediaCount)}</p>}
            <span className={s.bubbleMeta}><span>{m.author === 'CONTACT' ? name(open.conversation, copy) : m.staffName ?? copy.staff}</span><span>{date(m.at)}</span>
              {m.delivery && <span>{copy.delivery[m.delivery]}</span>}</span>
          </li>)}
        </ol>
        {chad && chad.conversationId === open.conversation.conversationId && <section className={s.stack} aria-label={copy.chad.title} data-chad-reply="">
          <p className={s.actions}><strong>{copy.chad.title}</strong>
            {chad.needsStaff && <span className={s.badge} data-tone="warn">{copy.chad.needsStaff}</span>}</p>
          <p className={s.muted}>{chad.mode === 'STAFF' ? copy.chad.staffMode : copy.chad.aiMode}</p>
          {chad.draft && <div className={s.bubble} data-from="out" data-chad-draft="">
            <p className={s.label}>{copy.chad.suggests}</p><p>{chad.draft.reply}</p>
            <span className={s.bubbleMeta}><span>{copy.chad.reason[chad.draft.reason] ?? chad.draft.reason}</span><span>{date(chad.draft.at)}</span></span>
            {canManage && <p className={s.actions}>
              {canReply && <button type="button" className={s.button} disabled={acting} onClick={() => setText(chad.draft!.reply)}>{copy.chad.useReply}</button>}
              <button type="button" className={s.ghost} disabled={acting} onClick={() => void chadAction(open.conversation, 'DISMISS_DRAFT', chad.draft!.turnId, copy.chad.dismissed)}>{copy.chad.dismiss}</button></p>}
          </div>}
          {canManage && <p className={s.actions}>{chad.mode === 'STAFF' || chad.needsStaff
            ? <button type="button" className={s.button} disabled={acting} onClick={() => void chadAction(open.conversation, 'HAND_BACK', null, copy.chad.handedBack)}>{copy.chad.handBack}</button>
            : <button type="button" className={s.button} disabled={acting} onClick={() => void chadAction(open.conversation, 'TAKE_OVER', null, copy.chad.tookOver)}>{copy.chad.takeOver}</button>}</p>}
        </section>}
        {!canManage ? <p className={`${s.composer} ${s.muted}`}>{copy.readOnly}</p> : canReply ? <form className={s.composer} onSubmit={sendReply}>
          <label htmlFor="conversation-reply" className={s.label}>{copy.reply(name(open.conversation, copy))}</label>
          <textarea id="conversation-reply" className={s.field} rows={3} value={text} maxLength={CONVERSATION_LIMITS.bodyMax + 1} onChange={e => setText(e.target.value)} disabled={acting}
            aria-describedby="conversation-reply-hint" />
          <div className={s.composerBar}>
            <span id="conversation-reply-hint" className={s.composerTools}>{copy.counter(text.length, CONVERSATION_LIMITS.bodyMax)}{webChat ? ` · ${copy.webChatHint}` : parts > 1 ? ` · ${copy.segments(parts)}` : ''}</span>
            <button type="submit" className={s.primary} disabled={acting || !conversationBodyOk(text)}>{acting ? copy.sending : copy.send}</button>
          </div>
        </form> : <p className={`${s.composer} ${s.muted}`}>{webChat ? copy.webChatOff : copy.cannotReply}</p>}
      </section> : <section className={s.thread}><p className={s.empty}>{copy.pickConversation}</p></section>}
      {open && side && <aside className={s.side} aria-label={copy.contact}>
        <h3>{copy.contact}</h3>
        <dl className={s.facts}>
          <div><dt>{copy.person}</dt><dd>{open.contact.person ? `${open.contact.person.givenName} ${open.contact.person.familyName}` : open.contact.peopleWithNumber > 1 ? copy.twoPeople(open.contact.peopleWithNumber) : copy.noPerson}</dd></div>
          {open.contact.person && !webChat && <div><dt>{copy.consent}</dt><dd><span className={s.badge} data-tone={consent === 'OPTED_IN' ? 'ok' : consent === 'OPTED_OUT' ? 'bad' : 'warn'}>
            {consent === 'OPTED_IN' ? copy.consentIn : consent === 'OPTED_OUT' ? copy.consentOut : copy.consentNone}</span></dd></div>}
          <div><dt>{copy.lead}</dt><dd>{open.contact.lead ? `${open.contact.lead.pipeline} · ${open.contact.lead.stage}` : copy.noLead}</dd></div>
          <div><dt>{copy.appointment}</dt><dd>{open.contact.nextAppointment ? `${open.contact.nextAppointment.type} · ${date(open.contact.nextAppointment.startsAt)}` : copy.noAppointment}</dd></div>
        </dl>
        {visitor && <section className={s.stack} data-web-chat-visitor="">
          <h4>{copy.visitor}</h4>
          <dl className={s.facts}>
            <div><dt>{copy.person}</dt><dd>{visitor.name}</dd></div>
            <div><dt>{copy.visitorEmail}</dt><dd>{visitor.email ?? copy.notGiven}</dd></div>
            <div><dt>{copy.visitorPhone}</dt><dd>{visitor.phone ?? copy.notGiven}</dd></div>
          </dl>
          <p className={s.muted}>{copy.visitorNote}</p>
          {visitor.possibleMatch && <div data-possible-match="">
            <p>{copy.possibleMatch(visitor.possibleMatch.name ?? copy.unknownContact, visitor.possibleMatch.matchedBy)}</p>
            {canManage && <p className={s.actions}><button type="button" className={s.button} disabled={acting}
              onClick={() => void link(open.conversation, visitor.possibleMatch!.personId, visitor.possibleMatch!.leadId)}>{copy.linkMatch}</button></p>}
          </div>}
        </section>}
        {!open.contact.schoolCanText && !webChat && <p className={s.muted}>{copy.noSender}</p>}
        <p className={s.actions}><a className={s.button} href="/staff/people">{copy.openPeople}</a> <a className={s.ghost} href="/staff/crm">{copy.openLeads}</a></p>
        {canManage && <form className={s.stack} onSubmit={e => { e.preventDefault(); if (tags) void change(open.conversation, { tags }, copy.tagsSaved); }}>
          <label htmlFor="conversation-tags" className={s.label}>{copy.tags}
            <input id="conversation-tags" className={s.field} value={tagText} onChange={e => setTagText(e.target.value)} disabled={acting} aria-describedby="conversation-tags-hint" /></label>
          <p id="conversation-tags-hint" className={s.muted}>{copy.tagsHint}</p>
          <p className={s.actions}><button type="submit" className={s.button} disabled={acting || !tags}>{copy.saveTags}</button></p>
        </form>}
        {open.contact.person && selection && <details><summary>{copy.history}</summary>
          <ContactMessageHistory key={`${scopeKey}/${open.contact.person.personId}`} scope={{ organizationId: selection.organizationId, schoolId: selection.schoolId }} personId={open.contact.person.personId}/>
        </details>}
      </aside>}
    </div>}
    {list && selection && <details className={s.panel} data-chat-widget-settings="">
      <summary>{chatWidgetCopy(preferences.language).title}</summary>
      <ChatWidgetSettingsPanel key={scopeKey} scope={{ organizationId: selection.organizationId, schoolId: selection.schoolId }} />
    </details>}
  </main>;
}
