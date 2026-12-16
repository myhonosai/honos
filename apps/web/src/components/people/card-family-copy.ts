/** Wording for adding family on the contact card (en / ko / es). Labels only; the server decides every rule. */
const en = {
  addTitle: 'Add to the family', startTitle: 'Start a family',
  startLead: '{name} isn’t in a family yet. Start one to link parents, guardians, brothers and sisters.',
  studentNoFamily: '{name} is a student without a family yet. Linking a parent to an existing student is coming in the next update.',
  role: 'Role', role_GUARDIAN: 'Parent or guardian', role_STUDENT: 'Student', role_DEPENDENT: 'Child (not a student yet)', role_OTHER: 'Other',
  roleStudentNote: 'Student makes them a student so they can have a membership.',
  family: 'Family', find: 'Find a contact', findPlaceholder: 'Type a name, phone or email', searching: 'Finding contacts…', noMatch: 'No contact matches.',
  alreadyIn: 'already in this family', billing: 'Billing contact (gets the bills)', add: 'Add {name}', start: 'Start the family', saving: 'Saving…',
  newPerson: 'New family member', newPersonNote: 'New family member copies {name}’s last name, phone and email into a new contact in the same role (good for a brother or sister). For a new parent, add them with Add contact, then find them above.',
  added: '{name} was added to the family.', started: 'The family was started.', change: 'Change',
  e_DENIED: 'Your role can’t change families at this school.', e_SESSION: 'Your session ended. Sign in again.',
  e_REJECTED: 'That wasn’t saved. They may already be a student in another family. Reload the card and try again.',
  e_UNKNOWN: 'We couldn’t confirm it was saved. Try again: nothing is added twice.', searchFailed: 'Contacts could not be loaded. Try again.',
};
export type FamilyKey = keyof typeof en;
const ko: Record<FamilyKey, string> = {
  addTitle: '가족에 추가', startTitle: '가족 만들기',
  startLead: '{name}님은 아직 가족에 속해 있지 않습니다. 가족을 만들어 부모, 보호자, 형제자매를 연결하세요.',
  studentNoFamily: '{name}님은 가족이 없는 학생입니다. 기존 학생에게 부모를 연결하는 기능은 다음 업데이트에 추가됩니다.',
  role: '역할', role_GUARDIAN: '부모 또는 보호자', role_STUDENT: '학생', role_DEPENDENT: '자녀(아직 학생 아님)', role_OTHER: '기타',
  roleStudentNote: '학생으로 선택하면 학생으로 등록되어 회원권을 가질 수 있습니다.',
  family: '가족', find: '연락처 찾기', findPlaceholder: '이름, 전화번호 또는 이메일 입력', searching: '연락처를 찾는 중…', noMatch: '일치하는 연락처가 없습니다.',
  alreadyIn: '이미 이 가족에 있음', billing: '청구 담당자(청구서를 받음)', add: '{name} 추가', start: '가족 만들기', saving: '저장하는 중…',
  newPerson: '새 가족 구성원', newPersonNote: '새 가족 구성원은 {name}님의 성, 전화번호, 이메일을 복사해 같은 역할의 새 연락처를 만듭니다(형제자매에 적합). 새 부모는 연락처 추가로 먼저 만든 뒤 위에서 찾으세요.',
  added: '{name}님을 가족에 추가했습니다.', started: '가족을 만들었습니다.', change: '변경',
  e_DENIED: '이 학교에서 가족을 변경할 권한이 없습니다.', e_SESSION: '세션이 끝났습니다. 다시 로그인하세요.',
  e_REJECTED: '저장되지 않았습니다. 이미 다른 가족의 학생일 수 있습니다. 카드를 다시 불러온 뒤 다시 시도하세요.',
  e_UNKNOWN: '저장되었는지 확인하지 못했습니다. 다시 시도하세요. 두 번 추가되지 않습니다.', searchFailed: '연락처를 불러오지 못했습니다. 다시 시도하세요.',
};
const es: Record<FamilyKey, string> = {
  addTitle: 'Añadir a la familia', startTitle: 'Crear una familia',
  startLead: '{name} todavía no está en una familia. Crea una para vincular padres, tutores y hermanos.',
  studentNoFamily: '{name} es estudiante y todavía no tiene familia. Vincular un padre a un estudiante existente llega en la próxima actualización.',
  role: 'Rol', role_GUARDIAN: 'Padre, madre o tutor', role_STUDENT: 'Estudiante', role_DEPENDENT: 'Hijo (todavía no es estudiante)', role_OTHER: 'Otro',
  roleStudentNote: 'Estudiante le hace estudiante para que pueda tener una membresía.',
  family: 'Familia', find: 'Buscar un contacto', findPlaceholder: 'Escribe un nombre, teléfono o correo', searching: 'Buscando contactos…', noMatch: 'Ningún contacto coincide.',
  alreadyIn: 'ya está en esta familia', billing: 'Contacto de facturación (recibe las facturas)', add: 'Añadir a {name}', start: 'Crear la familia', saving: 'Guardando…',
  newPerson: 'Nuevo miembro de la familia', newPersonNote: 'Nuevo miembro de la familia copia el apellido, teléfono y correo de {name} en un contacto nuevo con el mismo rol (ideal para un hermano o hermana). Para un padre nuevo, añádelo con Añadir contacto y luego búscalo arriba.',
  added: '{name} se añadió a la familia.', started: 'Se creó la familia.', change: 'Cambiar',
  e_DENIED: 'Tu rol no puede cambiar familias en esta escuela.', e_SESSION: 'Tu sesión terminó. Vuelve a iniciar sesión.',
  e_REJECTED: 'No se guardó. Puede que ya sea estudiante en otra familia. Vuelve a cargar la tarjeta e inténtalo de nuevo.',
  e_UNKNOWN: 'No pudimos confirmar que se guardó. Inténtalo de nuevo: no se añade dos veces.', searchFailed: 'No se pudieron cargar los contactos. Inténtalo de nuevo.',
};
export const FAMILY_COPY = { en, ko, es } as const;
export function familyText(language: string, key: FamilyKey, values: Readonly<Record<string, string | number>> = {}): string {
  const table = language.startsWith('ko') ? ko : language.startsWith('es') ? es : en;
  return table[key].replace(/\{(\w+)\}/g, (_, name: string) => String(values[name] ?? ''));
}
