/** HQ "Add a location" wording (en / ko / es). Labels only; nothing here is authority or an outcome. */
const en = {
  title: 'Locations', count: 'This organization has {n} locations:', thisOne: 'this page',
  intro: 'Add another location to {org}. It shares this organization\'s plan and access. Owners see every location they own in one login, with reports side by side.',
  name: 'Location name', slug: 'Short name', slugHelp: 'Filled in from the location name. HON uses it to tell this location apart; families never see it. You can change it: lower-case letters, numbers and hyphens.', slugPreview: 'Saved as: {slug}', timezone: 'Time zone',
  add: 'Add location', adding: 'Adding…', cancel: 'Cancel', start: 'Add a location',
  done: '{name} was added. This organization now has {n} locations.', replayed: '{name} was already added. This organization has {n} locations.',
  next: 'An owner invited for the whole organization already has the new location. Otherwise, invite the owner to it (same email).',
  open: 'Open the new location', invite: 'Invite the owner',
  ownerOnly: 'Only the HQ owner can add locations.',
  invalid: 'Check the name, short name and time zone.', slugTaken: 'Another location already uses that short name. Change it a little, for example add the city.',
  limit: 'This organization already has 20 locations, the most HON shows side by side.',
  forbidden: 'Your HQ access does not allow adding locations. Nothing was added.', gone: 'This organization is not active, so no location can be added.',
  mismatch: 'Your sign-in changed. Reload this page and try again. Nothing was added.', busy: 'An earlier request is still running. Wait a moment and try again.',
  unknown: 'We could not confirm whether the location was added. Refresh the schools list before trying again.',
};
type Key = keyof typeof en;
const ko: Record<Key, string> = {
  title: '지점', count: '이 조직의 지점은 {n}곳입니다:', thisOne: '현재 페이지',
  intro: '{org}에 지점을 추가합니다. 이 조직의 요금제와 이용 권한을 함께 씁니다. 원장은 한 번 로그인으로 자기 지점을 모두 보고 보고서를 나란히 비교합니다.',
  name: '지점 이름', slug: '짧은 이름', slugHelp: '지점 이름으로 자동 입력됩니다. HON이 지점을 구분할 때 쓰며 가족에게는 보이지 않습니다. 바꿀 수 있습니다: 영문 소문자, 숫자, 하이픈.', slugPreview: '저장될 이름: {slug}', timezone: '시간대',
  add: '지점 추가', adding: '추가 중…', cancel: '취소', start: '지점 추가하기',
  done: '{name} 지점을 추가했습니다. 이 조직의 지점은 이제 {n}곳입니다.', replayed: '{name} 지점은 이미 추가되어 있습니다. 이 조직의 지점은 {n}곳입니다.',
  next: '조직 전체 원장으로 초대된 분은 새 지점도 이미 볼 수 있습니다. 그렇지 않다면 새 지점에 원장을 초대하세요(같은 이메일).',
  open: '새 지점 열기', invite: '원장 초대하기',
  ownerOnly: 'HQ 소유자만 지점을 추가할 수 있습니다.',
  invalid: '이름, 짧은 이름, 시간대를 확인하세요.', slugTaken: '다른 지점이 이미 쓰는 짧은 이름입니다. 도시 이름을 붙이는 등 조금 바꾸세요.',
  limit: '이 조직은 이미 지점이 20곳으로, HON이 나란히 보여 주는 최대치입니다.',
  forbidden: 'HQ 권한으로는 지점을 추가할 수 없습니다. 아무것도 추가되지 않았습니다.', gone: '이 조직이 활성 상태가 아니라 지점을 추가할 수 없습니다.',
  mismatch: '로그인 정보가 바뀌었습니다. 페이지를 새로 고친 뒤 다시 시도하세요. 아무것도 추가되지 않았습니다.', busy: '이전 요청이 아직 처리 중입니다. 잠시 후 다시 시도하세요.',
  unknown: '지점이 추가되었는지 확인하지 못했습니다. 다시 시도하기 전에 학교 목록을 새로 고치세요.',
};
const es: Record<Key, string> = {
  title: 'Sedes', count: 'Esta organización tiene {n} sedes:', thisOne: 'esta página',
  intro: 'Agrega otra sede a {org}. Comparte el plan y el acceso de esta organización. Los dueños ven todas sus sedes con un solo inicio de sesión, con informes lado a lado.',
  name: 'Nombre de la sede', slug: 'Nombre corto', slugHelp: 'Se completa con el nombre de la sede. HON lo usa para distinguir esta sede; las familias nunca lo ven. Puedes cambiarlo: minúsculas, números y guiones.', slugPreview: 'Se guardará como: {slug}', timezone: 'Zona horaria',
  add: 'Agregar sede', adding: 'Agregando…', cancel: 'Cancelar', start: 'Agregar una sede',
  done: 'Se agregó {name}. Esta organización ahora tiene {n} sedes.', replayed: '{name} ya estaba agregada. Esta organización tiene {n} sedes.',
  next: 'Un dueño invitado para toda la organización ya tiene la nueva sede. Si no, invítalo a ella (mismo correo).',
  open: 'Abrir la nueva sede', invite: 'Invitar al dueño',
  ownerOnly: 'Solo el dueño de HQ puede agregar sedes.',
  invalid: 'Revisa el nombre, el nombre corto y la zona horaria.', slugTaken: 'Otra sede ya usa ese nombre corto. Cámbialo un poco, por ejemplo agrega la ciudad.',
  limit: 'Esta organización ya tiene 20 sedes, el máximo que HON muestra lado a lado.',
  forbidden: 'Tu acceso de HQ no permite agregar sedes. No se agregó nada.', gone: 'Esta organización no está activa, así que no se puede agregar una sede.',
  mismatch: 'Tu inicio de sesión cambió. Vuelve a cargar la página e inténtalo otra vez. No se agregó nada.', busy: 'Una solicitud anterior sigue en curso. Espera un momento e inténtalo otra vez.',
  unknown: 'No pudimos confirmar si se agregó la sede. Actualiza la lista de escuelas antes de intentarlo otra vez.',
};
export type LocationsKey = Key;
export function locationsText(language: string, key: Key, vars: Record<string, string> = {}): string {
  const text = (language === 'ko' ? ko : language === 'es' ? es : en)[key];
  return text.replace(/\{(\w+)\}/g, (_, name: string) => vars[name] ?? '');
}
