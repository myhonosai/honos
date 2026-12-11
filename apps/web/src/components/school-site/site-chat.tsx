'use client';
import React, { useCallback, useEffect, useId, useMemo, useRef, useState, type FormEvent } from 'react';
import { validateWebsiteChatStart, WEBSITE_CHAT_LIMITS, type WebsiteChatMessage, type WebsiteChatResult } from '@hon/contracts';
import { chatTokenStore, readPlaceChat, sendPlaceChat, startPlaceChat, type ChatPlace } from './site-chat-client';
import styles from './site-chat.module.css';

/**
 * 0733: the chat bubble on a school's published website (docs/architecture/SCHOOL_WEBSITE_CHAT.md). Shown on every page
 * when the published site has a CHAT section. The visitor gives a first name, an email or a mobile and a message; the
 * school answers from its inbox and the answer appears here. Replies are checked every 5 seconds while the panel is open
 * and the page is visible, every 60 seconds while it is closed, and not at all after 30 quiet minutes.
 */
const OPEN_POLL = 5000, CLOSED_POLL = 60000, QUIET = 30 * 60 * 1000;
const EMPTY = { name: '', email: '', mobile: '', message: '', website: '' };
const time = (at: string) => { try { return new Date(at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }); } catch { return ''; } };

type Where = { slug: string; widget?: undefined } | { widget: string; slug?: undefined };
/** `slug` for a HON website; `widget` (0781) for the bubble on a school's own website, inside a frame (onOpenChange tells the frame). */
export function SiteChat({ slug, widget, schoolName, heading, greeting, onOpenChange }: Where & { schoolName: string; heading: string; greeting: string; onOpenChange?: (open: boolean) => void }) {
  const place = useMemo<ChatPlace>(() => (widget !== undefined ? { widget } : { site: slug as string }), [slug, widget]);
  const [open, setOpen] = useState(false), [token, setToken] = useState<string | null>(null), [messages, setMessages] = useState<WebsiteChatMessage[]>([]);
  const [form, setForm] = useState(EMPTY), [draft, setDraft] = useState(''), [busy, setBusy] = useState(false), [status, setStatus] = useState('');
  const [unread, setUnread] = useState(0);
  const seen = useRef(0), active = useRef(Date.now()), pending = useRef<{ text: string; id: string } | null>(null), panelId = useId();
  const title = heading.trim() || 'Chat with us';

  const apply = useCallback((out: WebsiteChatResult, panelOpen: boolean) => {
    if (out.result === 'ok' || out.result === 'started') {
      const school = out.chat.messages.filter(m => m.from === 'SCHOOL').length;
      setMessages(prev => { if (out.chat.messages.length !== prev.length) active.current = Date.now(); return out.chat.messages; });
      if (panelOpen) { seen.current = school; setUnread(0); } else setUnread(Math.max(0, school - seen.current));
      return true;
    }
    if (out.result === 'gone') { chatTokenStore.clear(place); setToken(null); setMessages([]); setStatus('This chat has ended. Start a new one any time.'); }
    else if (out.result === 'unavailable') setStatus('Chat is not available right now. Please try again later.');
    else if (out.result === 'rate-limited') setStatus('Too many messages at once. Please wait a moment and try again.');
    return false;
  }, [place]);

  // A chat from an earlier visit on this browser carries on.
  useEffect(() => {
    const saved = chatTokenStore.get(place);
    if (!saved) return;
    setToken(saved);
    void readPlaceChat(place, saved).then(out => { if (out.result === 'ok') { seen.current = out.chat.messages.filter(m => m.from === 'SCHOOL').length; setMessages(out.chat.messages); } else apply(out, false); });
  }, [place, apply]);

  useEffect(() => {
    if (!token) return;
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'hidden' || Date.now() - active.current > QUIET) return;
      void readPlaceChat(place, token).then(out => apply(out, open));
    }, open ? OPEN_POLL : CLOSED_POLL);
    return () => window.clearInterval(timer);
  }, [token, open, place, apply]);
  useEffect(() => { onOpenChange?.(open); }, [open, onOpenChange]);

  const toggle = () => { active.current = Date.now(); setOpen(o => { if (!o) { setUnread(0); seen.current = messages.filter(m => m.from === 'SCHOOL').length; } return !o; }); };
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open]);

  async function start(event: FormEvent) {
    event.preventDefault(); if (busy) return;
    const input: Record<string, string> = { name: form.name, message: form.message, clientMessageId: pending.current?.text === form.message ? pending.current.id : crypto.randomUUID() };
    if (form.email.trim()) input.email = form.email;
    if (form.mobile.trim()) input.mobile = form.mobile.replace(/[\s().-]/g, '');
    let body;
    try { body = validateWebsiteChatStart(input); }
    catch { setStatus('Please add your first name, an email or a mobile number (like +15551234567), and a message.'); return; }
    pending.current = { text: form.message, id: body.clientMessageId };
    setBusy(true); setStatus('');
    const out = await startPlaceChat(place, { ...body, website: form.website });
    setBusy(false);
    if (out.result === 'started') { chatTokenStore.set(place, out.token); setToken(out.token); pending.current = null; setForm(EMPTY); apply(out, true); return; }
    if (out.result === 'invalid') setStatus('Please check your details and try again.');
    else apply(out, true);
  }
  async function send(event: FormEvent) {
    event.preventDefault(); if (busy || !token || !draft.trim()) return;
    if (pending.current?.text !== draft) pending.current = { text: draft, id: crypto.randomUUID() };
    setBusy(true); setStatus('');
    const out = await sendPlaceChat(place, token, { message: draft, clientMessageId: pending.current.id });
    setBusy(false);
    if (apply(out, true)) { setDraft(''); pending.current = null; }
    else if (out.result === 'invalid') setStatus(`Messages can be up to ${WEBSITE_CHAT_LIMITS.messageMax} characters.`);
  }
  const restart = () => { chatTokenStore.clear(place); setToken(null); setMessages([]); setStatus(''); pending.current = null; };

  return <div className={styles.chat} data-site-chat="true">
    {open && <section id={panelId} className={styles.panel} role="dialog" aria-label={title}>
      <header className={styles.top}><div><strong>{title}</strong><span>{schoolName}</span></div>
        <button type="button" className={styles.close} onClick={() => setOpen(false)} aria-label="Close chat">×</button></header>
      <ol className={styles.log} aria-live="polite">
        {greeting.trim() && <li className={styles.school}><p>{greeting}</p></li>}
        {messages.map(m => <li key={m.id} className={m.from === 'SCHOOL' ? styles.school : styles.visitor}>
          <p>{m.body}</p><small>{m.from === 'SCHOOL' ? schoolName : 'You'} · {time(m.at)}</small></li>)}
      </ol>
      {status && <p role="status" className={styles.status}>{status}</p>}
      {token ? <form className={styles.compose} onSubmit={send}>
        <label className={styles.hidden} htmlFor={`${panelId}-msg`}>Your message</label>
        <textarea id={`${panelId}-msg`} rows={2} maxLength={WEBSITE_CHAT_LIMITS.messageMax} value={draft} placeholder="Type a message" disabled={busy}
          onChange={e => setDraft(e.target.value)} onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); e.currentTarget.form?.requestSubmit(); } }} />
        <button type="submit" disabled={busy || !draft.trim()}>{busy ? 'Sending…' : 'Send'}</button>
        <button type="button" className={styles.link} onClick={restart}>Start a new chat</button>
      </form> : <form className={styles.start} onSubmit={start}><fieldset disabled={busy}>
        <label>First name<input required autoComplete="given-name" maxLength={WEBSITE_CHAT_LIMITS.nameMax} value={form.name} onChange={e => setForm({ ...form, name: e.target.value })} /></label>
        <label>Email<input type="email" autoComplete="email" maxLength={WEBSITE_CHAT_LIMITS.emailMax} value={form.email} onChange={e => setForm({ ...form, email: e.target.value })} /></label>
        <label>Mobile<input type="tel" autoComplete="tel" maxLength={20} placeholder="+1…" value={form.mobile} onChange={e => setForm({ ...form, mobile: e.target.value })} /></label>
        <p className={styles.hint}>Give an email or a mobile so we can reply if you leave the page.</p>
        <label>Message<textarea required rows={3} maxLength={WEBSITE_CHAT_LIMITS.messageMax} value={form.message} onChange={e => setForm({ ...form, message: e.target.value })} /></label>
        <div aria-hidden="true" className={styles.trap}><label>Website<input tabIndex={-1} autoComplete="off" value={form.website} onChange={e => setForm({ ...form, website: e.target.value })} /></label></div>
        <button type="submit">{busy ? 'Starting…' : 'Start chat'}</button>
      </fieldset></form>}
    </section>}
    <button type="button" className={styles.bubble} onClick={toggle} aria-expanded={open} aria-controls={open ? panelId : undefined} aria-label={open ? 'Close chat' : title}>
      <svg viewBox="0 0 24 24" width="28" height="28" aria-hidden="true"><path fill="currentColor" d="M4 4h16a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H9l-5 4v-4H4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2Z" /></svg>
      {unread > 0 && !open && <span className={styles.badge} aria-label={`${unread} new`}>{unread}</span>}
    </button>
  </div>;
}
