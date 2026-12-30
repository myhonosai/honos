'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { concealShellPrivateNow, onShellPrivacyEvent } from '../school-shell/privacy';
import { HON_SCHOOL_CONTEXT_CHANGED_EVENT, HON_SESSION_INVALIDATED_EVENT } from '../session-invalidation';
import { readImportFile } from '../spreadsheet-file';
import { parseCsv, keepColumns } from '../import-columns';
import { unsavedDecisions, type Choice, type DecidableDetail } from './decisions';
import type { ImportScope, Owned } from './http-core';

export type ImportAction = 'stage' | 'decide' | 'finalize';
export type ListState<L> = { state: 'LOADING' | 'DENIED' | 'UNAVAILABLE' } | { state: 'READY'; list: L };
export type DetailState<D> = { state: 'IDLE' | 'LOADING' | 'DENIED' | 'GONE' | 'UNAVAILABLE' } | { state: 'READY'; detail: D };
export type UploadState<M extends string> = { phase: 'NONE' } | { phase: 'FILE_ERROR'; problem: 'TOO_LARGE' | 'UNREADABLE' }
  | { phase: 'MAPPING'; fileName: string; csv: string; headers: readonly string[]; mapping: Readonly<Record<string, M>> };
export type ImportOutcome<K extends string> = null | Readonly<{ kind: 'SENDING' | 'DONE' | K; action: ImportAction }>;
type Detail = DecidableDetail & Readonly<{ batch: Readonly<{ id: string; version: number }> }>;

/** The request layer an import screen hands over; bodies are checked there, so they pass through here unread. */
export type WorkbenchApi<L, D> = Readonly<{
  list(scope: ImportScope, signal: AbortSignal, owned: Owned): Promise<L>;
  detail(scope: ImportScope, batchId: string, signal: AbortSignal, owned: Owned): Promise<D>;
  stage(scope: ImportScope, body: never, key: string, signal: AbortSignal, owned: Owned): Promise<{ id: string }>;
  decide(scope: ImportScope, batchId: string, body: never, key: string, signal: AbortSignal, owned: Owned): Promise<unknown>;
  finalize(scope: ImportScope, batchId: string, body: never, key: string, signal: AbortSignal, owned: Owned): Promise<unknown>;
}>;

export type WorkbenchOptions<L, D extends Detail, M extends string, K extends string> = Readonly<{
  api: WorkbenchApi<L, D>;
  maxBytes: number; maxColumns: number;
  csvHeaders: (text: string) => string[] | null;
  csvTooLarge: (text: string) => boolean;
  /** Must be stable (or change only when the guess should); a new one applies to the next file. */
  guessMapping: (headers: readonly string[]) => Record<string, M>;
  keepForRetry: (error: unknown) => boolean;
  /** This screen's error kind for a thrown value, or null when it is not one of this screen's errors. */
  errorKind: (error: unknown) => K | null;
  /** Fields this screen adds ahead of the file in a stage body, and after the choices in a finalize body. */
  stageExtra?: Readonly<Record<string, unknown>>;
  finalizeExtra?: Readonly<Record<string, unknown>>;
}>;

/** A command whose outcome is not known: the exact request and key, in memory only, so Try again replays it (the server returns the first receipt). */
type Pending = Readonly<{ key: string; action: ImportAction; scope: ImportScope; batchId: string | null; body: unknown }>;
type Lock = 'NONE' | 'SENDING' | 'KEPT';
/** Failures the person can fix where they are; every other answer reads again. */
const FIXABLE: readonly string[] = ['INVALID', 'RATE', 'UNKNOWN'];

/**
 * The page controller the CSV import screens share. Staff upload a CSV, match its columns, and stage it; the server checks
 * every row. Staff then decide each row and import exactly the rows marked to import. Blur, a hidden tab, page hide, a school
 * change or a session end hide the page at once, retire every read and drop any kept command and the file in memory. Every
 * command answer is followed by fresh reads: the server, not this tab, says what changed.
 */
