import type { AssistantErrorKind } from './http';

/** Settings > AI assistants and the consent page copy (en, ko, es). ko and es are typed against en, so a missing key fails `pnpm check`. */
export type AssistantLanguage = 'en' | 'ko' | 'es';
export type AssistantOutcomeKind = 'SENDING' | 'CREATED' | 'DISCONNECTED' | 'SAVED' | AssistantErrorKind;
export interface AssistantCopy {
  pageTitle: string; pageIntro: string; checking: string; hidden: string; chooseSchool: string; reading: string; denied: string; unavailable: string;
  refresh: string; tryAgain: string; notEnabled: string;
  whatTitle: string; whatLines: readonly string[]; limits: (perMinute: number, perDay: number) => string;
  claudeTitle: string; claudeSteps: readonly string[]; chatgptTitle: string; chatgptSteps: readonly string[];
  connectorLabel: string; copy: string; copied: string;
  otherTitle: string; otherLead: string; nameLabel: string; nameDefault: string; locationsLabel: string; create: string;
  secretTitle: string; secretWarn: string; secretGone: string; done: string;
  listTitle: string; none: string; viaSignIn: string; viaSecret: string; readOnly: string; canChangeTasks: string;
  connected: (at: string) => string; lastUsed: (at: string) => string; neverUsed: string; callsToday: (n: number, of: number) => string;
  statusPending: string; statusDisconnected: (at: string) => string; reasons: Record<'OWNER' | 'CODE_REUSED' | 'REFRESH_REUSED' | 'REPLACED', string>;
  activityTitle: string; noActivity: string; outcomeLabels: Record<'ALLOWED' | 'REFUSED' | 'LIMITED', string>;
  disconnect: string; confirmTitle: string; confirmLead: string; confirmYes: string; confirmNo: string;
  changeLocations: string; saveLocations: string; showDisconnected: (n: number) => string;
  outcomes: Record<AssistantOutcomeKind, string>;
  summaryTitle: string; summaryLine: string;
  consentTitle: string; consentAsks: (name: string) => string; consentSite: (host: string) => string; consentReturn: (host: string) => string;
  consentUnverified: string; consentLocations: string; consentCanRead: string; consentReadOnly: string; allow: string; cancel: string;
  tasksChoice: string; consentPhishing: string; otherPrefer: string;
  consentMissing: string; consentDenied: string; consentClient: string; consentStartAgain: string; consentSending: string; consentBack: string; consentPickOne: string;
}

