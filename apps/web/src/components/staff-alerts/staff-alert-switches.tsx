'use client';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { StaffAlertSettings } from '@hon/contracts';
import { useLocale } from '../localization/provider';
import { onShellPrivacyEvent } from '../school-shell/privacy';
import { STAFF_ALERTS_API, StaffAlertError, prepareStaffAlerts, type PreparedStaffAlerts, type StaffAlertFailure, type StaffAlertScope, type StaffAlertsApi } from './http';
import s from '../comms-kit/comms.module.css';
import a from './staff-alerts.module.css';

/**
 * 0780 "Email me when": each staff member's own switches for new leads (from forms, ads, the kiosk or the family app) and
 * new texts or website chats at this school. A school owner is on until they turn it off. The server decides who may turn
 * each on and sends nothing from here. Shown on Leads and Texts.
 */
type Lang = 'en' | 'ko' | 'es';
const COPY: Record<Lang, Record<'title' | 'leads' | 'messages' | 'saving' | 'saved' | 'unknown' | 'retry' | 'forbidden' | 'failed' | 'noLeads' | 'noMessages' | 'note', string>> = {
  en: { title: 'Email me when', leads: 'a new lead comes in', messages: 'a text or website chat comes in', saving: 'Saving…', saved: 'Saved.',
    unknown: 'We could not confirm the change. Retry; it is safe to repeat.', retry: 'Retry', forbidden: 'Your role does not allow this alert at this school.',
    failed: 'Alert settings could not be loaded.', noLeads: 'Lead alerts need access to People.', noMessages: 'Message alerts need access to Texts.',
    note: 'Sent to your own account email within a minute. Message alerts go to the assigned staff member, or to everyone who turned them on when no one is assigned.' },
  ko: { title: '이메일 알림', leads: '새 리드가 들어올 때', messages: '문자 또는 웹사이트 채팅이 올 때', saving: '저장 중…', saved: '저장했습니다.',
    unknown: '변경을 확인하지 못했습니다. 다시 시도하세요. 반복해도 안전합니다.', retry: '다시 시도', forbidden: '이 학교에서 이 알림을 켤 권한이 없습니다.',
    failed: '알림 설정을 불러오지 못했습니다.', noLeads: '리드 알림은 People 권한이 필요합니다.', noMessages: '메시지 알림은 Texts 권한이 필요합니다.',
    note: '1분 안에 본인 계정 이메일로 보냅니다. 메시지 알림은 담당 직원에게, 담당자가 없으면 알림을 켠 모든 직원에게 갑니다.' },
  es: { title: 'Avísame por email cuando', leads: 'llegue un nuevo prospecto', messages: 'llegue un texto o chat del sitio web', saving: 'Guardando…', saved: 'Guardado.',
    unknown: 'No pudimos confirmar el cambio. Reintenta; es seguro repetirlo.', retry: 'Reintentar', forbidden: 'Tu rol no permite esta alerta en esta escuela.',
    failed: 'No se pudieron cargar las alertas.', noLeads: 'Las alertas de prospectos requieren acceso a People.', noMessages: 'Las alertas de mensajes requieren acceso a Texts.',
    note: 'Se envía a tu email de cuenta en un minuto. Las alertas de mensajes van al miembro asignado, o a todos los que las activaron si no hay nadie asignado.' },
};

export type StaffAlertsPhase = 'LOADING' | 'READY' | 'HIDDEN' | 'UNAVAILABLE';
export type StaffAlertsPending = { state: 'SENDING' } | { state: Exclude<StaffAlertFailure, 'SESSION'> } | { state: 'SAVED' };

