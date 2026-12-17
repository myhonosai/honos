'use client';
import React, { useEffect, useId, useMemo, useState } from 'react';
import type { SchoolContactRow } from '@hon/contracts';
import type { PeopleScope } from './http';
import { endBadge } from './contacts-list';
import { contactsText, type ContactsKey } from './contacts-copy';
import { tableText, type TableKey } from './contacts-table-copy';
import { csvOf, rowPlanLabel } from './plan-label';
import { TagError, bulkTag, tagOk, type TagsApi } from './tags-http';
import styles from './people.module.css';
import own from './contacts-table.module.css';

export type ContactTags = Readonly<{ scope: PeopleScope; api: TagsApi }>;
type TagRead = Readonly<{ state: 'NONE' | 'DENIED' }> | Readonly<{ state: 'READY'; tags: ReadonlyMap<string, readonly string[]> }>;
type Bulk = Readonly<{ state: 'IDLE' }> | Readonly<{ state: 'WORKING'; done: number; total: number }> | Readonly<{ state: 'DONE'; text: string; tone: 'ok' | 'blocked' }>;

/** The CSV of the chosen rows, from what the page already shows (no new read; nothing is sent). */
export function contactsCsv(language: string, rows: readonly SchoolContactRow[], tags: ReadonlyMap<string, readonly string[]> | null): string {
  const h = (k: TableKey) => tableText(language, k);
  const head = [h('colName'), h('colType'), h('colPlan'), h('colBelt'), h('colEnds'), ...(tags ? [h('colTags')] : []), h('colEmail'), h('colPhone')];
  return csvOf([head, ...rows.map(r => [`${r.givenName} ${r.familyName}`, contactsText(language, `row${r.segment}` as ContactsKey), rowPlanLabel(r) ?? '',
    r.ranks.map(x => x.rank).join('; '), r.membershipEndsAt ? r.membershipEndsAt.slice(0, 10) : '',
    ...(tags ? [(tags.get(r.personId.toLowerCase()) ?? []).join('; ')] : []), r.email ?? '', r.phoneE164 ?? ''])]);
}
export function download(name: string, text: string): void {
  try {
    const url = URL.createObjectURL(new Blob([`﻿${text}`], { type: 'text/csv;charset=utf-8' }));
    const a = document.createElement('a'); a.href = url; a.download = name; a.rel = 'noopener';
    document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 0);
  } catch { /* a blocked download leaves the page as it was */ }
}

