/** Duplicate contact wording (en / ko / es). Labels only; nothing here is authority. */
const en = {
  button: 'Duplicate', buttonLabel: 'Duplicate {name}', title: 'Duplicate {name}',
  intro: 'Makes a new contact with the same last name, email, phone and family. Type the new person\'s first name.',
  givenName: 'First name', familyName: 'Last name', email: 'Email (optional)', phone: 'Mobile phone (optional)',
  family: 'Family', familyAs: 'Add to {family} as {role}', noFamily: 'Do not add to a family',
  consent: 'Record email and text consent', consentHelp: 'Untick if this person did not agree to hear from the school. Nothing is recorded without an email or phone.',
  save: 'Duplicate', saving: 'Duplicating…', cancel: 'Cancel', retry: 'Try again', discard: 'Start over', close: 'Close',
  saved: '{name} was added. Their card is open.', savedFamily: '{name} was added to {family}. Their card is open.',
  nameMissing: 'Type a first and last name.', emailInvalid: 'Check the email address.', phoneInvalid: 'Check the phone number.',
  denied: 'Your access does not include adding contacts at this school.',
  rejected: 'The copy was not added. Check the details and try again.',
  uncertain: 'We could not confirm everything was saved. Try again sends the same request, so nobody is added twice.',
  partialDenied: '{name} was added, but your access does not include adding them to the family. Ask the school owner to finish it.',
  partialRejected: '{name} was added, but the family link did not go through. Try again sends the same request, so nobody is added twice.',
};
type Key = keyof typeof en;
const ko: Record<Key, string> = {
  button: '복제', buttonLabel: '{name} 복제', title: '{name} 복제',
  intro: '같은 성, 이메일, 전화번호, 가족으로 새 연락처를 만듭니다. 새 사람의 이름을 입력하세요.',
  givenName: '이름', familyName: '성', email: '이메일 (선택)', phone: '휴대전화 (선택)',
  family: '가족', familyAs: '{family}에 {role}(으)로 추가', noFamily: '가족에 추가하지 않음',
  consent: '이메일 및 문자 수신 동의 기록', consentHelp: '이 사람이 학교 연락에 동의하지 않았다면 선택을 해제하세요. 이메일이나 전화번호가 없으면 기록하지 않습니다.',
  save: '복제', saving: '복제 중…', cancel: '취소', retry: '다시 시도', discard: '처음부터', close: '닫기',
  saved: '{name}을(를) 추가했습니다. 카드가 열려 있습니다.', savedFamily: '{name}을(를) {family}에 추가했습니다. 카드가 열려 있습니다.',
  nameMissing: '이름과 성을 입력하세요.', emailInvalid: '이메일 주소를 확인하세요.', phoneInvalid: '전화번호를 확인하세요.',
  denied: '이 학교에서 연락처를 추가할 권한이 없습니다.',
  rejected: '복제본이 추가되지 않았습니다. 내용을 확인하고 다시 시도하세요.',
  uncertain: '모두 저장되었는지 확인하지 못했습니다. 다시 시도하면 같은 요청을 보내므로 중복 추가되지 않습니다.',
  partialDenied: '{name}을(를) 추가했지만 가족에 추가할 권한이 없습니다. 학교 소유자에게 마무리를 요청하세요.',
  partialRejected: '{name}을(를) 추가했지만 가족 연결이 완료되지 않았습니다. 다시 시도하면 같은 요청을 보내므로 중복 추가되지 않습니다.',
};
const es: Record<Key, string> = {
  button: 'Duplicar', buttonLabel: 'Duplicar a {name}', title: 'Duplicar a {name}',
  intro: 'Crea un contacto nuevo con el mismo apellido, correo, teléfono y familia. Escribe el nombre de la persona nueva.',
  givenName: 'Nombre', familyName: 'Apellido', email: 'Correo (opcional)', phone: 'Móvil (opcional)',
  family: 'Familia', familyAs: 'Añadir a {family} como {role}', noFamily: 'No añadir a una familia',
  consent: 'Registrar consentimiento de correo y SMS', consentHelp: 'Desmárcalo si esta persona no aceptó recibir mensajes de la escuela. Sin correo ni teléfono no se registra nada.',
  save: 'Duplicar', saving: 'Duplicando…', cancel: 'Cancelar', retry: 'Reintentar', discard: 'Empezar de nuevo', close: 'Cerrar',
  saved: 'Se añadió a {name}. Su ficha está abierta.', savedFamily: 'Se añadió a {name} a {family}. Su ficha está abierta.',
  nameMissing: 'Escribe nombre y apellido.', emailInvalid: 'Revisa el correo.', phoneInvalid: 'Revisa el número de teléfono.',
  denied: 'Tu acceso no incluye añadir contactos en esta escuela.',
  rejected: 'No se añadió la copia. Revisa los datos e inténtalo de nuevo.',
  uncertain: 'No pudimos confirmar que todo se guardó. Reintentar envía la misma solicitud, así que nadie se añade dos veces.',
  partialDenied: 'Se añadió a {name}, pero tu acceso no incluye añadirlo a la familia. Pide al dueño de la escuela que lo termine.',
  partialRejected: 'Se añadió a {name}, pero el vínculo familiar no se completó. Reintentar envía la misma solicitud, así que nadie se añade dos veces.',
};
export type DuplicateContactKey = Key;
const ALL: Record<string, Record<Key, string>> = { en, ko, es };
export function duplicateContactText(language: string, key: Key, vars: Record<string, string> = {}): string {
  const text = (ALL[language] ?? en)[key];
  return text.replace(/\{(\w+)\}/g, (_, name: string) => vars[name] ?? '');
}
