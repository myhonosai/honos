'use client';
import React, { useRef, useState } from 'react';
import { SOCIAL_MESSAGE_TEXT_MAX, type SocialConversation, type SocialConversationDetail, type SocialMessage } from '@hon/contracts';
import { SocialInboxError, hideSocialComment, markSocialRead, replySocial, resolveSocialReply, socialReplyOk, type SocialInboxScope } from './http';
import type { SocialInboxCopy } from './copy';
import s from '../comms-kit/comms.module.css';
import m from './inbox.module.css';

export type SocialComposerState = 'OPEN' | 'NOT_ENABLED' | 'INBOX_OFF' | 'WINDOW_CLOSED';
/** Why the reply box is closed, in the order a person can fix it. The server checks all of this again. */
export function socialComposerState(detail: SocialConversationDetail): SocialComposerState {
  if (!detail.inboxEnabled) return 'NOT_ENABLED';
  if (!detail.conversation.inboxOn) return 'INBOX_OFF';
  if (detail.conversation.kind === 'DM' && !detail.conversation.replyWindowOpen) return 'WINDOW_CLOSED';
  return 'OPEN';
}
export function socialKindLabel(c: SocialConversation, copy: SocialInboxCopy): string { return copy.kind[`${c.platform}_${c.kind}`]; }
/** One retry key per exact command: the same text (or action) after an unknown answer reuses it, anything else gets a new one. */
export function keyFor(slot: React.MutableRefObject<{ fingerprint: string; key: string } | null>, fingerprint: string): string {
  if (slot.current?.fingerprint !== fingerprint) slot.current = { fingerprint, key: crypto.randomUUID() };
  return slot.current.key;
}

type Props = Readonly<{
  scope: SocialInboxScope; detail: SocialConversationDetail; copy: SocialInboxCopy; date: (iso: string) => string; backLabel: string;
  onBack: () => void; onReload: () => Promise<void>; onAccess: (kind: 'SESSION' | 'DENIED') => void;
}>;

/**
 * A Messenger, Instagram DM or comment conversation (0435). Every command waits for the server, then the conversation is
 * read again. A lost reply answer keeps its key, so pressing Send again with the same text cannot send twice.
 */
