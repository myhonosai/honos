'use client';
import React, { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { CHAT_WIDGET_LIMITS, type ChatWidgetSettings } from '@hon/contracts';
import { useLocale } from '../localization/provider';
import { chatWidgetCopy } from './copy';
import { ChatWidgetError, loadChatWidget, saveChatWidget, type ChatWidgetScope } from './http';

/** The one line a school pastes into its own website to show its chat bubble (embed.js data-hon-chat, 0781). */
export function chatEmbedSnippet(origin: string, publicKey: string | null): string | null {
  if (!publicKey || !/^https?:\/\/[a-z0-9.-]+(?::\d+)?$/i.test(origin) || !/^[a-f0-9]{48}$/.test(publicKey)) return null;
  return `<script src="${origin}/embed.js" data-hon-chat="${publicKey}" async></script>`;
}

type Draft = { enabled: boolean; heading: string; greeting: string };
const draftOf = (row: ChatWidgetSettings): Draft => ({ enabled: row.enabled, heading: row.heading, greeting: row.greeting });

/** 0781: turn the bubble on, word it, copy its code, or replace a leaked code. Staff with conversation.read see it; .manage changes it. */
export function ChatWidgetSettingsPanel({ scope }: { scope: ChatWidgetScope }): React.ReactElement {
  const { preferences } = useLocale();
  const copy = chatWidgetCopy(preferences.language);
  const [row, setRow] = useState<ChatWidgetSettings | null>(null), [draft, setDraft] = useState<Draft | null>(null);
  const [state, setState] = useState<'LOADING' | 'READY' | 'ERROR' | 'DENIED'>('LOADING');
  const [busy, setBusy] = useState(false), [message, setMessage] = useState(''), [copied, setCopied] = useState(false), [origin, setOrigin] = useState('');
  const attempt = useRef<{ fingerprint: string; key: string } | null>(null);
  const scopeKey = `${scope.organizationId}/${scope.schoolId}`;

  const load = useCallback(async (signal?: AbortSignal) => {
    try { const next = await loadChatWidget(scope, signal); setRow(next); setDraft(draftOf(next)); setState('READY'); }
    catch (error) { if (signal?.aborted) return; setState(error instanceof ChatWidgetError && error.kind === 'DENIED' ? 'DENIED' : 'ERROR'); }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scopeKey]);
  useEffect(() => {
    const abort = new AbortController();
    setOrigin(window.location.origin); setState('LOADING'); setRow(null); setDraft(null); setMessage(''); attempt.current = null;
    void load(abort.signal);
    return () => abort.abort();
  }, [load]);

  async function save(newCode: boolean, event?: FormEvent) {
    event?.preventDefault();
    if (!row || !draft || busy) return;
    const input = { ...draft, newCode, expectedVersion: row.version };
    const fingerprint = JSON.stringify(input);
    if (attempt.current?.fingerprint !== fingerprint) attempt.current = { fingerprint, key: crypto.randomUUID() };
    setBusy(true); setMessage(''); setCopied(false);
    try {
      const out = await saveChatWidget(scope, input, attempt.current.key);
      attempt.current = null; setRow(out.record); setDraft(draftOf(out.record)); setMessage(copy.saved);
    } catch (error) {
      const kind = error instanceof ChatWidgetError ? error.kind : 'UNKNOWN';
      if (kind === 'STALE') { attempt.current = null; setMessage(copy.stale); await load(); }
      else setMessage(kind === 'INVALID' ? copy.invalid : kind === 'DENIED' ? copy.readOnly : copy.unavailable);
    } finally { setBusy(false); }
  }

  if (state === 'LOADING') return <p role="status" data-chat-widget="loading">{copy.loading}</p>;
  if (state === 'DENIED') return <p data-chat-widget="denied">{copy.denied}</p>;
  if (state === 'ERROR' || !row || !draft) return <p role="alert" data-chat-widget="error">{copy.unavailable} <button type="button" onClick={() => { setState('LOADING'); void load(); }}>↻</button></p>;
  const snippet = chatEmbedSnippet(origin, row.publicKey);
  const dirty = draft.enabled !== row.enabled || draft.heading.trim() !== row.heading || draft.greeting.trim() !== row.greeting || row.version === 0;
  return <section data-chat-widget="ready" aria-label={copy.title}>
    <p>{copy.intro}</p>
    <form onSubmit={e => void save(false, e)}>
      <fieldset disabled={busy || !row.canManage}>
        <label><input type="checkbox" checked={draft.enabled} onChange={e => setDraft({ ...draft, enabled: e.target.checked })} /> {copy.on}</label>
        <label>{copy.heading}<input maxLength={CHAT_WIDGET_LIMITS.headingMax} value={draft.heading} onChange={e => setDraft({ ...draft, heading: e.target.value })} /></label>
        <small>{copy.headingHint}</small>
        <label>{copy.greeting}<textarea rows={3} maxLength={CHAT_WIDGET_LIMITS.greetingMax} value={draft.greeting} onChange={e => setDraft({ ...draft, greeting: e.target.value })} /></label>
        <small>{copy.greetingHint}</small>
        <p><button type="submit" disabled={!dirty}>{busy ? copy.saving : copy.save}</button></p>
      </fieldset>
    </form>
    {!row.canManage && <p>{copy.readOnly}</p>}
    {message && <p role="status" data-chat-widget-message="">{message}</p>}
    {snippet && <div data-chat-widget-code="">
      <h3>{copy.codeTitle}</h3>
      <p>{copy.codeHelp}</p>
      <p><code data-testid="chat-embed-code">{snippet}</code></p>
      <p><button type="button" onClick={() => { void navigator.clipboard?.writeText(snippet).then(() => setCopied(true), () => setCopied(false)); }}>{copy.copy}</button>{copied ? ` ${copy.copied}` : null}</p>
      {!row.enabled && <p>{copy.offNote}</p>}
      {row.enabled && !row.live && <p>{copy.notLive}</p>}
      {row.canManage && <p><button type="button" disabled={busy} onClick={() => void save(true)}>{copy.newCode}</button> <small>{copy.newCodeHelp}</small></p>}
    </div>}
  </section>;
}
