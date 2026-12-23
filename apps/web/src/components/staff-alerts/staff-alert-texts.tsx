'use client';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { StaffAlertPhone, StaffAlertPhoneInput, StaffAlertPhoneVerifyInput } from '@hon/contracts';
import { useLocale } from '../localization/provider';
import { onShellPrivacyEvent } from '../school-shell/privacy';
import {
  STAFF_ALERT_PHONE_API, StaffAlertError, prepareStaffAlertPhone, toE164,
  type PreparedStaffAlerts, type StaffAlertFailure, type StaffAlertPhoneApi, type StaffAlertScope,
} from './http';
import s from '../comms-kit/comms.module.css';
import a from './staff-alerts.module.css';

/**
 * 0820 "Text me about new leads": each staff member adds their own mobile, confirms it with the 6-digit code HON texts to it,
 * then turns the switch on. New-lead texts go to whoever is on shift (scheduled now or clocked in); owners also get a text
 * when nobody answers a lead within 10 minutes. The server checks everything and sends nothing from here.
 */
type Lang = 'en' | 'ko' | 'es';
type Words = 'title' | 'intro' | 'phone' | 'sendCode' | 'code' | 'confirm' | 'newCode' | 'codeSent' | 'wrongCode' | 'limit' | 'expired'
  | 'badPhone' | 'switch' | 'remove' | 'change' | 'needsPeople' | 'noSender' | 'saving' | 'saved' | 'unknown' | 'retry' | 'failed' | 'forbidden' | 'verifiedAs' | 'stop';
const COPY: Record<Lang, Record<Words, string>> = {
  en: { title: 'Text me', intro: 'Get a text when a new lead comes in while you are on shift. Owners also get a text if nobody answers a lead within 10 minutes. No texts 9 pm to 8 am.',
    phone: 'Your mobile number', sendCode: 'Text me a code', code: '6-digit code', confirm: 'Confirm', newCode: 'Send a new code',
    codeSent: 'A code is on its way to {phone}. It expires in 10 minutes. If it does not arrive, send a new one.', wrongCode: 'That code did not match. Try again.',
    limit: 'Three codes were sent in the last hour. Try again later.', expired: 'That code has expired. Send a new one.',
    badPhone: 'Enter a mobile number, for example (555) 555-0123 or +44 7700 900123.', switch: 'Text me about new leads',
    remove: 'Remove my number', change: 'Change number', needsPeople: 'Lead texts need access to People.',
    noSender: 'Your school needs an active texting number before HON can text you.', saving: 'Saving…', saved: 'Saved.',
    unknown: 'We could not confirm the change. Retry; it is safe to repeat.', retry: 'Retry', failed: 'Text settings could not be loaded.',
    forbidden: 'Your role does not allow this at this school.', verifiedAs: 'Confirmed: {phone}', stop: 'Reply STOP to any alert text to stop them.' },
  ko: { title: '문자 알림', intro: '근무 중에 새 리드가 들어오면 문자를 받습니다. 10분 안에 아무도 답하지 않으면 원장님도 문자를 받습니다. 밤 9시부터 아침 8시까지는 보내지 않습니다.',
    phone: '휴대폰 번호', sendCode: '코드 받기', code: '6자리 코드', confirm: '확인', newCode: '새 코드 받기',
    codeSent: '{phone}(으)로 코드를 보내는 중입니다. 10분 뒤 만료됩니다. 받지 못했다면 새 코드를 받으세요.', wrongCode: '코드가 맞지 않습니다. 다시 입력하세요.',
    limit: '지난 한 시간 동안 코드를 세 번 보냈습니다. 나중에 다시 시도하세요.', expired: '코드가 만료되었습니다. 새 코드를 받으세요.',
    badPhone: '휴대폰 번호를 입력하세요. 예: (555) 555-0123 또는 +82 10 1234 5678.', switch: '새 리드를 문자로 알려 주기',
    remove: '내 번호 삭제', change: '번호 변경', needsPeople: '리드 문자는 People 권한이 필요합니다.',
    noSender: '학교에 사용 중인 문자 번호가 있어야 HON이 문자를 보낼 수 있습니다.', saving: '저장 중…', saved: '저장했습니다.',
    unknown: '변경을 확인하지 못했습니다. 다시 시도하세요. 반복해도 안전합니다.', retry: '다시 시도', failed: '문자 설정을 불러오지 못했습니다.',
    forbidden: '이 학교에서 이 작업을 할 권한이 없습니다.', verifiedAs: '확인됨: {phone}', stop: '알림 문자에 STOP이라고 답하면 더 이상 받지 않습니다.' },
  es: { title: 'Avísame por texto', intro: 'Recibe un texto cuando llegue un prospecto mientras estás en turno. Los dueños también reciben uno si nadie responde en 10 minutos. Sin textos de 9 pm a 8 am.',
    phone: 'Tu número móvil', sendCode: 'Envíame un código', code: 'Código de 6 dígitos', confirm: 'Confirmar', newCode: 'Enviar otro código',
    codeSent: 'Un código va en camino a {phone}. Vence en 10 minutos. Si no llega, pide uno nuevo.', wrongCode: 'El código no coincide. Inténtalo de nuevo.',
    limit: 'Se enviaron tres códigos en la última hora. Inténtalo más tarde.', expired: 'El código venció. Pide uno nuevo.',
    badPhone: 'Escribe un número móvil, por ejemplo (555) 555-0123 o +52 55 1234 5678.', switch: 'Avísame por texto de nuevos prospectos',
    remove: 'Quitar mi número', change: 'Cambiar número', needsPeople: 'Los textos de prospectos requieren acceso a People.',
    noSender: 'Tu escuela necesita un número de texto activo para que HON te escriba.', saving: 'Guardando…', saved: 'Guardado.',
    unknown: 'No pudimos confirmar el cambio. Reintenta; es seguro repetirlo.', retry: 'Reintentar', failed: 'No se pudo cargar la configuración de textos.',
    forbidden: 'Tu rol no permite esto en esta escuela.', verifiedAs: 'Confirmado: {phone}', stop: 'Responde STOP a cualquier alerta para dejar de recibirlas.' },
};

