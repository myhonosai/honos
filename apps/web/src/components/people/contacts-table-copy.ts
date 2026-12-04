/** Contacts table, select-many actions and tags wording (owner audit 2026-12-03), en / ko / es. Labels only. */
const en = {
  colSelect: 'Select', colName: 'Name', colType: 'Type', colPlan: 'Plan', colBelt: 'Belt', colEnds: 'Membership ends', colTags: 'Tags', colEmail: 'Email', colPhone: 'Phone',
  selectAll: 'Select all shown', selectOne: 'Select {name}', selected: '{n} selected', clearSelection: 'Clear', tagLabel: 'Tag',
  addTag: 'Add tag', removeTag: 'Remove tag', exportCsv: 'Export CSV', working: 'Working… {done} of {total}',
  tagDone: '{verb} “{tag}”: {changed} changed, {same} already set, {failed} not changed.', verbAdd: 'Added', verbRemove: 'Removed',
  tagDenied: 'Your role can’t change tags, or your session ended. Nothing more was changed.',
  tagBad: 'Use up to 40 letters, numbers, spaces, - or _.', tagHint: 'Adding a tag can start an automation your school set up for that tag.',
  planMissing: 'Membership on file', tagsTitle: 'Tags', tagsNone: 'No tags yet.', tagsDenied: 'Your role doesn’t include tags.',
  tagsUnavailable: 'Tags could not be loaded.', tagRemove: 'Remove tag {tag}', tagByAutomation: 'added by an automation', tagAdd: 'Add',
  tagFailed: 'That tag was not saved. Try again.', tagLimit: 'A contact can have 20 tags and a school 200 different tags.',
};
type Key = keyof typeof en;
const ko: Record<Key, string> = {
  colSelect: '선택', colName: '이름', colType: '유형', colPlan: '플랜', colBelt: '띠', colEnds: '회원권 종료', colTags: '태그', colEmail: '이메일', colPhone: '전화',
  selectAll: '표시된 항목 모두 선택', selectOne: '{name} 선택', selected: '{n}명 선택됨', clearSelection: '선택 해제', tagLabel: '태그',
  addTag: '태그 추가', removeTag: '태그 제거', exportCsv: 'CSV 내보내기', working: '처리 중… {total}명 중 {done}명',
  tagDone: '“{tag}” {verb}: {changed}명 변경, {same}명 이미 적용, {failed}명 변경 안 됨.', verbAdd: '추가', verbRemove: '제거',
  tagDenied: '내 역할로 태그를 바꿀 수 없거나 세션이 끝났습니다. 더 이상 변경하지 않았습니다.',
  tagBad: '글자, 숫자, 공백, - 또는 _ 로 40자 이내로 입력하세요.', tagHint: '태그를 추가하면 학교에서 그 태그에 설정한 자동화가 시작될 수 있습니다.',
  planMissing: '회원권 있음', tagsTitle: '태그', tagsNone: '아직 태그가 없습니다.', tagsDenied: '내 역할에는 태그가 포함되지 않습니다.',
  tagsUnavailable: '태그를 불러오지 못했습니다.', tagRemove: '{tag} 태그 제거', tagByAutomation: '자동화가 추가함', tagAdd: '추가',
  tagFailed: '태그가 저장되지 않았습니다. 다시 시도하세요.', tagLimit: '연락처당 태그 20개, 학교당 서로 다른 태그 200개까지 가능합니다.',
};
const es: Record<Key, string> = {
  colSelect: 'Seleccionar', colName: 'Nombre', colType: 'Tipo', colPlan: 'Plan', colBelt: 'Cinturón', colEnds: 'Fin de membresía', colTags: 'Etiquetas', colEmail: 'Correo', colPhone: 'Teléfono',
  selectAll: 'Seleccionar todos los mostrados', selectOne: 'Seleccionar a {name}', selected: '{n} seleccionados', clearSelection: 'Quitar selección', tagLabel: 'Etiqueta',
  addTag: 'Añadir etiqueta', removeTag: 'Quitar etiqueta', exportCsv: 'Exportar CSV', working: 'Trabajando… {done} de {total}',
  tagDone: '{verb} “{tag}”: {changed} cambiados, {same} ya estaban, {failed} sin cambiar.', verbAdd: 'Añadida', verbRemove: 'Quitada',
  tagDenied: 'Su rol no puede cambiar etiquetas o su sesión terminó. No se cambió nada más.',
  tagBad: 'Use hasta 40 letras, números, espacios, - o _.', tagHint: 'Añadir una etiqueta puede iniciar una automatización que su escuela creó para ella.',
  planMissing: 'Membresía registrada', tagsTitle: 'Etiquetas', tagsNone: 'Aún no hay etiquetas.', tagsDenied: 'Su rol no incluye etiquetas.',
  tagsUnavailable: 'No se pudieron cargar las etiquetas.', tagRemove: 'Quitar la etiqueta {tag}', tagByAutomation: 'añadida por una automatización', tagAdd: 'Añadir',
  tagFailed: 'La etiqueta no se guardó. Inténtelo de nuevo.', tagLimit: 'Un contacto puede tener 20 etiquetas y una escuela 200 distintas.',
};
export type TableKey = Key;
export function tableText(language: string, key: Key, vars: Readonly<Record<string, string | number>> = {}): string {
  const lang = language.toLowerCase().split('-')[0];
  const text = (lang === 'ko' ? ko : lang === 'es' ? es : en)[key];
  return text.replace(/\{(\w+)\}/g, (_, name: string) => String(vars[name] ?? ''));
}
export const CONTACTS_TABLE_COPY = { en, ko, es } as const;
