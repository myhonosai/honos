/** 0828 copy (en, ko, es): move to a smaller plan from the next bill, or to a bigger one now. Prices come from the server; this only words them. */
export type PlanChangesLanguage = 'en' | 'ko' | 'es';
export interface PlanChangesCopy {
  title: string; current: string; nextBill: string; intro: string; perMonth: string; perYear: string; option: string; credits: string;
  choose: string; confirmTitle: string; confirmBody: string; confirm: string; cancel: string; busy: string; done: string; pending: string;
  upConfirmTitle: string; upConfirmBody: string; upConfirm: string; upDone: string;
  checkAgain: string; history: string; kind: string; statusApplied: string; statusPending: string; statusFailed: string;
  failed: Record<'PROVIDER_REJECTED' | 'CHANGED_BEFORE_PROVIDER', string>; errors: Record<string, string>;
}
const en: PlanChangesCopy = {
  title: 'Your plan', current: '{plan}: {total}', nextBill: 'Next bill: {date}',
  intro: 'You can change your plan any time. A bigger plan starts now, and today you pay only the difference for the rest of this billing period. A smaller plan starts at your next bill, with no refund for time already paid.',
  perMonth: '{amount} a month', perYear: '{amount} a year', option: '{plan} at {total}', credits: '{credits} Creative Studio credits a month',
  choose: 'Switch to {plan}', confirmTitle: 'Switch to {plan} at your next bill?',
  confirmBody: 'From your next bill you pay {total}. Until then you keep {current}. Its extra Creative Studio credits stop then and do not carry over.',
  confirm: 'Yes, switch at my next bill',
  upConfirmTitle: 'Move up to {plan} now?',
  upConfirmBody: 'It starts now. Today you pay the difference for the rest of this billing period, then {total} from your next bill. Its extra Creative Studio credits for this month are added now.',
  upConfirm: 'Yes, move up now', upDone: 'Done. {plan} starts now. You paid {amount} today.', cancel: 'Cancel', busy: 'Working…', done: 'Done. {plan} starts at your next bill.',
  pending: 'Your change is saved and waits for the payment provider. Press Check again to finish it; nothing happens twice.',
  checkAgain: 'Check again', history: 'Plan changes', kind: '{from} to {to}', statusApplied: 'Done', statusPending: 'Waiting for the payment provider', statusFailed: 'Not made',
  failed: { PROVIDER_REJECTED: 'The payment provider did not accept the change. Nothing changed.', CHANGED_BEFORE_PROVIDER: 'Your subscription was changed somewhere else first, so nothing changed. Contact HON support.' },
  errors: {
    SAAS_PLAN_PRICE_CONFIRMATION_REQUIRED: 'The total changed since you opened this page. Nothing changed; check the new total and confirm again.',
    SAAS_PLAN_CHANGE_IN_PROGRESS: 'Another change is still waiting. Try again in a moment.',
    SAAS_PLAN_CHANGE_NOT_ALLOWED: 'That plan cannot be chosen here. Nothing changed.',
    SAAS_PLAN_CHANGE_UNAVAILABLE: 'Plan changes are not available for this subscription right now. Nothing changed.',
    SAAS_SCHEDULE_PROVIDER_MODE_MISMATCH: 'Your change is saved, but payments are not connected here yet. Nothing was sent.',
    FORBIDDEN: 'Only a group owner, or a person who manages the plan at every location, can change the plan.',
    UNKNOWN: 'HON could not confirm the change. It may still be waiting; press Check again before trying anything else.',
    OTHER: 'That did not work. Nothing changed.',
  },
};
const ko: PlanChangesCopy = {
  title: '내 요금제', current: '{plan}: {total}', nextBill: '다음 결제일: {date}',
  intro: '언제든지 요금제를 바꿀 수 있습니다. 더 큰 요금제는 바로 시작되며, 오늘은 이번 결제 기간의 남은 기간에 대한 차액만 냅니다. 더 작은 요금제는 다음 결제일부터 적용되며, 이미 결제한 기간은 환불되지 않습니다.',
  perMonth: '월 {amount}', perYear: '연 {amount}', option: '{plan} {total}', credits: '매월 Creative Studio 크레딧 {credits}',
  choose: '{plan}(으)로 변경', confirmTitle: '다음 결제일부터 {plan}(으)로 바꿀까요?',
  confirmBody: '다음 결제일부터 {total}을(를) 냅니다. 그때까지 {current}을(를) 그대로 사용합니다. 추가 Creative Studio 크레딧은 그때 끝나며 이월되지 않습니다.',
  confirm: '네, 다음 결제일부터 바꿉니다',
  upConfirmTitle: '지금 {plan}(으)로 올릴까요?',
  upConfirmBody: '바로 시작됩니다. 오늘은 이번 결제 기간의 남은 기간에 대한 차액을 내고, 다음 결제일부터 {total}을(를) 냅니다. 이번 달 추가 Creative Studio 크레딧이 지금 더해집니다.',
  upConfirm: '네, 지금 올립니다', upDone: '완료되었습니다. {plan}이(가) 지금 시작됩니다. 오늘 {amount}을(를) 결제했습니다.', cancel: '취소', busy: '처리 중…', done: '완료되었습니다. 다음 결제일부터 {plan}이(가) 적용됩니다.',
  pending: '변경이 저장되었고 결제 회사의 답을 기다립니다. 다시 확인을 눌러 마무리하세요. 두 번 처리되지 않습니다.',
  checkAgain: '다시 확인', history: '요금제 변경', kind: '{from} → {to}', statusApplied: '완료', statusPending: '결제 회사 응답 대기 중', statusFailed: '변경 안 됨',
  failed: { PROVIDER_REJECTED: '결제 회사가 변경을 받아들이지 않았습니다. 바뀐 것은 없습니다.', CHANGED_BEFORE_PROVIDER: '구독이 다른 곳에서 먼저 바뀌어 아무것도 바뀌지 않았습니다. HON 지원팀에 문의하세요.' },
  errors: {
    SAAS_PLAN_PRICE_CONFIRMATION_REQUIRED: '페이지를 연 뒤 합계가 바뀌었습니다. 바뀐 것은 없습니다. 새 합계를 확인하고 다시 확인하세요.',
    SAAS_PLAN_CHANGE_IN_PROGRESS: '다른 변경이 아직 대기 중입니다. 잠시 후 다시 시도하세요.',
    SAAS_PLAN_CHANGE_NOT_ALLOWED: '그 요금제는 여기서 고를 수 없습니다. 바뀐 것은 없습니다.',
    SAAS_PLAN_CHANGE_UNAVAILABLE: '지금은 이 구독의 요금제를 바꿀 수 없습니다. 바뀐 것은 없습니다.',
    SAAS_SCHEDULE_PROVIDER_MODE_MISMATCH: '변경은 저장되었지만 여기서는 아직 결제가 연결되지 않았습니다. 아무것도 보내지 않았습니다.',
    FORBIDDEN: '그룹 소유자나 모든 지점의 요금제를 관리하는 사람만 요금제를 바꿀 수 있습니다.',
    UNKNOWN: 'HON이 변경을 확인하지 못했습니다. 아직 대기 중일 수 있으니 다른 것을 하기 전에 다시 확인을 누르세요.',
    OTHER: '처리되지 않았습니다. 바뀐 것은 없습니다.',
  },
};
const es: PlanChangesCopy = {
  title: 'Su plan', current: '{plan}: {total}', nextBill: 'Próximo cobro: {date}',
  intro: 'Puede cambiar su plan en cualquier momento. Un plan más grande empieza ahora y hoy solo paga la diferencia por el resto de este periodo. Un plan más pequeño empieza en su próximo cobro, sin reembolso del tiempo ya pagado.',
  perMonth: '{amount} al mes', perYear: '{amount} al año', option: '{plan} por {total}', credits: '{credits} créditos de Creative Studio al mes',
  choose: 'Cambiar a {plan}', confirmTitle: '¿Cambiar a {plan} en su próximo cobro?',
  confirmBody: 'Desde su próximo cobro paga {total}. Hasta entonces conserva {current}. Sus créditos extra de Creative Studio terminan entonces y no se acumulan.',
  confirm: 'Sí, cambiar en mi próximo cobro',
  upConfirmTitle: '¿Subir a {plan} ahora?',
  upConfirmBody: 'Empieza ahora. Hoy paga la diferencia por el resto de este periodo y luego {total} desde su próximo cobro. Sus créditos extra de Creative Studio de este mes se agregan ahora.',
  upConfirm: 'Sí, subir ahora', upDone: 'Listo. {plan} empieza ahora. Hoy pagó {amount}.', cancel: 'Cancelar', busy: 'Procesando…', done: 'Listo. {plan} empieza en su próximo cobro.',
  pending: 'Su cambio está guardado y espera al proveedor de pagos. Presione Revisar de nuevo para terminarlo; nada pasa dos veces.',
  checkAgain: 'Revisar de nuevo', history: 'Cambios de plan', kind: '{from} a {to}', statusApplied: 'Hecho', statusPending: 'Esperando al proveedor de pagos', statusFailed: 'No se hizo',
  failed: { PROVIDER_REJECTED: 'El proveedor de pagos no aceptó el cambio. No cambió nada.', CHANGED_BEFORE_PROVIDER: 'Su suscripción se cambió antes en otro lugar, así que no cambió nada. Contacte a soporte de HON.' },
  errors: {
    SAAS_PLAN_PRICE_CONFIRMATION_REQUIRED: 'El total cambió desde que abrió esta página. No cambió nada; revise el nuevo total y confirme otra vez.',
    SAAS_PLAN_CHANGE_IN_PROGRESS: 'Otro cambio sigue esperando. Intente de nuevo en un momento.',
    SAAS_PLAN_CHANGE_NOT_ALLOWED: 'Ese plan no se puede elegir aquí. No cambió nada.',
    SAAS_PLAN_CHANGE_UNAVAILABLE: 'Los cambios de plan no están disponibles para esta suscripción ahora. No cambió nada.',
    SAAS_SCHEDULE_PROVIDER_MODE_MISMATCH: 'Su cambio está guardado, pero los pagos aún no están conectados aquí. No se envió nada.',
    FORBIDDEN: 'Solo un dueño del grupo, o una persona que administra el plan en todas las sedes, puede cambiar el plan.',
    UNKNOWN: 'HON no pudo confirmar el cambio. Puede seguir esperando; presione Revisar de nuevo antes de intentar otra cosa.',
    OTHER: 'No funcionó. No cambió nada.',
  },
};
export const PLAN_CHANGES_COPY: Record<PlanChangesLanguage, PlanChangesCopy> = { en, ko, es };
export const planChangesCopy = (language: string): PlanChangesCopy =>
  PLAN_CHANGES_COPY[(language in PLAN_CHANGES_COPY ? language : 'en') as PlanChangesLanguage];
