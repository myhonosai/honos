/** HQ Organizations wording (en / ko / es). Labels only; nothing here is authority or an outcome. */
const en = {
  title: 'Organizations', intro: 'A school business with one or more locations. Open an organization to see its locations, add a location, or invite one owner for every location.',
  search: 'Find an organization', loading: 'Loading organizations…', empty: 'No organizations yet.', noMatch: 'No loaded organization matches.',
  more: 'Show more', loadingMore: 'Loading…', retry: 'Try again', denied: 'Your HQ access does not allow reading organizations.',
  unavailable: 'Organizations could not be loaded. Nothing was changed.', session: 'Your session ended. Sign in again to continue.',
  locations: '{n} locations', location: '1 location', open: 'Open organization', andMore: 'and {n} more',
  owner: 'Owner invite: {status}', o_NOT_INVITED: 'not invited', o_PENDING: 'waiting to be accepted', o_EXPIRED: 'expired', o_ACCEPTED: 'accepted', o_REVOKED: 'revoked',
  back: '← All organizations', detailLoading: 'Loading organization…', mismatch: 'This link does not match that organization. Open it from the Organizations list.',
  missing: 'Open this organization from the Organizations list.', gone: 'This location no longer exists. Open the organization from the list.',
  locationsTitle: 'Locations', status: 'Status', readOnly: 'Only the HQ owner can add locations or invite owners here.',
  inactive: 'This organization is not active, so locations and owner invites are closed.',
};
type Key = keyof typeof en;
const ko: Record<Key, string> = {
  title: '조직', intro: '하나 이상의 지점을 가진 도장 사업체입니다. 조직을 열어 지점을 보고, 지점을 추가하거나 모든 지점의 원장 한 명을 초대하세요.',
  search: '조직 찾기', loading: '조직을 불러오는 중…', empty: '아직 조직이 없습니다.', noMatch: '불러온 조직 중 일치하는 것이 없습니다.',
  more: '더 보기', loadingMore: '불러오는 중…', retry: '다시 시도', denied: 'HQ 권한으로는 조직을 볼 수 없습니다.',
  unavailable: '조직을 불러오지 못했습니다. 아무것도 바뀌지 않았습니다.', session: '세션이 끝났습니다. 다시 로그인하세요.',
  locations: '지점 {n}곳', location: '지점 1곳', open: '조직 열기', andMore: '외 {n}곳',
  owner: '원장 초대: {status}', o_NOT_INVITED: '초대 안 함', o_PENDING: '수락 대기 중', o_EXPIRED: '만료됨', o_ACCEPTED: '수락됨', o_REVOKED: '취소됨',
  back: '← 전체 조직', detailLoading: '조직을 불러오는 중…', mismatch: '이 링크는 해당 조직과 맞지 않습니다. 조직 목록에서 여세요.',
  missing: '조직 목록에서 이 조직을 여세요.', gone: '이 지점은 더 이상 없습니다. 목록에서 조직을 여세요.',
  locationsTitle: '지점', status: '상태', readOnly: '지점 추가와 원장 초대는 HQ 소유자만 할 수 있습니다.',
  inactive: '이 조직은 활성 상태가 아니어서 지점 추가와 원장 초대를 할 수 없습니다.',
};
const es: Record<Key, string> = {
  title: 'Organizaciones', intro: 'Un negocio de escuelas con una o más sedes. Abre una organización para ver sus sedes, agregar una sede o invitar a un dueño para todas las sedes.',
  search: 'Buscar una organización', loading: 'Cargando organizaciones…', empty: 'Aún no hay organizaciones.', noMatch: 'Ninguna organización cargada coincide.',
  more: 'Mostrar más', loadingMore: 'Cargando…', retry: 'Reintentar', denied: 'Tu acceso de HQ no permite ver organizaciones.',
  unavailable: 'No se pudieron cargar las organizaciones. No se cambió nada.', session: 'Tu sesión terminó. Inicia sesión de nuevo.',
  locations: '{n} sedes', location: '1 sede', open: 'Abrir organización', andMore: 'y {n} más',
  owner: 'Invitación de dueño: {status}', o_NOT_INVITED: 'sin invitar', o_PENDING: 'esperando aceptación', o_EXPIRED: 'vencida', o_ACCEPTED: 'aceptada', o_REVOKED: 'revocada',
  back: '← Todas las organizaciones', detailLoading: 'Cargando organización…', mismatch: 'Este enlace no coincide con esa organización. Ábrela desde la lista de organizaciones.',
  missing: 'Abre esta organización desde la lista de organizaciones.', gone: 'Esta sede ya no existe. Abre la organización desde la lista.',
  locationsTitle: 'Sedes', status: 'Estado', readOnly: 'Solo el dueño de HQ puede agregar sedes o invitar dueños aquí.',
  inactive: 'Esta organización no está activa, así que no se pueden agregar sedes ni invitar dueños.',
};
export type OrganizationsKey = Key;
export function organizationsText(language: string, key: Key, vars: Record<string, string> = {}): string {
  const table = language.startsWith('ko') ? ko : language.startsWith('es') ? es : en;
  return (table[key] ?? en[key]).replace(/\{(\w+)\}/g, (m, k: string) => vars[k] ?? m);
}
