import type { Language } from '@hon/design-system';

/** School CRM Train AI (0754): what this location's AI team has from its organization. */
export type TrainAiOrganizationCopy = {
  locked: string; starting: string; lockedCard: string; lockedSettings: string; startingSettings: string;
  newer: string; takeUpdate: string; taken: string; takeFailed: string;
};
const en: TrainAiOrganizationCopy = {
  locked: 'From your organization · Locked', starting: 'From your organization · Starting point',
  lockedCard: 'Your organization manages this card. It stays on and can be changed only in Organization CRM.',
  lockedSettings: 'Your organization sets these reply rules (hand-off words, after-hours text, reply length and languages). You still choose whether AI replies are on and how.',
  startingSettings: 'These reply rules started from your organization. Changes here stay at this location.',
  newer: 'Your organization has a newer version.', takeUpdate: 'Take update', taken: 'Updated to your organization’s newest version.',
  takeFailed: 'The update could not be taken. Refresh and try again.',
};
const ko: TrainAiOrganizationCopy = {
  locked: '조직에서 보냄 · 잠금', starting: '조직에서 보냄 · 시작점',
  lockedCard: '조직이 이 카드를 관리합니다. 항상 켜져 있으며 조직 CRM에서만 바꿀 수 있습니다.',
  lockedSettings: '조직이 이 답장 규칙(넘기는 단어, 영업시간 외 문구, 답장 길이, 언어)을 정합니다. AI 답장을 켤지와 방식은 여전히 이 지점이 정합니다.',
  startingSettings: '이 답장 규칙은 조직에서 시작했습니다. 여기서 바꾼 내용은 이 지점에만 적용됩니다.',
  newer: '조직에 새 버전이 있습니다.', takeUpdate: '업데이트 받기', taken: '조직의 최신 버전으로 업데이트했습니다.',
  takeFailed: '업데이트를 받지 못했습니다. 새로 고친 뒤 다시 시도하세요.',
};
const es: TrainAiOrganizationCopy = {
  locked: 'De su organización · Bloqueado', starting: 'De su organización · Punto de partida',
  lockedCard: 'Su organización administra esta tarjeta. Sigue activa y solo se puede cambiar en el CRM de la organización.',
  lockedSettings: 'Su organización define estas reglas de respuesta (palabras de traspaso, texto fuera de horario, largo de respuesta e idiomas). Usted sigue eligiendo si las respuestas de IA están activas y cómo.',
  startingSettings: 'Estas reglas de respuesta empezaron desde su organización. Los cambios aquí quedan en esta sede.',
  newer: 'Su organización tiene una versión más nueva.', takeUpdate: 'Recibir actualización', taken: 'Actualizado a la versión más nueva de su organización.',
  takeFailed: 'No se pudo recibir la actualización. Actualice la página e intente de nuevo.',
};
const copy: Record<Language, TrainAiOrganizationCopy> = { en, ko, es };
export function trainAiOrganizationCopy(language: Language): TrainAiOrganizationCopy { return copy[language] ?? en; }
