'use client';
import { useEffect, useRef } from 'react';
import type { ConversationRow, SocialConversation } from '@hon/contracts';

/** How often the inbox reads again on its own while the tab is in view. */
export const LIVE_INTERVAL_MS = 15_000;

type VisibilityDocument = Pick<Document, 'visibilityState' | 'addEventListener' | 'removeEventListener'>;
/**
 * Runs `run` every `interval` while the tab is visible, and once at once when the tab comes back into view. Nothing runs
 * while the tab is hidden, so a background tab costs no reads. Returns the stop function.
 */
export function startLiveRefresh(run: () => void, interval: number, doc: VisibilityDocument): () => void {
  let timer: ReturnType<typeof setInterval> | null = null;
  const visible = () => doc.visibilityState === 'visible';
  const stop = () => { if (timer) { clearInterval(timer); timer = null; } };
  const start = () => { stop(); if (visible()) timer = setInterval(run, interval); };
  const onVisibility = () => { if (visible()) { run(); start(); } else stop(); };
  start();
  doc.addEventListener('visibilitychange', onVisibility);
  return () => { stop(); doc.removeEventListener('visibilitychange', onVisibility); };
}
/** The inbox's live update while `enabled` (a school is shown, not hidden by the privacy screen, not denied). */
export function useLiveRefresh(run: () => void, enabled: boolean, interval = LIVE_INTERVAL_MS): void {
  const latest = useRef(run);
  latest.current = run;
  useEffect(() => {
    if (!enabled || typeof document === 'undefined') return;
    return startLiveRefresh(() => latest.current(), interval, document);
  }, [enabled, interval]);
}

const at = (iso: string) => Date.parse(iso);
/**
 * Folds a fresh first page into what is on screen. A complete page replaces the list; otherwise rows the person paged
 * in that are older than the fresh page are kept, so a live update never throws away "Show more".
 */
export function mergeLive<T>(fresh: readonly T[], shown: readonly T[], idOf: (row: T) => string, timeOf: (row: T) => string, complete: boolean): T[] {
  if (complete || fresh.length === 0) return complete ? [...fresh] : [...shown];
  const seen = new Set(fresh.map(idOf));
  const oldest = Math.min(...fresh.map(r => at(timeOf(r))));
  return [...fresh, ...shown.filter(r => !seen.has(idOf(r)) && at(timeOf(r)) < oldest)];
}

export type InboxChannel = 'ALL' | 'SMS' | 'FACEBOOK' | 'INSTAGRAM';
export type InboxItem = { kind: 'SMS'; id: string; at: string; row: ConversationRow } | { kind: 'SOCIAL'; id: string; at: string; row: SocialConversation };

/** Name, page name or preview contains the search (any case). Social search runs on the rows already loaded. */
export function socialMatches(row: SocialConversation, search: string): boolean {
  const q = search.trim().toLocaleLowerCase();
  return !q || [row.participantName, row.accountName, row.preview ?? ''].some(v => v.toLocaleLowerCase().includes(q));
}
/** One list, newest activity first. Texts only under Texts; one platform only under Facebook or Instagram. */
export function mergeInbox(texts: readonly ConversationRow[], social: readonly SocialConversation[], channel: InboxChannel, search = ''): InboxItem[] {
  const items: InboxItem[] = [];
  if (channel === 'ALL' || channel === 'SMS') for (const row of texts) items.push({ kind: 'SMS', id: row.conversationId, at: row.lastMessageAt, row });
  if (channel !== 'SMS') for (const row of social) if ((channel === 'ALL' || row.platform === channel) && socialMatches(row, search)) items.push({ kind: 'SOCIAL', id: row.conversationId, at: row.lastMessageAt, row });
  return items.sort((a, b) => at(b.at) - at(a.at) || (a.id < b.id ? -1 : 1));
}
