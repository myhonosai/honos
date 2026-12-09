/** HON-guided chat setup (0770, owner choice 2026-12-08: HON guides it), en / ko / es. Labels only; ko and es are typed against en. */
const en = {
  hello: 'Hi, I’m HON. I’ll help you set up {school}. A few quick questions first: tap an answer.',
  pickSeveral: 'Tap all that fit, then Done.', done: 'Done', none: 'None of these', change: 'Change',
  review: 'That’s everything. Shall I save these answers?', saveNow: 'Save answers', keep: 'Keep my saved answers',
  recap: 'Here’s what you told me about {school}.', changeAnswers: 'Change answers',
  walk: 'Now your setup, one step at a time. I check each step against your real records.',
  next: 'Next: {step}', open: 'Open', skip: 'Skip for now', unskip: 'Bring it back', optional: 'Optional: {step}',
  allSet: 'All set: every required step is done.',
  assistant: 'Last step, if you like: connect your own AI assistant (Claude, ChatGPT or Grok) so it can answer questions from your school data.',
  assistantOpen: 'Connect an assistant', showForm: 'Show as a form', showChat: 'Show as a chat',
  chatLabel: 'Setup chat with HON', honName: 'HON', you: 'You', askTitle: 'Questions? Ask HON right here.',
};
export type ChatKey = keyof typeof en;
const ko: Record<ChatKey, string> = {
  hello: '안녕하세요, HON입니다. {school} 설정을 도와드릴게요. 먼저 몇 가지만 여쭤볼게요. 답을 눌러 주세요.',
  pickSeveral: '해당하는 것을 모두 누른 뒤 완료를 누르세요.', done: '완료', none: '해당 없음', change: '바꾸기',
  review: '질문은 여기까지입니다. 이 답변을 저장할까요?', saveNow: '답변 저장', keep: '저장된 답변 유지',
  recap: '{school}에 대해 알려 주신 내용입니다.', changeAnswers: '답변 바꾸기',
  walk: '이제 설정을 한 단계씩 진행해요. 각 단계는 실제 기록으로 확인합니다.',
  next: '다음: {step}', open: '열기', skip: '나중에 하기', unskip: '다시 표시', optional: '선택: {step}',
  allSet: '완료! 필수 단계를 모두 마쳤습니다.',
  assistant: '원하면 마지막 단계로, 내 AI 어시스턴트(Claude, ChatGPT 또는 Grok)를 연결해 도장 데이터로 질문에 답하게 할 수 있어요.',
  assistantOpen: '어시스턴트 연결', showForm: '양식으로 보기', showChat: '대화로 보기',
  chatLabel: 'HON과 설정 대화', honName: 'HON', you: '나', askTitle: '궁금한 점이 있나요? 여기서 HON에게 물어보세요.',
};
const es: Record<ChatKey, string> = {
  hello: 'Hola, soy HON. Le ayudaré a configurar {school}. Primero unas preguntas rápidas: toque una respuesta.',
  pickSeveral: 'Toque todas las que apliquen y luego Listo.', done: 'Listo', none: 'Ninguna de estas', change: 'Cambiar',
  review: 'Eso es todo. ¿Guardo estas respuestas?', saveNow: 'Guardar respuestas', keep: 'Mantener mis respuestas guardadas',
  recap: 'Esto es lo que me contó sobre {school}.', changeAnswers: 'Cambiar respuestas',
  walk: 'Ahora su configuración, paso a paso. Reviso cada paso con sus registros reales.',
  next: 'Siguiente: {step}', open: 'Abrir', skip: 'Omitir por ahora', unskip: 'Volver a mostrar', optional: 'Opcional: {step}',
  allSet: 'Listo: todos los pasos obligatorios están completos.',
  assistant: 'Último paso, si quiere: conecte su propio asistente de IA (Claude, ChatGPT o Grok) para que responda con los datos de su escuela.',
  assistantOpen: 'Conectar un asistente', showForm: 'Ver como formulario', showChat: 'Ver como chat',
  chatLabel: 'Configuración con HON', honName: 'HON', you: 'Usted', askTitle: '¿Preguntas? Pregúntele a HON aquí mismo.',
};
export const CHAT_COPY = { en, ko, es } as const;
export function chatText(language: string, key: ChatKey, vars: Record<string, string> = {}): string {
  const table = (CHAT_COPY as Record<string, Record<ChatKey, string>>)[language] ?? en;
  return table[key].replace(/\{(\w+)\}/g, (_, name: string) => vars[name] ?? '');
}
