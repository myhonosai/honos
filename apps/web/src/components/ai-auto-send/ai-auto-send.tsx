'use client';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AI_AUTO_SEND_SET_COMMAND, validateAiAutoSendInput, verifyAiAutoSendSettings, type AiAutoSendSettings } from '@hon/contracts';
import { useLocale } from '../localization/provider';
import { useSchoolShell } from '../school-shell/context';
import { onShellPrivacyEvent } from '../school-shell/privacy';
import { reportConfirmedSessionInvalidation } from '../session-invalidation';
import page from '../membership-changes/membership-changes.module.css';
import s from '../comms-kit/comms.module.css';
import a from '../staff-alerts/staff-alerts.module.css';

/**
 * Settings › Automatic AI sending (0813). Staff approval is the default; the school owner may switch on automatic sending, so a
 * Chad follow-up or a Maya check-in asked with "Send automatically" goes out as soon as it is written. Consent, STOP and quiet
 * hours still apply at send time. Staff see the state; only the owner can change it (the API decides).
 */
type Lang = 'en' | 'ko' | 'es';
const COPY = {
  en: { title: 'Automatic AI sending', summaryTitle: 'Automatic AI sending',
    summaryLine: 'Off by default: staff approve every AI message. The owner can let Chad and Maya send on their own.',
    intro: 'By default a person on your team approves every message Chad or Maya writes before it goes out. Turn this on to let staff choose "Send automatically" when they ask Chad for a follow-up or Maya for a check-in: the message then goes out as soon as it is written, without anyone reading it first.',
    rules: 'Families who have not agreed to texts or email, or who replied STOP, are never messaged, and quiet hours still hold messages until morning. At most 3 AI messages go to one person a day.',
    label: 'Let Chad and Maya send without staff approval', on: 'On', off: 'Off', changed: (who: string, when: string) => `Last changed by ${who} on ${when}.`,
    ownerOnly: 'Only the school owner can change this.', saving: 'Saving…', saved: 'Saved.', stale: 'This changed since you opened it. Showing the latest.',
    unknown: 'We could not confirm the change. Retry; it is safe to repeat.', retry: 'Retry', failed: 'This setting could not be loaded.', waiting: 'Checking your school…' },
  ko: { title: 'AI 자동 발송', summaryTitle: 'AI 자동 발송',
    summaryLine: '기본은 꺼짐: 직원이 모든 AI 메시지를 승인합니다. 원장은 Chad와 Maya가 직접 보내도록 할 수 있습니다.',
    intro: '기본적으로 Chad나 Maya가 쓴 메시지는 팀원이 승인해야 나갑니다. 이 설정을 켜면 직원이 Chad에게 후속 연락을, Maya에게 안부 메시지를 요청할 때 "자동으로 보내기"를 고를 수 있고, 메시지는 작성되는 즉시 아무도 읽지 않고 발송됩니다.',
    rules: '문자나 이메일에 동의하지 않았거나 STOP으로 답한 가족에게는 절대 보내지 않으며, 조용한 시간에는 아침까지 보류됩니다. 한 사람에게 하루 최대 3개의 AI 메시지만 갑니다.',
    label: '직원 승인 없이 Chad와 Maya가 보내도록 허용', on: '켜짐', off: '꺼짐', changed: (who: string, when: string) => `${when}에 ${who}님이 마지막으로 변경했습니다.`,
    ownerOnly: '학교 원장만 변경할 수 있습니다.', saving: '저장 중…', saved: '저장했습니다.', stale: '열어 둔 뒤에 바뀌었습니다. 최신 상태를 보여 줍니다.',
    unknown: '변경을 확인하지 못했습니다. 다시 시도하세요. 반복해도 안전합니다.', retry: '다시 시도', failed: '이 설정을 불러오지 못했습니다.', waiting: '학교를 확인하는 중…' },
  es: { title: 'Envío automático con IA', summaryTitle: 'Envío automático con IA',
    summaryLine: 'Apagado por defecto: el personal aprueba cada mensaje de IA. El dueño puede dejar que Chad y Maya envíen solos.',
    intro: 'Por defecto, alguien de tu equipo aprueba cada mensaje que escriben Chad o Maya antes de enviarlo. Actívalo para que el personal pueda elegir "Enviar automáticamente" al pedir a Chad un seguimiento o a Maya un mensaje de contacto: el mensaje sale en cuanto se escribe, sin que nadie lo lea antes.',
    rules: 'Nunca se escribe a familias que no aceptaron textos o email, o que respondieron STOP, y las horas de silencio retienen los mensajes hasta la mañana. Como máximo 3 mensajes de IA por persona al día.',
    label: 'Dejar que Chad y Maya envíen sin aprobación del personal', on: 'Activado', off: 'Apagado', changed: (who: string, when: string) => `Último cambio por ${who} el ${when}.`,
    ownerOnly: 'Solo el dueño de la escuela puede cambiar esto.', saving: 'Guardando…', saved: 'Guardado.', stale: 'Esto cambió desde que lo abriste. Mostramos lo último.',
    unknown: 'No pudimos confirmar el cambio. Reintenta; es seguro repetirlo.', retry: 'Reintentar', failed: 'No se pudo cargar este ajuste.', waiting: 'Revisando tu escuela…' },
} as const;
export const aiAutoSendCopy = (language: string) => COPY[(language in COPY ? language : 'en') as Lang];

