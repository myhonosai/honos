/** Google lead forms wording (en / ko / es). Labels only; nothing here is authority or an outcome. */
const en = {
  title: 'Google Ads lead forms',
  intro: 'Leads from your Google Ads lead forms land in your CRM right away, like your own forms and Facebook lead ads.',
  loading: 'Loading…', denied: 'Connecting Google lead forms needs the social accounts permission at this school.', unavailable: 'This could not be loaded.',
  stage: 'New leads start in', connect: 'Connect Google lead forms', save: 'Save', newKey: 'Make a new key', turnOff: 'Turn off', turnOn: 'Turn on',
  saving: 'Saving…', status_ACTIVE: 'On', status_DISABLED: 'Off',
  url: 'Webhook URL', key: 'Key', copyHelp: 'In Google Ads, open your lead form, choose Webhook integration and paste the URL and key. Then press Send test data.',
  keyOnce: 'Copy this key now. HON keeps only a fingerprint of it and cannot show it again.',
  keyLost: 'Saved. To see a key, make a new key (the old one stops working).',
  noUrl: 'The web address is not set up on this server yet. Ask HON support for it.',
  leads: '{n} leads in the last 30 days', skipped: '{n} skipped (missing name or contact)', lastLead: 'Last lead {time}', lastTest: 'Last test {time}',
  stale: 'Someone changed these settings. Reloaded.', unknown: 'We could not confirm that. Try again.', tryAgain: 'Try again', noStages: 'Add a pipeline stage first.',
};
type Copy = typeof en;
const ko: Copy = {
  title: 'Google 광고 리드 양식',
  intro: 'Google 광고 리드 양식의 리드가 자체 양식이나 Facebook 리드 광고처럼 바로 CRM에 들어옵니다.',
  loading: '불러오는 중…', denied: 'Google 리드 양식을 연결하려면 이 학교의 소셜 계정 권한이 필요합니다.', unavailable: '불러올 수 없습니다.',
  stage: '새 리드 시작 단계', connect: 'Google 리드 양식 연결', save: '저장', newKey: '새 키 만들기', turnOff: '끄기', turnOn: '켜기',
  saving: '저장 중…', status_ACTIVE: '켜짐', status_DISABLED: '꺼짐',
  url: '웹훅 URL', key: '키', copyHelp: 'Google 광고에서 리드 양식을 열고 웹훅 연동을 선택한 뒤 URL과 키를 붙여 넣으세요. 그런 다음 테스트 데이터 보내기를 누르세요.',
  keyOnce: '지금 이 키를 복사하세요. HON은 지문만 보관하며 다시 보여 줄 수 없습니다.',
  keyLost: '저장했습니다. 키를 보려면 새 키를 만드세요(이전 키는 작동하지 않습니다).',
  noUrl: '이 서버에 웹 주소가 아직 설정되지 않았습니다. HON 지원팀에 문의하세요.',
  leads: '최근 30일 리드 {n}건', skipped: '{n}건 건너뜀(이름 또는 연락처 없음)', lastLead: '마지막 리드 {time}', lastTest: '마지막 테스트 {time}',
  stale: '다른 사람이 설정을 바꿨습니다. 새로 불러왔습니다.', unknown: '확인하지 못했습니다. 다시 시도하세요.', tryAgain: '다시 시도', noStages: '먼저 파이프라인 단계를 추가하세요.',
};
const es: Copy = {
  title: 'Formularios de clientes potenciales de Google Ads',
  intro: 'Los contactos de sus formularios de Google Ads llegan al CRM al instante, como sus propios formularios y los anuncios de Facebook.',
  loading: 'Cargando…', denied: 'Conectar formularios de Google requiere el permiso de cuentas sociales en esta escuela.', unavailable: 'No se pudo cargar.',
  stage: 'Los nuevos contactos empiezan en', connect: 'Conectar formularios de Google', save: 'Guardar', newKey: 'Crear una clave nueva', turnOff: 'Apagar', turnOn: 'Encender',
  saving: 'Guardando…', status_ACTIVE: 'Encendido', status_DISABLED: 'Apagado',
  url: 'URL del webhook', key: 'Clave', copyHelp: 'En Google Ads, abra su formulario, elija la integración por webhook y pegue la URL y la clave. Luego pulse Enviar datos de prueba.',
  keyOnce: 'Copie esta clave ahora. HON solo guarda una huella y no puede volver a mostrarla.',
  keyLost: 'Guardado. Para ver una clave, cree una nueva (la anterior deja de funcionar).',
  noUrl: 'La dirección web aún no está configurada en este servidor. Pídala al soporte de HON.',
  leads: '{n} contactos en los últimos 30 días', skipped: '{n} omitidos (sin nombre o contacto)', lastLead: 'Último contacto {time}', lastTest: 'Última prueba {time}',
  stale: 'Alguien cambió esta configuración. Se volvió a cargar.', unknown: 'No pudimos confirmarlo. Inténtelo de nuevo.', tryAgain: 'Intentar de nuevo', noStages: 'Primero agregue una etapa.',
};
export type GoogleLeadsKey = keyof Copy;
export const GOOGLE_LEADS_COPY: Record<'en' | 'ko' | 'es', Copy> = { en, ko, es };
export function googleLeadsText(language: string, key: GoogleLeadsKey, vars: Record<string, string> = {}): string {
  const table = GOOGLE_LEADS_COPY[(language === 'ko' || language === 'es') ? language : 'en'];
  return table[key].replace(/\{(\w+)\}/g, (_, k: string) => vars[k] ?? '');
}