export function SocialThread({ scope, detail, copy, date, backLabel, onBack, onReload, onAccess }: Props): React.ReactElement {
  const c = detail.conversation;
  const [text, setText] = useState(''), [acting, setActing] = useState(false), [notice, setNotice] = useState(''), [error, setError] = useState('');
  const replyKey = useRef<{ fingerprint: string; key: string } | null>(null), otherKey = useRef<{ fingerprint: string; key: string } | null>(null);
  const state = socialComposerState(detail);

  type Outcome = 'OK' | 'REFUSED' | 'UNKNOWN' | 'ACCESS';
  async function run(work: () => Promise<string>, onUnknown: string): Promise<Outcome> {
    setActing(true); setError(''); setNotice('');
    try { setNotice(await work()); await onReload(); return 'OK'; }
    catch (problem) {
      if (problem instanceof SocialInboxError && (problem.kind === 'SESSION' || problem.kind === 'DENIED')) { onAccess(problem.kind); return 'ACCESS'; }
      if (problem instanceof SocialInboxError && problem.kind === 'REFUSED') {
        setError(problem.code === 'HIDE_FAILED' ? copy.hideFailed : copy.refusal[problem.code ?? ''] ?? copy.unavailable);
        if (problem.code === 'SOCIAL_VERSION_CONFLICT' || problem.code === 'SOCIAL_INBOX_STATE') await onReload().catch(() => undefined);
        return 'REFUSED';
      }
      setError(problem instanceof SocialInboxError && problem.kind === 'LIMIT' ? copy.limit : onUnknown);
      return 'UNKNOWN';
    } finally { setActing(false); }
  }
  /** A definite answer (done or refused) ends the attempt; only an unknown answer keeps the key for the same command. */
  const settleKey = (slot: typeof replyKey, outcome: Outcome) => { if (outcome !== 'UNKNOWN') slot.current = null; };
  async function send(event: React.FormEvent) {
    event.preventDefault();
    if (acting || state !== 'OPEN' || !socialReplyOk(text)) return;
    const key = keyFor(replyKey, `reply:${c.conversationId}:${text}`);
    let failed = false;
    const outcome = await run(async () => {
      const r = await replySocial(scope, c.conversationId, text, key);
      failed = r.message.status === 'FAILED';
      return failed ? '' : copy.sent;
    }, copy.unknownSend);
    settleKey(replyKey, outcome);
    if (outcome === 'OK') { if (failed) setError(copy.notSent); else setText(''); }
  }
  async function comment(action: 'HIDE' | 'UNHIDE') {
    const key = keyFor(otherKey, `comment:${c.conversationId}:${action}`);
    settleKey(otherKey, await run(async () => {
      const r = await hideSocialComment(scope, c.conversationId, action, key);
      if (r.status === 'FAILED') throw new SocialInboxError('REFUSED', 'HIDE_FAILED');
      return r.status === 'DONE' ? (action === 'HIDE' ? copy.hidden : copy.shown) : copy.hideUnknown;
    }, copy.hideUnknown));
  }
  async function read() {
    const key = keyFor(otherKey, `read:${c.conversationId}:${c.version}`);
    settleKey(otherKey, await run(async () => { await markSocialRead(scope, c, key); return copy.markedRead; }, copy.unavailable));
  }
  async function settle(message: SocialMessage, outcome: 'SENT' | 'NOT_SENT') {
    const key = keyFor(otherKey, `resolve:${message.messageId}:${message.version}:${outcome}`);
    settleKey(otherKey, await run(async () => { await resolveSocialReply(scope, message, outcome, key); return copy.settled; }, copy.unavailable));
  }

  const kind = socialKindLabel(c, copy);
  const closed = { NOT_ENABLED: copy.notEnabled, INBOX_OFF: copy.inboxOff, WINDOW_CLOSED: copy.windowClosed, OPEN: '' }[state];
  return <section className={s.thread} aria-label={`${kind}: ${c.participantName}`} data-social-thread={c.platform}>
    <header className={s.threadHead}>
      <div className={s.actions}><button type="button" className={`${s.ghost} ${s.back}`} onClick={onBack}>{backLabel}</button>
        <div><h2>{c.participantName}</h2><p><span className={m.channel} data-channel={c.platform}>{kind}</span> {copy.onAccount(c.accountName)}{c.commentHidden ? ` · ${copy.hiddenBadge}` : ''}</p></div></div>
      <div className={s.actions}>
        {c.unread > 0 && <button type="button" className={s.button} disabled={acting} onClick={() => void read()}>{copy.markRead(c.unread)}</button>}
        {c.kind === 'COMMENT' && detail.inboxEnabled && c.inboxOn && <button type="button" className={s.button} disabled={acting}
          onClick={() => void comment(c.commentHidden ? 'UNHIDE' : 'HIDE')}>{c.commentHidden ? copy.unhide : copy.hide}</button>}
      </div>
    </header>
    <div aria-live="polite">{notice && <p className={s.flash} data-tone="ok" role="status">{notice}</p>}
      {error && <p className={s.flash} data-tone="bad" role="alert">{error}</p>}</div>
    <ol className={s.messages}>
      {detail.messages.length === 0 && <li className={s.empty}>{copy.noMessages}</li>}
      {detail.messages.map(msg => <li key={msg.messageId} className={s.bubble} data-from={msg.direction === 'INBOUND' ? 'in' : 'out'}>
        <p>{msg.text}</p>
        <span className={s.bubbleMeta}><span>{msg.direction === 'INBOUND' ? c.participantName : copy.you}</span><span>{date(msg.occurredAt)}</span>
          {msg.direction === 'OUTBOUND' && <span>{copy.status[msg.status]}</span>}</span>
        {msg.direction === 'OUTBOUND' && msg.status === 'UNKNOWN' && <span className={s.actions}>
          <button type="button" className={s.ghost} disabled={acting} onClick={() => void settle(msg, 'SENT')}>{copy.wasSent}</button>
          <button type="button" className={s.ghost} disabled={acting} onClick={() => void settle(msg, 'NOT_SENT')}>{copy.wasNotSent}</button></span>}
      </li>)}
    </ol>
    {state === 'OPEN' ? <form className={s.composer} onSubmit={send}>
      <label htmlFor="social-reply" className={s.label}>{copy.reply(c.participantName)}</label>
      <textarea id="social-reply" className={s.field} rows={3} value={text} maxLength={SOCIAL_MESSAGE_TEXT_MAX} disabled={acting} aria-describedby="social-reply-hint"
        onChange={e => setText(e.target.value)} />
      <div className={s.composerBar}>
        <span id="social-reply-hint" className={s.composerTools}>{c.kind === 'COMMENT' ? copy.replyCommentHint : copy.replyDmHint} · {copy.counter(text.length, SOCIAL_MESSAGE_TEXT_MAX)}</span>
        <button type="submit" className={s.primary} disabled={acting || !socialReplyOk(text)}>{acting ? copy.sending : copy.send}</button>
      </div>
    </form> : <p className={m.closedNote} data-social-closed={state}>{closed}{state === 'INBOX_OFF' && <> <a href="/staff/marketing/social">{copy.socialOpen}</a></>}</p>}
  </section>;
}
