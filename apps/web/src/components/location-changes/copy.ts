/** 0812 copy (en, ko, es): add or close a location after subscribing. Prices come from the server; this only words them. */
export type LocationChangesLanguage = 'en' | 'ko' | 'es';
export interface LocationChangesCopy {
  title: string; intro: string; loading: string; unavailable: string; forbidden: string; retry: string; currentTotal: string;
  perMonth: string; perYear: string; add: string; name: string; slug: string; slugHelp: string; timezone: string; cancel: string;
  addTotal: string; addProrated: string; addFree: string; confirmAdd: string; close: string; closeTotal: string; closeNoRefund: string;
  closeFree: string; confirmClose: string; notClosable: string; waiting: string; busy: string; added: string; closed: string; addedPending: string;
  history: string; statusApplied: string; statusPending: string; statusFailed: string; failed: Record<'PAYMENT_FAILED' | 'PROVIDER_REJECTED' | 'CHANGED_BEFORE_PROVIDER', string>;
  errors: Record<string, string>; kindAdd: string; kindClose: string;
  checkAgain: string; countMismatch: string; closeMembers: string; closeAutopay: string;
}

const en: LocationChangesCopy = {
  title: 'Add or close a location', intro: 'Every location gets its own School CRM and 12,000 creative credits a month.',
  loading: 'Loading your locations…', unavailable: 'Locations could not be loaded. Nothing changed.', forbidden: 'Only a group owner, or a person who manages the plan at every location, can add or close locations.',
  retry: 'Try again', currentTotal: 'Your plan now: {total}', perMonth: '{amount} a month', perYear: '{amount} a year',
  add: 'Add a location', name: 'Location name', slug: 'Web address name', slugHelp: 'Lowercase letters, numbers and hyphens.', timezone: 'Time zone', cancel: 'Cancel',
  addTotal: 'New total: {total} ({extra} for this location).', addProrated: 'Today you pay only for the days left in this billing period. Then the new total from your next bill.',
  addFree: 'Your organization has no paid plan yet, so nothing is charged.', confirmAdd: 'Confirm and add location',
  close: 'Close', closeTotal: 'New total from your next bill: {total}.', closeNoRefund: 'No refund for days already paid. The location is archived now and its records are kept.',
  closeFree: 'Nothing is billed for this location.', confirmClose: 'Confirm and close {name}', notClosable: 'The location that holds the plan stays open.',
  waiting: 'A change is waiting for the payment provider. Press Check again to finish it; nothing happens twice.', busy: 'Working…',
  added: '{name} is added. Open it from the location list.', closed: '{name} is closed.', addedPending: 'The change is saved and waits for the payment provider.',
  history: 'Recent changes', statusApplied: 'Done', statusPending: 'Waiting for the payment provider', statusFailed: 'Not made',
  failed: { PAYMENT_FAILED: 'The card was declined, so no location was added and nothing was charged. Update the card and try again.',
    PROVIDER_REJECTED: 'The payment provider did not accept the change. Nothing was charged or changed.', CHANGED_BEFORE_PROVIDER: 'The plan changed first, so nothing was changed.' },
  errors: {
    SAAS_LOCATION_PRICE_CONFIRMATION_REQUIRED: 'The total changed since you opened this page. Nothing changed; check the new total and confirm again.',
    SAAS_LOCATION_SLUG_TAKEN: 'That web address name is taken. Choose another one.', SAAS_LOCATION_LIMIT: 'An organization can have up to 20 locations.',
    SAAS_LOCATION_CLOSE_NOT_ALLOWED: 'This location cannot be closed here.', SAAS_LOCATION_CHANGE_IN_PROGRESS: 'Another location change is still waiting. Try again in a moment.',
    SAAS_LOCATION_CHANGE_UNAVAILABLE: 'Locations cannot be changed right now (the plan is being set up or is not active). Nothing changed.',
    SAAS_LOCATION_PRICE_UNAVAILABLE: 'This plan has no extra-location price. Contact HON support.', INVALID_SAAS_INPUT: 'Please check the fields. Nothing changed.',
    UNKNOWN: 'HON could not confirm the result yet. Press Check again: nothing happens twice.', FORBIDDEN: 'Only a group owner, or a person who manages the plan at every location, can do this.',
    SAAS_LOCATION_COUNT_MISMATCH: 'Your plan bills a different number of locations than you have open. Contact HON support to fix it first. Nothing changed.',
    SAAS_LOCATION_CLOSE_AUTOPAY_ACTIVE: 'Families still pay by autopay at this location. End those autopay plans first. Nothing changed.',
    OTHER: 'The change was not made. Nothing was charged.',
  },
  kindAdd: 'Added {name}', kindClose: 'Closed {name}',
  checkAgain: 'Check again', countMismatch: 'Your plan bills a different number of locations than you have open (a location was changed by HON support). Contact HON support before you add or close one.',
  closeMembers: '{count} memberships at {name} stop with this location. Their records are kept.',
  closeAutopay: '{name} still has {count} tuition autopay plans. End them first, then close the location.',
};
const ko: LocationChangesCopy = {
  title: '지점 추가 또는 종료', intro: '지점마다 자체 학교 CRM과 매월 12,000 크리에이티브 크레딧이 제공됩니다.',
  loading: '지점을 불러오는 중…', unavailable: '지점을 불러올 수 없습니다. 바뀐 것은 없습니다.', forbidden: '그룹 소유자 또는 모든 지점에서 플랜을 관리하는 사람만 지점을 추가하거나 종료할 수 있습니다.',
  retry: '다시 시도', currentTotal: '현재 플랜: {total}', perMonth: '월 {amount}', perYear: '연 {amount}',
  add: '지점 추가', name: '지점 이름', slug: '웹 주소 이름', slugHelp: '소문자, 숫자, 하이픈만 사용합니다.', timezone: '시간대', cancel: '취소',
  addTotal: '새 합계: {total} (이 지점 {extra}).', addProrated: '오늘은 이번 결제 기간의 남은 일수만 결제합니다. 다음 청구서부터 새 합계가 적용됩니다.',
  addFree: '조직에 아직 유료 플랜이 없어 청구되지 않습니다.', confirmAdd: '확인하고 지점 추가',
  close: '종료', closeTotal: '다음 청구서부터 새 합계: {total}.', closeNoRefund: '이미 결제한 기간은 환불되지 않습니다. 지점 기록은 보관됩니다.',
  closeFree: '이 지점에는 청구되는 금액이 없습니다.', confirmClose: '확인하고 {name} 종료', notClosable: '플랜이 있는 지점은 종료할 수 없습니다.',
  waiting: '결제 제공업체의 응답을 기다리는 변경이 있습니다. 다시 확인을 눌러 마무리하세요. 두 번 처리되지 않습니다.', busy: '처리 중…',
  added: '{name} 지점이 추가되었습니다. 지점 목록에서 여세요.', closed: '{name} 지점이 종료되었습니다.', addedPending: '변경이 저장되었고 결제 제공업체를 기다립니다.',
  history: '최근 변경', statusApplied: '완료', statusPending: '결제 제공업체 대기 중', statusFailed: '처리되지 않음',
  failed: { PAYMENT_FAILED: '카드가 거절되어 지점이 추가되지 않았고 청구되지 않았습니다. 카드를 업데이트한 뒤 다시 시도하세요.',
    PROVIDER_REJECTED: '결제 제공업체가 변경을 받지 않았습니다. 청구나 변경은 없습니다.', CHANGED_BEFORE_PROVIDER: '플랜이 먼저 바뀌어 변경되지 않았습니다.' },
  errors: {
    SAAS_LOCATION_PRICE_CONFIRMATION_REQUIRED: '페이지를 연 뒤 합계가 바뀌었습니다. 바뀐 것은 없습니다. 새 합계를 확인하고 다시 확인하세요.',
    SAAS_LOCATION_SLUG_TAKEN: '이미 사용 중인 웹 주소 이름입니다. 다른 이름을 고르세요.', SAAS_LOCATION_LIMIT: '조직당 지점은 최대 20개입니다.',
    SAAS_LOCATION_CLOSE_NOT_ALLOWED: '이 지점은 여기서 종료할 수 없습니다.', SAAS_LOCATION_CHANGE_IN_PROGRESS: '다른 지점 변경이 아직 대기 중입니다. 잠시 후 다시 시도하세요.',
    SAAS_LOCATION_CHANGE_UNAVAILABLE: '지금은 지점을 바꿀 수 없습니다(플랜 설정 중이거나 비활성). 바뀐 것은 없습니다.',
    SAAS_LOCATION_PRICE_UNAVAILABLE: '이 플랜에는 추가 지점 가격이 없습니다. HON 지원팀에 문의하세요.', INVALID_SAAS_INPUT: '입력란을 확인하세요. 바뀐 것은 없습니다.',
    UNKNOWN: '아직 결과를 확인하지 못했습니다. 다시 확인을 누르세요. 두 번 처리되지 않습니다.', FORBIDDEN: '그룹 소유자 또는 모든 지점에서 플랜을 관리하는 사람만 할 수 있습니다.',
    SAAS_LOCATION_COUNT_MISMATCH: '플랜이 청구하는 지점 수가 운영 중인 지점 수와 다릅니다. 먼저 HON 지원팀에 문의하세요. 바뀐 것은 없습니다.',
    SAAS_LOCATION_CLOSE_AUTOPAY_ACTIVE: '이 지점에 자동 결제 중인 가족이 있습니다. 먼저 자동 결제를 종료하세요. 바뀐 것은 없습니다.',
    OTHER: '변경되지 않았습니다. 청구된 금액은 없습니다.',
  },
  kindAdd: '{name} 추가', kindClose: '{name} 종료',
  checkAgain: '다시 확인', countMismatch: '플랜이 청구하는 지점 수가 운영 중인 지점 수와 다릅니다(HON 지원팀이 지점을 변경함). 지점을 추가하거나 종료하기 전에 HON 지원팀에 문의하세요.',
  closeMembers: '{name}의 회원권 {count}개가 이 지점과 함께 종료됩니다. 기록은 보관됩니다.',
  closeAutopay: '{name}에 수업료 자동 결제 {count}건이 남아 있습니다. 먼저 종료한 뒤 지점을 닫으세요.',
};
const es: LocationChangesCopy = {
  title: 'Agregar o cerrar una sede', intro: 'Cada sede tiene su propio CRM de escuela y 12,000 créditos creativos al mes.',
  loading: 'Cargando sus sedes…', unavailable: 'No se pudieron cargar las sedes. No cambió nada.', forbidden: 'Solo un dueño del grupo, o quien administra el plan en todas las sedes, puede agregar o cerrar sedes.',
  retry: 'Intentar de nuevo', currentTotal: 'Su plan ahora: {total}', perMonth: '{amount} al mes', perYear: '{amount} al año',
  add: 'Agregar una sede', name: 'Nombre de la sede', slug: 'Nombre para la dirección web', slugHelp: 'Minúsculas, números y guiones.', timezone: 'Zona horaria', cancel: 'Cancelar',
  addTotal: 'Nuevo total: {total} ({extra} por esta sede).', addProrated: 'Hoy paga solo los días que quedan de este período. Luego el nuevo total desde su próxima factura.',
  addFree: 'Su organización aún no tiene un plan pagado, así que no se cobra nada.', confirmAdd: 'Confirmar y agregar sede',
  close: 'Cerrar', closeTotal: 'Nuevo total desde su próxima factura: {total}.', closeNoRefund: 'No hay reembolso por los días ya pagados. La sede queda archivada en sus registros.',
  closeFree: 'Esta sede no tiene cobro.', confirmClose: 'Confirmar y cerrar {name}', notClosable: 'La sede que tiene el plan sigue abierta.',
  waiting: 'Hay un cambio esperando al proveedor de pagos. Pulse Revisar de nuevo para terminarlo; nada pasa dos veces.', busy: 'Procesando…',
  added: 'Se agregó {name}. Ábrala desde la lista de sedes.', closed: 'Se cerró {name}.', addedPending: 'El cambio está guardado y espera al proveedor de pagos.',
  history: 'Cambios recientes', statusApplied: 'Hecho', statusPending: 'Esperando al proveedor de pagos', statusFailed: 'No se hizo',
  failed: { PAYMENT_FAILED: 'La tarjeta fue rechazada, así que no se agregó la sede ni se cobró nada. Actualice la tarjeta e intente de nuevo.',
    PROVIDER_REJECTED: 'El proveedor de pagos no aceptó el cambio. No se cobró ni cambió nada.', CHANGED_BEFORE_PROVIDER: 'El plan cambió antes, así que no cambió nada.' },
  errors: {
    SAAS_LOCATION_PRICE_CONFIRMATION_REQUIRED: 'El total cambió desde que abrió esta página. No cambió nada; revise el nuevo total y confirme otra vez.',
    SAAS_LOCATION_SLUG_TAKEN: 'Ese nombre de dirección web ya existe. Elija otro.', SAAS_LOCATION_LIMIT: 'Una organización puede tener hasta 20 sedes.',
    SAAS_LOCATION_CLOSE_NOT_ALLOWED: 'Esta sede no se puede cerrar aquí.', SAAS_LOCATION_CHANGE_IN_PROGRESS: 'Otro cambio de sede sigue esperando. Intente en un momento.',
    SAAS_LOCATION_CHANGE_UNAVAILABLE: 'Las sedes no se pueden cambiar ahora (el plan se está configurando o no está activo). No cambió nada.',
    SAAS_LOCATION_PRICE_UNAVAILABLE: 'Este plan no tiene precio por sede adicional. Contacte a soporte de HON.', INVALID_SAAS_INPUT: 'Revise los campos. No cambió nada.',
    UNKNOWN: 'HON aún no pudo confirmar el resultado. Pulse Revisar de nuevo: nada pasa dos veces.', FORBIDDEN: 'Solo un dueño del grupo, o quien administra el plan en todas las sedes, puede hacer esto.',
    SAAS_LOCATION_COUNT_MISMATCH: 'Su plan cobra un número de sedes distinto a las que tiene abiertas. Contacte a soporte de HON primero. No cambió nada.',
    SAAS_LOCATION_CLOSE_AUTOPAY_ACTIVE: 'Hay familias que aún pagan con pago automático en esta sede. Termine esos planes primero. No cambió nada.',
    OTHER: 'No se hizo el cambio. No se cobró nada.',
  },
  kindAdd: 'Se agregó {name}', kindClose: 'Se cerró {name}',
  checkAgain: 'Revisar de nuevo', countMismatch: 'Su plan cobra un número de sedes distinto a las que tiene abiertas (soporte de HON cambió una sede). Contacte a soporte de HON antes de agregar o cerrar una.',
  closeMembers: '{count} membresías en {name} terminan con esta sede. Sus registros se guardan.',
  closeAutopay: '{name} aún tiene {count} planes de pago automático de colegiatura. Termínelos primero y luego cierre la sede.',
};
export const LOCATION_CHANGES_COPY: Record<LocationChangesLanguage, LocationChangesCopy> = { en, ko, es };
export const locationChangesCopy = (language: string): LocationChangesCopy =>
  LOCATION_CHANGES_COPY[(language in LOCATION_CHANGES_COPY ? language : 'en') as LocationChangesLanguage];
export const fill = (text: string, vars: Record<string, string>): string => text.replace(/\{(\w+)\}/g, (m, k: string) => vars[k] ?? m);
