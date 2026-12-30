'use client';
import React from 'react';
import { BILLING_IMPORT_MAX_BYTES, BILLING_IMPORT_MAX_COLUMNS } from '@hon/contracts';
import { useLocale } from '../localization/provider';
import { useSchoolShell } from '../school-shell/context';
import { useImportWorkbench } from '../import-workbench/use-import-workbench';
import { csvHeaders } from '../student-import/http';
import { ImportError, csvTooLarge, guessMapping, keepForRetry, billingImportApi, type BillingImportApi } from './http';
import { BillingImportView } from './view';

const errorKind = (error: unknown) => error instanceof ImportError ? error.kind : null;

/**
 * Import current memberships and opening balances (0334). Staff upload a CSV, match its columns, and stage it; the server
 * checks every row and matches it to an existing student and payer. Staff then decide each row and import exactly the rows
 * marked to import. Importing records memberships, payment schedules and balance invoices; it charges nothing. The shared
 * page controller (useImportWorkbench) holds the privacy, retry and fresh-read rules.
 */
export function BillingImport({ api = billingImportApi }: { api?: BillingImportApi }): React.ReactElement {
  const { preferences } = useLocale();
  const shell = useSchoolShell();
  const selection = shell.phase === 'READY' ? shell.selection : null;
  const { viewProps } = useImportWorkbench(selection?.organizationId ?? null, selection?.schoolId ?? null, {
    api, maxBytes: BILLING_IMPORT_MAX_BYTES, maxColumns: BILLING_IMPORT_MAX_COLUMNS, csvHeaders, csvTooLarge, guessMapping, keepForRetry, errorKind });

  // Keyed by the shell phase: a concealed node is replaced, never un-hidden in place.
  return <div key={shell.phase} data-shell-private="">
    <BillingImportView language={preferences.language} waiting={shell.phase === 'IDLE' || shell.phase === 'LOADING'} concealed={shell.phase === 'CONCEALED'} {...viewProps}/>
  </div>;
}
