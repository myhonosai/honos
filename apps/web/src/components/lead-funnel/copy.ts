/** Lead funnel report wording (0822), en / ko / es. Labels only; nothing here is authority or an outcome. */
const en = {
  pageTitle: 'Lead funnel',
  pageIntro: 'How many new leads booked an intro, came to a trial and became members, by lead source and by the staff member who booked them.',
  concealed: 'Hidden while this page is not in view.', waiting: 'Checking your school…', noSchool: 'Choose a school to see its lead funnel.',
  loading: 'Reading the lead funnel…', denied: 'You need the reporting permission at this school to see the lead funnel.',
  unavailable: 'The lead funnel is not available right now.', refresh: 'Refresh',
  period: 'Leads from', days30: 'Last 30 days', days90: 'Last 90 days', days180: 'Last 180 days', days365: 'Last 12 months',
  stepLeads: 'Leads', stepIntro: 'Intro booked', stepTrial: 'Came to a trial', stepMember: 'Became members',
  ofPrevious: '{pct}% of the step before', none: '—',
  bySource: 'By lead source', byStaff: 'By staff member', colSource: 'Source', colStaff: 'Booked by',
  online: 'Online or by HON', emptySources: 'No leads came in during this period.', emptyStaff: 'No intros were booked for these leads yet.',
  truncated: 'Showing the top 50 rows. Totals include every lead.',
  rules: 'How this is counted', rule1: 'A lead counts in the period it came in. Each step counts leads that reached it or a later step, so a lead who joined without a booked trial still counts all the way.',
  rule2: 'Intro booked means an appointment that was not cancelled. Came to a trial means an appointment marked attended. Became members means the lead was marked won.',
  rule3: 'By staff member credits whoever booked the lead\'s first appointment.',
};
type Copy = typeof en;
const ko: Copy = {
  pageTitle: '리드 퍼널',
  pageIntro: '새 리드 중 몇 명이 체험 예약, 체험 참석, 회원 등록까지 왔는지 리드 출처와 예약한 직원별로 보여 줍니다.',
  concealed: '이 페이지가 보이지 않는 동안 숨겨집니다.', waiting: '학교 확인 중…', noSchool: '리드 퍼널을 보려면 학교를 선택하세요.',
  loading: '리드 퍼널을 읽는 중…', denied: '리드 퍼널을 보려면 이 학교의 보고서 권한이 필요합니다.',
  unavailable: '지금은 리드 퍼널을 볼 수 없습니다.', refresh: '새로 고침',
  period: '리드 기간', days30: '최근 30일', days90: '최근 90일', days180: '최근 180일', days365: '최근 12개월',
  stepLeads: '리드', stepIntro: '소개 예약', stepTrial: '체험 참석', stepMember: '회원 등록',
  ofPrevious: '이전 단계의 {pct}%', none: '—',
  bySource: '리드 출처별', byStaff: '직원별', colSource: '출처', colStaff: '예약한 사람',
  online: '온라인 또는 HON', emptySources: '이 기간에 들어온 리드가 없습니다.', emptyStaff: '아직 이 리드들의 예약이 없습니다.',
  truncated: '상위 50개 행을 보여 줍니다. 합계에는 모든 리드가 포함됩니다.',
  rules: '계산 방법', rule1: '리드는 들어온 기간에 집계됩니다. 각 단계는 그 단계 이상에 도달한 리드를 세므로, 체험 예약 없이 등록한 리드도 끝까지 집계됩니다.',
  rule2: '소개 예약은 취소되지 않은 예약, 체험 참석은 참석으로 표시된 예약, 회원 등록은 성사로 표시된 리드입니다.',
  rule3: '직원별은 리드의 첫 예약을 잡은 사람에게 인정됩니다.',
};
const es: Copy = {
  pageTitle: 'Embudo de contactos',
  pageIntro: 'Cuántos contactos nuevos reservaron una introducción, vinieron a una prueba y se hicieron miembros, por fuente y por la persona del equipo que los reservó.',
  concealed: 'Oculto mientras esta página no está a la vista.', waiting: 'Comprobando su escuela…', noSchool: 'Elija una escuela para ver su embudo de contactos.',
  loading: 'Leyendo el embudo de contactos…', denied: 'Necesita el permiso de informes en esta escuela para ver el embudo de contactos.',
  unavailable: 'El embudo de contactos no está disponible ahora.', refresh: 'Actualizar',
  period: 'Contactos de', days30: 'Últimos 30 días', days90: 'Últimos 90 días', days180: 'Últimos 180 días', days365: 'Últimos 12 meses',
  stepLeads: 'Contactos', stepIntro: 'Introducción reservada', stepTrial: 'Vinieron a una prueba', stepMember: 'Se hicieron miembros',
  ofPrevious: '{pct}% del paso anterior', none: '—',
  bySource: 'Por fuente', byStaff: 'Por persona del equipo', colSource: 'Fuente', colStaff: 'Reservado por',
  online: 'En línea o por HON', emptySources: 'No llegaron contactos en este periodo.', emptyStaff: 'Aún no hay citas reservadas para estos contactos.',
  truncated: 'Se muestran las 50 primeras filas. Los totales incluyen todos los contactos.',
  rules: 'Cómo se cuenta', rule1: 'Un contacto cuenta en el periodo en que llegó. Cada paso cuenta los contactos que llegaron a él o a uno posterior, así que quien se inscribió sin prueba reservada cuenta en todos los pasos.',
  rule2: 'Introducción reservada es una cita no cancelada. Vinieron a una prueba es una cita marcada como asistida. Se hicieron miembros es un contacto marcado como ganado.',
  rule3: 'Por persona del equipo se acredita a quien reservó la primera cita del contacto.',
};
export type LeadFunnelKey = keyof Copy;
export const LEAD_FUNNEL_COPY: Record<'en' | 'ko' | 'es', Copy> = { en, ko, es };
export function leadFunnelText(language: string, key: LeadFunnelKey, vars: Readonly<Record<string, string | number>> = {}): string {
  const table = LEAD_FUNNEL_COPY[(language === 'ko' || language === 'es') ? language : 'en'];
  return table[key].replace(/\{(\w+)\}/g, (_, k: string) => String(vars[k] ?? ''));
}
