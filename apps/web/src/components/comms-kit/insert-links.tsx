'use client';
import React, { useEffect, useRef, useState } from 'react';
import type { SchoolMediaLibrary } from '@hon/contracts';
import { MediaError, mediaApi, videoPageLink, type MediaApi } from '../school-media/http';
import { CheckoutError, checkoutApi, type CheckoutApi } from '../school-checkout/http';
import { checkoutPageLink, liveCheckoutLinks } from '../school-blasts/format';
import s from './comms.module.css';

/**
 * Insert video link and Insert checkout link for one-person texts and emails and for templates (MT1, frontend only; the
 * blast composer has had both since BL2a/BL3c). Each picker reads when it opens: the school's videos whose 720p copy is
 * done (marketing.media.read) and its Live checkout pages with a share link (school_checkout.manage). The choice goes in as
 * the same plain link blasts use, `<site>/v/<token>` or `<site>/checkout/<publicId>`; nothing is sent or saved here.
 */
export type InsertKind = 'VIDEO' | 'CHECKOUT';
export type InsertChoice = Readonly<{ id: string; title: string; url: string }>;
export type InsertRead = Readonly<{ state: 'LOADING' | 'DENIED' | 'UNAVAILABLE' } | { state: 'READY'; choices: readonly InsertChoice[] }>;
export type InsertScope = Readonly<{ organizationId: string; schoolId: string }>;
export type InsertApis = Readonly<{ media: Pick<MediaApi, 'library'>; checkout: Pick<CheckoutApi, 'pages' | 'links'> }>;

/** The videos that can be linked: READY, copy DONE and a page token, in library order. */
export function videoChoices(library: SchoolMediaLibrary, origin: string): InsertChoice[] {
  return library.assets.filter(a => a.kind === 'VIDEO' && a.state === 'READY' && a.copyState === 'DONE' && a.linkToken)
    .map(a => ({ id: a.assetId, title: a.title, url: videoPageLink(origin, a.linkToken!) }));
}

/** Reads one picker's choices. A refusal of access reads DENIED; anything else that fails reads UNAVAILABLE. */
export async function readInsertChoices(kind: InsertKind, scope: InsertScope, apis: InsertApis, origin: string, language: string,
  signal: AbortSignal, owned: () => boolean): Promise<InsertRead> {
  try {
    if (kind === 'VIDEO') return { state: 'READY', choices: videoChoices(await apis.media.library(scope, signal, owned), origin) };
    const [pages, links] = await Promise.all([apis.checkout.pages(scope, signal, owned), apis.checkout.links(scope, signal, owned)]);
    return { state: 'READY', choices: liveCheckoutLinks(pages, links, language).map(l => ({ id: l.pageId, title: l.title, url: checkoutPageLink(origin, l.publicId) })) };
  } catch (error) {
    const denied = (error instanceof MediaError || error instanceof CheckoutError) && (error.kind === 'DENIED' || error.kind === 'SESSION');
    return { state: denied ? 'DENIED' : 'UNAVAILABLE' };
  }
}

const COPY: Record<InsertKind, { button: string; title: string; none: string; denied: string; hint: string }> = {
  VIDEO: { button: 'Insert video link', title: 'Videos', none: 'No videos are ready yet. Add one in Marketing > Media.',
    denied: 'Your access does not include the school’s videos.', hint: 'Adds a link to the video’s page where your cursor is.' },
  CHECKOUT: { button: 'Insert checkout link', title: 'Checkout pages', none: 'No Live checkout pages yet. Publish one in Payments > Checkout pages.',
    denied: 'Your access does not include checkout pages.', hint: 'Adds a link to a Live checkout page where your cursor is.' },
};

/**
 * MT3 (0738): a personal checkout link. The message keeps `?c={{contact}}`; each person's own token is put in when it is
 * written for them (one-person sends by the composer, blasts and automations by the database). The page then greets them
 * partly hidden and their order lands on their contact. A person without an email gets the plain link.
 */