export type StaffAlertTextsPhase = 'LOADING' | 'READY' | 'HIDDEN' | 'UNAVAILABLE';
export type StaffAlertTextsPending = { state: 'SENDING' } | { state: Exclude<StaffAlertFailure, 'SESSION'> } | { state: 'SAVED' } | { state: 'WRONG_CODE' } | { state: 'BAD_PHONE' };
export type StaffAlertTextsCommand = { action: 'SET'; input: StaffAlertPhoneInput } | { action: 'VERIFY'; input: StaffAlertPhoneVerifyInput };

export function StaffAlertTextsView({ language, phase, phone, pending, onCommand, onRetry, onBadPhone }: {
  language: string; phase: StaffAlertTextsPhase; phone: StaffAlertPhone | null; pending: StaffAlertTextsPending | null;
  onCommand: (command: StaffAlertTextsCommand) => void; onRetry: () => void; onBadPhone: () => void;
}): React.ReactElement | null {
  const t = COPY[(language in COPY ? language : 'en') as Lang];
  const [typed, setTyped] = useState('');
  const [code, setCode] = useState('');
  const [editing, setEditing] = useState(false);
  if (phase === 'HIDDEN' || phase === 'LOADING') return null;
  if (phase === 'UNAVAILABLE' || !phone) return <p className={s.muted} data-staff-alert-texts="UNAVAILABLE">{t.failed}</p>;
  const busy = pending?.state === 'SENDING' || pending?.state === 'UNKNOWN';
  const shown = phone.phoneE164 ?? '';
  const stage = !phone.phoneE164 || editing ? 'NUMBER' : phone.verified ? 'VERIFIED' : 'CODE';
  const sendNumber = (e: React.FormEvent) => {
    e.preventDefault();
    const e164 = toE164(typed);
    if (!e164) { onBadPhone(); return; }
    setEditing(false); setCode('');
    onCommand({ action: 'SET', input: { phoneE164: e164, leadTexts: phone.leadTexts && phone.canLeads } });
  };
  const sendCode = (e: React.FormEvent) => { e.preventDefault(); if (/^[0-9]{6}$/.test(code)) onCommand({ action: 'VERIFY', input: { code } }); };
  return <div className={a.box} data-staff-alert-texts={stage}>
    <strong>{t.title}</strong>
    <p className={s.muted}>{t.intro}</p>
    {!phone.schoolCanText ? <p className={s.muted} data-staff-alert-texts-no-sender="">{t.noSender}</p> : null}
    <fieldset className={a.list} disabled={busy}>
      {stage === 'NUMBER' ? <form className={a.row} onSubmit={sendNumber}>
        <label>{t.phone}<input type="tel" name="staff-alert-phone" autoComplete="tel" inputMode="tel" value={typed} onChange={(e) => setTyped(e.currentTarget.value)}/></label>
        <button type="submit" className={s.button}>{t.sendCode}</button>
      </form> : null}
      {stage === 'CODE' ? <>
        <p role="status">{t.codeSent.replace('{phone}', shown)}</p>
        <form className={a.row} onSubmit={sendCode}>
          <label>{t.code}<input name="staff-alert-code" autoComplete="one-time-code" inputMode="numeric" pattern="[0-9]{6}" maxLength={6} value={code}
            onChange={(e) => setCode(e.currentTarget.value.replace(/[^0-9]/g, ''))}/></label>
          <button type="submit" className={s.button}>{t.confirm}</button>
          <button type="button" className={s.button} onClick={() => onCommand({ action: 'SET', input: { phoneE164: shown, leadTexts: phone.leadTexts } })}>{t.newCode}</button>
          <button type="button" className={s.button} onClick={() => { setTyped(''); setEditing(true); }}>{t.change}</button>
        </form>
      </> : null}
      {stage === 'VERIFIED' ? <>
        <p>{t.verifiedAs.replace('{phone}', shown)}</p>
        <label><input type="checkbox" name="staff-alert-lead-texts" checked={phone.leadTexts} disabled={!phone.leadTexts && !phone.canLeads}
          onChange={(e) => onCommand({ action: 'SET', input: { phoneE164: shown, leadTexts: e.currentTarget.checked } })}/>{t.switch}</label>
        {!phone.canLeads ? <p className={s.muted}>{t.needsPeople}</p> : null}
        <div className={s.actions}>
          <button type="button" className={s.button} onClick={() => { setTyped(''); setEditing(true); }}>{t.change}</button>
          <button type="button" className={s.button} onClick={() => onCommand({ action: 'SET', input: { phoneE164: null, leadTexts: false } })}>{t.remove}</button>
        </div>
        <p className={s.muted}>{t.stop}</p>
      </> : null}
    </fieldset>
    <div aria-live="polite" className={s.actions}>
      {pending?.state === 'SENDING' ? <span role="status">{t.saving}</span> : null}
      {pending?.state === 'SAVED' && stage !== 'CODE' ? <span role="status">{t.saved}</span> : null}
      {pending?.state === 'WRONG_CODE' ? <span role="alert">{t.wrongCode}</span> : null}
      {pending?.state === 'BAD_PHONE' ? <span role="alert">{t.badPhone}</span> : null}
      {pending?.state === 'CODE_LIMIT' ? <span role="alert">{t.limit}</span> : null}
      {pending?.state === 'CODE_EXPIRED' ? <span role="alert">{t.expired}</span> : null}
      {pending?.state === 'FORBIDDEN' ? <span role="alert">{t.forbidden}</span> : null}
      {pending?.state === 'UNKNOWN' ? <><span role="alert">{t.unknown}</span><button type="button" className={s.button} onClick={onRetry}>{t.retry}</button></> : null}
      {pending && ['INVALID', 'CONFLICT', 'UNAVAILABLE'].includes(pending.state) ? <span role="alert">{t.failed}</span> : null}
    </div>
  </div>;
}