const en: AssistantCopy = {
  pageTitle: 'AI assistants',
  pageIntro: 'Connect your own Claude, ChatGPT or Grok so it can answer questions about your school from your real HON data. You stay in control: read-only, limited, and you can disconnect at any time.',
  checking: 'Checking your school…', hidden: 'Hidden while you were away.', chooseSchool: 'Choose a school first.', reading: 'Reading…',
  denied: 'Only a school owner can connect an AI assistant.', unavailable: 'AI assistants could not be read right now. Refresh to try again.',
  refresh: 'Refresh', tryAgain: 'Try again',
  notEnabled: 'Coming soon. HON is getting outside assistants ready; this page will let you connect them once they are switched on.',
  whatTitle: 'What a connected assistant can read',
  whatLines: ['School overview for this month', 'Contacts, memberships and membership plans', 'Classes and attendance', 'Members not seen lately', 'Invoices and tasks'],
  limits: (m, d) => `Read-only. At most ${m} requests a minute and ${d.toLocaleString('en-US')} a day. Every request shows in Recent activity below.`,
  claudeTitle: 'Claude', claudeSteps: ['In Claude, open Settings > Connectors and choose Add custom connector.', 'Paste the address below and choose Add.', 'Claude opens HON. Sign in, tick the locations to share and choose Allow.'],
  chatgptTitle: 'ChatGPT', chatgptSteps: ['In ChatGPT, open Settings > Apps & Connectors and add a custom connector (developer mode may need to be on).', 'Paste the address below.', 'ChatGPT opens HON. Sign in, tick the locations to share and choose Allow.'],
  connectorLabel: 'HON connector address', copy: 'Copy', copied: 'Copied',
  otherTitle: 'Grok and other assistants', otherLead: 'HON makes a secret address for the assistant. Anyone who has it can read the locations you pick, so keep it private and disconnect it when you stop using it.',
  nameLabel: 'Name for this connection', nameDefault: 'Grok', locationsLabel: 'Locations to share', create: 'Make a secret address',
  secretTitle: 'Your secret address', secretWarn: 'Copy it now. HON shows it only once. Paste it into your assistant as a connector (MCP) address.',
  secretGone: 'This secret address was already shown once. If you did not copy it, disconnect it and make a new one.', done: 'Done',
  listTitle: 'Connected assistants', none: 'No assistant is connected yet.', viaSignIn: 'Signed in', viaSecret: 'Secret address', readOnly: 'Read-only', canChangeTasks: 'Can change tasks',
  connected: (at) => `Connected ${at}`, lastUsed: (at) => `Last used ${at}`, neverUsed: 'Not used yet', callsToday: (n, of) => `${n.toLocaleString('en-US')} of ${of.toLocaleString('en-US')} requests today`,
  statusPending: 'Waiting for the assistant to finish signing in', statusDisconnected: (at) => `Disconnected ${at}`,
  reasons: { OWNER: 'by an owner', CODE_REUSED: 'because a sign-in code was used twice', REFRESH_REUSED: 'because an old sign-in was reused', REPLACED: 'because it was replaced' },
  activityTitle: 'Recent activity', noActivity: 'Nothing yet.', outcomeLabels: { ALLOWED: 'Allowed', REFUSED: 'Refused', LIMITED: 'Over the limit' },
  disconnect: 'Disconnect', confirmTitle: 'Disconnect this assistant?', confirmLead: 'It stops at once and cannot read anything more. To use it again, connect it again.',
  confirmYes: 'Yes, disconnect', confirmNo: 'Keep it', changeLocations: 'Change locations', saveLocations: 'Save locations',
  showDisconnected: (n) => `Disconnected (${n})`,
  outcomes: {
    SENDING: 'Saving…', CREATED: 'Secret address made.', DISCONNECTED: 'Disconnected. It can no longer read anything.', SAVED: 'Saved.',
    SESSION: 'Your session ended. Sign in again; nothing changed.', DENIED: 'Only an owner of every location involved can do this. Nothing changed.',
    CHANGED: 'This connection changed after the page read it. Nothing changed; the page shows what is there now.',
    START_AGAIN: 'This sign-in request was already used. Start again from your assistant.', CLIENT: 'HON does not accept this assistant or its return address.',
    LIMIT: 'This school has the most connections allowed. Disconnect one first.', NOT_ENABLED: 'Outside assistants are not switched on for HON yet.',
    INVALID: 'The request was not accepted. Nothing changed; refresh and try again.', RATE: 'Too many requests. Nothing changed; try again in a moment.',
    UNKNOWN: 'The result is not known yet. Try again sends exactly the same request, so nothing happens twice.',
  },
  summaryTitle: 'AI assistants', summaryLine: 'Connect your own Claude, ChatGPT or Grok to read your school data.',
  consentTitle: 'Connect an AI assistant', consentAsks: (name) => `${name} wants to read your school data in HON.`,
  consentSite: (host) => `Its website: ${host}`, consentReturn: (host) => `After you choose, HON sends you back to ${host}.`,
  consentUnverified: 'The name and website are what the assistant told HON. Only allow assistants you set up yourself.',
  tasksChoice: 'Let it create and assign tasks. It can also see staff names and add, change and assign follow-up tasks. The person a task is given to gets an email. It still cannot send messages, pay or delete anything.',
  consentPhishing: 'Only continue if you started connecting this assistant yourself, a moment ago. If someone sent you this link, press Cancel.',
  otherPrefer: 'Use Claude or ChatGPT sign-in above when you can. A secret address works for anyone who gets hold of it.',
  consentLocations: 'Locations to share', consentCanRead: 'It will be able to read:',
  consentReadOnly: 'Read-only unless you tick the box below. It can never send messages or pay for anything. You can disconnect it at any time in Settings > AI assistants.',
  allow: 'Allow', cancel: 'Cancel',
  consentMissing: 'There is no sign-in request from an assistant here, or it expired. Start again from your assistant.',
  consentDenied: 'Only a school owner can connect an AI assistant. If you own another school, switch to it and start again from your assistant.',
  consentClient: 'HON does not accept this assistant or its return address.', consentStartAgain: 'This request was already used or expired. Start again from your assistant.',
  consentSending: 'Connecting…', consentBack: 'Connected. Taking you back to your assistant…', consentPickOne: 'Tick at least one location.',
};

