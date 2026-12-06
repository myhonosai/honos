/** Campaign-to-revenue report wording (CR1, 0765), en / ko / es. Labels only; nothing here is authority or an outcome. */
const en = {
  pageTitle: 'Campaign revenue',
  pageIntro: 'Which campaigns and lead sources bring leads, new members and money, from your own CRM and payment records.',
  concealed: 'Hidden while this page is not in view.', waiting: 'Checking your school…', noSchool: 'Choose a school to see its campaign revenue.',
  loading: 'Reading the campaign revenue report…', denied: 'You need the reporting permission at this school to see campaign revenue.',
  unavailable: 'The campaign revenue report is not available right now.', refresh: 'Refresh',
  period: 'Leads from', days30: 'Last 30 days', days90: 'Last 90 days', days180: 'Last 180 days', days365: 'Last 12 months',
  kpiLeads: 'Leads', kpiWon: 'Won', kpiMembers: 'New memberships', kpiCollected: 'Money collected', kpiNone: '—',
  colChannel: 'Campaign or source', colLeads: 'Leads', colWon: 'Won', colMembers: 'New memberships', colCollected: 'Collected', colBudget: 'Planned budget',
  campaignTag: 'Campaign', adCampaign: 'Ad campaign {id}', statusPAUSED: 'paused', statusARCHIVED: 'archived', statusDRAFT: 'draft', statusACTIVE: '',
  conversion: '{pct}% won', empty: 'No leads came in during this period.', truncated: 'Showing the 200 channels with the most leads. Totals include every lead.',
  rules: 'How this is counted', rule1: 'A lead counts in the period it came in. Each person\'s first lead in the period gets the credit for their memberships and payments, so nothing is counted twice.',
  rule2: 'New memberships are memberships started after that lead, for the person or someone they pay for.',
  rule3: 'Money collected is recorded tuition payments and successful online payments after that lead, before refunds. It is a working total, not an accounting figure.',
  source_GOOGLE_ADS: 'Google lead forms', source_ZERNIO_META: 'Facebook and Instagram lead ads', source_PUBLIC_FORM: 'Website forms', source_PUBLIC_API: 'Website',
  source_WEBSITE: 'Website', source_WALK_IN_KIOSK: 'Walk-in kiosk', source_WALK_IN: 'Walk-in', source_CONVERSATION_SMS: 'Text messages', source_IMPORT: 'Imported',
  source_STAFF: 'Added by staff', source_REFERRAL: 'Referrals', source_UNKNOWN: 'No source recorded',
};
type Copy = typeof en;
const ko: Copy = {
  pageTitle: '캠페인별 매출',
  pageIntro: '어떤 캠페인과 리드 출처가 리드, 신규 회원, 매출을 가져오는지 CRM과 결제 기록으로 보여 줍니다.',
  concealed: '이 페이지가 보이지 않는 동안 숨겨집니다.', waiting: '학교 확인 중…', noSchool: '캠페인별 매출을 보려면 학교를 선택하세요.',
  loading: '캠페인별 매출 보고서를 읽는 중…', denied: '캠페인별 매출을 보려면 이 학교의 보고서 권한이 필요합니다.',
  unavailable: '지금은 캠페인별 매출 보고서를 볼 수 없습니다.', refresh: '새로 고침',
  period: '리드 기간', days30: '최근 30일', days90: '최근 90일', days180: '최근 180일', days365: '최근 12개월',
  kpiLeads: '리드', kpiWon: '성사', kpiMembers: '신규 회원권', kpiCollected: '수금액', kpiNone: '—',
  colChannel: '캠페인 또는 출처', colLeads: '리드', colWon: '성사', colMembers: '신규 회원권', colCollected: '수금액', colBudget: '계획 예산',
  campaignTag: '캠페인', adCampaign: '광고 캠페인 {id}', statusPAUSED: '일시 중지', statusARCHIVED: '보관됨', statusDRAFT: '초안', statusACTIVE: '',
  conversion: '{pct}% 성사', empty: '이 기간에 들어온 리드가 없습니다.', truncated: '리드가 가장 많은 200개 채널을 보여 줍니다. 합계에는 모든 리드가 포함됩니다.',
  rules: '계산 방법', rule1: '리드는 들어온 기간에 집계됩니다. 기간 내 각 사람의 첫 리드가 그 사람의 회원권과 결제를 인정받아 중복 집계되지 않습니다.',
  rule2: '신규 회원권은 그 리드 이후 본인 또는 본인이 결제하는 사람에게 시작된 회원권입니다.',
  rule3: '수금액은 그 리드 이후 기록된 수업료 결제와 성공한 온라인 결제이며 환불 전 금액입니다. 회계 수치가 아닌 운영 합계입니다.',
  source_GOOGLE_ADS: 'Google 리드 양식', source_ZERNIO_META: 'Facebook·Instagram 리드 광고', source_PUBLIC_FORM: '웹사이트 양식', source_PUBLIC_API: '웹사이트',
  source_WEBSITE: '웹사이트', source_WALK_IN_KIOSK: '워크인 키오스크', source_WALK_IN: '워크인', source_CONVERSATION_SMS: '문자 메시지', source_IMPORT: '가져오기',
  source_STAFF: '직원 추가', source_REFERRAL: '추천', source_UNKNOWN: '출처 기록 없음',
};
const es: Copy = {
  pageTitle: 'Ingresos por campaña',
  pageIntro: 'Qué campañas y fuentes traen contactos, nuevos miembros y dinero, según su propio CRM y sus registros de pago.',
  concealed: 'Oculto mientras esta página no está a la vista.', waiting: 'Comprobando su escuela…', noSchool: 'Elija una escuela para ver sus ingresos por campaña.',
  loading: 'Leyendo el informe de ingresos por campaña…', denied: 'Necesita el permiso de informes en esta escuela para ver los ingresos por campaña.',
  unavailable: 'El informe de ingresos por campaña no está disponible ahora.', refresh: 'Actualizar',
  period: 'Contactos de', days30: 'Últimos 30 días', days90: 'Últimos 90 días', days180: 'Últimos 180 días', days365: 'Últimos 12 meses',
  kpiLeads: 'Contactos', kpiWon: 'Ganados', kpiMembers: 'Nuevas membresías', kpiCollected: 'Dinero cobrado', kpiNone: '—',
  colChannel: 'Campaña o fuente', colLeads: 'Contactos', colWon: 'Ganados', colMembers: 'Nuevas membresías', colCollected: 'Cobrado', colBudget: 'Presupuesto previsto',
  campaignTag: 'Campaña', adCampaign: 'Campaña de anuncios {id}', statusPAUSED: 'en pausa', statusARCHIVED: 'archivada', statusDRAFT: 'borrador', statusACTIVE: '',
  conversion: '{pct}% ganados', empty: 'No llegaron contactos en este periodo.', truncated: 'Se muestran los 200 canales con más contactos. Los totales incluyen todos.',
  rules: 'Cómo se cuenta', rule1: 'Un contacto cuenta en el periodo en que llegó. El primer contacto de cada persona en el periodo recibe el crédito de sus membresías y pagos, así nada se cuenta dos veces.',
  rule2: 'Las nuevas membresías son las iniciadas después de ese contacto, para la persona o alguien por quien paga.',
  rule3: 'El dinero cobrado son pagos de matrícula registrados y pagos en línea exitosos después de ese contacto, antes de reembolsos. Es un total operativo, no contable.',
  source_GOOGLE_ADS: 'Formularios de Google', source_ZERNIO_META: 'Anuncios de Facebook e Instagram', source_PUBLIC_FORM: 'Formularios del sitio', source_PUBLIC_API: 'Sitio web',
  source_WEBSITE: 'Sitio web', source_WALK_IN_KIOSK: 'Quiosco de visitas', source_WALK_IN: 'Visita', source_CONVERSATION_SMS: 'Mensajes de texto', source_IMPORT: 'Importados',
  source_STAFF: 'Añadidos por el personal', source_REFERRAL: 'Referidos', source_UNKNOWN: 'Sin fuente registrada',
};
export type CampaignRevenueKey = keyof Copy;
export const CAMPAIGN_REVENUE_COPY: Record<'en' | 'ko' | 'es', Copy> = { en, ko, es };
export function campaignRevenueText(language: string, key: CampaignRevenueKey, vars: Readonly<Record<string, string | number>> = {}): string {
  const table = CAMPAIGN_REVENUE_COPY[(language === 'ko' || language === 'es') ? language : 'en'];
  return table[key].replace(/\{(\w+)\}/g, (_, k: string) => String(vars[k] ?? ''));
}
/** A known source's name, or the code itself in plain words (GOOGLE_MY_BUSINESS -> "Google my business"). */
export function sourceLabel(language: string, code: string): string {
  const key = `source_${code}` as CampaignRevenueKey;
  if (Object.hasOwn(CAMPAIGN_REVENUE_COPY.en, key)) return campaignRevenueText(language, key);
  const words = code.toLowerCase().replace(/[_.:-]+/g, ' ').trim();
  return words ? words[0]!.toUpperCase() + words.slice(1) : code;
}
