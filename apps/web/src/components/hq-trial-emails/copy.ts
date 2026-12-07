/** TE3 (0744) HQ trial emails page copy. English is the reference; Korean and Spanish carry the same keys. */
const en = {
  title: 'Trial emails', intro: 'Five emails HON sends to each school\'s owners during the 14-day trial. Each one shows that school\'s own progress, counted when it goes out: never names, only numbers. Every email honors unsubscribe.',
  inbox: 'Texts and email inbox', refresh: 'Refresh', loading: 'Loading trial emails…', denied: 'Only HQ people who handle onboarding can see trial emails.',
  unavailable: 'Trial emails could not be loaded. Try Refresh.', concealed: 'Your session ended, so this page is hidden.', reveal: 'Show again',
  on: 'Trial emails are on', off: 'Trial emails are off', onHint: 'Each trial school gets the next email when it is due. Turning them off stops new emails at once; emails already handed over still go out.',
  offHint: 'Nothing is sent while this is off. Read the emails below first. When you turn them on, schools already in a trial only get emails that are due from now on: an email more than 36 hours late is skipped, never sent late.',
  changedBy: 'Last changed {time} by {name}.', changedAt: 'Last changed {time}.', ownerOnly: 'Only the HQ owner can turn trial emails on or off.',
  turnOn: 'Turn on trial emails', turnOff: 'Turn off trial emails', askOn: 'Turn on trial emails? Owners of schools in a trial will start getting these five emails as each one comes due.',
  askOff: 'Turn off trial emails? No new trial emails go out until you turn them on again.', yesOn: 'Yes, turn them on', yesOff: 'Yes, turn them off', notYet: 'Not yet',
  working: 'Saving…', nowOn: 'Trial emails are on.', nowOff: 'Trial emails are off.',
  read: 'Read the emails', readHint: 'Shown for a sample school called "Sample Martial Arts" with sample numbers. The real email uses the school\'s name, its trial end date and its own counts. Each owner gets it in their own language when it is Korean or Spanish, otherwise in English.',
  languages: 'Language', lang_en: 'English', lang_ko: 'Korean', lang_es: 'Spanish', subject: 'Subject', footer: 'Every email ends with this footer and an unsubscribe link:',
  DAY0: 'Day 0: Welcome', DAY2: 'Day 2: Bring in your students', DAY5: 'Day 5: First check-in', DAY10: 'Day 10: What HON did for you', DAY13: 'Day 13: Choose a plan',
  DAY0_when: 'Right after sign-up', DAY2_when: '2 days after the trial starts', DAY5_when: '5 days after', DAY10_when: '10 days after, only if no plan yet', DAY13_when: '13 days after, only if no plan yet',
  recent: 'Recent', recentHint: 'The last 100 trial emails, newest first. Delivery for each one shows in the inbox for that school.', none: 'No trial emails yet.',
  col_school: 'School', col_email: 'Email', col_result: 'What happened', col_due: 'Due', col_language: 'Language',
  sentTo: 'Sent to {n} owners', sentToOne: 'Sent to 1 owner',
  LATE: 'Skipped: more than 36 hours late', PAID: 'Skipped: the school already chose a plan', ENDED: 'Skipped: the trial already ended',
  INACTIVE: 'Skipped: the school is not active', NO_RECIPIENT: 'Skipped: no owner can get email',
  UNKNOWN: 'We could not tell if that worked. Try again sends the same request and never changes it twice.', CHANGED: 'Someone else changed this. Refresh and try again.',
  KEY_REUSED: 'That request was already used. Refresh and try again.', DENIED: 'Only the HQ owner can do this.', INVALID: 'That was not accepted.',
  GONE: 'Trial emails are not available.', LOCAL_INVALID: 'That was not accepted.', REFUSED: 'That was not accepted.', tryAgain: 'Try again', dismiss: 'Dismiss',
};
export type HqTrialEmailKey = keyof typeof en;