/** Contacts as a table: a checkbox per row, select all shown, and Add tag / Remove tag / Export CSV for the chosen rows. */
export function ContactsTable({ language, rows, selectedId, noEmail, noPhone, onOpen, tags, onTagsChanged }: {
  language: string; rows: readonly SchoolContactRow[]; selectedId: string | null; noEmail: string; noPhone: string;
  onOpen?: ((personId: string) => void) | undefined; tags?: ContactTags | undefined; onTagsChanged?: (() => void) | undefined }): React.ReactElement {
  const t = (k: TableKey, v?: Readonly<Record<string, string | number>>) => tableText(language, k, v);
  const c = (k: ContactsKey, v?: Readonly<Record<string, string | number>>) => contactsText(language, k, v);
  const base = useId();
  const [chosen, setChosen] = useState<ReadonlySet<string>>(new Set());
  const [read, setRead] = useState<TagRead>({ state: 'NONE' });
  const [tag, setTag] = useState('');
  const [bulk, setBulk] = useState<Bulk>({ state: 'IDLE' });
  const ids = useMemo(() => rows.map(r => r.personId.toLowerCase()), [rows]);
  const key = ids.join(',');
  // The shown rows' tags in one read; a role without tags hides the column. A newer row set retires the older read.
  useEffect(() => {
    if (!tags || !ids.length) { setRead({ state: 'NONE' }); return; }
    const control = new AbortController();
    tags.api.lookup(tags.scope, ids, control.signal).then(
      map => { if (!control.signal.aborted) setRead({ state: 'READY', tags: map }); },
      error => { if (!control.signal.aborted) setRead({ state: error instanceof TagError && error.kind === 'DENIED' ? 'DENIED' : 'NONE' }); });
    return () => control.abort();
  }, [tags?.scope.organizationId, tags?.scope.schoolId, tags?.api, key]); // eslint-disable-line react-hooks/exhaustive-deps
  // A selection only ever names rows on screen (a new search or filter drops the rest).
  useEffect(() => { setChosen(prior => { const next = new Set([...prior].filter(id => ids.includes(id))); return next.size === prior.size ? prior : next; }); }, [key]); // eslint-disable-line react-hooks/exhaustive-deps

  const shownTags = read.state === 'READY' ? read.tags : null;
  const all = ids.length > 0 && ids.every(id => chosen.has(id));
  const some = chosen.size > 0 && !all;
  const busy = bulk.state === 'WORKING';
  const toggle = (id: string) => setChosen(prior => { const next = new Set(prior); if (next.has(id)) next.delete(id); else next.add(id); return next; });
  const picked = rows.filter(r => chosen.has(r.personId.toLowerCase()));
  const runTag = async (add: boolean) => {
    if (!tags || busy || !picked.length) return;
    if (!tagOk(tag)) { setBulk({ state: 'DONE', tone: 'blocked', text: t('tagBad') }); return; }
    const name = tag.trim();
    setBulk({ state: 'WORKING', done: 0, total: picked.length });
    const result = await bulkTag(tags.api, tags.scope, picked.map(r => r.personId), name, add, done => setBulk({ state: 'WORKING', done, total: picked.length }));
    setRead(prior => {
      if (prior.state !== 'READY') return prior;
      const next = new Map(prior.tags); for (const [id, list] of result.tags) next.set(id, list); return { state: 'READY', tags: next };
    });
    setBulk({ state: 'DONE', tone: result.denied || result.failed ? 'blocked' : 'ok', text: result.denied ? t('tagDenied')
      : t('tagDone', { verb: t(add ? 'verbAdd' : 'verbRemove'), tag: name, changed: result.changed, same: result.same, failed: result.failed }) });
    if (result.changed) onTagsChanged?.();
  };

  return <div className={own.wrap}>
    {chosen.size ? <div className={own.bulk} role="region" aria-label={t('selected', { n: chosen.size })} data-testid="contacts-bulk">
      <strong>{t('selected', { n: chosen.size })}</strong>
      {tags && read.state !== 'DENIED' ? <>
        <label className={styles.hidden} htmlFor={`${base}-tag`}>{t('tagLabel')}</label>
        <input id={`${base}-tag`} className={own.tagInput} value={tag} maxLength={40} placeholder={t('tagLabel')} disabled={busy} list={`${base}-tags`}
          aria-describedby={`${base}-tag-hint`} onChange={e => setTag(e.currentTarget.value)}/>
        <datalist id={`${base}-tags`}>{[...new Set([...(shownTags?.values() ?? [])].flat())].sort().map(x => <option key={x} value={x}/>)}</datalist>
        <button type="button" className={styles.secondary} disabled={busy || !tag.trim()} onClick={() => void runTag(true)} data-testid="bulk-add-tag">{t('addTag')}</button>
        <button type="button" className={styles.secondary} disabled={busy || !tag.trim()} onClick={() => void runTag(false)} data-testid="bulk-remove-tag">{t('removeTag')}</button>
      </> : null}
      <button type="button" className={styles.secondary} disabled={busy} data-testid="bulk-export"
        onClick={() => download('contacts.csv', contactsCsv(language, picked, shownTags))}>{t('exportCsv')}</button>
      <button type="button" className={styles.secondary} disabled={busy} onClick={() => { setChosen(new Set()); setBulk({ state: 'IDLE' }); }}>{t('clearSelection')}</button>
      {tags && read.state !== 'DENIED' ? <small id={`${base}-tag-hint`} className={styles.meta}>{t('tagHint')}</small> : null}
    </div> : null}
    {bulk.state === 'WORKING' ? <p className={styles.meta} role="status">{t('working', { done: bulk.done, total: bulk.total })}</p> : null}
    {bulk.state === 'DONE' ? <p className={own.result} data-tone={bulk.tone} role="status" data-testid="bulk-result">{bulk.text}</p> : null}
    <div className={own.scroll}>
      <table className={own.table} data-testid="contacts-table">
        <thead><tr>
          <th scope="col" className={own.check}><input type="checkbox" aria-label={t('selectAll')} checked={all} disabled={busy}
            ref={el => { if (el) el.indeterminate = some; }} onChange={() => setChosen(all ? new Set() : new Set(ids))} data-testid="select-all"/></th>
          <th scope="col">{t('colName')}</th><th scope="col">{t('colType')}</th><th scope="col">{t('colPlan')}</th>
          <th scope="col" className={own.wide}>{t('colBelt')}</th><th scope="col" className={own.wide}>{t('colEnds')}</th>
          {shownTags ? <th scope="col" className={own.wide}>{t('colTags')}</th> : null}
          <th scope="col" className={own.wider}>{t('colEmail')}</th><th scope="col" className={own.wider}>{t('colPhone')}</th>
        </tr></thead>
        <tbody>{rows.map(p => {
          const id = p.personId.toLowerCase(), name = `${p.givenName} ${p.familyName}`, badge = endBadge(language, p.membershipEndsAt);
          const plan = rowPlanLabel(p);
          return <tr key={p.personId} aria-current={selectedId && selectedId.toLowerCase() === id ? 'true' : undefined} data-segment={p.segment} data-testid="contact-row">
            <td className={own.check}><input type="checkbox" aria-label={t('selectOne', { name })} checked={chosen.has(id)} disabled={busy} onChange={() => toggle(id)}/></td>
            <th scope="row"><button type="button" className={own.name} onClick={() => onOpen?.(p.personId)}>{name}</button>
              {p.age !== null ? <span className={own.sub}>{c('rowAge', { n: p.age })}</span> : null}</th>
            <td><span className={styles.segment} data-segment={p.segment}>{c(`row${p.segment}` as ContactsKey)}</span>
              {p.membershipState === 'PAUSED' || p.membershipState === 'CANCELLING'
                ? <span className={own.state} data-state={p.membershipState}>{c(`state${p.membershipState}` as ContactsKey)}</span> : null}</td>
            <td>{plan ?? (p.segment === 'STUDENT' ? t('planMissing') : <span className={own.sub}>—</span>)}</td>
            <td className={own.wide}>{p.ranks.length ? p.ranks.map((r, i) => <span key={`${r.rank}-${i}`} className={styles.rank}>
              <span className={styles.swatch} style={r.color ? { background: r.color } : undefined} aria-hidden="true"/>{r.rank}</span>) : <span className={own.sub}>—</span>}</td>
            <td className={own.wide}>{badge ? <span className={styles.ends} data-tone={badge.tone}>{badge.text}</span> : <span className={own.sub}>—</span>}</td>
            {shownTags ? <td className={own.wide}>{(shownTags.get(id) ?? []).map(x => <span key={x} className={own.tag}>{x}</span>)}</td> : null}
            <td className={own.wider}>{p.email ?? <span className={own.sub}>{noEmail}</span>}</td>
            <td className={own.wider}>{p.phoneE164 ?? <span className={own.sub}>{noPhone}</span>}</td>
          </tr>;
        })}</tbody>
      </table>
    </div>
  </div>;
}
