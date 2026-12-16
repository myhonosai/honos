/** Contacts export (Manus gap 3, owner 2026-12-15) wording, en / ko / es. Labels only. */
const en = {
  open: 'Export', title: 'Export contacts', intro: 'Downloads every contact the current search and filters show ({n}), as a CSV file for Excel or Google Sheets.',
  columns: 'Columns', download: 'Download CSV', cancel: 'Close', reading: 'Reading contacts… {n} so far', done: 'Downloaded {n} contacts.',
  truncated: 'Only the first {max} contacts were exported. Narrow the filters and export the rest separately.',
  failed: 'The export stopped before it finished. Nothing was downloaded. Try again.', denied: 'Your role can’t read the contact list, or your session ended.',
  noColumns: 'Pick at least one column.', tagsSkipped: 'Your role doesn’t include tags, so the Tags column was left out.',
  col_name: 'Name', col_givenName: 'First name', col_familyName: 'Last name', col_type: 'Type', col_plan: 'Plan', col_belt: 'Belt',
  col_ends: 'Membership ends', col_age: 'Age', col_tags: 'Tags', col_email: 'Email', col_phone: 'Phone',
};
type Key = keyof typeof en;
const ko: Record<Key, string> = {
  open: '내보내기', title: '연락처 내보내기', intro: '현재 검색과 필터에 표시되는 모든 연락처({n}명)를 Excel이나 Google 스프레드시트용 CSV 파일로 내려받습니다.',
  columns: '열', download: 'CSV 내려받기', cancel: '닫기', reading: '연락처를 읽는 중… 지금까지 {n}명', done: '연락처 {n}명을 내려받았습니다.',
  truncated: '처음 {max}명만 내보냈습니다. 필터를 좁혀 나머지를 따로 내보내세요.',
  failed: '내보내기가 끝나기 전에 멈췄습니다. 아무것도 내려받지 않았습니다. 다시 시도하세요.', denied: '내 역할로 연락처 목록을 읽을 수 없거나 세션이 끝났습니다.',
  noColumns: '열을 하나 이상 고르세요.', tagsSkipped: '내 역할에는 태그가 없어 태그 열을 뺐습니다.',
  col_name: '전체 이름', col_givenName: '이름', col_familyName: '성', col_type: '유형', col_plan: '플랜', col_belt: '띠',
  col_ends: '회원권 종료', col_age: '나이', col_tags: '태그', col_email: '이메일', col_phone: '전화',
};
const es: Record<Key, string> = {
  open: 'Exportar', title: 'Exportar contactos', intro: 'Descarga todos los contactos que muestran la búsqueda y los filtros actuales ({n}) como archivo CSV para Excel o Google Sheets.',
  columns: 'Columnas', download: 'Descargar CSV', cancel: 'Cerrar', reading: 'Leyendo contactos… {n} hasta ahora', done: 'Se descargaron {n} contactos.',
  truncated: 'Solo se exportaron los primeros {max} contactos. Reduzca los filtros y exporte el resto por separado.',
  failed: 'La exportación se detuvo antes de terminar. No se descargó nada. Inténtelo de nuevo.', denied: 'Su rol no puede leer la lista de contactos o su sesión terminó.',
  noColumns: 'Elija al menos una columna.', tagsSkipped: 'Su rol no incluye etiquetas, así que se omitió la columna Etiquetas.',
  col_name: 'Nombre completo', col_givenName: 'Nombre', col_familyName: 'Apellido', col_type: 'Tipo', col_plan: 'Plan', col_belt: 'Cinturón',
  col_ends: 'Fin de membresía', col_age: 'Edad', col_tags: 'Etiquetas', col_email: 'Correo', col_phone: 'Teléfono',
};
export type ExportKey = Key;
export function exportText(language: string, key: Key, vars: Readonly<Record<string, string | number>> = {}): string {
  const lang = language.toLowerCase().split('-')[0];
  const text = (lang === 'ko' ? ko : lang === 'es' ? es : en)[key];
  return text.replace(/\{(\w+)\}/g, (_, name: string) => String(vars[name] ?? ''));
}
export const CONTACTS_EXPORT_COPY = { en, ko, es } as const;
