/** HQ "bring my number" wording (en / ko / es). Labels only; nothing here is authority or an outcome. */
const en = {
  title: 'Numbers schools are bringing', intro: 'Schools asking to move a number they already have on their own Twilio account. Approve to let HON make the school\'s account, then file HON\'s side with Twilio Support from HON\'s Twilio account.',
  loading: 'Reading number moves…', denied: 'Only HQ can see number moves.', unavailable: 'Number moves could not be loaded.', none: 'No school has asked to bring a number.', refresh: 'Refresh',
  st_REQUESTED: 'Waiting for review', st_APPROVED: 'Approved, setting up', st_WORKING: 'Setting up', st_WAITING: 'Waiting for Twilio',
  st_CONNECTED: 'Moved', st_FAILED: 'Not moved', st_REJECTED: 'Rejected', st_CANCELLED: 'Cancelled',
  from: 'From the school\'s account {sid}', to: 'To the school\'s HON account {sid}', toNotYet: 'The school\'s HON account is made after approval.',
  ownerFiled: 'The owner sent their request {time}.', ownerNotYet: 'The owner has not said they sent their request yet.',
  hqFiled: 'HON filed {time}, ticket {ticket}.', supportText: 'Request to file from HON\'s Twilio account',
  approve: 'Approve', reject: 'Reject', recordTicket: 'Record HON\'s ticket', giveUp: 'Give up',
  ticket: 'Twilio ticket number', ticketHelp: 'Letters, numbers, # or -.', note: 'Reason the school will see', noteOptional: 'Note (optional)',
  confirm: 'Confirm', cancel: 'Cancel', working: 'Saving…', requested: 'Asked {time}', failure: 'Failed: {code}', said: 'Note: {note}',
  done: 'Saved.', e_DENIED: 'Only an HQ owner can do this. Nothing was done.', e_CONFLICT: 'This move changed. Nothing was done. Here is the latest.',
  e_GONE: 'This move is gone. Nothing was done.', e_INVALID: 'Not accepted as written. Nothing was done.', e_UNKNOWN: 'We could not confirm the result. Refresh to see the latest before trying again.', e_SESSION: 'Your session ended.',
};
export type HqTransferKey = keyof typeof en;
const ko: Record<HqTransferKey, string> = {
  title: '학원이 가져오는 번호', intro: '학원이 자체 Twilio 계정에 있는 번호를 옮겨 달라고 요청한 내역입니다. 승인하면 HON이 학원 계정을 만들고, HON의 Twilio 계정에서 Twilio 지원팀에 HON 측 요청을 접수합니다.',
  loading: '번호 이전 내역을 읽는 중…', denied: 'HQ만 번호 이전을 볼 수 있습니다.', unavailable: '번호 이전 내역을 불러오지 못했습니다.', none: '번호를 가져오려는 학원이 없습니다.', refresh: '새로고침',
  st_REQUESTED: '검토 대기', st_APPROVED: '승인됨, 준비 중', st_WORKING: '준비 중', st_WAITING: 'Twilio 대기',
  st_CONNECTED: '이전 완료', st_FAILED: '이전 안 됨', st_REJECTED: '거절됨', st_CANCELLED: '취소됨',
  from: '학원 계정 {sid}에서', to: '학원의 HON 계정 {sid}로', toNotYet: '학원의 HON 계정은 승인 후 만들어집니다.',
  ownerFiled: '원장이 {time}에 요청을 보냈습니다.', ownerNotYet: '원장이 아직 요청을 보냈다고 하지 않았습니다.',
  hqFiled: 'HON이 {time}에 접수, 티켓 {ticket}.', supportText: 'HON의 Twilio 계정에서 접수할 요청',
  approve: '승인', reject: '거절', recordTicket: 'HON 티켓 기록', giveUp: '포기',
  ticket: 'Twilio 티켓 번호', ticketHelp: '문자, 숫자, # 또는 -.', note: '학원에 보일 사유', noteOptional: '메모 (선택)',
  confirm: '확인', cancel: '취소', working: '저장 중…', requested: '{time} 요청', failure: '실패: {code}', said: '메모: {note}',
  done: '저장했습니다.', e_DENIED: 'HQ 소유자만 할 수 있습니다. 아무것도 바뀌지 않았습니다.', e_CONFLICT: '이전 내역이 바뀌었습니다. 아무것도 바뀌지 않았습니다. 최신 내용입니다.',
  e_GONE: '이 이전은 없습니다. 아무것도 바뀌지 않았습니다.', e_INVALID: '받아들여지지 않았습니다. 아무것도 바뀌지 않았습니다.', e_UNKNOWN: '결과를 확인하지 못했습니다. 다시 하기 전에 새로고침하세요.', e_SESSION: '세션이 끝났습니다.',
};
const es: Record<HqTransferKey, string> = {
  title: 'Números que traen las escuelas', intro: 'Escuelas que piden trasladar un número que ya tienen en su propia cuenta de Twilio. Apruebe para que HON cree la cuenta de la escuela y luego envíe la parte de HON al soporte de Twilio desde la cuenta de Twilio de HON.',
  loading: 'Leyendo traslados de número…', denied: 'Solo HQ puede ver los traslados.', unavailable: 'No se pudieron cargar los traslados.', none: 'Ninguna escuela ha pedido traer un número.', refresh: 'Actualizar',
  st_REQUESTED: 'Esperando revisión', st_APPROVED: 'Aprobado, preparando', st_WORKING: 'Preparando', st_WAITING: 'Esperando a Twilio',
  st_CONNECTED: 'Trasladado', st_FAILED: 'No trasladado', st_REJECTED: 'Rechazado', st_CANCELLED: 'Cancelado',
  from: 'Desde la cuenta de la escuela {sid}', to: 'A la cuenta HON de la escuela {sid}', toNotYet: 'La cuenta HON de la escuela se crea después de aprobar.',
  ownerFiled: 'El dueño envió su solicitud {time}.', ownerNotYet: 'El dueño aún no ha dicho que envió su solicitud.',
  hqFiled: 'HON la envió {time}, ticket {ticket}.', supportText: 'Solicitud para enviar desde la cuenta de Twilio de HON',
  approve: 'Aprobar', reject: 'Rechazar', recordTicket: 'Registrar el ticket de HON', giveUp: 'Abandonar',
  ticket: 'Número de ticket de Twilio', ticketHelp: 'Letras, números, # o -.', note: 'Motivo que verá la escuela', noteOptional: 'Nota (opcional)',
  confirm: 'Confirmar', cancel: 'Cancelar', working: 'Guardando…', requested: 'Pedido {time}', failure: 'Falló: {code}', said: 'Nota: {note}',
  done: 'Guardado.', e_DENIED: 'Solo un dueño de HQ puede hacer esto. No se hizo nada.', e_CONFLICT: 'Este traslado cambió. No se hizo nada. Esto es lo más reciente.',
  e_GONE: 'Este traslado ya no existe. No se hizo nada.', e_INVALID: 'No se aceptó. No se hizo nada.', e_UNKNOWN: 'No pudimos confirmar el resultado. Actualice antes de intentarlo de nuevo.', e_SESSION: 'Su sesión terminó.',
};
export const HQ_TRANSFER_LANGUAGES = { en, ko, es } as const;
export function hqTransferText(language: string, key: HqTransferKey, vars: Record<string, string> = {}): string {
  const table = language === 'ko' ? ko : language === 'es' ? es : en;
  return table[key].replace(/\{(\w+)\}/g, (match, name: string) => vars[name] ?? match);
}
