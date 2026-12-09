'use client';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import type { CreateAssistantSecretLinkInput, CreateAssistantSecretLinkResult, ManageAssistantConnectionInput } from '@hon/contracts';
import { useLocale } from '../localization/provider';
import { useSchoolShell } from '../school-shell/context';
import { concealShellPrivateNow, onShellPrivacyEvent } from '../school-shell/privacy';
import { HON_SCHOOL_CONTEXT_CHANGED_EVENT, HON_SESSION_INVALIDATED_EVENT } from '../session-invalidation';
import { AssistantError, assistantsApi, keepForRetry, type AssistantScope, type AssistantsApi } from './http';
import { AssistantSettingsView, type AssistantOutcome, type AssistantReadState } from './view';
import { assistantCopy } from './copy';

/** A command whose outcome is not known: the exact request and key, in memory only, so Try again replays it (the server returns the first receipt). */
export type AssistantPending = Readonly<{ kind: 'CREATE'; key: string; scope: AssistantScope; input: CreateAssistantSecretLinkInput }
  | { kind: 'MANAGE'; key: string; scope: AssistantScope; input: ManageAssistantConnectionInput }>;
type Lock = 'NONE' | 'SENDING' | 'KEPT';

/**
 * Settings > AI assistants (0768). Owners connect Claude or ChatGPT with HON's connector address (they finish on the consent
 * page), or make a secret address for Grok and others (shown once, kept in memory only until Done). Disconnect asks once.
 * Every answer is followed by a fresh read. A school change or session end drops the secret address and any kept retry.
 */
