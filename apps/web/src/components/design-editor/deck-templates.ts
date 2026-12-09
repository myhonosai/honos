import { CREATIVE_DESIGN_SIZES, creativeDesignTextOk, type CreativeDesignDocument, type CreativeDesignElement, type CreativeDesignPage, type CreativeDesignSizeCode } from '@hon/contracts';
import { clampElement } from './model';
import { LAYOUT, NO_BRAND, type Brand, type Frame } from './templates';

/**
 * 0778 starter slide decks (SLIDES_16_9, 1920 x 1080). Five decks of four or five slides in the person's language with the
 * school's accent colour: a title slide, slides of three short points, and a closing slide with the school's contact line.
 * Every word is a starter the school changes; nothing names a real person or makes a price or date promise.
 */
export const DECK_KINDS = ['openhouse', 'orientation', 'belttest', 'event', 'lobby'] as const;
export type DeckKind = (typeof DECK_KINDS)[number];
export type DeckTemplateId = `deck-${DeckKind}`;
export const DECK_TEMPLATE_IDS: readonly DeckTemplateId[] = DECK_KINDS.map(k => `deck-${k}` as const);
export function isDeckTemplateId(value: string): value is DeckTemplateId { return (DECK_TEMPLATE_IDS as readonly string[]).includes(value); }

type Slide = Readonly<{ title: string; points?: readonly [string, string, string] }>;
type DeckWords = Readonly<{ name: string; slides: readonly Slide[] }>;
type Words = Readonly<{ label: string; contact: string; decks: Readonly<Record<DeckKind, DeckWords>> }>;

