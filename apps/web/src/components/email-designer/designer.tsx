'use client';
import React, { useEffect, useRef, useState } from 'react';
import {
  EMAIL_BLOCK_KINDS, EMAIL_DESIGN_LIMITS, emailButtonUrl, parseEmailBlocks, serializeEmailBlocks,
  type EmailBlock, type EmailBlockKind, type EmailDraftOption, type SchoolBlastMergeField, type SchoolBlastTag, type SchoolMediaAsset,
} from '@hon/contracts';
import { EmailAiBox } from './ai-draft';
import type { EmailDraftApi, EmailDraftScope } from './draft-http';
import type { CheckoutsRead, PicturesRead } from '../school-blasts/view';
import { emailDesignerCopy, type EmailDesignerCopy } from './copy';
import { EmailPreview } from './preview';
import styles from './email-designer.module.css';

/**
 * MT3 (0738): a checkout button may carry a personal link for each person. The link keeps `?c={{contact}}`, which the database
 * fills with each person's token when the blast is written for them (or drops for someone without an email); the page then
 * greets them and puts the order on their contact. The sender draws such a button only when it points at HON's own site.
 */
const CHECKOUT_BUTTON = /^(https:\/\/[^\s?#]+\/checkout\/[a-f0-9]{48})(\?c=\{\{contact\}\})?$/;
/** null when the link is not a checkout page link; else whether it is the personal one. */
export function checkoutButtonPersonal(url: string): boolean | null {
  const m = CHECKOUT_BUTTON.exec(url);
  return m ? m[2] !== undefined : null;
}
/** The same checkout link with the personal marker on or off. Any other link is returned unchanged. */
export function withPersonalCheckout(url: string, on: boolean): string {
  const m = CHECKOUT_BUTTON.exec(url);
  return m ? on ? `${m[1]}?c={{contact}}` : m[1]! : url;
}

/**
 * Email designer M1 (/mnt/project-files/email-designer/SPEC.md). The email body as blocks: heading, text, picture, video,
 * button and divider. The blocks are only a view of the body text (packages/contracts/src/email-design.ts): every change is
 * written back as body text through onBody, so saving, sending and every server check stay exactly as for any blast.
 * A picture or video block waiting for its choice lives only here until one is chosen. M2 (0731): "Describe your email" fills
 * the subject and blocks from one of Marcus's options; his picture and video notes and button words wait here for the person
 * to choose the real picture, video and link.
 */
type Draft =
  | { kind: 'HEADING'; text: string } | { kind: 'TEXT'; text: string } | { kind: 'PICTURE'; assetId: string; note?: string } | { kind: 'VIDEO'; assetId: string; note?: string }
  | { kind: 'BUTTON'; label: string; url: string } | { kind: 'DIVIDER' };
type Row = { key: number; block: Draft };
/** Where a merge tag goes: the text field the person was last in. */
type Caret = { key: number; field: 'text' | 'label'; start: number; end: number };

export type EmailDesignerProps = Readonly<{
  language: string; body: string; subject: string; locked: boolean;
  pictures: PicturesRead | undefined; checkouts: CheckoutsRead | undefined; checkoutsOpen: boolean;
  onBody: (body: string) => void; onOpenCheckouts: () => void; checkoutLink: (publicId: string) => string;
  /** The composer's "Insert tag" buttons call this; false when no block field was focused yet. */
  tagSink?: React.MutableRefObject<((field: SchoolBlastTag) => boolean) | null>;
  /** "Describe your email" (0731): shown only when given. Using an option also sets the subject through onSubject. */
  ai?: Readonly<{ api: EmailDraftApi; scope: EmailDraftScope }> | undefined;
  onSubject?: (subject: string) => void;
}>;

const blank = (kind: EmailBlockKind): Draft => kind === 'HEADING' ? { kind, text: '' } : kind === 'TEXT' ? { kind, text: '' }
  : kind === 'PICTURE' ? { kind, assetId: '' } : kind === 'VIDEO' ? { kind, assetId: '' } : kind === 'BUTTON' ? { kind, label: '', url: '' } : { kind: 'DIVIDER' };
/** One of Marcus's blocks as a designer block: notes stay beside an empty picture or video, a button gets its words only. */
export const draftBlock = (b: EmailDraftOption['blocks'][number]): Draft =>
  b.kind === 'HEADING' || b.kind === 'TEXT' ? { kind: b.kind, text: b.text } : b.kind === 'PICTURE' || b.kind === 'VIDEO' ? { kind: b.kind, assetId: '', note: b.text }
    : b.kind === 'BUTTON' ? { kind: 'BUTTON', label: b.text, url: '' } : { kind: 'DIVIDER' };
const complete = (rows: readonly Row[]): EmailBlock[] =>
  rows.map(r => r.block).filter(b => !((b.kind === 'PICTURE' || b.kind === 'VIDEO') && !b.assetId)) as EmailBlock[];

export function EmailDesigner(p: EmailDesignerProps): React.ReactElement {
  const c = emailDesignerCopy(p.language);
  const next = useRef(0);
  const rowsOf = (body: string): Row[] => parseEmailBlocks(body).map(block => ({ key: next.current++, block: { ...block } as Draft }));
  const [rows, setRows] = useState<Row[]>(() => rowsOf(p.body));
  const emitted = useRef(p.body);
  const caret = useRef<Caret | null>(null);
  const [picking, setPicking] = useState<number | null>(null);
  const [checkoutFor, setCheckoutFor] = useState<number | null>(null);

  // A body changed elsewhere (an AI option, the plain text view, a reopened draft) is read again.
  useEffect(() => { if (p.body !== emitted.current) { emitted.current = p.body; setRows(rowsOf(p.body)); } }, [p.body]);

  const commit = (nextRows: Row[]) => {
    setRows(nextRows);
    const body = serializeEmailBlocks(complete(nextRows));
    emitted.current = body;
    if (body !== p.body) p.onBody(body);
  };
  const update = (key: number, block: Draft) => commit(rows.map(r => r.key === key ? { key, block } : r));
  const move = (index: number, by: -1 | 1) => { const to = index + by; if (to < 0 || to >= rows.length) return; const out = [...rows]; [out[index], out[to]] = [out[to]!, out[index]!]; commit(out); };
  const useOption = (option: EmailDraftOption) => {
    setPicking(null); setCheckoutFor(null); caret.current = null;
    commit(option.blocks.map(b => ({ key: next.current++, block: draftBlock(b) })));
    p.onSubject?.(option.subject);
  };
  const add = (kind: EmailBlockKind) => {
    const key = next.current++;
    commit([...rows, { key, block: blank(kind) }]);
    if (kind === 'PICTURE' || kind === 'VIDEO') setPicking(key);
  };

  if (p.tagSink) p.tagSink.current = (field) => {
    const at = caret.current, row = at ? rows.find(r => r.key === at.key) : undefined;
    if (!at || !row) return false;
    const tag = `{{${field}}}`;
    const put = (text: string) => text.slice(0, at.start) + tag + text.slice(at.end);
    const b = row.block;
    if ((b.kind === 'TEXT' || b.kind === 'HEADING') && at.field === 'text') update(row.key, { ...b, text: put(b.text) });
    else if (b.kind === 'BUTTON' && at.field === 'label') update(row.key, { ...b, label: put(b.label) });
    else return false;
    caret.current = { ...at, start: at.start + tag.length, end: at.start + tag.length };
    return true;
  };
  const track = (key: number, field: Caret['field']) => (e: React.SyntheticEvent<HTMLInputElement | HTMLTextAreaElement>) => {
    const el = e.currentTarget; caret.current = { key, field, start: el.selectionStart ?? el.value.length, end: el.selectionEnd ?? el.value.length };
  };

  const library = p.pictures?.state === 'READY' ? p.pictures.assets : [];
  const byId = new Map(library.map(a => [a.assetId, a]));
  return <div className={styles.designer} data-testid="email-designer">
    <section className={styles.blocks} aria-label={c.blocksTitle}>
      {p.ai ? <EmailAiBox api={p.ai.api} scope={p.ai.scope} language={p.language} c={c} locked={p.locked} onUse={useOption}/> : null}
      {rows.length === 0 ? <p className={styles.meta}>{c.empty}</p> : null}
      <ol className={styles.list}>{rows.map((row, index) => <li key={row.key} className={styles.block} data-block={row.block.kind}>
        <div className={styles.blockHead}>
          <strong>{c.kinds[row.block.kind]}</strong>
          <span className={styles.tools}>
            <button type="button" className={styles.small} disabled={p.locked || index === 0} aria-label={`${c.moveUp}: ${c.kinds[row.block.kind]}`} onClick={() => move(index, -1)} data-move-up={index}>↑</button>
            <button type="button" className={styles.small} disabled={p.locked || index === rows.length - 1} aria-label={`${c.moveDown}: ${c.kinds[row.block.kind]}`} onClick={() => move(index, 1)} data-move-down={index}>↓</button>
            <button type="button" className={styles.small} disabled={p.locked} onClick={() => commit(rows.filter(r => r.key !== row.key))} data-remove-block={index}>{c.remove}</button>
          </span>
        </div>
        <BlockFields c={c} p={p} row={row} byId={byId} library={library} picking={picking === row.key} checkoutOpen={checkoutFor === row.key}
          onBlock={(b) => update(row.key, b)} track={track} onPick={(open) => setPicking(open ? row.key : null)}
          onCheckout={(open) => { setCheckoutFor(open ? row.key : null); if (open && !p.checkoutsOpen) p.onOpenCheckouts(); }}/>
      </li>)}</ol>
      <div className={styles.add} role="group" aria-label={c.add}>
        <span className={styles.meta}>{c.add}:</span>
        {EMAIL_BLOCK_KINDS.map(kind => <button key={kind} type="button" className={styles.small} disabled={p.locked} onClick={() => add(kind)} data-add-block={kind}>+ {c.kinds[kind]}</button>)}
      </div>
    </section>
    <section className={styles.previewWrap} aria-label={c.previewTitle}>
      <strong>{c.previewTitle}</strong>
      <EmailPreview c={c} subject={p.subject} blocks={rows.map(r => r.block as EmailBlock & { note?: string })} assets={byId}/>
      <span className={styles.meta}>{c.previewNote}</span>
    </section>
  </div>;
}

function BlockFields({ c, p, row, byId, library, picking, checkoutOpen, onBlock, track, onPick, onCheckout }: {
  c: EmailDesignerCopy; p: EmailDesignerProps; row: Row; byId: ReadonlyMap<string, SchoolMediaAsset>; library: readonly SchoolMediaAsset[];
  picking: boolean; checkoutOpen: boolean; onBlock: (b: Draft) => void;
  track: (key: number, field: Caret['field']) => (e: React.SyntheticEvent<HTMLInputElement | HTMLTextAreaElement>) => void;
  onPick: (open: boolean) => void; onCheckout: (open: boolean) => void;
}): React.ReactElement | null {
  const b = row.block;
  switch (b.kind) {
    case 'HEADING': return <label className={styles.field}>{c.headingField}
      <input value={b.text} maxLength={EMAIL_DESIGN_LIMITS.heading} disabled={p.locked} onChange={(e) => onBlock({ ...b, text: e.target.value })}
        onSelect={track(row.key, 'text')} onFocus={track(row.key, 'text')} data-block-field="heading"/></label>;
    case 'TEXT': return <label className={styles.field}>{c.textField}
      <textarea rows={4} value={b.text} disabled={p.locked} onChange={(e) => onBlock({ ...b, text: e.target.value })}
        onSelect={track(row.key, 'text')} onFocus={track(row.key, 'text')} data-block-field="text"/></label>;
    case 'DIVIDER': return null;
    case 'BUTTON': {
      const bad = b.url.trim() !== '' && emailButtonUrl(b.url) === null;
      const read = p.checkouts ?? null;
      const personal = checkoutButtonPersonal(b.url);
      return <div className={styles.fields}>
        <label className={styles.field}>{c.labelField}
          <input value={b.label} maxLength={EMAIL_DESIGN_LIMITS.buttonLabel} disabled={p.locked} onChange={(e) => onBlock({ ...b, label: e.target.value })}
            onSelect={track(row.key, 'label')} onFocus={track(row.key, 'label')} data-block-field="label"/></label>
        <label className={styles.field}>{c.linkField}
          <input type="url" inputMode="url" value={b.url} maxLength={EMAIL_DESIGN_LIMITS.buttonUrl} disabled={p.locked} aria-invalid={bad || undefined}
            onChange={(e) => onBlock({ ...b, url: e.target.value })} data-block-field="url"/>
          <span className={bad ? styles.warn : styles.meta}>{bad ? c.linkBad : c.linkHint}</span></label>
        <div><button type="button" className={styles.small} disabled={p.locked} aria-expanded={checkoutOpen} onClick={() => onCheckout(!checkoutOpen)} data-use-checkout="">{c.useCheckout}</button></div>
        {personal !== null ? <label className={styles.meta}><input type="checkbox" checked={personal} disabled={p.locked}
          onChange={(e) => onBlock({ ...b, url: withPersonalCheckout(b.url, e.target.checked) })} data-button-personal=""/> {c.personalLink}<br/>
          <span>{c.personalLinkHint}</span></label> : null}
        {checkoutOpen ? read?.state === 'READY' ? read.pages.length
          ? <ul className={styles.picker}>{read.pages.map(page => <li key={page.pageId}><button type="button" className={styles.pick} disabled={p.locked}
            onClick={() => { onBlock({ ...b, label: b.label || page.title.slice(0, EMAIL_DESIGN_LIMITS.buttonLabel), url: withPersonalCheckout(p.checkoutLink(page.publicId), personal === true) }); onCheckout(false); }}
            data-pick-checkout={page.pageId}>{page.title}</button></li>)}</ul>
          : <p className={styles.meta}>{c.noCheckouts}</p>
          : <p className={styles.meta}>{read?.state === 'DENIED' ? c.checkoutsDenied : read?.state === 'UNAVAILABLE' ? c.checkoutsUnavailable : c.reading}</p> : null}
      </div>;
    }
    case 'PICTURE': case 'VIDEO': {
      const video = b.kind === 'VIDEO';
      const choices = library.filter(a => video ? a.kind === 'VIDEO' && a.state === 'READY' && a.copyState === 'DONE' && a.linkToken : a.kind === 'IMAGE' && a.state === 'READY' && a.linkToken);
      const chosen = b.assetId ? byId.get(b.assetId) : undefined;
      const read = p.pictures ?? null;
      return <div className={styles.fields}>
        {chosen?.linkToken ? <span className={styles.chosen}><img className={styles.thumb} src={video ? `/m/${chosen.linkToken}/poster` : `/m/${chosen.linkToken}`} alt="" referrerPolicy="no-referrer" loading="lazy"/>{chosen.title}</span>
          : <span className={styles.warn}>{video ? c.missingVideo : c.missingPicture}</span>}
        {!chosen && b.note ? <span className={styles.meta} data-block-note="">{c.ai.suggests} {b.note}</span> : null}
        {video ? <span className={styles.meta}>{c.videoNote}</span> : null}
        <div><button type="button" className={styles.small} disabled={p.locked} aria-expanded={picking} onClick={() => onPick(!picking)} data-pick-media={b.kind}>{video ? c.pickVideo : c.pickPicture}</button></div>
        {picking ? read?.state === 'READY' ? choices.length
          ? <ul className={styles.picker}>{choices.map(a => <li key={a.assetId}><button type="button" className={styles.pick} disabled={p.locked} aria-pressed={a.assetId === b.assetId}
            onClick={() => { onBlock({ kind: b.kind, assetId: a.assetId, ...(b.note ? { note: b.note } : {}) }); onPick(false); }} data-pick-asset={a.assetId}>
            <img className={styles.thumb} src={video ? `/m/${a.linkToken}/poster` : `/m/${a.linkToken}`} alt="" referrerPolicy="no-referrer" loading="lazy"/><span>{a.title}</span></button></li>)}</ul>
          : <p className={styles.meta}>{video ? c.noVideos : c.noPictures}</p>
          : <p className={styles.meta}>{read?.state === 'DENIED' ? c.libraryDenied : read?.state === 'UNAVAILABLE' ? c.libraryUnavailable : c.reading}</p> : null}
      </div>;
    }
  }
}