export function useImportWorkbench<L, D extends Detail, M extends string, K extends string>(
  organizationId: string | null, schoolId: string | null, options: WorkbenchOptions<L, D, M, K>) {
  const { api, maxBytes, maxColumns, csvHeaders, csvTooLarge, guessMapping, keepForRetry, errorKind, stageExtra, finalizeExtra } = options;
  const orgId = organizationId;
  const readKind = (error: unknown) => errorKind(error) ?? 'UNKNOWN';
  const [list, setList] = useState<ListState<L>>({ state: 'LOADING' });
  const [detail, setDetail] = useState<DetailState<D>>({ state: 'IDLE' });
  const [selected, setSelected] = useState<string | null>(null);
  const [upload, setUpload] = useState<UploadState<M>>({ phase: 'NONE' });
  const [choices, setChoices] = useState<Record<number, Choice>>({});
  const [outcome, setOutcome] = useState<ImportOutcome<K>>(null);
  const [lock, setLock] = useState<Lock>('NONE');
  const [refresh, setRefresh] = useState(0);
  const gen = useRef({ list: 0, detail: 0, file: 0 }), privacy = useRef(0), mounted = useRef(false), lastSchool = useRef<string | null>(null);
  const pending = useRef<Pending | null>(null), sending = useRef(false);
  const retire = () => { gen.current.list++; gen.current.detail++; gen.current.file++; };
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; privacy.current++; retire(); pending.current = null; }; }, []);

  useEffect(() => onShellPrivacyEvent(() => {
    concealShellPrivateNow(); retire(); privacy.current++; pending.current = null;
    setLock(sending.current ? 'SENDING' : 'NONE'); setOutcome(null); setUpload({ phase: 'NONE' }); setChoices({});
    setList({ state: 'LOADING' }); setDetail({ state: 'IDLE' });
  }, [HON_SESSION_INVALIDATED_EVENT, HON_SCHOOL_CONTEXT_CHANGED_EVENT]), []);

  // Another school starts clean: nothing chosen at one school carries over to the next.
  const school = schoolId ? schoolId.toLowerCase() : null;
  useEffect(() => {
    if (school !== null && lastSchool.current !== null && school !== lastSchool.current) { setSelected(null); setUpload({ phase: 'NONE' }); setChoices({}); setOutcome(null); }
    if (school !== null) lastSchool.current = school;
  }, [school]);

  useEffect(() => {
    const current = ++gen.current.list, shown = privacy.current;
    setList({ state: 'LOADING' });
    if (!orgId || !schoolId) return;
    const owned = () => mounted.current && current === gen.current.list && shown === privacy.current;
    const abort = new AbortController(), signal = AbortSignal.any([abort.signal, AbortSignal.timeout(15000)]);
    api.list({ organizationId: orgId, schoolId }, signal, owned).then(
      (read) => { if (owned()) setList({ state: 'READY', list: read }); },
      (error) => { if (owned() && !abort.signal.aborted) setList({ state: readKind(error) === 'DENIED' ? 'DENIED' : 'UNAVAILABLE' }); });
    return () => { abort.abort(); };
  }, [api, orgId, schoolId, refresh]);

  useEffect(() => {
    const current = ++gen.current.detail, shown = privacy.current;
    if (!orgId || !schoolId || !selected) { setDetail({ state: 'IDLE' }); return; }
    setDetail({ state: 'LOADING' });
    const owned = () => mounted.current && current === gen.current.detail && shown === privacy.current;
    const abort = new AbortController(), signal = AbortSignal.any([abort.signal, AbortSignal.timeout(20000)]);
    api.detail({ organizationId: orgId, schoolId }, selected, signal, owned).then(
      (read) => { if (owned()) setDetail({ state: 'READY', detail: read }); },
      (error) => {
        if (!owned() || abort.signal.aborted) return;
        const kind = readKind(error);
        setDetail({ state: kind === 'DENIED' ? 'DENIED' : kind === 'GONE' ? 'GONE' : 'UNAVAILABLE' });
      });
    return () => { abort.abort(); };
  }, [api, orgId, schoolId, selected, refresh]);

  const send = useCallback(async () => {
    const request = pending.current;
    if (!request || sending.current) return;
    sending.current = true; const shown = privacy.current;
    setLock('SENDING'); setOutcome({ kind: 'SENDING', action: request.action });
    let next: ImportOutcome<K>, keep = false, opened: string | null = null;
    try {
      const owned = () => mounted.current && shown === privacy.current && pending.current?.key === request.key;
      const signal = AbortSignal.timeout(60000), id = request.batchId ?? '';
      if (request.action === 'stage') opened = (await api.stage(request.scope, request.body as never, request.key, signal, owned)).id;
      else if (request.action === 'decide') await api.decide(request.scope, id, request.body as never, request.key, signal, owned);
      else await api.finalize(request.scope, id, request.body as never, request.key, signal, owned);
      next = { kind: 'DONE', action: request.action };
    } catch (error) {
      keep = keepForRetry(error);
      const kind = errorKind(error);
      next = { kind: kind !== null && kind !== 'SESSION' ? kind : 'UNKNOWN' as K, action: request.action };
    } finally { sending.current = false; }
    if (pending.current?.key === request.key) pending.current = keep ? request : null;
    setLock(pending.current ? 'KEPT' : 'NONE');
    if (shown !== privacy.current || !mounted.current) return;
    setOutcome(next);
    if (next.kind === 'DONE') {
      setChoices({});
      if (opened) { setUpload({ phase: 'NONE' }); setSelected(opened); }
    } else if (!FIXABLE.includes(next.kind)) setChoices({});
    setRefresh((n) => n + 1);
  }, [api]);

  const ready = detail.state === 'READY' && detail.detail.batch.id.toLowerCase() === selected?.toLowerCase() ? detail.detail : null;
  const start = useCallback((action: ImportAction, batchId: string | null, body: unknown) => {
    if (lock !== 'NONE' || pending.current || sending.current || !orgId || !schoolId) return;
    pending.current = { key: globalThis.crypto.randomUUID(), action, scope: { organizationId: orgId, schoolId }, batchId, body };
    void send();
  }, [lock, orgId, schoolId, send]);

  const onFile = useCallback((file: File | null) => {
    if (lock !== 'NONE' || !file) return;
    setOutcome(null);
    const current = ++gen.current.file, shown = privacy.current;
    if (file.size > maxBytes) { setUpload({ phase: 'FILE_ERROR', problem: 'TOO_LARGE' }); return; }
    readImportFile(file).then((text) => {
      if (!mounted.current || current !== gen.current.file || shown !== privacy.current) return;
      if (csvTooLarge(text)) { setUpload({ phase: 'FILE_ERROR', problem: 'TOO_LARGE' }); return; }
      // Exports from other software often have more columns than an import takes; those still load, and only the
      // matched columns are staged (see onStage).
      const rows = parseCsv(text), first = rows?.[0];
      const headers = first && first.length > maxColumns && new Set(first).size === first.length && first.every((h) => h.trim() && h.length <= 80) ? first : csvHeaders(text);
      if (!headers) { setUpload({ phase: 'FILE_ERROR', problem: 'UNREADABLE' }); return; }
      setUpload({ phase: 'MAPPING', fileName: file.name.slice(0, 120), csv: text, headers, mapping: guessMapping(headers) });
    }, () => { if (mounted.current && current === gen.current.file) setUpload({ phase: 'FILE_ERROR', problem: 'UNREADABLE' }); });
  }, [lock, guessMapping]);
  const onMap = useCallback((header: string, target: M) => {
    setUpload((u) => u.phase === 'MAPPING' && u.headers.includes(header) ? { ...u, mapping: { ...u.mapping, [header]: target } } : u);
  }, []);
  const onCancelUpload = useCallback(() => { if (lock === 'NONE') { gen.current.file++; setUpload({ phase: 'NONE' }); } }, [lock]);
  const onStage = useCallback(() => {
    if (upload.phase !== 'MAPPING') return;
    if (upload.headers.length <= maxColumns) { start('stage', null, { ...stageExtra, csv: upload.csv, mapping: { ...upload.mapping } }); return; }
    const kept = upload.headers.filter((h) => upload.mapping[h] !== 'ignore'), rows = parseCsv(upload.csv);
    if (!rows || kept.length > maxColumns) return;
    start('stage', null, { ...stageExtra, csv: keepColumns(rows, kept), mapping: Object.fromEntries(kept.map((h) => [h, upload.mapping[h]!])) });
  }, [upload, stageExtra, start]);

  const onOpen = useCallback((batchId: string | null) => {
    if (lock !== 'NONE') return;
    setSelected(batchId); setChoices({}); setOutcome(null);
  }, [lock]);
  const onChoice = useCallback((index: number, choice: Choice) => { if (lock === 'NONE') setChoices((c) => ({ ...c, [index]: choice })); }, [lock]);
  const onAll = useCallback((which: 'VALID' | 'SKIP') => {
    if (lock !== 'NONE' || !ready) return;
    setChoices(Object.fromEntries(ready.rows.map((r) => [r.index, which === 'VALID' && r.errors.length === 0 ? 'IMPORT' : 'SKIP'])));
  }, [lock, ready]);
  const onSave = useCallback(() => {
    if (!ready) return;
    const decisions = unsavedDecisions(ready, choices);
    if (decisions.length) start('decide', ready.batch.id, { expectedVersion: ready.batch.version, decisions });
  }, [ready, choices, start]);
  const onFinalize = useCallback(() => {
    if (!ready || ready.batch.status !== 'STAGED' || unsavedDecisions(ready, choices).length) return;
    start('finalize', ready.batch.id, { expectedVersion: ready.batch.version, selectedIndices: ready.rows.filter((r) => r.choice === 'IMPORT').map((r) => r.index), ...finalizeExtra });
  }, [ready, choices, finalizeExtra, start]);
  const onRefresh = useCallback(() => setRefresh((n) => n + 1), []);
  const onTryAgain = useCallback(() => { void send(); }, [send]);

  return {
    /** For a screen's own extra controls (the history kind picker): they follow the same lock and reset the same state. */
    locked: lock !== 'NONE', setUpload, setOutcome,
    viewProps: {
      hasSchool: !!schoolId, list, selected, detail, upload, choices, outcome, locked: lock !== 'NONE', canRetry: lock === 'KEPT',
      onRefresh, onOpen, onFile, onMap, onCancelUpload, onStage, onChoice, onAll, onSave, onFinalize, onTryAgain,
    },
  };
}