export function SchoolAssistantSettings({ api = assistantsApi }: { api?: AssistantsApi }): React.ReactElement {
  const { preferences } = useLocale();
  const shell = useSchoolShell();
  const selection = shell.phase === 'READY' ? shell.selection : null;
  const orgId = selection?.organizationId ?? null, schoolId = selection?.schoolId ?? null;
  const [read, setRead] = useState<AssistantReadState>({ state: 'LOADING' });
  const [outcome, setOutcome] = useState<AssistantOutcome>(null);
  const [secret, setSecret] = useState<CreateAssistantSecretLinkResult | null>(null);
  const [copied, setCopied] = useState<'CONNECTOR' | 'SECRET' | null>(null);
  const [confirming, setConfirming] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [lock, setLock] = useState<Lock>('NONE');
  const [refresh, setRefresh] = useState(0);
  const gen = useRef(0), privacy = useRef(0), mounted = useRef(false);
  const pending = useRef<AssistantPending | null>(null), sending = useRef(false);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; privacy.current++; gen.current++; pending.current = null; }; }, []);

  useEffect(() => onShellPrivacyEvent(() => {
    concealShellPrivateNow(); gen.current++; privacy.current++; pending.current = null;
    setLock(sending.current ? 'SENDING' : 'NONE'); setOutcome(null); setSecret(null); setCopied(null); setConfirming(null); setEditing(null); setRead({ state: 'LOADING' });
  }, [HON_SESSION_INVALIDATED_EVENT, HON_SCHOOL_CONTEXT_CHANGED_EVENT]), []);

  useEffect(() => {
    const current = ++gen.current, shown = privacy.current;
    setRead(r => r.state === 'READY' ? r : { state: 'LOADING' });
    if (!orgId || !schoolId) return;
    const owned = () => mounted.current && current === gen.current && shown === privacy.current;
    const abort = new AbortController(), signal = AbortSignal.any([abort.signal, AbortSignal.timeout(15000)]);
    api.read({ organizationId: orgId, schoolId }, signal, owned).then(
      view => { if (owned()) setRead({ state: 'READY', read: view }); },
      error => { if (owned() && !abort.signal.aborted) setRead({ state: error instanceof AssistantError && error.kind === 'DENIED' ? 'DENIED' : 'UNAVAILABLE' }); });
    return () => { abort.abort(); };
  }, [api, orgId, schoolId, refresh]);

  const send = useCallback(async () => {
    const request = pending.current;
    if (!request || sending.current) return;
    sending.current = true; const shown = privacy.current;
    setLock('SENDING'); setOutcome({ kind: 'SENDING' });
    let next: AssistantOutcome, keep = false, made: CreateAssistantSecretLinkResult | null = null;
    const owned = () => mounted.current && shown === privacy.current && pending.current?.key === request.key;
    try {
      const signal = AbortSignal.timeout(20000);
      if (request.kind === 'CREATE') { made = await api.createSecretLink(request.scope, request.input, request.key, signal, owned); next = { kind: 'CREATED' }; }
      else { await api.manage(request.scope, request.input, request.key, signal, owned); next = { kind: request.input.action === 'DISCONNECT' ? 'DISCONNECTED' : 'SAVED' }; }
    } catch (error) {
      keep = keepForRetry(error);
      next = { kind: error instanceof AssistantError ? error.kind : 'UNKNOWN' };
    } finally { sending.current = false; }
    if (pending.current?.key === request.key) pending.current = keep ? request : null;
    setLock(pending.current ? 'KEPT' : 'NONE');
    if (shown !== privacy.current || !mounted.current) return;
    if (made) setSecret(made);
    setConfirming(null); setEditing(null); setOutcome(next);
    if (!keep) setRefresh(n => n + 1);
  }, [api]);

  const page = read.state === 'READY' ? read.read : null;
  const ready = lock === 'NONE' && !pending.current && !sending.current && !!orgId && !!schoolId && !!page;
  const scope = (): AssistantScope => ({ organizationId: orgId!, schoolId: schoolId! });
  const onCreate = useCallback((label: string, schoolIds: string[], allowTasks: boolean) => {
    if (!ready || !page?.enabled) return;
    if (schoolIds.length === 0) { setOutcome({ kind: 'INVALID' }); return; }
    pending.current = { kind: 'CREATE', key: globalThis.crypto.randomUUID(), scope: scope(), input: { label: label || assistantCopy(preferences.language).nameDefault, schoolIds, allowTasks } };
    setCopied(null); void send();
  }, [ready, page, orgId, schoolId, send, preferences.language]);
  const manage = useCallback((input: ManageAssistantConnectionInput) => {
    if (!ready) return;
    pending.current = { kind: 'MANAGE', key: globalThis.crypto.randomUUID(), scope: scope(), input };
    void send();
  }, [ready, orgId, schoolId, send]);
  const find = (connectionId: string) => page?.connections.find(c => c.connectionId === connectionId) ?? null;
  const onConfirmDisconnect = useCallback(() => {
    const c = confirming ? find(confirming) : null;
    if (c) manage({ connectionId: c.connectionId, action: 'DISCONNECT', expectedVersion: c.version });
  }, [confirming, page, manage]);
  const onSaveLocations = useCallback((connectionId: string, schoolIds: string[]) => {
    const c = find(connectionId);
    if (!c) return;
    if (schoolIds.length === 0) { setOutcome({ kind: 'INVALID' }); return; }
    manage({ connectionId, action: 'SET_LOCATIONS', expectedVersion: c.version, schoolIds });
  }, [page, manage]);
  const onCopy = useCallback((what: 'CONNECTOR' | 'SECRET', text: string) => {
    void globalThis.navigator?.clipboard?.writeText(text).then(() => { if (mounted.current) setCopied(what); }, () => {});
  }, []);

  // Keyed by the shell phase: a concealed node is replaced, never un-hidden in place.
  return <div key={shell.phase} data-shell-private="">
    <AssistantSettingsView language={preferences.language} waiting={shell.phase === 'IDLE' || shell.phase === 'LOADING'} concealed={shell.phase === 'CONCEALED'}
      hasSchool={!!schoolId} read={read} outcome={outcome} locked={lock !== 'NONE'} canRetry={lock === 'KEPT'} secret={secret} copied={copied}
      confirming={confirming} editing={editing} onCopy={onCopy} onCreate={onCreate} onDismissSecret={() => { setSecret(null); setCopied(null); setOutcome(null); }}
      onAskDisconnect={id => { if (ready) { setOutcome(null); setEditing(null); setConfirming(id); } }} onConfirmDisconnect={onConfirmDisconnect}
      onCancelDisconnect={() => setConfirming(null)} onEditLocations={id => { if (ready) { setOutcome(null); setConfirming(null); setEditing(id); } }}
      onSaveLocations={onSaveLocations} onRefresh={() => { setConfirming(null); setEditing(null); setRefresh(n => n + 1); }} onTryAgain={() => { void send(); }} />
  </div>;
}