const ko: AssistantCopy = {
  pageTitle: 'AI 어시스턴트',
  pageIntro: '내 Claude, ChatGPT 또는 Grok을 연결하면 HON의 실제 데이터로 도장에 관한 질문에 답할 수 있습니다. 읽기 전용이고 한도가 있으며 언제든 연결을 끊을 수 있습니다.',
  checking: '도장을 확인하는 중…', hidden: '자리를 비운 동안 숨겨졌습니다.', chooseSchool: '먼저 도장을 선택하세요.', reading: '읽는 중…',
  denied: '도장 관장만 AI 어시스턴트를 연결할 수 있습니다.', unavailable: '지금은 AI 어시스턴트를 읽을 수 없습니다. 새로 고쳐 다시 시도하세요.',
  refresh: '새로 고침', tryAgain: '다시 시도',
  notEnabled: '곧 제공됩니다. HON이 외부 어시스턴트를 준비하고 있으며, 켜지면 이 페이지에서 연결할 수 있습니다.',
  whatTitle: '연결된 어시스턴트가 읽을 수 있는 것',
  whatLines: ['이번 달 도장 개요', '연락처, 회원권, 회원 플랜', '수업과 출석', '최근 오지 않은 회원', '청구서와 할 일'],
  limits: (m, d) => `읽기 전용입니다. 1분에 최대 ${m}회, 하루 ${d.toLocaleString('ko-KR')}회까지 요청할 수 있습니다. 모든 요청은 아래 최근 활동에 표시됩니다.`,
  claudeTitle: 'Claude', claudeSteps: ['Claude에서 설정 > 커넥터를 열고 사용자 지정 커넥터 추가를 선택합니다.', '아래 주소를 붙여 넣고 추가를 선택합니다.', 'Claude가 HON을 엽니다. 로그인하고 공유할 지점을 선택한 뒤 허용을 누릅니다.'],
  chatgptTitle: 'ChatGPT', chatgptSteps: ['ChatGPT에서 설정 > 앱 및 커넥터를 열고 사용자 지정 커넥터를 추가합니다(개발자 모드가 필요할 수 있습니다).', '아래 주소를 붙여 넣습니다.', 'ChatGPT가 HON을 엽니다. 로그인하고 공유할 지점을 선택한 뒤 허용을 누릅니다.'],
  connectorLabel: 'HON 커넥터 주소', copy: '복사', copied: '복사됨',
  otherTitle: 'Grok 및 기타 어시스턴트', otherLead: 'HON이 어시스턴트용 비밀 주소를 만듭니다. 이 주소가 있으면 누구나 선택한 지점을 읽을 수 있으니 비공개로 두고, 사용하지 않으면 연결을 끊으세요.',
  nameLabel: '이 연결의 이름', nameDefault: 'Grok', locationsLabel: '공유할 지점', create: '비밀 주소 만들기',
  secretTitle: '비밀 주소', secretWarn: '지금 복사하세요. HON은 한 번만 보여 줍니다. 어시스턴트에 커넥터(MCP) 주소로 붙여 넣으세요.',
  secretGone: '이 비밀 주소는 이미 한 번 표시되었습니다. 복사하지 않았다면 연결을 끊고 새로 만드세요.', done: '완료',
  listTitle: '연결된 어시스턴트', none: '아직 연결된 어시스턴트가 없습니다.', viaSignIn: '로그인 연결', viaSecret: '비밀 주소', readOnly: '읽기 전용', canChangeTasks: '할 일 변경 가능',
  connected: (at) => `${at} 연결됨`, lastUsed: (at) => `마지막 사용 ${at}`, neverUsed: '아직 사용하지 않음', callsToday: (n, of) => `오늘 요청 ${n.toLocaleString('ko-KR')} / ${of.toLocaleString('ko-KR')}`,
  statusPending: '어시스턴트가 로그인을 마치기를 기다리는 중', statusDisconnected: (at) => `${at} 연결 끊김`,
  reasons: { OWNER: '관장이 끊음', CODE_REUSED: '로그인 코드가 두 번 사용됨', REFRESH_REUSED: '이전 로그인이 다시 사용됨', REPLACED: '새 연결로 대체됨' },
  activityTitle: '최근 활동', noActivity: '아직 없습니다.', outcomeLabels: { ALLOWED: '허용됨', REFUSED: '거부됨', LIMITED: '한도 초과' },
  disconnect: '연결 끊기', confirmTitle: '이 어시스턴트의 연결을 끊을까요?', confirmLead: '즉시 중지되며 더 이상 아무것도 읽을 수 없습니다. 다시 사용하려면 다시 연결하세요.',
  confirmYes: '네, 연결 끊기', confirmNo: '유지', changeLocations: '지점 변경', saveLocations: '지점 저장',
  showDisconnected: (n) => `연결 끊김 (${n})`,
  outcomes: {
    SENDING: '저장 중…', CREATED: '비밀 주소를 만들었습니다.', DISCONNECTED: '연결이 끊겼습니다. 더 이상 아무것도 읽을 수 없습니다.', SAVED: '저장했습니다.',
    SESSION: '세션이 끝났습니다. 다시 로그인하세요. 변경된 것은 없습니다.', DENIED: '관련된 모든 지점의 관장만 할 수 있습니다. 변경된 것은 없습니다.',
    CHANGED: '페이지를 읽은 뒤 이 연결이 바뀌었습니다. 변경된 것은 없으며 현재 상태를 보여 줍니다.',
    START_AGAIN: '이 로그인 요청은 이미 사용되었습니다. 어시스턴트에서 다시 시작하세요.', CLIENT: 'HON은 이 어시스턴트나 돌아갈 주소를 허용하지 않습니다.',
    LIMIT: '이 도장은 허용된 최대 연결 수에 도달했습니다. 먼저 하나를 끊으세요.', NOT_ENABLED: '외부 어시스턴트가 아직 HON에서 켜지지 않았습니다.',
    INVALID: '요청이 받아들여지지 않았습니다. 변경된 것은 없습니다. 새로 고친 뒤 다시 시도하세요.', RATE: '요청이 너무 많습니다. 변경된 것은 없습니다. 잠시 후 다시 시도하세요.',
    UNKNOWN: '아직 결과를 알 수 없습니다. 다시 시도는 똑같은 요청을 보내므로 두 번 처리되지 않습니다.',
  },
  summaryTitle: 'AI 어시스턴트', summaryLine: '내 Claude, ChatGPT 또는 Grok을 연결해 도장 데이터를 읽게 합니다.',
  consentTitle: 'AI 어시스턴트 연결', consentAsks: (name) => `${name}이(가) HON의 도장 데이터를 읽으려고 합니다.`,
  consentSite: (host) => `웹사이트: ${host}`, consentReturn: (host) => `선택하면 HON이 ${host}(으)로 돌려보냅니다.`,
  consentUnverified: '이름과 웹사이트는 어시스턴트가 HON에 알려 준 정보입니다. 직접 설정한 어시스턴트만 허용하세요.',
  tasksChoice: '할 일을 만들고 배정하도록 허용합니다. 직원 이름을 보고 후속 할 일을 추가, 변경, 배정할 수도 있습니다. 할 일을 받은 사람에게 이메일이 갑니다. 메시지 발송, 결제, 삭제는 여전히 할 수 없습니다.',
  consentPhishing: '방금 직접 이 어시스턴트 연결을 시작한 경우에만 계속하세요. 누군가 이 링크를 보냈다면 취소를 누르세요.',
  otherPrefer: '가능하면 위의 Claude 또는 ChatGPT 로그인을 사용하세요. 비밀 주소는 그것을 가진 누구나 사용할 수 있습니다.',
  consentLocations: '공유할 지점', consentCanRead: '읽을 수 있는 것:',
  consentReadOnly: '아래 상자를 체크하지 않으면 읽기 전용입니다. 메시지를 보내거나 결제하는 일은 절대 할 수 없습니다. 설정 > AI 어시스턴트에서 언제든 연결을 끊을 수 있습니다.',
  allow: '허용', cancel: '취소',
  consentMissing: '어시스턴트의 로그인 요청이 없거나 만료되었습니다. 어시스턴트에서 다시 시작하세요.',
  consentDenied: '도장 관장만 AI 어시스턴트를 연결할 수 있습니다. 다른 도장의 관장이라면 그 도장으로 바꾼 뒤 어시스턴트에서 다시 시작하세요.',
  consentClient: 'HON은 이 어시스턴트나 돌아갈 주소를 허용하지 않습니다.', consentStartAgain: '이 요청은 이미 사용되었거나 만료되었습니다. 어시스턴트에서 다시 시작하세요.',
  consentSending: '연결하는 중…', consentBack: '연결되었습니다. 어시스턴트로 돌아가는 중…', consentPickOne: '지점을 하나 이상 선택하세요.',
};