const ko: Record<HqTrialEmailKey, string> = {
  title: '체험 이메일', intro: '14일 체험 기간 동안 HON이 각 도장 대표에게 보내는 이메일 다섯 통입니다. 각 이메일은 발송 시점에 센 그 도장의 진행 상황을 숫자로만 보여 주며 이름은 넣지 않습니다. 모든 이메일은 수신 거부를 지킵니다.',
  inbox: '문자·이메일 받은편지함', refresh: '새로 고침', loading: '체험 이메일을 불러오는 중…', denied: '온보딩을 맡은 HQ 직원만 체험 이메일을 볼 수 있습니다.',
  unavailable: '체험 이메일을 불러오지 못했습니다. 새로 고침을 눌러 주세요.', concealed: '세션이 끝나 이 페이지를 숨겼습니다.', reveal: '다시 보기',
  on: '체험 이메일이 켜져 있습니다', off: '체험 이메일이 꺼져 있습니다', onHint: '체험 중인 도장은 때가 되면 다음 이메일을 받습니다. 끄면 새 이메일은 바로 멈추고, 이미 넘긴 이메일은 그대로 나갑니다.',
  offHint: '꺼져 있는 동안에는 아무것도 보내지 않습니다. 먼저 아래 이메일을 읽어 보세요. 켜면 이미 체험 중인 도장은 지금부터 때가 되는 이메일만 받습니다. 36시간 넘게 늦은 이메일은 늦게 보내지 않고 건너뜁니다.',
  changedBy: '{time}에 {name} 님이 마지막으로 바꿨습니다.', changedAt: '{time}에 마지막으로 바꿨습니다.', ownerOnly: 'HQ 대표만 체험 이메일을 켜거나 끌 수 있습니다.',
  turnOn: '체험 이메일 켜기', turnOff: '체험 이메일 끄기', askOn: '체험 이메일을 켤까요? 체험 중인 도장의 대표는 때가 될 때마다 이 다섯 통을 받기 시작합니다.',
  askOff: '체험 이메일을 끌까요? 다시 켤 때까지 새 체험 이메일은 나가지 않습니다.', yesOn: '네, 켜 주세요', yesOff: '네, 꺼 주세요', notYet: '아직 아니요',
  working: '저장 중…', nowOn: '체험 이메일이 켜졌습니다.', nowOff: '체험 이메일이 꺼졌습니다.',
  read: '이메일 읽기', readHint: '"Sample Martial Arts"라는 예시 도장과 예시 숫자로 보여 줍니다. 실제 이메일에는 그 도장의 이름, 체험 종료일, 실제 숫자가 들어갑니다. 대표의 언어가 한국어나 스페인어면 그 언어로, 아니면 영어로 보냅니다.',
  languages: '언어', lang_en: '영어', lang_ko: '한국어', lang_es: '스페인어', subject: '제목', footer: '모든 이메일 끝에 아래 문구와 수신 거부 링크가 붙습니다:',
  DAY0: '0일차: 환영', DAY2: '2일차: 수련생 불러오기', DAY5: '5일차: 첫 점검', DAY10: '10일차: HON이 한 일', DAY13: '13일차: 요금제 고르기',
  DAY0_when: '가입 직후', DAY2_when: '체험 시작 2일 뒤', DAY5_when: '5일 뒤', DAY10_when: '10일 뒤, 아직 요금제가 없을 때만', DAY13_when: '13일 뒤, 아직 요금제가 없을 때만',
  recent: '최근', recentHint: '최근 체험 이메일 100통, 최신순입니다. 각 이메일의 전달 상태는 그 도장의 받은편지함에서 볼 수 있습니다.', none: '아직 체험 이메일이 없습니다.',
  col_school: '도장', col_email: '이메일', col_result: '결과', col_due: '예정', col_language: '언어',
  sentTo: '대표 {n}명에게 보냄', sentToOne: '대표 1명에게 보냄',
  LATE: '건너뜀: 36시간 넘게 늦음', PAID: '건너뜀: 이미 요금제를 고름', ENDED: '건너뜀: 체험이 이미 끝남',
  INACTIVE: '건너뜀: 도장이 활성 상태가 아님', NO_RECIPIENT: '건너뜀: 이메일을 받을 대표가 없음',
  UNKNOWN: '됐는지 알 수 없습니다. 다시 시도는 같은 요청을 보내며 두 번 바꾸지 않습니다.', CHANGED: '다른 사람이 바꿨습니다. 새로 고침 후 다시 해 주세요.',
  KEY_REUSED: '이미 쓴 요청입니다. 새로 고침 후 다시 해 주세요.', DENIED: 'HQ 대표만 할 수 있습니다.', INVALID: '받아들여지지 않았습니다.',
  GONE: '체험 이메일을 쓸 수 없습니다.', LOCAL_INVALID: '받아들여지지 않았습니다.', REFUSED: '받아들여지지 않았습니다.', tryAgain: '다시 시도', dismiss: '닫기',
};

