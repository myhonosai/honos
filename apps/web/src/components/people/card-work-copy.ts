/** Notes and follow-up tasks on the contact card (0730, owner audit 2026-12-03), en / ko / es. Labels only. */
const en = {
  notes: 'Notes', notesTitle: 'Notes', notesNone: 'No notes yet.', noteLabel: 'New note', notePlaceholder: 'What should the team remember about this contact?',
  noteAdd: 'Add note', notePin: 'Pin to top', noteUnpin: 'Unpin', noteRemove: 'Remove', noteRemoveAsk: 'Remove this note? It stays in the record but is no longer shown.',
  noteRemoveYes: 'Yes, remove', noteKeep: 'Keep it', pinned: 'Pinned', by: '{name} · {when}', you: 'you',
  noteCount: '{n} of 2,000', noteTooLong: 'A note can be up to 2,000 characters.',
  tasksTitle: 'Tasks for this contact', tasksNone: 'No tasks yet.', taskLabel: 'Task', taskPlaceholder: 'For example: call about the trial class',
  taskDue: 'Due (optional)', taskPriority: 'Priority', taskAdd: 'Add task', taskDone: 'Done', taskReopen: 'Reopen', taskCancel: 'Cancel task',
  priority_LOW: 'Low', priority_NORMAL: 'Normal', priority_HIGH: 'High', status_OPEN: 'Open', status_DONE: 'Done', status_CANCELLED: 'Cancelled',
  due: 'Due {date}', overdue: 'Overdue · {date}', addedBy: 'Added by {name}', assignedTo: 'Assigned to {name}', assignLabel: 'Assign to', assignNobody: 'Nobody', someone: 'A team member', closedOn: '{status} {date}', taskBadDue: 'Pick a real date and time.',
  leadFollowUps: 'Lead follow-ups', pinnedNote: 'Pinned note', nextTask: 'Next task', openTasks: '{n} open',
  loading: 'Loading…', unavailable: 'Notes and tasks could not be loaded.', denied: 'Your role doesn’t include notes and tasks.',
  readOnly: 'You can read these; your role can’t change them.', changed: 'Someone changed this a moment ago. Showing the latest.',
  failed: 'That was not saved. Try again.', unknown: 'We could not confirm that change. Showing the latest, so check before trying again.',
  deniedChange: 'Your role can’t change notes and tasks, or your session ended.',
};
type Key = keyof typeof en;
const ko: Record<Key, string> = {
  notes: '메모', notesTitle: '메모', notesNone: '아직 메모가 없습니다.', noteLabel: '새 메모', notePlaceholder: '팀이 이 연락처에 대해 기억해야 할 내용은 무엇인가요?',
  noteAdd: '메모 추가', notePin: '맨 위에 고정', noteUnpin: '고정 해제', noteRemove: '삭제', noteRemoveAsk: '이 메모를 삭제할까요? 기록에는 남지만 더 이상 표시되지 않습니다.',
  noteRemoveYes: '네, 삭제', noteKeep: '유지', pinned: '고정됨', by: '{name} · {when}', you: '나',
  noteCount: '{n} / 2,000', noteTooLong: '메모는 2,000자까지 쓸 수 있습니다.',
  tasksTitle: '이 연락처의 할 일', tasksNone: '아직 할 일이 없습니다.', taskLabel: '할 일', taskPlaceholder: '예: 체험 수업 관련 전화하기',
  taskDue: '마감 (선택)', taskPriority: '우선순위', taskAdd: '할 일 추가', taskDone: '완료', taskReopen: '다시 열기', taskCancel: '할 일 취소',
  priority_LOW: '낮음', priority_NORMAL: '보통', priority_HIGH: '높음', status_OPEN: '진행 중', status_DONE: '완료', status_CANCELLED: '취소됨',
  due: '마감 {date}', overdue: '기한 지남 · {date}', addedBy: '{name} 님이 추가', assignedTo: '담당: {name}', assignLabel: '담당자', assignNobody: '없음', someone: '팀원', closedOn: '{status} {date}', taskBadDue: '올바른 날짜와 시간을 고르세요.',
  leadFollowUps: '리드 후속 조치', pinnedNote: '고정된 메모', nextTask: '다음 할 일', openTasks: '진행 중 {n}개',
  loading: '불러오는 중…', unavailable: '메모와 할 일을 불러올 수 없습니다.', denied: '내 역할에는 메모와 할 일이 포함되지 않습니다.',
  readOnly: '볼 수는 있지만 내 역할로 바꿀 수는 없습니다.', changed: '방금 다른 사람이 바꿨습니다. 최신 내용을 보여 드립니다.',
  failed: '저장되지 않았습니다. 다시 시도하세요.', unknown: '변경을 확인하지 못했습니다. 최신 내용을 보여 드리니 다시 시도하기 전에 확인하세요.',
  deniedChange: '내 역할로 메모와 할 일을 바꿀 수 없거나 세션이 끝났습니다.',
};
const es: Record<Key, string> = {
  notes: 'Notas', notesTitle: 'Notas', notesNone: 'Aún no hay notas.', noteLabel: 'Nueva nota', notePlaceholder: '¿Qué debe recordar el equipo sobre este contacto?',
  noteAdd: 'Agregar nota', notePin: 'Fijar arriba', noteUnpin: 'Quitar fijado', noteRemove: 'Quitar', noteRemoveAsk: '¿Quitar esta nota? Queda en el registro pero ya no se muestra.',
  noteRemoveYes: 'Sí, quitar', noteKeep: 'Conservar', pinned: 'Fijada', by: '{name} · {when}', you: 'tú',
  noteCount: '{n} de 2.000', noteTooLong: 'Una nota puede tener hasta 2.000 caracteres.',
  tasksTitle: 'Tareas de este contacto', tasksNone: 'Aún no hay tareas.', taskLabel: 'Tarea', taskPlaceholder: 'Por ejemplo: llamar por la clase de prueba',
  taskDue: 'Vence (opcional)', taskPriority: 'Prioridad', taskAdd: 'Agregar tarea', taskDone: 'Hecha', taskReopen: 'Reabrir', taskCancel: 'Cancelar tarea',
  priority_LOW: 'Baja', priority_NORMAL: 'Normal', priority_HIGH: 'Alta', status_OPEN: 'Abierta', status_DONE: 'Hecha', status_CANCELLED: 'Cancelada',
  due: 'Vence {date}', overdue: 'Vencida · {date}', addedBy: 'Agregada por {name}', assignedTo: 'Asignada a {name}', assignLabel: 'Asignar a', assignNobody: 'Nadie', someone: 'Un miembro del equipo', closedOn: '{status} {date}', taskBadDue: 'Elige una fecha y hora válidas.',
  leadFollowUps: 'Seguimientos del prospecto', pinnedNote: 'Nota fijada', nextTask: 'Próxima tarea', openTasks: '{n} abiertas',
  loading: 'Cargando…', unavailable: 'No se pudieron cargar las notas y tareas.', denied: 'Tu rol no incluye notas y tareas.',
  readOnly: 'Puedes verlas; tu rol no puede cambiarlas.', changed: 'Alguien lo cambió hace un momento. Mostramos lo más reciente.',
  failed: 'No se guardó. Inténtalo de nuevo.', unknown: 'No pudimos confirmar el cambio. Mostramos lo más reciente; revisa antes de intentarlo otra vez.',
  deniedChange: 'Tu rol no puede cambiar notas y tareas, o tu sesión terminó.',
};
export type WorkKey = Key;
export function workText(language: string, key: Key, vars: Readonly<Record<string, string | number>> = {}): string {
  const lang = language.toLowerCase().split('-')[0];
  const text = (lang === 'ko' ? ko : lang === 'es' ? es : en)[key];
  return text.replace(/\{(\w+)\}/g, (_, name: string) => String(vars[name] ?? ''));
}
export const CARD_WORK_COPY = { en, ko, es } as const;