const EN: Words = { label: 'Slide deck', contact: 'Your school · phone · website', decks: {
  openhouse: { name: 'Open house', slides: [
    { title: 'Welcome to our open house' },
    { title: 'What we teach', points: ['Confidence and focus', 'Respect and discipline', 'Fitness for the whole family'] },
    { title: 'Classes for every age', points: ['Little ones', 'Kids and teens', 'Adults'] },
    { title: 'Try a free class today', points: ['Meet our instructors', 'See a real class', 'Ask us anything'] },
    { title: 'Thank you for coming!' }] },
  orientation: { name: 'New student orientation', slides: [
    { title: 'Welcome to the family' },
    { title: 'Your first weeks', points: ['Come to class twice a week', 'Bring water and a smile', 'Ask questions any time'] },
    { title: 'Dojo etiquette', points: ['Bow when you enter and leave', 'Listen to your instructor', 'Help your classmates'] },
    { title: 'Belts and progress', points: ['Learn the curriculum', 'Earn your stripes', 'Test when you are ready'] },
    { title: 'We are glad you are here' }] },
  belttest: { name: 'Belt test day', slides: [
    { title: 'Belt test day' },
    { title: 'Today’s schedule', points: ['Warm-up and line-up', 'Forms and techniques', 'Promotions and photos'] },
    { title: 'For families', points: ['Please stay seated during testing', 'Photos are welcome at the end', 'Cheer loud for everyone!'] },
    { title: 'Congratulations, everyone!' }] },
  event: { name: 'Event promo', slides: [
    { title: 'Special event' },
    { title: 'What to expect', points: ['Fun drills and games', 'Learn something new', 'Bring a friend'] },
    { title: 'Save your spot', points: ['Ask at the front desk', 'Spots are limited', 'Open to all students'] },
    { title: 'See you there!' }] },
  lobby: { name: 'Lobby welcome loop', slides: [
    { title: 'Welcome!' },
    { title: 'This month', points: ['New class times', 'Upcoming belt test', 'Bring-a-friend week'] },
    { title: 'Refer a friend', points: ['Share the fun', 'Train together', 'Ask the front desk'] },
    { title: 'Follow us online' }] },
} };
const KO: Words = { label: '슬라이드', contact: '도장 이름 · 전화 · 웹사이트', decks: {
  openhouse: { name: '오픈 하우스', slides: [
    { title: '오픈 하우스에 오신 것을 환영합니다' },
    { title: '우리가 가르치는 것', points: ['자신감과 집중력', '예절과 절제', '온 가족의 건강'] },
    { title: '모든 연령을 위한 수업', points: ['유아', '어린이와 청소년', '성인'] },
    { title: '오늘 무료 체험 수업', points: ['사범님을 만나 보세요', '실제 수업을 보세요', '무엇이든 물어보세요'] },
    { title: '와 주셔서 감사합니다!' }] },
  orientation: { name: '신입 수련생 안내', slides: [
    { title: '가족이 되신 것을 환영합니다' },
    { title: '처음 몇 주', points: ['일주일에 두 번 수업에 오세요', '물과 미소를 가져오세요', '언제든 질문하세요'] },
    { title: '도장 예절', points: ['들어오고 나갈 때 인사하기', '사범님 말씀 듣기', '친구 돕기'] },
    { title: '띠와 성장', points: ['커리큘럼 배우기', '스트라이프 받기', '준비되면 심사 보기'] },
    { title: '함께하게 되어 기쁩니다' }] },
  belttest: { name: '승급 심사의 날', slides: [
    { title: '승급 심사의 날' },
    { title: '오늘 일정', points: ['준비 운동과 정렬', '품새와 기술', '승급과 사진'] },
    { title: '가족분들께', points: ['심사 중에는 자리에 앉아 주세요', '사진은 마지막에 찍어 주세요', '모두를 크게 응원해 주세요!'] },
    { title: '모두 축하합니다!' }] },
  event: { name: '행사 홍보', slides: [
    { title: '특별 행사' },
    { title: '행사 내용', points: ['재미있는 훈련과 게임', '새로운 기술 배우기', '친구와 함께 오세요'] },
    { title: '자리를 예약하세요', points: ['안내 데스크에 문의하세요', '자리가 한정되어 있습니다', '모든 수련생 참여 가능'] },
    { title: '그때 만나요!' }] },
  lobby: { name: '로비 환영 슬라이드', slides: [
    { title: '환영합니다!' },
    { title: '이번 달 소식', points: ['새 수업 시간', '다가오는 승급 심사', '친구 데려오기 주간'] },
    { title: '친구를 소개하세요', points: ['즐거움을 나누세요', '함께 수련하세요', '안내 데스크에 문의하세요'] },
    { title: '온라인에서 팔로우하세요' }] },
} };
const ES: Words = { label: 'Presentación', contact: 'Su escuela · teléfono · sitio web', decks: {
  openhouse: { name: 'Puertas abiertas', slides: [
    { title: 'Bienvenidos a nuestras puertas abiertas' },
    { title: 'Lo que enseñamos', points: ['Confianza y concentración', 'Respeto y disciplina', 'Salud para toda la familia'] },
    { title: 'Clases para todas las edades', points: ['Pequeños', 'Niños y adolescentes', 'Adultos'] },
    { title: 'Pruebe una clase gratis hoy', points: ['Conozca a los instructores', 'Vea una clase real', 'Pregúntenos lo que quiera'] },
    { title: '¡Gracias por venir!' }] },
  orientation: { name: 'Orientación para nuevos alumnos', slides: [
    { title: 'Bienvenido a la familia' },
    { title: 'Sus primeras semanas', points: ['Venga a clase dos veces por semana', 'Traiga agua y una sonrisa', 'Pregunte cuando quiera'] },
    { title: 'Etiqueta del dojo', points: ['Salude al entrar y salir', 'Escuche a su instructor', 'Ayude a sus compañeros'] },
    { title: 'Cinturones y progreso', points: ['Aprenda el programa', 'Gane sus franjas', 'Examínese cuando esté listo'] },
    { title: 'Nos alegra tenerle aquí' }] },
  belttest: { name: 'Día de examen de cinturón', slides: [
    { title: 'Día de examen de cinturón' },
    { title: 'Horario de hoy', points: ['Calentamiento y formación', 'Formas y técnicas', 'Promociones y fotos'] },
    { title: 'Para las familias', points: ['Permanezcan sentados durante el examen', 'Las fotos, al final', '¡Animen a todos!'] },
    { title: '¡Felicidades a todos!' }] },
  event: { name: 'Promoción de evento', slides: [
    { title: 'Evento especial' },
    { title: 'Qué esperar', points: ['Ejercicios y juegos divertidos', 'Aprenda algo nuevo', 'Traiga a un amigo'] },
    { title: 'Reserve su lugar', points: ['Pregunte en recepción', 'Lugares limitados', 'Abierto a todos los alumnos'] },
    { title: '¡Nos vemos allí!' }] },
  lobby: { name: 'Bienvenida en el vestíbulo', slides: [
    { title: '¡Bienvenidos!' },
    { title: 'Este mes', points: ['Nuevos horarios de clase', 'Próximo examen de cinturón', 'Semana de traer a un amigo'] },
    { title: 'Recomiende a un amigo', points: ['Comparta la diversión', 'Entrenen juntos', 'Pregunte en recepción'] },
    { title: 'Síganos en línea' }] },
} };

