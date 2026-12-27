/** Front-desk check-in wording (en / ko / es). ko and es are typed against en, so a missing key fails `pnpm check`. */
const en = {
  title: 'Check in',
  intro: 'Tap a student to check them in. Anyone can check in, booked or not.',
  loading: 'Loading today’s classes…', denied: 'Your access does not include this school’s classes.',
  unavailable: 'Couldn’t load today’s classes.', tryAgain: 'Try again', noClasses: 'No classes today.', addClass: 'Add a class',
  classLabel: 'Class', chooseClass: 'Choose a class', byTime: 'Choose the class by the time',
  heading: '{class} · {time}', count: '{in} of {total} checked in',
  switched: 'Now checking in to {class}, {time}.', goBack: 'Go back to {class}',
  rosterEmpty: 'No one is booked for this class yet. Find a student below.',
  rosterLoading: 'Loading the class list…', findOther: 'Find a student not on this list',
  inLabel: 'In', sending: 'Checking in…', tapRetry: 'Not confirmed. Tap to try again',
  done: '{name} checked in to {class}, {time}.', already: '{name} is already checked in to {class}.',
  undo: 'Undo', notHere: 'Mark not here', undone: '{name} is no longer checked in to {class}.', markedNotHere: '{name} is marked not here for {class}.',
  noUndo: 'To change this, use “Correct one record” below.',
  SESSION: 'Your sign-in ended. Sign in again.', DENIED: 'Your access does not include checking students in here.',
  CHANGED: 'Someone just changed this. Tap again to check in.', REJECTED: 'That student or class isn’t at this school.',
  UNKNOWN: 'Not confirmed. Tap again.',
  otherWays: 'Other ways to check in', scan: 'Scan cards', face: 'Face check-in', kiosk: 'Walk-in kiosk', cards: 'Print attendance cards',
  wholeClass: 'Mark a whole class (Present, Late, Excused or Absent) from the class in the schedule.', openSchedule: 'Open the schedule',
} as const;
export type CheckInKey = keyof typeof en;

const ko: Record<CheckInKey, string> = {
  title: '출석 체크인',
  intro: '학생을 누르면 체크인됩니다. 예약하지 않은 학생도 체크인할 수 있습니다.',
  loading: '오늘 수업을 불러오는 중…', denied: '이 도장의 수업을 볼 권한이 없습니다.',
  unavailable: '오늘 수업을 불러오지 못했습니다.', tryAgain: '다시 시도', noClasses: '오늘은 수업이 없습니다.', addClass: '수업 추가',
  classLabel: '수업', chooseClass: '수업 선택', byTime: '시간에 맞춰 수업 자동 선택',
  heading: '{class} · {time}', count: '{total}명 중 {in}명 체크인',
  switched: '이제 {class}({time}) 수업으로 체크인합니다.', goBack: '{class}(으)로 돌아가기',
  rosterEmpty: '이 수업에 예약한 학생이 아직 없습니다. 아래에서 학생을 찾으세요.',
  rosterLoading: '수업 명단을 불러오는 중…', findOther: '명단에 없는 학생 찾기',
  inLabel: '출석', sending: '체크인 중…', tapRetry: '확인되지 않았습니다. 다시 누르세요',
  done: '{name} 학생이 {class}({time})에 체크인했습니다.', already: '{name} 학생은 이미 {class}에 체크인했습니다.',
  undo: '취소', notHere: '결석으로 표시', undone: '{name} 학생의 {class} 체크인을 취소했습니다.', markedNotHere: '{name} 학생을 {class} 결석으로 표시했습니다.',
  noUndo: '바꾸려면 아래 “기록 하나 고치기”를 사용하세요.',
  SESSION: '로그인이 끝났습니다. 다시 로그인하세요.', DENIED: '여기에서 학생을 체크인할 권한이 없습니다.',
  CHANGED: '방금 다른 사람이 바꿨습니다. 다시 눌러 체크인하세요.', REJECTED: '이 도장의 학생이나 수업이 아닙니다.',
  UNKNOWN: '확인되지 않았습니다. 다시 누르세요.',
  otherWays: '다른 체크인 방법', scan: '카드 스캔', face: '얼굴 체크인', kiosk: '셀프 체크인 키오스크', cards: '출석 카드 인쇄',
  wholeClass: '수업 전체(출석, 지각, 사유 결석, 결석)는 일정의 수업에서 한 번에 표시하세요.', openSchedule: '일정 열기',
};

const es: Record<CheckInKey, string> = {
  title: 'Registrar asistencia',
  intro: 'Toca a un alumno para registrar su llegada. Cualquiera puede entrar, con reserva o sin ella.',
  loading: 'Cargando las clases de hoy…', denied: 'Tu acceso no incluye las clases de esta escuela.',
  unavailable: 'No se pudieron cargar las clases de hoy.', tryAgain: 'Reintentar', noClasses: 'No hay clases hoy.', addClass: 'Agregar una clase',
  classLabel: 'Clase', chooseClass: 'Elige una clase', byTime: 'Elegir la clase según la hora',
  heading: '{class} · {time}', count: '{in} de {total} registrados',
  switched: 'Ahora registras la clase {class}, {time}.', goBack: 'Volver a {class}',
  rosterEmpty: 'Nadie tiene reserva en esta clase todavía. Busca un alumno abajo.',
  rosterLoading: 'Cargando la lista de la clase…', findOther: 'Buscar un alumno que no está en la lista',
  inLabel: 'Presente', sending: 'Registrando…', tapRetry: 'Sin confirmar. Toca para reintentar',
  done: '{name} registrado en {class}, {time}.', already: '{name} ya está registrado en {class}.',
  undo: 'Deshacer', notHere: 'Marcar ausente', undone: '{name} ya no está registrado en {class}.', markedNotHere: '{name} quedó ausente en {class}.',
  noUndo: 'Para cambiarlo, usa “Corregir un registro” abajo.',
  SESSION: 'Tu sesión terminó. Inicia sesión de nuevo.', DENIED: 'Tu acceso no incluye registrar asistencia aquí.',
  CHANGED: 'Alguien acaba de cambiar esto. Toca de nuevo para registrar.', REJECTED: 'Ese alumno o esa clase no es de esta escuela.',
  UNKNOWN: 'Sin confirmar. Toca de nuevo.',
  otherWays: 'Otras formas de registrar', scan: 'Escanear tarjetas', face: 'Registro facial', kiosk: 'Quiosco de autoservicio', cards: 'Imprimir tarjetas de asistencia',
  wholeClass: 'Marca toda una clase (presente, tarde, justificada o ausente) desde la clase en el calendario.', openSchedule: 'Abrir el calendario',
};

const TEXT: Record<string, Record<CheckInKey, string>> = { en, ko, es };

export function checkInText(language: string, key: CheckInKey, vars: Record<string, string | number> = {}): string {
  const template = (TEXT[language] ?? en)[key];
  return template.replace(/\{(\w+)\}/g, (_, name: string) => String(vars[name] ?? `{${name}}`));
}
