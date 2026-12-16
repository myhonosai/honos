/** Wording for appointments on the contact card (en / ko / es). Labels only; the server decides every rule. */
const en = {
  title: 'Appointments', none: 'No appointments yet.', loading: 'Loading appointments…',
  failed: 'Appointments could not be loaded. Try again.', retry: 'Try again',
  bookTitle: 'Book a trial', bookLead: 'Book a trial class for {name}. Times are in the school’s time zone ({zone}).',
  noLead: 'To book a trial, add {name} as a lead first (Leads › Add lead).',
  noClock: 'The school’s time zone could not be read, so times can’t be entered here right now.',
  when: 'Date and time', length: 'Length', minutes: '{n} min', place: 'Location (optional)', book: 'Book the trial', saving: 'Saving…',
  move: 'Move', moveTitle: 'Move this trial', save: 'Save new time', cancelEdit: 'Keep the time',
  came: 'Came', noShow: 'Didn’t come', cancel: 'Cancel trial',
  type_TRIAL: 'Trial', type_CONSULTATION: 'Consultation',
  status_SCHEDULED: 'Scheduled', status_COMPLETED: 'Came', status_NO_SHOW: 'Didn’t come', status_CANCELLED: 'Cancelled',
  booked: 'Trial booked.', moved: 'Trial moved.', closed: 'Saved: {status}.', nothingSent: 'Nothing is sent to {name}.',
  e_SESSION: 'Your session ended. Sign in again.', e_DENIED: 'Your role can’t change trials at this school.',
  inClass: 'Booked into a class at the walk-in kiosk, so it holds that class seat. To change the time, cancel it and book again.',
  e_IN_CLASS: 'This trial holds a class seat from the walk-in kiosk, so it can’t be moved. Cancel it and book again.',
  e_GONE: 'That appointment is no longer here. The list was read again.', e_STALE: 'Someone changed this trial. The list was read again; check it and try again.',
  e_ACTIVE: '{name} already has a trial booked. Move it, or mark it Came, Didn’t come or Cancelled first.',
  e_INVALID: 'Pick a time in the future, within the next 90 days.', e_NONEXISTENT: 'That time doesn’t exist in the school’s time zone (clock change). Pick another time.',
  e_REJECTED: 'That wasn’t saved. Reload the card and try again.', e_UNKNOWN: 'We couldn’t confirm it was saved. Try again: nothing is done twice.',
};
export type AppointmentKey = keyof typeof en;
const ko: Record<AppointmentKey, string> = {
  title: '예약', none: '아직 예약이 없습니다.', loading: '예약을 불러오는 중…',
  failed: '예약을 불러오지 못했습니다. 다시 시도하세요.', retry: '다시 시도',
  bookTitle: '체험 수업 예약', bookLead: '{name}님의 체험 수업을 예약합니다. 시간은 학교 시간대({zone}) 기준입니다.',
  noLead: '체험 수업을 예약하려면 먼저 {name}님을 리드로 추가하세요(리드 › 리드 추가).',
  noClock: '학교 시간대를 읽지 못해 지금은 여기서 시간을 입력할 수 없습니다.',
  when: '날짜와 시간', length: '길이', minutes: '{n}분', place: '장소(선택)', book: '체험 수업 예약', saving: '저장하는 중…',
  move: '변경', moveTitle: '이 체험 수업 시간 변경', save: '새 시간 저장', cancelEdit: '시간 유지',
  came: '참석', noShow: '불참', cancel: '체험 취소',
  type_TRIAL: '체험 수업', type_CONSULTATION: '상담',
  status_SCHEDULED: '예정', status_COMPLETED: '참석', status_NO_SHOW: '불참', status_CANCELLED: '취소됨',
  booked: '체험 수업을 예약했습니다.', moved: '체험 수업 시간을 변경했습니다.', closed: '저장됨: {status}.', nothingSent: '{name}님에게는 아무것도 보내지 않습니다.',
  e_SESSION: '세션이 끝났습니다. 다시 로그인하세요.', e_DENIED: '이 학교에서 체험 수업을 변경할 권한이 없습니다.',
  inClass: '워크인 키오스크에서 수업에 예약되어 그 수업 자리를 차지합니다. 시간을 바꾸려면 취소한 뒤 다시 예약하세요.',
  e_IN_CLASS: '이 체험 수업은 워크인 키오스크에서 잡은 수업 자리라 시간을 변경할 수 없습니다. 취소한 뒤 다시 예약하세요.',
  e_GONE: '그 예약은 더 이상 없습니다. 목록을 다시 불러왔습니다.', e_STALE: '다른 사람이 이 체험 수업을 변경했습니다. 목록을 다시 불러왔으니 확인 후 다시 시도하세요.',
  e_ACTIVE: '{name}님은 이미 예약된 체험 수업이 있습니다. 먼저 시간을 변경하거나 참석, 불참, 취소로 표시하세요.',
  e_INVALID: '앞으로 90일 이내의 미래 시간을 선택하세요.', e_NONEXISTENT: '학교 시간대에 없는 시간입니다(시간 변경). 다른 시간을 선택하세요.',
  e_REJECTED: '저장되지 않았습니다. 카드를 다시 불러온 뒤 다시 시도하세요.', e_UNKNOWN: '저장되었는지 확인하지 못했습니다. 다시 시도하세요. 두 번 처리되지 않습니다.',
};
const es: Record<AppointmentKey, string> = {
  title: 'Citas', none: 'Aún no hay citas.', loading: 'Cargando citas…',
  failed: 'No se pudieron cargar las citas. Inténtalo de nuevo.', retry: 'Reintentar',
  bookTitle: 'Reservar una clase de prueba', bookLead: 'Reserva una clase de prueba para {name}. Las horas están en la zona horaria de la escuela ({zone}).',
  noLead: 'Para reservar una clase de prueba, primero agrega a {name} como cliente potencial (Prospectos › Agregar).',
  noClock: 'No se pudo leer la zona horaria de la escuela, así que ahora no se pueden ingresar horas aquí.',
  when: 'Fecha y hora', length: 'Duración', minutes: '{n} min', place: 'Lugar (opcional)', book: 'Reservar la prueba', saving: 'Guardando…',
  move: 'Mover', moveTitle: 'Mover esta prueba', save: 'Guardar la nueva hora', cancelEdit: 'Mantener la hora',
  came: 'Vino', noShow: 'No vino', cancel: 'Cancelar prueba',
  type_TRIAL: 'Prueba', type_CONSULTATION: 'Consulta',
  status_SCHEDULED: 'Programada', status_COMPLETED: 'Vino', status_NO_SHOW: 'No vino', status_CANCELLED: 'Cancelada',
  booked: 'Prueba reservada.', moved: 'Prueba movida.', closed: 'Guardado: {status}.', nothingSent: 'No se envía nada a {name}.',
  e_SESSION: 'Tu sesión terminó. Inicia sesión de nuevo.', e_DENIED: 'Tu rol no puede cambiar pruebas en esta escuela.',
  inClass: 'Reservada en una clase desde el quiosco de entrada, así que ocupa un lugar en esa clase. Para cambiar la hora, cancélala y reserva de nuevo.',
  e_IN_CLASS: 'Esta prueba ocupa un lugar en una clase desde el quiosco de entrada, así que no se puede mover. Cancélala y reserva de nuevo.',
  e_GONE: 'Esa cita ya no está. La lista se leyó de nuevo.', e_STALE: 'Alguien cambió esta prueba. La lista se leyó de nuevo; revísala e inténtalo otra vez.',
  e_ACTIVE: '{name} ya tiene una prueba reservada. Muévela o márcala como Vino, No vino o Cancelada primero.',
  e_INVALID: 'Elige una hora futura, dentro de los próximos 90 días.', e_NONEXISTENT: 'Esa hora no existe en la zona horaria de la escuela (cambio de hora). Elige otra.',
  e_REJECTED: 'No se guardó. Vuelve a cargar la ficha e inténtalo de nuevo.', e_UNKNOWN: 'No pudimos confirmar que se guardó. Inténtalo de nuevo: nada se hace dos veces.',
};
export const APPOINTMENT_COPY = { en, ko, es } as const;
export function appointmentText(language: string, key: AppointmentKey, values: Readonly<Record<string, string | number>> = {}): string {
  const table = language.startsWith('ko') ? ko : language.startsWith('es') ? es : en;
  return table[key].replace(/\{(\w+)\}/g, (_, name: string) => String(values[name] ?? ''));
}