const es: AssistantCopy = {
  pageTitle: 'Asistentes de IA',
  pageIntro: 'Conecte su propio Claude, ChatGPT o Grok para que responda preguntas sobre su escuela con sus datos reales de HON. Usted mantiene el control: solo lectura, con límites, y puede desconectarlo cuando quiera.',
  checking: 'Revisando su escuela…', hidden: 'Oculto mientras no estaba.', chooseSchool: 'Primero elija una escuela.', reading: 'Leyendo…',
  denied: 'Solo el dueño de la escuela puede conectar un asistente de IA.', unavailable: 'No se pudieron leer los asistentes de IA ahora. Actualice para intentar de nuevo.',
  refresh: 'Actualizar', tryAgain: 'Intentar de nuevo',
  notEnabled: 'Próximamente. HON está preparando los asistentes externos; esta página le permitirá conectarlos cuando se activen.',
  whatTitle: 'Lo que un asistente conectado puede leer',
  whatLines: ['Resumen de la escuela de este mes', 'Contactos, membresías y planes de membresía', 'Clases y asistencia', 'Miembros que no han venido últimamente', 'Facturas y tareas'],
  limits: (m, d) => `Solo lectura. Como máximo ${m} solicitudes por minuto y ${d.toLocaleString('es')} al día. Cada solicitud aparece abajo en Actividad reciente.`,
  claudeTitle: 'Claude', claudeSteps: ['En Claude, abra Configuración > Conectores y elija Agregar conector personalizado.', 'Pegue la dirección de abajo y elija Agregar.', 'Claude abre HON. Inicie sesión, marque las ubicaciones que compartirá y elija Permitir.'],
  chatgptTitle: 'ChatGPT', chatgptSteps: ['En ChatGPT, abra Configuración > Apps y conectores y agregue un conector personalizado (puede requerir el modo desarrollador).', 'Pegue la dirección de abajo.', 'ChatGPT abre HON. Inicie sesión, marque las ubicaciones que compartirá y elija Permitir.'],
  connectorLabel: 'Dirección del conector de HON', copy: 'Copiar', copied: 'Copiado',
  otherTitle: 'Grok y otros asistentes', otherLead: 'HON crea una dirección secreta para el asistente. Cualquiera que la tenga puede leer las ubicaciones que elija, así que manténgala privada y desconéctela cuando deje de usarla.',
  nameLabel: 'Nombre de esta conexión', nameDefault: 'Grok', locationsLabel: 'Ubicaciones que compartirá', create: 'Crear una dirección secreta',
  secretTitle: 'Su dirección secreta', secretWarn: 'Cópiela ahora. HON la muestra una sola vez. Péguela en su asistente como dirección de conector (MCP).',
  secretGone: 'Esta dirección secreta ya se mostró una vez. Si no la copió, desconéctela y cree una nueva.', done: 'Listo',
  listTitle: 'Asistentes conectados', none: 'Todavía no hay asistentes conectados.', viaSignIn: 'Con inicio de sesión', viaSecret: 'Dirección secreta', readOnly: 'Solo lectura', canChangeTasks: 'Puede cambiar tareas',
  connected: (at) => `Conectado el ${at}`, lastUsed: (at) => `Último uso ${at}`, neverUsed: 'Sin uso todavía', callsToday: (n, of) => `${n.toLocaleString('es')} de ${of.toLocaleString('es')} solicitudes hoy`,
  statusPending: 'Esperando a que el asistente termine de iniciar sesión', statusDisconnected: (at) => `Desconectado el ${at}`,
  reasons: { OWNER: 'por un dueño', CODE_REUSED: 'porque un código de inicio de sesión se usó dos veces', REFRESH_REUSED: 'porque se reutilizó un inicio de sesión anterior', REPLACED: 'porque se reemplazó' },
  activityTitle: 'Actividad reciente', noActivity: 'Nada todavía.', outcomeLabels: { ALLOWED: 'Permitida', REFUSED: 'Rechazada', LIMITED: 'Sobre el límite' },
  disconnect: 'Desconectar', confirmTitle: '¿Desconectar este asistente?', confirmLead: 'Se detiene de inmediato y no puede leer nada más. Para usarlo de nuevo, vuelva a conectarlo.',
  confirmYes: 'Sí, desconectar', confirmNo: 'Conservarlo', changeLocations: 'Cambiar ubicaciones', saveLocations: 'Guardar ubicaciones',
  showDisconnected: (n) => `Desconectados (${n})`,
  outcomes: {
    SENDING: 'Guardando…', CREATED: 'Dirección secreta creada.', DISCONNECTED: 'Desconectado. Ya no puede leer nada.', SAVED: 'Guardado.',
    SESSION: 'Su sesión terminó. Inicie sesión de nuevo; no cambió nada.', DENIED: 'Solo un dueño de todas las ubicaciones involucradas puede hacer esto. No cambió nada.',
    CHANGED: 'Esta conexión cambió después de que la página la leyó. No cambió nada; la página muestra lo que hay ahora.',
    START_AGAIN: 'Esta solicitud de inicio de sesión ya se usó. Empiece de nuevo desde su asistente.', CLIENT: 'HON no acepta este asistente o su dirección de regreso.',
    LIMIT: 'Esta escuela tiene el máximo de conexiones permitidas. Desconecte una primero.', NOT_ENABLED: 'Los asistentes externos todavía no están activados en HON.',
    INVALID: 'La solicitud no se aceptó. No cambió nada; actualice e intente de nuevo.', RATE: 'Demasiadas solicitudes. No cambió nada; intente en un momento.',
    UNKNOWN: 'Todavía no se sabe el resultado. Intentar de nuevo envía exactamente lo mismo, así que nada pasa dos veces.',
  },
  summaryTitle: 'Asistentes de IA', summaryLine: 'Conecte su propio Claude, ChatGPT o Grok para leer los datos de su escuela.',
  consentTitle: 'Conectar un asistente de IA', consentAsks: (name) => `${name} quiere leer los datos de su escuela en HON.`,
  consentSite: (host) => `Su sitio web: ${host}`, consentReturn: (host) => `Cuando elija, HON lo regresará a ${host}.`,
  consentUnverified: 'El nombre y el sitio web son los que el asistente le dio a HON. Permita solo asistentes que usted mismo configuró.',
  tasksChoice: 'Permitir que cree y asigne tareas. También puede ver los nombres del personal y agregar, cambiar y asignar tareas de seguimiento. La persona a quien se asigna una tarea recibe un correo. Aun así no puede enviar mensajes, pagar ni borrar nada.',
  consentPhishing: 'Continúe solo si usted mismo empezó a conectar este asistente hace un momento. Si alguien le envió este enlace, pulse Cancelar.',
  otherPrefer: 'Cuando pueda, use el inicio de sesión de Claude o ChatGPT de arriba. Una dirección secreta funciona para cualquiera que la tenga.',
  consentLocations: 'Ubicaciones que compartirá', consentCanRead: 'Podrá leer:',
  consentReadOnly: 'Solo lectura, salvo que marque la casilla de abajo. Nunca puede enviar mensajes ni pagar nada. Puede desconectarlo cuando quiera en Ajustes > Asistentes de IA.',
  allow: 'Permitir', cancel: 'Cancelar',
  consentMissing: 'No hay una solicitud de inicio de sesión de un asistente aquí, o venció. Empiece de nuevo desde su asistente.',
  consentDenied: 'Solo el dueño de una escuela puede conectar un asistente de IA. Si es dueño de otra escuela, cámbiese a ella y empiece de nuevo desde su asistente.',
  consentClient: 'HON no acepta este asistente o su dirección de regreso.', consentStartAgain: 'Esta solicitud ya se usó o venció. Empiece de nuevo desde su asistente.',
  consentSending: 'Conectando…', consentBack: 'Conectado. Regresándolo a su asistente…', consentPickOne: 'Marque al menos una ubicación.',
};

export const ASSISTANT_COPY: Record<AssistantLanguage, AssistantCopy> = { en, ko, es };
export const assistantCopy = (language: string): AssistantCopy => ASSISTANT_COPY[(language in ASSISTANT_COPY ? language : 'en') as AssistantLanguage];
