/** Contact duplicates wording (0794), en / ko / es. Labels only; nothing here is authority. */
const en = {
  title: 'Possible duplicates', intro: 'Contacts that share an email, a mobile number or a full name. Pick who to keep, then merge or mark them as different people.',
  loading: 'Looking for duplicates…', none: 'No likely duplicates. Nice and tidy.', denied: 'Your role doesn’t include merging contacts.',
  unavailable: 'Duplicates couldn’t be loaded. Try again in a moment.', reload: 'Look again', groupCount: '{n} groups found',
  r_EMAIL: 'Same email', r_PHONE: 'Same mobile number', r_NAME: 'Same name',
  keep: 'Keep', suggested: 'Suggested', student: 'Student', memberships: 'Memberships: {n}', openLeads: 'Open leads: {n}', added: 'Added {date}',
  noEmail: 'No email', noPhone: 'No phone',
  mergeInto: 'Merge into {keep}', different: 'Not the same person', sending: 'Saving…', tryAgain: 'Try again', cancel: 'Cancel',
  dismissed: '{a} and {b} won’t be shown as duplicates again.',
  d_DENIED: 'Your role doesn’t include this.', d_MISSING: 'One of these contacts is no longer in your school.', d_INVALID: 'That couldn’t be saved as sent.',
  d_BUSY: 'Nothing was saved because someone else was changing these contacts. Try again.', d_SESSION: 'Your session ended. Sign in again to continue.',
  d_UNKNOWN: 'This couldn’t be confirmed. Try again; it won’t save twice.',
  keepHelp: 'History that can’t move (attendance, payments, memberships) stays with whoever has it, so keep the student when there is one.',
} as const;
export type ContactDuplicatesKey = keyof typeof en;
const ko: Record<ContactDuplicatesKey, string> = {
  title: '중복 가능성', intro: '이메일, 휴대폰 번호 또는 이름이 같은 연락처입니다. 남길 사람을 고른 뒤 병합하거나 다른 사람으로 표시하세요.',
  loading: '중복을 찾는 중…', none: '중복으로 보이는 연락처가 없습니다.', denied: '연락처 병합 권한이 없는 역할입니다.',
  unavailable: '중복 목록을 불러오지 못했습니다. 잠시 후 다시 시도하세요.', reload: '다시 찾기', groupCount: '{n}개 그룹',
  r_EMAIL: '같은 이메일', r_PHONE: '같은 휴대폰 번호', r_NAME: '같은 이름',
  keep: '남기기', suggested: '추천', student: '학생', memberships: '회원권: {n}', openLeads: '진행 중 리드: {n}', added: '{date} 추가',
  noEmail: '이메일 없음', noPhone: '전화 없음',
  mergeInto: '{keep}에 병합', different: '다른 사람입니다', sending: '저장 중…', tryAgain: '다시 시도', cancel: '취소',
  dismissed: '{a}님과 {b}님은 더 이상 중복으로 표시되지 않습니다.',
  d_DENIED: '이 작업 권한이 없는 역할입니다.', d_MISSING: '연락처 중 한 명이 더 이상 학교에 없습니다.', d_INVALID: '보낸 내용으로 저장할 수 없습니다.',
  d_BUSY: '다른 사람이 이 연락처를 변경 중이라 저장되지 않았습니다. 다시 시도하세요.', d_SESSION: '세션이 끝났습니다. 다시 로그인하세요.',
  d_UNKNOWN: '확인되지 않았습니다. 다시 시도해도 두 번 저장되지 않습니다.',
  keepHelp: '옮길 수 없는 기록(출석, 결제, 회원권)은 가진 사람에게 남으므로, 학생이 있으면 학생을 남기세요.',
};
const es: Record<ContactDuplicatesKey, string> = {
  title: 'Posibles duplicados', intro: 'Contactos que comparten correo, número de celular o nombre completo. Elija a quién conservar y luego combine o márquelos como personas distintas.',
  loading: 'Buscando duplicados…', none: 'No hay duplicados probables.', denied: 'Su rol no incluye combinar contactos.',
  unavailable: 'No se pudieron cargar los duplicados. Inténtelo en un momento.', reload: 'Buscar de nuevo', groupCount: '{n} grupos encontrados',
  r_EMAIL: 'Mismo correo', r_PHONE: 'Mismo celular', r_NAME: 'Mismo nombre',
  keep: 'Conservar', suggested: 'Sugerido', student: 'Alumno', memberships: 'Membresías: {n}', openLeads: 'Prospectos abiertos: {n}', added: 'Añadido el {date}',
  noEmail: 'Sin correo', noPhone: 'Sin teléfono',
  mergeInto: 'Combinar con {keep}', different: 'No es la misma persona', sending: 'Guardando…', tryAgain: 'Intentar de nuevo', cancel: 'Cancelar',
  dismissed: '{a} y {b} ya no se mostrarán como duplicados.',
  d_DENIED: 'Su rol no incluye esto.', d_MISSING: 'Uno de estos contactos ya no está en su escuela.', d_INVALID: 'No se pudo guardar tal como se envió.',
  d_BUSY: 'No se guardó nada porque alguien más estaba cambiando estos contactos. Inténtelo de nuevo.', d_SESSION: 'Su sesión terminó. Inicie sesión de nuevo.',
  d_UNKNOWN: 'No se pudo confirmar. Inténtelo de nuevo; no se guardará dos veces.',
  keepHelp: 'El historial que no se puede mover (asistencia, pagos, membresías) se queda con quien lo tiene, así que conserve al alumno cuando lo haya.',
};
export const CONTACT_DUPLICATES_COPY: Readonly<Record<'en' | 'ko' | 'es', Record<ContactDuplicatesKey, string>>> = { en, ko, es };
export function contactDuplicatesText(language: string, key: ContactDuplicatesKey, vars: Readonly<Record<string, string | number>> = {}): string {
  const lang = language.toLowerCase().split('-')[0];
  const text = (lang === 'ko' ? ko : lang === 'es' ? es : en)[key];
  return text.replace(/\{(\w+)\}/g, (_, name: string) => String(vars[name] ?? ''));
}
