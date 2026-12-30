'use client';
import React, { useMemo, useState } from 'react';
import { STUDENT_IMPORT_MAX_BYTES, STUDENT_IMPORT_MAX_COLUMNS } from '@hon/contracts';
import { useLocale } from '../localization/provider';
import { useSchoolShell } from '../school-shell/context';
import { useImportWorkbench } from '../import-workbench/use-import-workbench';
import { ImportError, csvHeaders, csvTooLarge, guessMapping, keepForRetry, studentImportApi, type StudentImportApi } from './http';
import { StudentImportView } from './view';

const errorKind = (error: unknown) => error instanceof ImportError ? error.kind : null;

/**
 * Import students (0226). Staff upload a CSV, match its columns, and stage it; the server checks every row. Staff then
 * decide each row and import exactly the rows marked to import. The shared page controller (useImportWorkbench) holds the
 * privacy, retry and fresh-read rules; this screen adds the consent box: unticked, the import records no message consent.
 */
export function StudentImport({ api = studentImportApi }: { api?: StudentImportApi }): React.ReactElement {
  const { preferences } = useLocale();
  const shell = useSchoolShell();
  const selection = shell.phase === 'READY' ? shell.selection : null;
  const [consent, setConsent] = useState(true);
  const finalizeExtra = useMemo(() => consent ? {} : { consentChannels: [] }, [consent]);
  const { viewProps } = useImportWorkbench(selection?.organizationId ?? null, selection?.schoolId ?? null, {
    api, maxBytes: STUDENT_IMPORT_MAX_BYTES, maxColumns: STUDENT_IMPORT_MAX_COLUMNS, csvHeaders, csvTooLarge, guessMapping, keepForRetry, errorKind, finalizeExtra });

  // Keyed by the shell phase: a concealed node is replaced, never un-hidden in place.
  return <div key={shell.phase} data-shell-private="">
    <StudentImportView language={preferences.language} waiting={shell.phase === 'IDLE' || shell.phase === 'LOADING'} concealed={shell.phase === 'CONCEALED'}
      {...viewProps} consent={consent} onConsent={setConsent}/>
  </div>;
}
