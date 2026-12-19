'use client';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { STAFF_ALERT_PERMISSION_FLAGS, STAFF_ALERT_SWITCHES, type StaffAlertSettings, type StaffAlertSettingsInput, type StaffAlertSwitch } from '@hon/contracts';
import { useLocale } from '../localization/provider';
import { onShellPrivacyEvent } from '../school-shell/privacy';
import { STAFF_ALERTS_API, StaffAlertError, prepareStaffAlerts, type PreparedStaffAlerts, type StaffAlertFailure, type StaffAlertScope, type StaffAlertsApi } from './http';
import s from '../comms-kit/comms.module.css';
import a from './staff-alerts.module.css';

/**
 * 0780/0795 "Email me when": each staff member's own switches at this school for new leads (from forms, ads, the kiosk or
 * the family app), new texts or website chats, family bookings, failed payments, memberships ending without renewal and
 * belt promotions. A school owner is on until they turn one off. The server decides who may turn each on and sends nothing
 * from here. Leads and Texts show the first two; Settings › Staff alerts shows all six.
 */
type Lang = 'en' | 'ko' | 'es';
type Words = 'title' | 'saving' | 'saved' | 'unknown' | 'retry' | 'forbidden' | 'failed' | 'note' | 'allNote';
const COPY: Record<Lang, Record<Words, string>> = {
  en: { title: 'Email me when', saving: 'Saving…', saved: 'Saved.',
    unknown: 'We could not confirm the change. Retry; it is safe to repeat.', retry: 'Retry', forbidden: 'Your role does not allow this alert at this school.',
    failed: 'Alert settings could not be loaded.',
    note: 'Sent to your own account email within a minute. Message alerts go to the assigned staff member, or to everyone who turned them on when no one is assigned.',
    allNote: 'Each person chooses their own alerts. They go to your own account email, usually within a minute; a membership alert comes once, about a week before it ends.' },
  ko: { title: '이메일 알림', saving: '저장 중…', saved: '저장했습니다.',
    unknown: '변경을 확인하지 못했습니다. 다시 시도하세요. 반복해도 안전합니다.', retry: '다시 시도', forbidden: '이 학교에서 이 알림을 켤 권한이 없습니다.',
    failed: '알림 설정을 불러오지 못했습니다.',
    note: '1분 안에 본인 계정 이메일로 보냅니다. 메시지 알림은 담당 직원에게, 담당자가 없으면 알림을 켠 모든 직원에게 갑니다.',
    allNote: '알림은 각자 고릅니다. 보통 1분 안에 본인 계정 이메일로 갑니다. 회원권 알림은 끝나기 약 일주일 전에 한 번 갑니다.' },
  es: { title: 'Avísame por email cuando', saving: 'Guardando…', saved: 'Guardado.',
    unknown: 'No pudimos confirmar el cambio. Reintenta; es seguro repetirlo.', retry: 'Reintentar', forbidden: 'Tu rol no permite esta alerta en esta escuela.',
    failed: 'No se pudieron cargar las alertas.',
    note: 'Se envía a tu email de cuenta en un minuto. Las alertas de mensajes van al miembro asignado, o a todos los que las activaron si no hay nadie asignado.',
    allNote: 'Cada persona elige sus alertas. Llegan a tu email de cuenta, normalmente en un minuto; la de membresía llega una vez, una semana antes de que termine.' },
};
/** Each switch: its words and what access it needs. */
const SWITCH_COPY: Record<Lang, Record<StaffAlertSwitch, { label: string; needs: string }>> = {
  en: {
    newLeads: { label: 'a new lead comes in', needs: 'Lead alerts need access to People.' },
    newMessages: { label: 'a text or website chat comes in', needs: 'Message alerts need access to Texts.' },
    newBookings: { label: 'a family books a class, appointment or event', needs: 'Booking alerts need access to the schedule.' },
    paymentFailures: { label: 'a payment fails', needs: 'Payment alerts need access to Payments.' },
    expiringMemberships: { label: 'a membership ends within a week and is not renewed', needs: 'Membership alerts need access to Memberships.' },
    promotions: { label: 'a student is promoted to a new belt', needs: 'Promotion alerts need access to People.' },
  },
  ko: {
    newLeads: { label: '새 리드가 들어올 때', needs: '리드 알림은 People 권한이 필요합니다.' },
    newMessages: { label: '문자 또는 웹사이트 채팅이 올 때', needs: '메시지 알림은 Texts 권한이 필요합니다.' },
    newBookings: { label: '가족이 수업, 상담 또는 이벤트를 예약할 때', needs: '예약 알림은 일정 권한이 필요합니다.' },
    paymentFailures: { label: '결제가 실패할 때', needs: '결제 알림은 결제 권한이 필요합니다.' },
    expiringMemberships: { label: '회원권이 일주일 안에 끝나고 갱신되지 않았을 때', needs: '회원권 알림은 회원권 권한이 필요합니다.' },
    promotions: { label: '학생이 새 띠로 승급할 때', needs: '승급 알림은 People 권한이 필요합니다.' },
  },
  es: {
    newLeads: { label: 'llegue un nuevo prospecto', needs: 'Las alertas de prospectos requieren acceso a People.' },
    newMessages: { label: 'llegue un texto o chat del sitio web', needs: 'Las alertas de mensajes requieren acceso a Texts.' },
    newBookings: { label: 'una familia reserve una clase, cita o evento', needs: 'Las alertas de reservas requieren acceso al horario.' },
    paymentFailures: { label: 'falle un pago', needs: 'Las alertas de pagos requieren acceso a Pagos.' },
    expiringMemberships: { label: 'una membresía termine en una semana sin renovarse', needs: 'Las alertas de membresías requieren acceso a Membresías.' },
    promotions: { label: 'un estudiante suba de cinturón', needs: 'Las alertas de promociones requieren acceso a People.' },
  },
};
const NAMES: Record<StaffAlertSwitch, string> = {
  newLeads: 'staff-alert-leads', newMessages: 'staff-alert-messages', newBookings: 'staff-alert-bookings', paymentFailures: 'staff-alert-payments',
  expiringMemberships: 'staff-alert-memberships', promotions: 'staff-alert-promotions',
};
const can = (settings: StaffAlertSettings, key: StaffAlertSwitch) => settings[STAFF_ALERT_PERMISSION_FLAGS[key] as keyof StaffAlertSettings] === true;
/** The full six-switch input with one switch changed. */
export function withSwitch(settings: StaffAlertSettings, key: StaffAlertSwitch, on: boolean): StaffAlertSettingsInput {
  return { ...Object.fromEntries(STAFF_ALERT_SWITCHES.map((k) => [k, settings[k]])), [key]: on } as StaffAlertSettingsInput;
}
/** Leads and Texts show their two; Settings › Staff alerts shows all six. */
export const PAGE_SWITCHES: readonly StaffAlertSwitch[] = ['newLeads', 'newMessages'];