/** Container for exactly the verified school passed in; the parent keys it by school so a school change remounts it. */
export function StaffAlertTexts({ scope: given, api = STAFF_ALERT_PHONE_API }: { scope: StaffAlertScope; api?: StaffAlertPhoneApi }): React.ReactElement | null {
  const scope = useMemo(() => ({ organizationId: given.organizationId, schoolId: given.schoolId }), [given.organizationId, given.schoolId]);
  const { preferences } = useLocale();
  const [phase, setPhase] = useState<StaffAlertTextsPhase>('LOADING');
  const [phone, setPhone] = useState<StaffAlertPhone | null>(null);
  const [pending, setPending] = useState<StaffAlertTextsPending | null>(null);
  const prepared = useRef<PreparedStaffAlerts | null>(null);
  const generation = useRef(0);

  const load = useCallback(() => {
    const token = ++generation.current, abort = new AbortController();
    api.read(scope, abort.signal).then((view) => { if (generation.current === token) { setPhone(view); setPhase('READY'); } },
      (error) => { if (generation.current !== token) return; setPhone(null); setPhase(error instanceof StaffAlertError && error.kind === 'FORBIDDEN' ? 'HIDDEN' : 'UNAVAILABLE'); });
    return abort;
  }, [api, scope]);
  useEffect(() => { const abort = load(); return () => { ++generation.current; abort.abort(); }; }, [load]);
  useEffect(() => onShellPrivacyEvent(() => { ++generation.current; prepared.current = null; setPhone(null); setPending(null); setPhase('LOADING'); }), []);

  const send = useCallback(async () => {
    const command = prepared.current;
    if (!command) return;
    const token = generation.current;
    setPending({ state: 'SENDING' });
    try {
      const receipt = await api.send(command);
      if (generation.current !== token || prepared.current !== command) return;
      prepared.current = null; setPhone(receipt.record); setPending({ state: receipt.codeAccepted === false ? 'WRONG_CODE' : 'SAVED' });
    } catch (error) {
      if (generation.current !== token || prepared.current !== command) return;
      const kind = error instanceof StaffAlertError ? error.kind : 'UNKNOWN';
      if (kind === 'SESSION') { prepared.current = null; setPending(null); setPhase('HIDDEN'); return; }
      if (kind !== 'UNKNOWN') prepared.current = null;
      setPending({ state: kind });
      if (kind !== 'UNKNOWN') load();
    }
  }, [api, load]);
  const onCommand = useCallback((command: StaffAlertTextsCommand) => {
    if (prepared.current) return;
    try {
      prepared.current = command.action === 'SET' ? prepareStaffAlertPhone(scope, 'SET', command.input) : prepareStaffAlertPhone(scope, 'VERIFY', command.input);
    } catch { setPending({ state: 'INVALID' }); return; }
    void send();
  }, [scope, send]);

  return <StaffAlertTextsView language={preferences.language} phase={phase} phone={phone} pending={pending} onCommand={onCommand}
    onRetry={() => void send()} onBadPhone={() => setPending({ state: 'BAD_PHONE' })}/>;
}
