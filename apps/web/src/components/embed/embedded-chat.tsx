'use client';
import React, { useCallback, useEffect, useState } from 'react';
import type { ChatWidgetFace } from '@hon/contracts';
import { SiteChat } from '../school-site/site-chat';
import { readChatWidgetFace } from '../school-site/site-chat-client';
import styles from './embed.module.css';

export type ChatFrameState = 'closed' | 'open' | 'off';
const FACE_RECHECK = 60_000;

/**
 * The next face to show: only a verified 'unavailable' or 'invalid' from HON hides the bubble. No answer (null: a network
 * blip) keeps what is shown, so a visitor mid-chat never loses the panel or their draft; an unchanged answer keeps the
 * same object (no re-render). With no face yet and no answer, the frame stays hidden.
 */
export function keepFace(prev: ChatWidgetFace | null, next: ChatWidgetFace | null): ChatWidgetFace | null {
  if (next === null) return prev;
  return prev && JSON.stringify(prev) === JSON.stringify(next) ? prev : next;
}

/** Tells embed.js on the outside page how big the corner frame should be. Only a state word is sent, never chat text. */
export function reportChatState(state: ChatFrameState, target: Pick<Window, 'postMessage'> | null = typeof window !== 'undefined' && window.parent !== window ? window.parent : null): void {
  try { target?.postMessage({ type: 'hon-chat-size', state }, '*'); } catch { /* not in a frame */ }
}

/**
 * 0781: the bubble for one code. Asks HON what the bubble shows; while the bubble is off, unknown or the school is not
 * live, nothing is shown and the corner frame stays hidden.
 */
export function EmbeddedChat({ chatKey }: { chatKey: string }): React.ReactElement | null {
  const [face, setFace] = useState<ChatWidgetFace | null>(null);
  useEffect(() => {
    const abort = new AbortController();
    const check = () => { void readChatWidgetFace(chatKey, abort.signal).then(out => { if (!abort.signal.aborted) setFace(prev => keepFace(prev, out)); }); };
    check();
    // A bubble the school turns off (or a school that stops being live) disappears within a minute, while the page is visible.
    const timer = window.setInterval(() => { if (document.visibilityState !== 'hidden') check(); }, FACE_RECHECK);
    return () => { abort.abort(); window.clearInterval(timer); };
  }, [chatKey]);
  useEffect(() => { if (face && face.result !== 'ok') reportChatState('off'); }, [face]);
  const onOpenChange = useCallback((open: boolean) => reportChatState(open ? 'open' : 'closed'), []);
  if (!face || face.result !== 'ok') return null;
  return <div className={styles.chatFrame} data-embed-chat="">
    <style>{'html,body{background:transparent!important}'}</style>
    <SiteChat widget={chatKey} schoolName={face.schoolName} heading={face.heading} greeting={face.greeting} onOpenChange={onOpenChange} />
  </div>;
}
