/** Contact custom fields wording (en / ko / es). Labels only; nothing here is authority or an outcome. */
const en = {
  pageTitle: 'Contact fields',
  pageIntro: 'Your own fields on every contact, like shirt size, school name or how they heard about you. They show on the contact card. Up to 30.',
  concealed: 'Hidden while this window is not in use.', waiting: 'Checking your school…', noSchool: 'Choose a school to see its contact fields.',
  loading: 'Reading contact fields…', denied: 'You need the people read permission at this school to see contact fields.',
  readOnly: 'You can see these fields. Changing them needs the people update permission.',
  unavailable: 'Contact fields are not available right now. Nothing changed.',
  newField: 'New field', none: 'No contact fields yet.', refresh: 'Refresh', retiredTitle: 'Retired fields',
  kTEXT: 'Text', kNUMBER: 'Number', kDATE: 'Date', kCHOICE: 'Choice', kYES_NO: 'Yes or no',
  fLabel: 'Label', fKind: 'Kind', fKindFixed: 'The kind cannot change after the field is made.', fChoices: 'Choices, one per line',
  fPosition: 'Order on the card', edit: 'Edit', retire: 'Retire', restore: 'Restore', save: 'Save', cancelForm: 'Cancel',
  retireHelp: 'Retiring hides the field and its values. Nothing is deleted; restore it any time.',
  oSENDING: 'Saving…', oDONE: 'Saved.', oDENIED: 'You need the people update permission to change contact fields.', oMISSING: 'That field is gone. The list was read again.',
  oKEY_TAKEN: 'A field with this name already exists, maybe retired. Restore it or use another label.', oLABEL_TAKEN: 'Another field already has this label.',
  oSTALE: 'Someone changed this first. The list was read again; please check and try again.', oCHOICE_IN_USE: 'A choice you removed is still used by a contact. Keep it, or change those contacts first.',
  oFULL: '30 fields are in use. Retire one before adding another.', oVALUE: 'A value does not fit its field.', oINVALID: 'Check the details: a label is required, and a choice field needs choices.',
  oBUSY: 'Busy. Nothing was saved; try again.', oUNKNOWN: 'We could not confirm this was saved.', oSESSION: 'Your session ended.', tryAgain: 'Try again',
  cardTitle: 'More details', cardNone: 'No details yet.', cardNoFields: 'No contact fields set up yet.', cardSetUp: 'Set up contact fields',
  cardLoading: 'Reading details…', cardUnavailable: 'Details are not available right now.', cardEdit: 'Edit details', yes: 'Yes', no: 'No', notSet: 'Not set',
  valueBad: '{label}: check this value.',
};
type ContactFieldsKey = keyof typeof en;
const ko: Record<ContactFieldsKey, string> = {
  pageTitle: '연락처 항목',
  pageIntro: '모든 연락처에 넣을 학교만의 항목입니다. 예: 셔츠 사이즈, 학교 이름, 알게 된 경로. 연락처 카드에 표시됩니다. 최대 30개.',
  concealed: '이 창을 사용하지 않는 동안 숨겨집니다.', waiting: '학교를 확인하는 중…', noSchool: '연락처 항목을 보려면 학교를 선택하세요.',
  loading: '연락처 항목을 읽는 중…', denied: '연락처 항목을 보려면 이 학교의 사람 보기 권한이 필요합니다.',
  readOnly: '항목을 볼 수 있습니다. 변경하려면 사람 수정 권한이 필요합니다.',
  unavailable: '지금은 연락처 항목을 사용할 수 없습니다. 변경된 것은 없습니다.',
  newField: '새 항목', none: '아직 연락처 항목이 없습니다.', refresh: '새로고침', retiredTitle: '보관된 항목',
  kTEXT: '텍스트', kNUMBER: '숫자', kDATE: '날짜', kCHOICE: '선택', kYES_NO: '예 또는 아니오',
  fLabel: '이름', fKind: '종류', fKindFixed: '항목을 만든 후에는 종류를 바꿀 수 없습니다.', fChoices: '선택지 (한 줄에 하나)',
  fPosition: '카드에서의 순서', edit: '수정', retire: '보관', restore: '복원', save: '저장', cancelForm: '취소',
  retireHelp: '보관하면 항목과 값이 숨겨집니다. 삭제되지 않으며 언제든 복원할 수 있습니다.',
  oSENDING: '저장 중…', oDONE: '저장했습니다.', oDENIED: '연락처 항목을 바꾸려면 사람 수정 권한이 필요합니다.', oMISSING: '해당 항목이 없습니다. 목록을 다시 읽었습니다.',
  oKEY_TAKEN: '같은 이름의 항목이 이미 있습니다(보관됨일 수 있음). 복원하거나 다른 이름을 쓰세요.', oLABEL_TAKEN: '다른 항목이 이미 이 이름을 씁니다.',
  oSTALE: '다른 사람이 먼저 바꿨습니다. 목록을 다시 읽었으니 확인 후 다시 시도하세요.', oCHOICE_IN_USE: '지운 선택지를 아직 쓰는 연락처가 있습니다. 남겨 두거나 그 연락처를 먼저 바꾸세요.',
  oFULL: '30개 항목을 모두 쓰고 있습니다. 하나를 보관한 후 추가하세요.', oVALUE: '값이 항목에 맞지 않습니다.', oINVALID: '이름은 필수이고, 선택 항목에는 선택지가 필요합니다.',
  oBUSY: '사용 중입니다. 저장되지 않았으니 다시 시도하세요.', oUNKNOWN: '저장되었는지 확인하지 못했습니다.', oSESSION: '세션이 끝났습니다.', tryAgain: '다시 시도',
  cardTitle: '추가 정보', cardNone: '아직 정보가 없습니다.', cardNoFields: '아직 연락처 항목이 없습니다.', cardSetUp: '연락처 항목 설정',
  cardLoading: '정보를 읽는 중…', cardUnavailable: '지금은 정보를 볼 수 없습니다.', cardEdit: '정보 수정', yes: '예', no: '아니오', notSet: '없음',
  valueBad: '{label}: 값을 확인하세요.',
};
const es: Record<ContactFieldsKey, string> = {
  pageTitle: 'Campos de contacto',
  pageIntro: 'Sus propios campos en cada contacto, como talla de camiseta, escuela o cómo le conocieron. Se muestran en la ficha del contacto. Hasta 30.',
  concealed: 'Oculto mientras esta ventana no está en uso.', waiting: 'Comprobando su escuela…', noSchool: 'Elija una escuela para ver sus campos de contacto.',
  loading: 'Leyendo campos de contacto…', denied: 'Necesita el permiso de ver personas en esta escuela para ver los campos de contacto.',
  readOnly: 'Puede ver estos campos. Para cambiarlos necesita el permiso de editar personas.',
  unavailable: 'Los campos de contacto no están disponibles ahora. No cambió nada.',
  newField: 'Nuevo campo', none: 'Aún no hay campos de contacto.', refresh: 'Actualizar', retiredTitle: 'Campos retirados',
  kTEXT: 'Texto', kNUMBER: 'Número', kDATE: 'Fecha', kCHOICE: 'Opción', kYES_NO: 'Sí o no',
  fLabel: 'Nombre', fKind: 'Tipo', fKindFixed: 'El tipo no puede cambiar después de crear el campo.', fChoices: 'Opciones, una por línea',
  fPosition: 'Orden en la ficha', edit: 'Editar', retire: 'Retirar', restore: 'Restaurar', save: 'Guardar', cancelForm: 'Cancelar',
  retireHelp: 'Retirar oculta el campo y sus valores. No se borra nada; puede restaurarlo cuando quiera.',
  oSENDING: 'Guardando…', oDONE: 'Guardado.', oDENIED: 'Necesita el permiso de editar personas para cambiar los campos.', oMISSING: 'Ese campo ya no existe. Se leyó la lista de nuevo.',
  oKEY_TAKEN: 'Ya existe un campo con este nombre, quizá retirado. Restáurelo o use otro nombre.', oLABEL_TAKEN: 'Otro campo ya tiene este nombre.',
  oSTALE: 'Alguien lo cambió antes. Se leyó la lista de nuevo; revise e intente otra vez.', oCHOICE_IN_USE: 'Una opción que quitó todavía la usa un contacto. Manténgala o cambie esos contactos primero.',
  oFULL: 'Hay 30 campos en uso. Retire uno antes de añadir otro.', oVALUE: 'Un valor no corresponde a su campo.', oINVALID: 'Revise los datos: el nombre es obligatorio y un campo de opción necesita opciones.',
  oBUSY: 'Ocupado. No se guardó nada; intente otra vez.', oUNKNOWN: 'No pudimos confirmar que se guardó.', oSESSION: 'Su sesión terminó.', tryAgain: 'Intentar otra vez',
  cardTitle: 'Más datos', cardNone: 'Aún no hay datos.', cardNoFields: 'Aún no hay campos de contacto.', cardSetUp: 'Configurar campos de contacto',
  cardLoading: 'Leyendo datos…', cardUnavailable: 'Los datos no están disponibles ahora.', cardEdit: 'Editar datos', yes: 'Sí', no: 'No', notSet: 'Sin dato',
  valueBad: '{label}: revise este valor.',
};
export type { ContactFieldsKey };
export const CONTACT_FIELDS_COPY = { en, ko, es } as const;

/** The text for a key in the viewer's language (English fallback), with {name} placeholders filled. */
export function contactFieldsText(language: string, key: ContactFieldsKey, vars: Readonly<Record<string, string | number>> = {}): string {
  const lang = language.toLowerCase().split('-')[0];
  const text = (lang === 'ko' ? ko : lang === 'es' ? es : en)[key];
  return text.replace(/\{(\w+)\}/g, (_, name: string) => String(vars[name] ?? ''));
}