export type AiAutoSendScope = Readonly<{ organizationId: string; schoolId: string }>;
export type AiAutoSendFailure = 'SESSION' | 'FORBIDDEN' | 'INVALID' | 'CONFLICT' | 'UNAVAILABLE' | 'UNKNOWN';
export class AiAutoSendError extends Error { constructor(readonly kind: AiAutoSendFailure) { super('Automatic AI sending could not be verified.'); } }
export type PreparedAiAutoSend = Readonly<{ path: string; key: string; body: string }>;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export function aiAutoSendPath(scope: AiAutoSendScope): string {
  const org = scope.organizationId.trim().toLowerCase(), school = scope.schoolId.trim().toLowerCase();
  if (!UUID.test(org) || !UUID.test(school)) throw new AiAutoSendError('INVALID');
  return `/api/v1/organizations/${org}/schools/${school}/ai-auto-send`;
}
function data(body: unknown): unknown {
  if (!body || typeof body !== 'object' || Array.isArray(body) || !('data' in body)) throw new AiAutoSendError('UNAVAILABLE');
  return (body as { data: unknown }).data;
}
function failure(status: number): never {
  if (status === 401) { reportConfirmedSessionInvalidation(); throw new AiAutoSendError('SESSION'); }
  throw new AiAutoSendError(status === 403 ? 'FORBIDDEN' : status === 400 ? 'INVALID' : status === 409 ? 'CONFLICT' : status === 503 ? 'UNKNOWN' : 'UNAVAILABLE');
}
/** A change is frozen with its key, so an unknown outcome is retried byte for byte and never counted as saved. */
export function prepareAiAutoSend(scope: AiAutoSendScope, enabled: boolean, expectedVersion: number): PreparedAiAutoSend {
  let checked;
  try { checked = validateAiAutoSendInput({ enabled, expectedVersion }); } catch { throw new AiAutoSendError('INVALID'); }
  return Object.freeze({ path: aiAutoSendPath(scope), key: crypto.randomUUID(), body: JSON.stringify(checked) });
}
export interface AiAutoSendApi { read(scope: AiAutoSendScope, signal: AbortSignal): Promise<AiAutoSendSettings>; send(prepared: PreparedAiAutoSend): Promise<AiAutoSendSettings> }
const BASE = { credentials: 'same-origin', mode: 'same-origin', cache: 'no-store', redirect: 'error', referrerPolicy: 'no-referrer' } as const;
export const AI_AUTO_SEND_API: AiAutoSendApi = {
  async read(scope, signal) {
    let response: Response;
    try { response = await fetch(aiAutoSendPath(scope), { ...BASE, method: 'GET', headers: { Accept: 'application/json' }, signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]) }); }
    catch (error) { if (signal.aborted) throw error; throw new AiAutoSendError('UNAVAILABLE'); }
    if (response.status !== 200) return failure(response.status === 503 ? 500 : response.status);
    try { return verifyAiAutoSendSettings(data(await response.json())); } catch { throw new AiAutoSendError('UNAVAILABLE'); }
  },
  async send(prepared) {
    let response: Response;
    try {
      response = await fetch(prepared.path, { ...BASE, method: 'POST', body: prepared.body, signal: AbortSignal.timeout(20000),
        headers: { Accept: 'application/json', 'Content-Type': 'application/json', 'X-HON-Human-Command': AI_AUTO_SEND_SET_COMMAND, 'Idempotency-Key': prepared.key } });
    } catch { throw new AiAutoSendError('UNKNOWN'); }
    if (response.status !== 200) return failure(response.status);
    try { return verifyAiAutoSendSettings((data(await response.json()) as { settings?: unknown })?.settings); } catch { throw new AiAutoSendError('UNKNOWN'); }
  },
};

export type AiAutoSendPhase = 'LOADING' | 'READY' | 'HIDDEN' | 'UNAVAILABLE';
export type AiAutoSendPending = { state: 'SENDING' | 'SAVED' } | { state: Exclude<AiAutoSendFailure, 'SESSION'> };

