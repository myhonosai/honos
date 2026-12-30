'use client';
import React, { useCallback, useMemo, useState } from 'react';
import { HISTORY_IMPORT_MAX_BYTES, HISTORY_IMPORT_MAX_COLUMNS, type HistoryImportKind } from '@hon/contracts';
import { useLocale } from '../localization/provider';
import { useSchoolShell } from '../school-shell/context';
import { useImportWorkbench } from '../import-workbench/use-import-workbench';
import { csvHeaders } from '../student-import/http';
import { ImportError, csvTooLarge, guessMapping, keepForRetry, historyImportApi, type HistoryImportApi } from './http';
import { HistoryImportView } from './view';

const errorKind = (error: unknown) => error instanceof ImportError ? error.kind : null;

/**
 * Import classes and attendance history (0333). Staff pick what the file holds, upload a CSV, match its columns, and stage
 * it; the server checks every row (and matches attendance to existing students). Staff then decide each row and import
 * exactly the rows marked to import. The shared page controller (useImportWorkbench) holds the privacy, retry and
 * fresh-read rules; this screen adds what the file holds (the kind), which picks the suggested mapping and goes with the file.
 */
export function HistoryImport({ api = historyImportApi }: { api?: HistoryImportApi }): React.ReactElement {
  const { preferences } = useLocale();
  const shell = useSchoolShell();
  const selection = shell.phase === 'READY' ? shell.selection : null;
  const [kind, setKind] = useState<HistoryImportKind>('CLASSES');
  const guessForKind = useCallback((headers: readonly string[]) => guessMapping(kind, headers), [kind]);
  const stageExtra = useMemo(() => ({ kind }), [kind]);
  const { viewProps, locked, setUpload, setOutcome } = useImportWorkbench(selection?.organizationId ?? null, selection?.schoolId ?? null, {
    api, maxBytes: HISTORY_IMPORT_MAX_BYTES, maxColumns: HISTORY_IMPORT_MAX_COLUMNS, csvHeaders, csvTooLarge, guessMapping: guessForKind, keepForRetry, errorKind, stageExtra });

  // Another kind re-suggests the mapping for the same file: the fields of one kind never carry over to the other.
  const onKind = useCallback((next: HistoryImportKind) => {
    if (locked) return;
    setKind(next); setOutcome(null);
    setUpload((u) => u.phase === 'MAPPING' ? { ...u, mapping: guessMapping(next, u.headers) } : u.phase === 'FILE_ERROR' ? { phase: 'NONE' } : u);
  }, [locked, setUpload, setOutcome]);

  // Keyed by the shell phase: a concealed node is replaced, never un-hidden in place.
  return <div key={shell.phase} data-shell-private="">
    <HistoryImportView language={preferences.language} kind={kind} waiting={shell.phase === 'IDLE' || shell.phase === 'LOADING'} concealed={shell.phase === 'CONCEALED'}
      {...viewProps} onKind={onKind}/>
  </div>;
}
