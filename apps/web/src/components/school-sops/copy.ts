/** Staff SOPs page text (en/ko/es). */
const en = {
  title: 'Staff SOPs',
  intro: 'How things are done at this school. Everyone on staff reads each SOP and taps “I have read this”. When a SOP changes, everyone is asked to read the new version.',
  loading: 'Loading SOPs…', denied: 'You need to be on staff at this school to read its SOPs.', unavailable: 'The SOPs could not be loaded. Try again.',
  retry: 'Try again', noSchool: 'Choose a school first.', none: 'No SOPs yet.', archived: 'Archived', archivedHeading: 'Archived SOPs',
  add: 'Write a SOP', edit: 'Edit', archive: 'Archive', restore: 'Restore', open: 'Read', close: 'Close',
  sopTitle: 'Title', category: 'Category', categoryHint: 'For example Front desk, Mat, Safety, Opening and closing', body: 'Steps',
  save: 'Save', saving: 'Saving…', cancel: 'Cancel', check: 'Add a title, a category and the steps.',
  version: 'Version {n}', fromOrg: 'From your organization (locked)', fromOrgNote: 'Your organization manages this SOP, so it cannot be changed here.',
  readIt: 'I have read this', readDone: 'You read version {n}.', readNew: 'New for you: please read', counts: '{read} of {staff} staff read version {n}',
  staffHeading: 'Who has read version {n}', staffRead: 'Read', staffNotYet: 'Not yet',
  saved: '“{name}” saved.', archivedDone: '“{name}” archived.', restoredDone: '“{name}” restored.', acknowledged: 'Thanks. You read “{name}”.',
  errSESSION: 'Your session ended. Sign in again.', errDENIED: 'You need permission to do this. Nothing changed.',
  errLOCKED: 'Your organization manages this SOP. Nothing changed.', errCHANGED: 'This SOP changed meanwhile. The page shows the latest. Nothing changed.',
  errEXISTS: 'Another SOP here has this title. Nothing changed.', errNO_CHANGE: 'Nothing was different, so nothing changed.',
  errLIMIT: 'This school has the most SOPs it can keep (500). Archive one first.', errGONE: 'This SOP is no longer here.',
  errINVALID: 'Check the title, category and steps and try again. Nothing changed.', errUNKNOWN: 'We could not confirm this. Reload before trying again.',
};
export type SopKey = keyof typeof en;
const ko: Record<SopKey, string> = {
  title: '직원 SOP',
  intro: '이 도장의 업무 방식입니다. 모든 직원이 각 SOP를 읽고 “읽었습니다”를 누릅니다. SOP가 바뀌면 모두에게 새 버전을 읽도록 요청합니다.',
  loading: 'SOP를 불러오는 중…', denied: '이 도장의 SOP를 읽으려면 이 도장의 직원이어야 합니다.', unavailable: 'SOP를 불러오지 못했습니다. 다시 시도하세요.',
  retry: '다시 시도', noSchool: '먼저 도장을 선택하세요.', none: '아직 SOP가 없습니다.', archived: '보관됨', archivedHeading: '보관된 SOP',
  add: 'SOP 작성', edit: '편집', archive: '보관', restore: '복원', open: '읽기', close: '닫기',
  sopTitle: '제목', category: '분류', categoryHint: '예: 프런트, 매트, 안전, 개점과 마감', body: '단계',
  save: '저장', saving: '저장 중…', cancel: '취소', check: '제목, 분류, 단계를 입력하세요.',
  version: '버전 {n}', fromOrg: '조직에서 보냄 (잠김)', fromOrgNote: '조직이 이 SOP를 관리하므로 여기서 바꿀 수 없습니다.',
  readIt: '읽었습니다', readDone: '버전 {n}을 읽었습니다.', readNew: '새 SOP: 읽어 주세요', counts: '직원 {staff}명 중 {read}명이 버전 {n}을 읽음',
  staffHeading: '버전 {n}을 읽은 사람', staffRead: '읽음', staffNotYet: '아직',
  saved: '“{name}” 저장됨.', archivedDone: '“{name}” 보관됨.', restoredDone: '“{name}” 복원됨.', acknowledged: '감사합니다. “{name}”을 읽었습니다.',
  errSESSION: '세션이 끝났습니다. 다시 로그인하세요.', errDENIED: '이 작업을 할 권한이 필요합니다. 바뀐 것은 없습니다.',
  errLOCKED: '조직이 이 SOP를 관리합니다. 바뀐 것은 없습니다.', errCHANGED: '그사이 SOP가 바뀌었습니다. 최신 내용을 보여 드립니다. 바뀐 것은 없습니다.',
  errEXISTS: '같은 제목의 SOP가 이미 있습니다. 바뀐 것은 없습니다.', errNO_CHANGE: '달라진 내용이 없어 바뀐 것은 없습니다.',
  errLIMIT: '이 도장이 보관할 수 있는 SOP 수(500)에 도달했습니다. 먼저 하나를 보관하세요.', errGONE: '이 SOP는 더 이상 없습니다.',
  errINVALID: '제목, 분류, 단계를 확인하고 다시 시도하세요. 바뀐 것은 없습니다.', errUNKNOWN: '확인하지 못했습니다. 다시 시도하기 전에 새로 고치세요.',
};
const es: Record<SopKey, string> = {
  title: 'Procedimientos del personal (SOP)',
  intro: 'Cómo se hacen las cosas en esta escuela. Todo el personal lee cada SOP y toca “Lo he leído”. Cuando un SOP cambia, se pide a todos leer la nueva versión.',
  loading: 'Cargando los SOP…', denied: 'Debe ser parte del personal de esta escuela para leer sus SOP.', unavailable: 'No se pudieron cargar los SOP. Intente de nuevo.',
  retry: 'Intentar de nuevo', noSchool: 'Primero elija una escuela.', none: 'Todavía no hay SOP.', archived: 'Archivado', archivedHeading: 'SOP archivados',
  add: 'Escribir un SOP', edit: 'Editar', archive: 'Archivar', restore: 'Restaurar', open: 'Leer', close: 'Cerrar',
  sopTitle: 'Título', category: 'Categoría', categoryHint: 'Por ejemplo Recepción, Tatami, Seguridad, Apertura y cierre', body: 'Pasos',
  save: 'Guardar', saving: 'Guardando…', cancel: 'Cancelar', check: 'Agregue un título, una categoría y los pasos.',
  version: 'Versión {n}', fromOrg: 'De su organización (bloqueado)', fromOrgNote: 'Su organización administra este SOP, así que no se puede cambiar aquí.',
  readIt: 'Lo he leído', readDone: 'Leyó la versión {n}.', readNew: 'Nuevo para usted: léalo', counts: '{read} de {staff} del personal leyeron la versión {n}',
  staffHeading: 'Quién leyó la versión {n}', staffRead: 'Leído', staffNotYet: 'Todavía no',
  saved: '“{name}” guardado.', archivedDone: '“{name}” archivado.', restoredDone: '“{name}” restaurado.', acknowledged: 'Gracias. Leyó “{name}”.',
  errSESSION: 'Su sesión terminó. Inicie sesión de nuevo.', errDENIED: 'Necesita permiso para esto. No cambió nada.',
  errLOCKED: 'Su organización administra este SOP. No cambió nada.', errCHANGED: 'Este SOP cambió mientras tanto. La página muestra lo último. No cambió nada.',
  errEXISTS: 'Otro SOP aquí tiene este título. No cambió nada.', errNO_CHANGE: 'Nada era diferente, así que no cambió nada.',
  errLIMIT: 'Esta escuela tiene el máximo de SOP (500). Archive uno primero.', errGONE: 'Este SOP ya no está aquí.',
  errINVALID: 'Revise el título, la categoría y los pasos e intente de nuevo. No cambió nada.', errUNKNOWN: 'No pudimos confirmarlo. Recargue antes de intentar de nuevo.',
};
const LANGUAGES = { en, ko, es } as const;
export function sopText(language: string, key: SopKey, vars: Record<string, string | number> = {}): string {
  const table = (LANGUAGES as Record<string, Record<SopKey, string>>)[language] ?? en;
  return (table[key] ?? en[key]).replace(/\{(\w+)\}/g, (_, k: string) => String(vars[k] ?? ''));
}