export function deckWords(language: string): Words { return language === 'ko' ? KO : language === 'es' ? ES : EN; }
export function deckTemplateName(language: string, id: DeckTemplateId): string { return deckWords(language).decks[deckKind(id)].name; }
const deckKind = (id: DeckTemplateId) => id.slice(5) as DeckKind;

const { text, rect, line } = LAYOUT;
const INK = '#111827', PAPER = '#FFFFFF';

/** A new deck for this starter: one slide per entry, every element id unique across the deck, valid at any size. */
export function deckDocument(id: DeckTemplateId, code: CreativeDesignSizeCode, language: string, brand: Brand = NO_BRAND): CreativeDesignDocument {
  const size = CREATIVE_DESIGN_SIZES[code], words = deckWords(language), deck = words.decks[deckKind(id)];
  const f: Frame = { W: size.width, H: size.height, S: Math.min(size.width, size.height), land: size.width > size.height * 1.15 };
  const accent = brand.accent ?? '#C8102E';
  const contact = brand.contactLine && creativeDesignTextOk(brand.contactLine) ? brand.contactLine : words.contact;
  const last = deck.slides.length - 1;
  const slides: CreativeDesignPage[] = deck.slides.map((slide, i) => {
    const p = `s${i + 1}-`;
    let elements: CreativeDesignElement[];
    let background: string;
    if (i === 0) {
      background = INK;
      elements = [rect(f, `${p}band`, 0, 0.78, 1, 0.22, accent),
        text(f, `${p}title`, slide.title, 0.08, 0.3, 0.84, 0.12, { bold: true, align: 'center', color: PAPER, font: 'MONTSERRAT', fit: true }),
        text(f, `${p}contact`, contact, 0.08, 0.84, 0.84, 0.045, { align: 'center', color: PAPER, font: 'POPPINS' })];
    } else if (slide.points) {
      background = PAPER;
      elements = [rect(f, `${p}bar`, 0, 0, 0.025, 1, accent),
        text(f, `${p}title`, slide.title, 0.08, 0.1, 0.84, 0.09, { bold: true, align: 'left', color: accent, font: 'MONTSERRAT', fit: true }),
        line(f, `${p}rule`, 0.08, 0.27, 0.3, accent, 0.006),
        ...slide.points.map((point, k) => text(f, `${p}point${k + 1}`, `•  ${point}`, 0.08, 0.36 + k * 0.17, 0.84, 0.065, { align: 'left', color: INK, font: 'POPPINS' }))];
    } else {
      background = accent;
      elements = [text(f, `${p}title`, slide.title, 0.08, i === last ? 0.32 : 0.38, 0.84, 0.11, { bold: true, align: 'center', color: PAPER, font: 'MONTSERRAT', fit: true }),
        text(f, `${p}contact`, contact, 0.08, 0.66, 0.84, 0.05, { align: 'center', color: PAPER, font: 'POPPINS' })];
    }
    return { background, elements: elements.map(e => clampElement(e, code)) };
  });
  return { v: 1, pages: slides };
}
