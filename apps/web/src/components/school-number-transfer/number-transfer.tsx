'use client';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useLocale } from '../localization/provider';
import { useSchoolShell } from '../school-shell/context';
import { onShellPrivacyEvent } from '../school-shell/privacy';
import { HON_SCHOOL_CONTEXT_CHANGED_EVENT, HON_SESSION_INVALIDATED_EVENT } from '../session-invalidation';
import { EMPTY_TRANSFER, TransferError, keepForRetry, openTransferOf, transferApi, transferRequest, type TransferApi, type TransferDraft, type TransferScope } from './http';
import { TransferView, type TransferAction, type TransferOutcome, type TransfersState } from './view';

/** A command whose outcome is not known: the exact request and key, in memory only, so Try again replays it. */
type Pending = Readonly<{ key: string; action: TransferAction; scope: TransferScope; body: { phoneE164: string; losingAccountSid: string; confirmed: true } | null;
  transferId: string; version: number }>;
type Lock = 'NONE' | 'SENDING' | 'KEPT';

/**
 * "Bring my number" (0743), shown under the school's texting number. A session end or a school change retires every
 * read and drops the form and any kept command. Every command answer is followed by a fresh read.
 */
export function SchoolNumberTransfer({ api = transferApi }: { api?: TransferApi }): React.ReactElement | null {
  const locale = useLocale();
  const shell = useSchoolShell();
  const selection = shell.phase === 'READY' ? shell.selection : null;
  const orgId = selection?.organizationId ?? null, schoolId = selection?.schoolId ?? null;
  const [transfers, setTransfers] = useState<TransfersState>({ state: 'LOADING' });
  const [draft, setDraft] = useState<TransferDraft>(EMPTY_TRANSFER);
  const [confirmCancel, setConfirmCancel] = useState(false);
  const [copied, setCopied] = useState(false);
  const [outcome, setOutcome] = useState<TransferOutcome>(null);
  const [lock, setLock] = useState<Lock>('NONE');
  const [refresh, setRefresh] = useState(0);
  const gen = useRef(0), privacy = useRef(0), mounted = useRef(false), sending = useRef(false), pending = useRef<Pending | null>(null);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; privacy.current++; gen.current++; pending.current = null; }; }, []);

  useEffect(() => onShellPrivacyEvent(() => {
    gen.current++; privacy.current++; pending.current = null;
    setLock(sending.current ? 'SENDING' : 'NONE'); setOutcome(null); setDraft(EMPTY_TRANSFER); setConfirmCancel(false); setCopied(false);
    setTransfers({ state: 'LOADING' });
  }, [HON_SESSION_INVALIDATED_EVENT, HON_SCHOOL_CONTEXT_CHANGED_EVENT]), []);

  useEffect(() => {
    const current = ++gen.current, shown = privacy.current;
    setTransfers({ state: 'LOADING' });
    if (!orgId || !schoolId) return;
    const owned = () => mounted.current && current === gen.current && shown === privacy.current;
    const abort = new AbortController(), signal = AbortSignal.any([abort.signal, AbortSignal.timeout(15000)]);
    api.list({ organizationId: orgId, schoolId }, signal, owned).then(
      (read) => { if (owned()) setTransfers({ state: 'READY', transfers: read }); },
      (error) => { if (owned() && !abort.signal.aborted) setTransfers({ state: error instanceof TransferError && error.kind === 'DENIED' ? 'DENIED' : 'UNAVAILABLE' }); });
    return () => { abort.abort(); };
  }, [api, orgId, schoolId, refresh]);

  const send = useCallback(async () => {
    const request = pending.current;
    if (!request || sending.current) return;
    sending.current = true; const shown = privacy.current;
    setLock('SENDING'); setOutcome({ kind: 'SENDING', action: request.action });
    let next: TransferOutcome, keep = false;
    try {
      const owned = () => mounted.current && shown === privacy.current && pending.current?.key === request.key;
      const signal = AbortSignal.timeout(30000);
      if (request.action === 'request' && request.body) await api.request(request.scope, request.body, request.key, signal, owned);
      else if (request.action === 'cancel') await api.cancel(request.scope, request.transferId, request.version, request.key, signal, owned);
      else await api.filed(request.scope, request.transferId, request.version, request.key, signal, owned);
      next = { kind: 'DONE', action: request.action };
    } catch (error) {
      keep = keepForRetry(error);
      next = { kind: error instanceof TransferError && error.kind !== 'SESSION' ? error.kind : 'UNKNOWN', action: request.action };
    } finally { sending.current = false; }
    if (pending.current?.key === request.key) pending.current = keep ? request : null;
    setLock(pending.current ? 'KEPT' : 'NONE');
    if (shown !== privacy.current || !mounted.current) return;
    setOutcome(next); setConfirmCancel(false);
    if (next.kind === 'DONE' && request.action === 'request') setDraft(EMPTY_TRANSFER);
    setRefresh((n) => n + 1);
  }, [api]);

  const start = useCallback((request: Omit<Pending, 'key' | 'scope'>) => {
    if (lock !== 'NONE' || pending.current || sending.current || !orgId || !schoolId) return;
    pending.current = { ...request, key: globalThis.crypto.randomUUID(), scope: { organizationId: orgId, schoolId } };
    void send();
  }, [lock, orgId, schoolId, send]);

  const open = transfers.state === 'READY' ? openTransferOf(transfers.transfers) : null;
  const onRequest = useCallback(() => { const body = transferRequest(draft); if (body) start({ action: 'request', body, transferId: '', version: 0 }); }, [draft, start]);
  const onCancel = useCallback(() => { if (open) start({ action: 'cancel', body: null, transferId: open.transferId, version: open.version }); }, [open, start]);
  const onFiled = useCallback(() => { if (open?.status === 'WAITING') start({ action: 'filed', body: null, transferId: open.transferId, version: open.version }); }, [open, start]);
  const onCopy = useCallback((text: string) => {
    void globalThis.navigator?.clipboard?.writeText(text).then(() => { if (mounted.current) setCopied(true); }, () => undefined);
  }, []);

  if (shell.phase !== 'READY' || !schoolId) return null;
  return <div data-shell-private="">
    <TransferView language={locale.preferences.language} locale={locale.formattingLocale} transfers={transfers} draft={draft} confirmCancel={confirmCancel}
      copied={copied} outcome={outcome} locked={lock !== 'NONE'} canRetry={lock === 'KEPT'}
      onRefresh={() => setRefresh((n) => n + 1)} onDraft={(d) => { if (lock === 'NONE') { setDraft(d); setOutcome(null); } }} onRequest={onRequest}
      onConfirmCancel={(on) => { if (lock === 'NONE') { setConfirmCancel(on); setOutcome(null); } }} onCancel={onCancel} onFiled={onFiled}
      onCopy={onCopy} onTryAgain={() => { void send(); }} />
  </div>;
}
