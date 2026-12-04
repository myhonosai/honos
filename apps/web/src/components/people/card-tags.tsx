'use client';
import React, { useEffect, useId, useState } from 'react';
import type { PersonContactTag } from '@hon/contracts';
import { onShellPrivacyEvent } from '../school-shell/privacy';
import type { PeopleScope } from './http';
import { Fold } from './fold';
import { tableText, type TableKey } from './contacts-table-copy';
import { TagError, tagOk, tagsApi, type TagsApi } from './tags-http';
import styles from './people.module.css';
import own from './contacts-table.module.css';

export type CardTagsState = Readonly<{ state: 'LOADING' | 'DENIED' | 'UNAVAILABLE' }> | Readonly<{ state: 'READY'; tags: readonly PersonContactTag[] }>;

/** Pure view: the contact's tags, a remove button on each and an Add box (shown only when onAdd is given). */
export function CardTagsView({ language, state, busy, error, onAdd, onRemove }: { language: string; state: CardTagsState; busy?: boolean; error?: string | null;
  onAdd?: ((tag: string) => void) | undefined; onRemove?: ((tag: string) => void) | undefined }): React.ReactElement {
  const t = (k: TableKey, v?: Readonly<Record<string, string>>) => tableText(language, k, v);
  const base = useId();
  const [draft, setDraft] = useState('');
  const count = state.state === 'READY' ? state.tags.length : undefined;
  return <Fold id="overview-tags" title={t('tagsTitle')} count={count} testId="card-tags">
    {state.state === 'LOADING' ? <p className={styles.meta} role="status">…</p> : null}
    {state.state === 'DENIED' ? <p className={styles.meta} role="note">{t('tagsDenied')}</p> : null}
    {state.state === 'UNAVAILABLE' ? <p className={styles.meta} role="status">{t('tagsUnavailable')}</p> : null}
    {state.state === 'READY' ? <>
      {state.tags.length ? <ul className={own.tagList}>{state.tags.map(tag => <li key={tag.tagKey}>
        <span className={own.tag} title={tag.addedSource === 'AUTOMATION' ? t('tagByAutomation') : undefined}>{tag.tag}
          {onRemove ? <button type="button" className={own.tagX} aria-label={t('tagRemove', { tag: tag.tag })} disabled={busy} onClick={() => onRemove(tag.tag)}>×</button> : null}
        </span></li>)}</ul> : <p className={styles.meta}>{t('tagsNone')}</p>}
      {onAdd ? <form className={own.tagForm} onSubmit={e => { e.preventDefault(); if (tagOk(draft)) { onAdd(draft.trim()); setDraft(''); } }}>
        <label className={styles.hidden} htmlFor={`${base}-add`}>{t('tagLabel')}</label>
        <input id={`${base}-add`} className={own.tagInput} value={draft} maxLength={40} placeholder={t('tagLabel')} disabled={busy}
          aria-invalid={draft.trim() !== '' && !tagOk(draft) ? true : undefined} onChange={e => setDraft(e.currentTarget.value)}/>
        <button type="submit" className={styles.secondary} disabled={busy || !tagOk(draft)}>{t('tagAdd')}</button>
      </form> : null}
      {onAdd && draft.trim() !== '' && !tagOk(draft) ? <p className={styles.meta} role="alert">{t('tagBad')}</p> : null}
      {error ? <p className={own.result} data-tone="blocked" role="status">{error}</p> : null}
    </> : null}
  </Fold>;
}

/** This contact's tags (0416): its own read; add and remove go through the existing commands, which re-check the permission. */
export function CardTags({ language, scope, personId, api = tagsApi, onChanged }: { language: string; scope: PeopleScope; personId: string; api?: TagsApi;
  onChanged?: (() => void) | undefined }): React.ReactElement | null {
  const [state, setState] = useState<CardTagsState>({ state: 'LOADING' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [canManage, setCanManage] = useState(true);
  useEffect(() => {
    const control = new AbortController();
    const stop = onShellPrivacyEvent(() => control.abort());
    api.person(scope, personId, control.signal).then(
      read => { if (!control.signal.aborted) setState({ state: 'READY', tags: read.tags }); },
      e => { if (!control.signal.aborted) setState({ state: e instanceof TagError && e.kind === 'DENIED' ? 'DENIED' : 'UNAVAILABLE' }); });
    return () => { control.abort(); stop(); };
  }, [scope.organizationId, scope.schoolId, personId, api]); // eslint-disable-line react-hooks/exhaustive-deps
  if (state.state === 'DENIED') return null;
  const change = async (tag: string, add: boolean) => {
    setBusy(true); setError(null);
    try {
      const result = await api.change(scope, personId, tag, add);
      setState({ state: 'READY', tags: result.tags });
      if (result.changed) onChanged?.();
    } catch (e) {
      const kind = e instanceof TagError ? e.kind : 'UNKNOWN';
      if (kind === 'DENIED') { setCanManage(false); setError(tableText(language, 'tagDenied')); }
      else setError(tableText(language, kind === 'LIMIT' ? 'tagLimit' : kind === 'INVALID' ? 'tagBad' : 'tagFailed'));
    } finally { setBusy(false); }
  };
  return <CardTagsView language={language} state={state} busy={busy} error={error}
    onAdd={canManage ? tag => void change(tag, true) : undefined} onRemove={canManage ? tag => void change(tag, false) : undefined}/>;
}