export function StaffAlertSwitchesView({ language, phase, settings, pending, onChange, onRetry }: {
  language: string; phase: StaffAlertsPhase; settings: StaffAlertSettings | null; pending: StaffAlertsPending | null;
  onChange: (next: { newLeads: boolean; newMessages: boolean }) => void; onRetry: () => void;
}): React.ReactElement | null {
  const t = COPY[(language in COPY ? language : 'en') as Lang];
  if (phase === 'HIDDEN' || phase === 'LOADING') return null;
  if (phase === 'UNAVAILABLE' || !settings) return <p className={s.muted} data-staff-alerts="UNAVAILABLE">{t.failed}</p>;
  const busy = pending?.state === 'SENDING' || pending?.state === 'UNKNOWN';
  return <div className={a.box} data-staff-alerts="READY">
    <fieldset className={a.switches} disabled={busy}>
      <legend>{t.title}</legend>
      <label><input type="checkbox" name="staff-alert-leads" checked={settings.newLeads} disabled={!settings.newLeads && !settings.canLeads}
        onChange={(e) => onChange({ newLeads: e.currentTarget.checked, newMessages: settings.newMessages })}/>{t.leads}</label>
      <label><input type="checkbox" name="staff-alert-messages" checked={settings.newMessages} disabled={!settings.newMessages && !settings.canMessages}
        onChange={(e) => onChange({ newLeads: settings.newLeads, newMessages: e.currentTarget.checked })}/>{t.messages}</label>
    </fieldset>
    <p className={s.muted}>{t.note}{!settings.canLeads ? ` ${t.noLeads}` : ''}{!settings.canMessages ? ` ${t.noMessages}` : ''}</p>
    <div aria-live="polite" className={s.actions}>
      {pending?.state === 'SENDING' ? <span role="status">{t.saving}</span> : null}
      {pending?.state === 'SAVED' ? <span role="status">{t.saved}</span> : null}
      {pending?.state === 'FORBIDDEN' ? <span role="alert">{t.forbidden}</span> : null}
      {pending?.state === 'UNKNOWN' ? <><span role="alert">{t.unknown}</span><button type="button" className={s.button} onClick={onRetry}>{t.retry}</button></> : null}
      {pending && ['INVALID', 'CONFLICT', 'UNAVAILABLE'].includes(pending.state) ? <span role="alert">{t.failed}</span> : null}
    </div>
  </div>;
}

/** Container for exactly the verified school passed in; the parent keys it by school so a school change remounts it. */
export function StaffAlertSwitches({ scope: given, api = STAFF_ALERTS_API }: { scope: StaffAlertScope; api?: StaffAlertsApi }): React.ReactElement | null {
  const scope = useMemo(() => ({ organizationId: given.organizationId, schoolId: given.schoolId }), [given.organizationId, given.schoolId]);
  const { preferences } = useLocale();
  const [phase, setPhase] = useState<StaffAlertsPhase>('LOADING');
  const [settings, setSettings] = useState<StaffAlertSettings | null>(null);
  const [pending, setPending] = useState<StaffAlertsPending | null>(null);
  const prepared = useRef<PreparedStaffAlerts | null>(null);
  const generation = useRef(0);

  const load = useCallback(() => {
    const token = ++generation.current, abort = new AbortController();
    api.read(scope, abort.signal).then((view) => { if (generation.current === token) { setSettings(view); setPhase('READY'); } },
      (error) => { if (generation.current !== token) return; setSettings(null); setPhase(error instanceof StaffAlertError && error.kind === 'FORBIDDEN' ? 'HIDDEN' : 'UNAVAILABLE'); });
    return abort;
  }, [api, scope]);
  useEffect(() => { const abort = load(); return () => { ++generation.current; abort.abort(); }; }, [load]);
  // A privacy hide drops everything shown and any frozen save.
  useEffect(() => onShellPrivacyEvent(() => { ++generation.current; prepared.current = null; setSettings(null); setPending(null); setPhase('LOADING'); }), []);

  const send = useCallback(async () => {
    const command = prepared.current;
    if (!command) return;
    const token = generation.current;
    setPending({ state: 'SENDING' });
    try {
      const receipt = await api.send(command);
      if (generation.current !== token || prepared.current !== command) return;
      prepared.current = null; setSettings(receipt.record); setPending({ state: 'SAVED' });
    } catch (error) {
      if (generation.current !== token || prepared.current !== command) return;
      const kind = error instanceof StaffAlertError ? error.kind : 'UNKNOWN';
      if (kind === 'SESSION') { prepared.current = null; setPending(null); setPhase('HIDDEN'); return; }
      if (kind !== 'UNKNOWN') prepared.current = null;
      setPending({ state: kind });
      if (kind !== 'UNKNOWN') load();
    }
  }, [api, load]);
  const onChange = useCallback((next: { newLeads: boolean; newMessages: boolean }) => {
    if (prepared.current) return;
    try { prepared.current = prepareStaffAlerts(scope, next.newLeads, next.newMessages); } catch { setPending({ state: 'INVALID' }); return; }
    void send();
  }, [scope, send]);

  return <StaffAlertSwitchesView language={preferences.language} phase={phase} settings={settings} pending={pending} onChange={onChange} onRetry={() => void send()}/>;
}