export const personalCheckoutLink = (url: string): string => `${url}?c={{contact}}`;
export const PERSONAL_COPY = { label: 'Personal link for each person', hint: 'Fills in their name and email on the page and puts the order on their contact.' };

/** The picker list for one kind. Pure so it can be shown in tests without a browser. */
export function InsertPicker({ kind, read, onPick, disabled = false, personal = false, onPersonal }: { kind: InsertKind; read: InsertRead; onPick: (url: string) => void;
  disabled?: boolean; personal?: boolean; onPersonal?: (on: boolean) => void }): React.ReactElement {
  const copy = COPY[kind];
  return <div className={s.stack} role="group" aria-label={copy.title} data-insert-picker={kind}>
    {read.state === 'LOADING' && <p className={s.muted} role="status">Loading…</p>}
    {read.state === 'DENIED' && <p className={s.muted}>{copy.denied}</p>}
    {read.state === 'UNAVAILABLE' && <p className={s.muted}>{`${copy.title} could not be loaded. Try again.`}</p>}
    {read.state === 'READY' && (read.choices.length === 0 ? <p className={s.muted}>{copy.none}</p>
      : <ul className={s.matches} aria-label={copy.title}>{read.choices.map(c => <li key={c.id}>
        <button type="button" className={s.row} disabled={disabled} data-insert-choice={c.id}
          onClick={() => onPick(kind === 'CHECKOUT' && personal ? personalCheckoutLink(c.url) : c.url)}><span className={s.rowName}>{c.title}</span></button></li>)}</ul>)}
    {kind === 'CHECKOUT' && onPersonal && <label className={s.muted}><input type="checkbox" checked={personal} disabled={disabled} data-insert-personal=""
      onChange={e => onPersonal(e.target.checked)} /> {PERSONAL_COPY.label}<br /><span>{PERSONAL_COPY.hint}</span></label>}
    <p className={s.muted}>{copy.hint}</p>
  </div>;
}

/**
 * The two Insert buttons. `onInsert` gets the plain link; the caller puts it where the cursor is (school-blasts `insertLink`).
 * The list is read again each time a picker opens, so a page published a moment ago shows up.
 */
export function InsertLinks({ scope, onInsert, disabled = false, apis = { media: mediaApi, checkout: checkoutApi }, language = 'en' }: {
  scope: InsertScope; onInsert: (url: string) => void; disabled?: boolean; apis?: InsertApis; language?: string }): React.ReactElement {
  const [open, setOpen] = useState<InsertKind | null>(null);
  const [read, setRead] = useState<InsertRead>({ state: 'LOADING' });
  const [personal, setPersonal] = useState(false);
  const live = useRef<AbortController | null>(null);
  useEffect(() => () => live.current?.abort(), []);
  function toggle(kind: InsertKind): void {
    if (disabled) return;
    live.current?.abort(); live.current = null;
    if (open === kind) { setOpen(null); return; }
    const controller = new AbortController(); live.current = controller;
    setOpen(kind); setRead({ state: 'LOADING' });
    const owned = () => live.current === controller && !controller.signal.aborted;
    void readInsertChoices(kind, scope, apis, globalThis.location?.origin ?? '', language, controller.signal, owned).then(next => { if (owned()) setRead(next); });
  }
  function pick(url: string): void { if (disabled) return; live.current?.abort(); live.current = null; setOpen(null); onInsert(url); }
  return <div className={s.stack} data-insert-links="">
    <span className={s.composerTools}>{(['VIDEO', 'CHECKOUT'] as const).map(kind =>
      <button key={kind} type="button" className={s.ghost} disabled={disabled} aria-expanded={open === kind} data-insert={kind} onClick={() => toggle(kind)}>{COPY[kind].button}</button>)}</span>
    {open && <InsertPicker kind={open} read={read} onPick={pick} disabled={disabled} personal={personal} onPersonal={setPersonal} />}
  </div>;
}
