'use client';
import React, { useEffect, useId, useRef, useState } from 'react';
import type { ContactFilters, ContactsApi } from './contacts-http';
import { PersonRecordError, type PeopleScope } from './http';
import { DEFAULT_EXPORT_COLUMNS, EXPORT_COLUMNS, EXPORT_MAX_ROWS, collectContacts, exportCsv, exportFileName, type ExportColumn } from './contacts-export';
import { exportText, type ExportKey } from './contacts-export-copy';
import { download } from './contacts-table';
import type { TagsApi } from './tags-http';
import styles from './people.module.css';
import own from './contacts-table.module.css';

export type ContactExport = Readonly<{ scope: PeopleScope; api: Pick<ContactsApi, 'list'>; tags?: Pick<TagsApi, 'lookup'> | undefined }>;
type Run = Readonly<{ state: 'IDLE' }> | Readonly<{ state: 'READING'; read: number }>
  | Readonly<{ state: 'DONE'; text: string; tone: 'ok' | 'blocked' }>;

/** Export on the Contacts list: pick columns, then every page of the current filters is read and saved as one CSV. */
export function ContactsExport({ language, filters, total, exporter }: { language: string; filters: ContactFilters; total: number; exporter: ContactExport }): React.ReactElement {
  const t = (k: ExportKey, v?: Readonly<Record<string, string | number>>) => exportText(language, k, v);
  const base = useId();
  const [open, setOpen] = useState(false);
  const [chosen, setChosen] = useState<ReadonlySet<ExportColumn>>(new Set(DEFAULT_EXPORT_COLUMNS));
  const [run, setRun] = useState<Run>({ state: 'IDLE' });
  const control = useRef<AbortController | null>(null);
  // Closing, new filters or leaving the page stop a read in progress; nothing half-read is downloaded.
  useEffect(() => () => control.current?.abort(), []);
  useEffect(() => { control.current?.abort(); setRun({ state: 'IDLE' }); }, [JSON.stringify(filters)]); // eslint-disable-line react-hooks/exhaustive-deps
  const busy = run.state === 'READING';
  const toggle = (c: ExportColumn) => setChosen(prior => { const next = new Set(prior); if (next.has(c)) next.delete(c); else next.add(c); return next; });
  const start = async () => {
    if (busy) return;
    if (!chosen.size) { setRun({ state: 'DONE', tone: 'blocked', text: t('noColumns') }); return; }
    const c = new AbortController(); control.current = c;
    setRun({ state: 'READING', read: 0 });
    try {
      const result = await collectContacts(exporter.api, exporter.scope, filters, c.signal,
        { tags: exporter.tags, withTags: chosen.has('tags'), onProgress: read => { if (!c.signal.aborted) setRun({ state: 'READING', read }); } });
      if (c.signal.aborted) return;
      download(exportFileName(), exportCsv(language, result, chosen));
      const notes = [t('done', { n: result.rows.length }), ...(result.truncated ? [t('truncated', { max: EXPORT_MAX_ROWS })] : []),
        ...(chosen.has('tags') && !result.tags && exporter.tags ? [t('tagsSkipped')] : [])];
      setRun({ state: 'DONE', tone: result.truncated ? 'blocked' : 'ok', text: notes.join(' ') });
    } catch (error) {
      if (c.signal.aborted) return;
      const denied = error instanceof PersonRecordError && (error.kind === 'DENIED' || error.kind === 'SESSION');
      setRun({ state: 'DONE', tone: 'blocked', text: t(denied ? 'denied' : 'failed') });
    }
  };
  if (!open) return <button type="button" className={styles.secondary} onClick={() => setOpen(true)} data-testid="contacts-export-open">{t('open')}</button>;
  return <section className={own.bulk} aria-labelledby={`${base}-title`} data-testid="contacts-export">
    <strong id={`${base}-title`}>{t('title')}</strong>
    <small>{t('intro', { n: total })}</small>
    <fieldset className={own.exportColumns} disabled={busy}>
      <legend>{t('columns')}</legend>
      {EXPORT_COLUMNS.filter(c => c !== 'tags' || exporter.tags).map(c => <label key={c}>
        <input type="checkbox" checked={chosen.has(c)} onChange={() => toggle(c)} data-column={c}/> {t(`col_${c}` as ExportKey)}
      </label>)}
    </fieldset>
    <button type="button" className={styles.secondary} disabled={busy || total === 0} onClick={() => void start()} data-testid="contacts-export-download">{t('download')}</button>
    <button type="button" className={styles.secondary} onClick={() => { control.current?.abort(); setRun({ state: 'IDLE' }); setOpen(false); }}>{t('cancel')}</button>
    {run.state === 'READING' ? <small role="status">{t('reading', { n: run.read })}</small> : null}
    {run.state === 'DONE' ? <p className={own.result} data-tone={run.tone} role="status" data-testid="contacts-export-result">{run.text}</p> : null}
  </section>;
}