export type StaffAlertsPhase = 'LOADING' | 'READY' | 'HIDDEN' | 'UNAVAILABLE';
export type StaffAlertsPending = { state: 'SENDING' } | { state: Exclude<StaffAlertFailure, 'SESSION'> } | { state: 'SAVED' };

export function StaffAlertSwitchesView({ language, phase, settings, pending, onChange, onRetry, kinds = PAGE_SWITCHES }: {
  language: string; phase: StaffAlertsPhase; settings: StaffAlertSettings | null; pending: StaffAlertsPending | null;
  onChange: (next: StaffAlertSettingsInput) => void; onRetry: () => void; kinds?: readonly StaffAlertSwitch[];
}): React.ReactElement | null {
  const lang = (language in COPY ? language : 'en') as Lang;
  const t = COPY[lang], w = SWITCH_COPY[lang];
  if (phase === 'HIDDEN' || phase === 'LOADING') return null;
  if (phase === 'UNAVAILABLE' || !settings) return <p className={s.muted} data-staff-alerts="UNAVAILABLE">{t.failed}</p>;
  const busy = pending?.state === 'SENDING' || pending?.state === 'UNKNOWN';
  const all = kinds.length > PAGE_SWITCHES.length;
  const locked = kinds.filter((k) => !can(settings, k)).map((k) => w[k].needs).join(' ');
  return <div className={a.box} data-staff-alerts="READY">
    <fieldset className={all ? a.list : a.switches} disabled={busy}>
      <legend>{t.title}</legend>
      {kinds.map((k) => <label key={k}><input type="checkbox" name={NAMES[k]} checked={settings[k]} disabled={!settings[k] && !can(settings, k)}
        onChange={(e) => onChange(withSwitch(settings, k, e.currentTarget.checked))}/>{w[k].label}</label>)}
    </fieldset>
    <p className={s.muted}>{all ? t.allNote : t.note}{locked ? ` ${locked}` : ''}</p>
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
export function StaffAlertSwitches({ scope: given, api = STAFF_ALERTS_API, kinds = PAGE_SWITCHES }: { scope: StaffAlertScope; api?: StaffAlertsApi; kinds?: readonly StaffAlertSwitch[] }): React.ReactElement | null {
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
  const onChange = useCallback((next: StaffAlertSettingsInput) => {
    if (prepared.current) return;
    try { prepared.current = prepareStaffAlerts(scope, next); } catch { setPending({ state: 'INVALID' }); return; }
    void send();
  }, [scope, send]);

  return <StaffAlertSwitchesView language={preferences.language} phase={phase} settings={settings} pending={pending} onChange={onChange} onRetry={() => void send()} kinds={kinds}/>;
}