export function AiAutoSendView({ language, phase, settings, pending, onChange, onRetry }: {
  language: string; phase: AiAutoSendPhase; settings: AiAutoSendSettings | null; pending: AiAutoSendPending | null; onChange: (on: boolean) => void; onRetry: () => void;
}): React.ReactElement | null {
  const t = aiAutoSendCopy(language);
  if (phase === 'HIDDEN' || phase === 'LOADING') return null;
  if (phase === 'UNAVAILABLE' || !settings) return <p className={s.muted} data-ai-auto-send="UNAVAILABLE">{t.failed}</p>;
  const busy = pending?.state === 'SENDING' || pending?.state === 'UNKNOWN';
  const when = settings.changedAt ? new Date(settings.changedAt).toLocaleString(language) : null;
  return <div className={a.box} data-ai-auto-send={settings.enabled ? 'ON' : 'OFF'}>
    <fieldset className={a.list} disabled={busy || !settings.canChange}>
      <legend>{t.title}: {settings.enabled ? t.on : t.off}</legend>
      <label><input type="checkbox" name="ai-auto-send" checked={settings.enabled} onChange={(e) => onChange(e.currentTarget.checked)}/>{t.label}</label>
    </fieldset>
    <p className={s.muted}>{t.rules}</p>
    {settings.changedBy && when ? <p className={s.muted}>{t.changed(settings.changedBy, when)}</p> : null}
    {!settings.canChange ? <p className={s.muted}>{t.ownerOnly}</p> : null}
    <div aria-live="polite" className={s.actions}>
      {pending?.state === 'SENDING' ? <span role="status">{t.saving}</span> : null}
      {pending?.state === 'SAVED' ? <span role="status">{t.saved}</span> : null}
      {pending?.state === 'FORBIDDEN' ? <span role="alert">{t.ownerOnly}</span> : null}
      {pending?.state === 'CONFLICT' ? <span role="alert">{t.stale}</span> : null}
      {pending?.state === 'UNKNOWN' ? <><span role="alert">{t.unknown}</span><button type="button" className={s.button} onClick={onRetry}>{t.retry}</button></> : null}
      {pending && ['INVALID', 'UNAVAILABLE'].includes(pending.state) ? <span role="alert">{t.failed}</span> : null}
    </div>
  </div>;
}

/** Container for exactly the verified school passed in; the page keys it by school so a school change remounts it. */
export function AiAutoSendSwitch({ scope: given, api = AI_AUTO_SEND_API }: { scope: AiAutoSendScope; api?: AiAutoSendApi }): React.ReactElement | null {
  const scope = useMemo(() => ({ organizationId: given.organizationId, schoolId: given.schoolId }), [given.organizationId, given.schoolId]);
  const { preferences } = useLocale();
  const [phase, setPhase] = useState<AiAutoSendPhase>('LOADING');
  const [settings, setSettings] = useState<AiAutoSendSettings | null>(null);
  const [pending, setPending] = useState<AiAutoSendPending | null>(null);
  const prepared = useRef<PreparedAiAutoSend | null>(null);
  const generation = useRef(0);
  const load = useCallback(() => {
    const token = ++generation.current, abort = new AbortController();
    api.read(scope, abort.signal).then((view) => { if (generation.current === token) { setSettings(view); setPhase('READY'); } },
      (error) => { if (generation.current !== token) return; setSettings(null); setPhase(error instanceof AiAutoSendError && (error.kind === 'FORBIDDEN' || error.kind === 'SESSION') ? 'HIDDEN' : 'UNAVAILABLE'); });
    return abort;
  }, [api, scope]);
  useEffect(() => { const abort = load(); return () => { ++generation.current; abort.abort(); }; }, [load]);
  useEffect(() => onShellPrivacyEvent(() => { ++generation.current; prepared.current = null; setSettings(null); setPending(null); setPhase('LOADING'); }), []);
  const send = useCallback(async () => {
    const command = prepared.current;
    if (!command) return;
    const token = generation.current;
    setPending({ state: 'SENDING' });
    try {
      const next = await api.send(command);
      if (generation.current !== token || prepared.current !== command) return;
      prepared.current = null; setSettings(next); setPending({ state: 'SAVED' });
    } catch (error) {
      if (generation.current !== token || prepared.current !== command) return;
      const kind = error instanceof AiAutoSendError ? error.kind : 'UNKNOWN';
      if (kind === 'SESSION') { prepared.current = null; setPending(null); setPhase('HIDDEN'); return; }
      if (kind !== 'UNKNOWN') { prepared.current = null; load(); }
      setPending({ state: kind });
    }
  }, [api, load]);
  const onChange = useCallback((on: boolean) => {
    if (prepared.current || !settings) return;
    try { prepared.current = prepareAiAutoSend(scope, on, settings.version); } catch { setPending({ state: 'INVALID' }); return; }
    void send();
  }, [scope, send, settings]);
  return <AiAutoSendView language={preferences.language} phase={phase} settings={settings} pending={pending} onChange={onChange} onRetry={() => void send()}/>;
}

export function AiAutoSendSettingsPage(): React.ReactElement {
  const { preferences } = useLocale();
  const shell = useSchoolShell();
  const t = aiAutoSendCopy(preferences.language);
  const selection = shell.phase === 'READY' ? shell.selection : null;
  return <section className={page.page} aria-labelledby="ai-auto-send-title" data-shell-private="">
    <header className={page.head}><div><h1 id="ai-auto-send-title">{t.title}</h1><p className={page.intro}>{t.intro}</p></div></header>
    {selection
      ? <AiAutoSendSwitch key={selection.schoolId.toLowerCase()} scope={{ organizationId: selection.organizationId, schoolId: selection.schoolId }}/>
      : <p className={page.notice} role="status">{t.waiting}</p>}
  </section>;
}