const es: Record<HqTrialEmailKey, string> = {
  title: 'Correos de prueba', intro: 'Cinco correos que HON envía a los dueños de cada escuela durante la prueba de 14 días. Cada uno muestra el avance de esa escuela, contado al enviarse: nunca nombres, solo números. Cada correo respeta la baja.',
  inbox: 'Bandeja de textos y correo', refresh: 'Actualizar', loading: 'Cargando correos de prueba…', denied: 'Solo el personal de HQ que atiende la incorporación puede ver los correos de prueba.',
  unavailable: 'No se pudieron cargar los correos de prueba. Pulse Actualizar.', concealed: 'Su sesión terminó, así que esta página está oculta.', reveal: 'Mostrar de nuevo',
  on: 'Los correos de prueba están activados', off: 'Los correos de prueba están desactivados', onHint: 'Cada escuela en prueba recibe el siguiente correo cuando toca. Al desactivarlos se detienen los nuevos al instante; los ya entregados salen igual.',
  offHint: 'No se envía nada mientras esté desactivado. Lea primero los correos de abajo. Al activarlos, las escuelas que ya están en prueba solo reciben los correos que tocan desde ahora: un correo con más de 36 horas de retraso se omite, nunca se envía tarde.',
  changedBy: 'Último cambio {time} por {name}.', changedAt: 'Último cambio {time}.', ownerOnly: 'Solo el dueño de HQ puede activar o desactivar los correos de prueba.',
  turnOn: 'Activar los correos de prueba', turnOff: 'Desactivar los correos de prueba', askOn: '¿Activar los correos de prueba? Los dueños de escuelas en prueba empezarán a recibir estos cinco correos a medida que toquen.',
  askOff: '¿Desactivar los correos de prueba? No sale ningún correo de prueba nuevo hasta que los vuelva a activar.', yesOn: 'Sí, activarlos', yesOff: 'Sí, desactivarlos', notYet: 'Todavía no',
  working: 'Guardando…', nowOn: 'Los correos de prueba están activados.', nowOff: 'Los correos de prueba están desactivados.',
  read: 'Leer los correos', readHint: 'Se muestran para una escuela de ejemplo llamada "Sample Martial Arts" con números de ejemplo. El correo real usa el nombre de la escuela, la fecha de fin de su prueba y sus propios números. Cada dueño lo recibe en su idioma si es coreano o español; si no, en inglés.',
  languages: 'Idioma', lang_en: 'Inglés', lang_ko: 'Coreano', lang_es: 'Español', subject: 'Asunto', footer: 'Cada correo termina con este pie y un enlace para darse de baja:',
  DAY0: 'Día 0: Bienvenida', DAY2: 'Día 2: Traiga a sus alumnos', DAY5: 'Día 5: Primer seguimiento', DAY10: 'Día 10: Lo que HON hizo por usted', DAY13: 'Día 13: Elija un plan',
  DAY0_when: 'Justo después del alta', DAY2_when: '2 días después de empezar la prueba', DAY5_when: '5 días después', DAY10_when: '10 días después, solo si aún no tiene plan', DAY13_when: '13 días después, solo si aún no tiene plan',
  recent: 'Recientes', recentHint: 'Los últimos 100 correos de prueba, del más nuevo al más antiguo. La entrega de cada uno aparece en la bandeja de esa escuela.', none: 'Aún no hay correos de prueba.',
  col_school: 'Escuela', col_email: 'Correo', col_result: 'Qué pasó', col_due: 'Tocaba', col_language: 'Idioma',
  sentTo: 'Enviado a {n} dueños', sentToOne: 'Enviado a 1 dueño',
  LATE: 'Omitido: más de 36 horas de retraso', PAID: 'Omitido: la escuela ya eligió un plan', ENDED: 'Omitido: la prueba ya terminó',
  INACTIVE: 'Omitido: la escuela no está activa', NO_RECIPIENT: 'Omitido: ningún dueño puede recibir correo',
  UNKNOWN: 'No sabemos si funcionó. Intentar de nuevo envía la misma solicitud y nunca cambia dos veces.', CHANGED: 'Alguien más lo cambió. Actualice e inténtelo de nuevo.',
  KEY_REUSED: 'Esa solicitud ya se usó. Actualice e inténtelo de nuevo.', DENIED: 'Solo el dueño de HQ puede hacer esto.', INVALID: 'No se aceptó.',
  GONE: 'Los correos de prueba no están disponibles.', LOCAL_INVALID: 'No se aceptó.', REFUSED: 'No se aceptó.', tryAgain: 'Intentar de nuevo', dismiss: 'Cerrar',
};

const tables: Record<string, Record<HqTrialEmailKey, string>> = { en, ko, es };
export function hqTrialEmailText(language: string, key: HqTrialEmailKey, vars?: Readonly<Record<string, string>>): string {
  const table = tables[language.slice(0, 2)] ?? en;
  let s: string = table[key] ?? en[key];
  for (const [k, v] of Object.entries(vars ?? {})) s = s.split(`{${k}}`).join(v);
  return s;
}
export const HQ_TRIAL_EMAIL_COPY_LANGUAGES = Object.keys(tables);
export const hqTrialEmailCopyTable = (language: string): Record<HqTrialEmailKey, string> => tables[language] ?? en;
