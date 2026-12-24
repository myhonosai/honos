'use client';
import React from 'react';
import { STAFF_ALERT_SWITCHES } from '@hon/contracts';
import { useLocale } from '../localization/provider';
import { useSchoolShell } from '../school-shell/context';
import { StaffAlertSwitches } from './staff-alert-switches';
import { StaffAlertTexts } from './staff-alert-texts';
import styles from '../membership-changes/membership-changes.module.css';

/** Settings › Staff alerts (0795): one place for every email alert a staff member can turn on at the chosen school. */
export const STAFF_ALERT_SETTINGS_COPY = {
  en: { title: 'Staff alerts', intro: 'Choose which events email or text you at this school. Everyone sets their own.', waiting: 'Checking your school…',
    summaryTitle: 'Staff alerts', summaryLine: 'Emails when a lead, text, booking, failed payment, ending membership or promotion happens.' },
  ko: { title: '직원 알림', intro: '이 학교에서 어떤 일이 생기면 이메일이나 문자를 받을지 고르세요. 각자 따로 설정합니다.', waiting: '학교를 확인하는 중…',
    summaryTitle: '직원 알림', summaryLine: '리드, 문자, 예약, 결제 실패, 끝나는 회원권, 승급이 있을 때 이메일을 보냅니다.' },
  es: { title: 'Alertas del personal', intro: 'Elige qué eventos te avisan por email o texto en esta escuela. Cada persona elige las suyas.', waiting: 'Revisando tu escuela…',
    summaryTitle: 'Alertas del personal', summaryLine: 'Emails cuando llega un prospecto, texto, reserva, pago fallido, membresía que termina o promoción.' },
} as const;
export const staffAlertSettingsCopy = (language: string) =>
  STAFF_ALERT_SETTINGS_COPY[(language in STAFF_ALERT_SETTINGS_COPY ? language : 'en') as keyof typeof STAFF_ALERT_SETTINGS_COPY];

export function StaffAlertSettings(): React.ReactElement {
  const { preferences } = useLocale();
  const shell = useSchoolShell();
  const c = staffAlertSettingsCopy(preferences.language);
  const selection = shell.phase === 'READY' ? shell.selection : null;
  return <section className={styles.page} aria-labelledby="staff-alert-settings-title" data-shell-private="">
    <header className={styles.head}><div>
      <h1 id="staff-alert-settings-title">{c.title}</h1>
      <p className={styles.intro}>{c.intro}</p>
    </div></header>
    {selection
      ? <React.Fragment key={selection.schoolId.toLowerCase()}>
        <StaffAlertSwitches scope={{ organizationId: selection.organizationId, schoolId: selection.schoolId }} kinds={STAFF_ALERT_SWITCHES}/>
        <StaffAlertTexts scope={{ organizationId: selection.organizationId, schoolId: selection.schoolId }}/>
      </React.Fragment>
      : <p className={styles.notice} role="status">{c.waiting}</p>}
  </section>;
}
