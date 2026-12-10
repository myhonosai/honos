import { CREATIVE_DESIGN_SIZES, blankCreativeDesignDocument, creativeDesignIsDeck, type CreativeDesignDocument, type CreativeDesignElement, type CreativeDesignFont, type CreativeDesignSizeCode } from '@hon/contracts';
import { fieldTag } from './certificate-fields';
import { clampElement } from './model';
import { deckDocument, deckTemplateName, isDeckTemplateId, type DeckTemplateId } from './deck-templates';
import { LAYOUT, NO_BRAND, isTemplateId, templateDocument, templateName, type Brand, type Frame, type TemplateCopy, type TemplateId } from './templates';

/**
 * Belt certificate templates (0741, CERTIFICATE_LETTER 11 x 8.5 in). Four looks with the fill-in fields already placed:
 * {{student_name}}, {{rank}}, {{program}}, {{date}}, {{instructor}} and {{school_name}}. Built in the browser in the
 * person's language with the school's accent color, saved as an ordinary new design; every word can be changed after.
 */
export const CERTIFICATE_STYLES = ['classic', 'modern', 'bold', 'kids', 'elegant', 'blackbelt'] as const;
export type CertificateStyle = (typeof CERTIFICATE_STYLES)[number];
export type CertificateTemplateId = `certificate-${CertificateStyle}`;
export const CERTIFICATE_TEMPLATE_IDS: readonly CertificateTemplateId[] = CERTIFICATE_STYLES.map(style => `certificate-${style}` as const);
export function isCertificateTemplateId(value: string): value is CertificateTemplateId { return (CERTIFICATE_TEMPLATE_IDS as readonly string[]).includes(value); }

/** Any template the new-design form can pick: one of the 40 themed templates or a certificate. */
export type AnyTemplateId = TemplateId | CertificateTemplateId | DeckTemplateId;

export const CERTIFICATE_FONTS: readonly CreativeDesignFont[] = ['PLAYFAIR', 'DANCING', 'RALEWAY', 'MONTSERRAT', 'POPPINS', 'ANTON', 'BEBAS', 'BANGERS', 'NUNITO'];

type Words = Readonly<{ name: string; title: string; certifies: string; promoted: string; awarded: string; instructor: string; cheer: string; mastery: string;
  styles: Readonly<Record<CertificateStyle, string>> }>;
const WORDS: Readonly<Record<string, Words>> = {
  en: { name: 'Belt certificate', title: 'CERTIFICATE OF RANK', certifies: 'This certifies that', promoted: 'has been promoted to the rank of',
    awarded: 'Awarded', instructor: 'Instructor', cheer: 'WAY TO GO!', styles: { classic: 'Classic', modern: 'Modern', bold: 'Bold', kids: 'Kids', elegant: 'Elegant', blackbelt: 'Black belt' }, mastery: 'BLACK BELT' },
  ko: { name: '승급 증서', title: '승급 증서', certifies: '위 수련생은', promoted: '다음 띠로 승급하였음을 증명합니다',
    awarded: '수여일', instructor: '사범', cheer: '정말 잘했어요!', styles: { classic: '클래식', modern: '모던', bold: '강렬하게', kids: '어린이', elegant: '우아하게', blackbelt: '검은띠' }, mastery: '검은띠' },
  es: { name: 'Certificado de cinturón', title: 'CERTIFICADO DE GRADO', certifies: 'Se certifica que', promoted: 'ha sido promovido al grado de',
    awarded: 'Otorgado', instructor: 'Instructor', cheer: '¡LO LOGRASTE!', styles: { classic: 'Clásico', modern: 'Moderno', bold: 'Llamativo', kids: 'Niños', elegant: 'Elegante', blackbelt: 'Cinturón negro' }, mastery: 'CINTURÓN NEGRO' },
};
export function certificateWords(language: string): Words { return WORDS[language.slice(0, 2)] ?? WORDS.en!; }
export function certificateStyle(id: CertificateTemplateId): CertificateStyle { return id.slice('certificate-'.length) as CertificateStyle; }

const { text, rect, circle, line, base } = LAYOUT;
const NAME = fieldTag('student_name'), RANK = fieldTag('rank'), PROGRAM = fieldTag('program'), DATE = fieldTag('date'), SCHOOL = fieldTag('school_name'), INSTRUCTOR = fieldTag('instructor');
type Ctx = Readonly<{ f: Frame; w: Words; accent: string }>;
type Page = { background: string; elements: CreativeDesignElement[] };

/** Two signature lines at the bottom: the instructor on the left, the school on the right. */
function signatures(f: Frame, y: number, ink: string, rule: string, font: CreativeDesignFont, w: Words): CreativeDesignElement[] {
  return [
    line(f, 'sign-left', 0.14, y, 0.28, rule, 0.002), line(f, 'sign-right', 0.58, y, 0.28, rule, 0.002),
    text(f, 'instructor', `${INSTRUCTOR}\n${w.instructor}`, 0.14, y + 0.015, 0.28, 0.026, { font, color: ink, lineHeight: 1.3 }),
    text(f, 'school', `${SCHOOL}\n${w.awarded} ${DATE}`, 0.58, y + 0.015, 0.28, 0.026, { font, color: ink, lineHeight: 1.3 }),
  ];
}

/** Classic: cream paper, a double gold border, a script name and a round seal in the school color. */
function classic({ f, w, accent }: Ctx): Page {
  const gold = '#B08D2E', ink = '#2B2416';
  return { background: '#FBF7EC', elements: [
    rect(f, 'border-outer', 0.03, 0.04, 0.94, 0.92, null, { stroke: gold, strokeWidth: Math.round(f.S * 0.012) }),
    rect(f, 'border-inner', 0.05, 0.07, 0.9, 0.86, null, { stroke: gold, strokeWidth: Math.max(1, Math.round(f.S * 0.003)) }),
    text(f, 'title', w.title, 0.15, 0.13, 0.7, 0.075, { font: 'PLAYFAIR', bold: true, color: ink, fit: true }),
    text(f, 'certifies', w.certifies, 0.2, 0.29, 0.6, 0.032, { font: 'RALEWAY', italic: true, color: ink, fit: true }),
    text(f, 'name', NAME, 0.12, 0.35, 0.76, 0.11, { font: 'DANCING', color: accent }),
    line(f, 'name-rule', 0.22, 0.52, 0.56, gold, 0.002),
    text(f, 'promoted', w.promoted, 0.2, 0.55, 0.6, 0.032, { font: 'RALEWAY', italic: true, color: ink, fit: true }),
    text(f, 'rank', RANK, 0.15, 0.61, 0.7, 0.06, { font: 'PLAYFAIR', bold: true, color: ink }),
    text(f, 'program', PROGRAM, 0.2, 0.7, 0.6, 0.028, { font: 'RALEWAY', color: ink }),
    circle(f, 'seal', 0.5, 0.83, 0.1, accent),
    { ...circle(f, 'seal-ring', 0.5, 0.83, 0.078, accent), fill: null, stroke: '#FBF7EC', strokeWidth: Math.max(1, Math.round(f.S * 0.004)) } as CreativeDesignElement,
    ...signatures(f, 0.79, ink, ink, 'RALEWAY', w),
  ] };
}

/** Modern: white page, a solid band of the school color on the left, clean sans type. */
function modern({ f, w, accent }: Ctx): Page {
  const ink = '#1A1A1A';
  return { background: '#FFFFFF', elements: [
    rect(f, 'band', 0, 0, 0.06, 1, accent),
    rect(f, 'band-thin', 0.075, 0, 0.008, 1, accent, { opacity: 0.5 }),
    text(f, 'title', w.title, 0.15, 0.1, 0.75, 0.05, { font: 'MONTSERRAT', bold: true, color: accent, align: 'left', fit: true }),
    rect(f, 'title-rule', 0.15, 0.19, 0.1, 0.008, accent),
    text(f, 'certifies', w.certifies, 0.15, 0.27, 0.75, 0.032, { font: 'POPPINS', color: '#666666', align: 'left', fit: true }),
    text(f, 'name', NAME, 0.15, 0.33, 0.75, 0.1, { font: 'MONTSERRAT', bold: true, color: ink, align: 'left' }),
    text(f, 'promoted', w.promoted, 0.15, 0.5, 0.75, 0.032, { font: 'POPPINS', color: '#666666', align: 'left', fit: true }),
    text(f, 'rank', RANK, 0.15, 0.56, 0.75, 0.065, { font: 'MONTSERRAT', bold: true, color: accent, align: 'left' }),
    text(f, 'program', PROGRAM, 0.15, 0.67, 0.75, 0.028, { font: 'POPPINS', color: ink, align: 'left' }),
    ...signatures(f, 0.81, ink, '#BBBBBB', 'POPPINS', w),
  ] };
}

/** Bold: near-black page, condensed type, the rank on a band of the school color. */
function bold({ f, w, accent }: Ctx): Page {
  return { background: '#111114', elements: [
    rect(f, 'frame', 0.025, 0.035, 0.95, 0.93, null, { stroke: accent, strokeWidth: Math.round(f.S * 0.008) }),
    text(f, 'title', w.title, 0.1, 0.1, 0.8, 0.09, { font: 'ANTON', color: '#FFFFFF', fit: true }),
    text(f, 'certifies', w.certifies, 0.2, 0.28, 0.6, 0.032, { font: 'MONTSERRAT', color: '#BBBBBB', fit: true }),
    text(f, 'name', NAME, 0.1, 0.34, 0.8, 0.11, { font: 'BEBAS', color: '#FFFFFF' }),
    text(f, 'promoted', w.promoted, 0.2, 0.5, 0.6, 0.032, { font: 'MONTSERRAT', color: '#BBBBBB', fit: true }),
    rect(f, 'rank-band', 0, 0.56, 1, 0.12, accent),
    text(f, 'rank', RANK, 0.1, 0.575, 0.8, 0.065, { font: 'ANTON', color: '#FFFFFF' }),
    text(f, 'program', PROGRAM, 0.2, 0.7, 0.6, 0.028, { font: 'MONTSERRAT', color: '#DDDDDD' }),
    ...signatures(f, 0.82, '#FFFFFF', '#777777', 'MONTSERRAT', w),
  ] };
}

/** Kids: bright confetti dots, a big cheer, playful type. */
function kids({ f, w, accent }: Ctx): Page {
  const ink = '#24304A';
  return { background: '#FFF8E7', elements: [
    circle(f, 'dot-1', 0.06, 0.1, 0.16, accent, 0.85), circle(f, 'dot-2', 0.95, 0.12, 0.12, '#FFC531'),
    circle(f, 'dot-3', 0.04, 0.9, 0.12, '#3DB9E8'), circle(f, 'dot-4', 0.94, 0.88, 0.18, '#6CCB5F', 0.85),
    circle(f, 'dot-5', 0.88, 0.45, 0.05, accent), circle(f, 'dot-6', 0.12, 0.52, 0.04, '#FFC531'),
    rect(f, 'card', 0.1, 0.07, 0.8, 0.86, '#FFFFFF', { radius: Math.round(f.S * 0.05), stroke: ink, strokeWidth: Math.max(1, Math.round(f.S * 0.005)) }),
    text(f, 'cheer', w.cheer, 0.15, 0.11, 0.7, 0.09, { font: 'BANGERS', color: accent, fit: true }),
    text(f, 'certifies', w.certifies, 0.2, 0.27, 0.6, 0.032, { font: 'NUNITO', bold: true, color: ink, fit: true }),
    text(f, 'name', NAME, 0.15, 0.33, 0.7, 0.1, { font: 'BANGERS', color: ink }),
    text(f, 'promoted', w.promoted, 0.2, 0.49, 0.6, 0.032, { font: 'NUNITO', bold: true, color: ink, fit: true }),
    text(f, 'rank', RANK, 0.15, 0.55, 0.7, 0.065, { font: 'BANGERS', color: accent }),
    text(f, 'program', PROGRAM, 0.2, 0.66, 0.6, 0.028, { font: 'NUNITO', color: ink }),
    ...signatures(f, 0.77, ink, ink, 'NUNITO', w),
  ] };
}

/** Elegant: white page, thin navy frame with corner marks, serif type and a thin rule in the school color. */
function elegant({ f, w, accent }: Ctx): Page {
  const navy = '#1C2A44', ink = '#2A2A2A', thin = Math.max(1, Math.round(f.S * 0.002));
  const corner = (id: string, x: number, y: number) => rect(f, id, x, y, 0.06, 0.08, null, { stroke: accent, strokeWidth: Math.max(1, Math.round(f.S * 0.004)) });
  return { background: '#FFFFFF', elements: [
    rect(f, 'frame', 0.04, 0.05, 0.92, 0.9, null, { stroke: navy, strokeWidth: thin }),
    corner('corner-tl', 0.025, 0.03), corner('corner-tr', 0.915, 0.03), corner('corner-bl', 0.025, 0.89), corner('corner-br', 0.915, 0.89),
    text(f, 'school-top', SCHOOL, 0.2, 0.1, 0.6, 0.03, { font: 'RALEWAY', color: navy, fit: true }),
    text(f, 'title', w.title, 0.15, 0.16, 0.7, 0.065, { font: 'PLAYFAIR', color: navy, fit: true }),
    line(f, 'title-rule', 0.42, 0.26, 0.16, accent, 0.003),
    text(f, 'certifies', w.certifies, 0.2, 0.3, 0.6, 0.03, { font: 'RALEWAY', italic: true, color: ink, fit: true }),
    text(f, 'name', NAME, 0.1, 0.36, 0.8, 0.1, { font: 'PLAYFAIR', italic: true, color: navy }),
    text(f, 'promoted', w.promoted, 0.2, 0.52, 0.6, 0.03, { font: 'RALEWAY', italic: true, color: ink, fit: true }),
    text(f, 'rank', RANK, 0.15, 0.58, 0.7, 0.06, { font: 'PLAYFAIR', bold: true, color: accent }),
    text(f, 'program', PROGRAM, 0.2, 0.68, 0.6, 0.026, { font: 'RALEWAY', color: ink }),
    ...signatures(f, 0.8, ink, navy, 'RALEWAY', w),
  ] };
}

/** Black belt: black page, gold double frame, a black belt band across the middle, gold serif type. */
function blackbelt({ f, w, accent }: Ctx): Page {
  const gold = '#C9A646', white = '#F5F1E6';
  return { background: '#0B0B0D', elements: [
    rect(f, 'frame-outer', 0.025, 0.035, 0.95, 0.93, null, { stroke: gold, strokeWidth: Math.round(f.S * 0.01) }),
    rect(f, 'frame-inner', 0.045, 0.065, 0.91, 0.87, null, { stroke: gold, strokeWidth: Math.max(1, Math.round(f.S * 0.002)) }),
    text(f, 'mastery', w.mastery, 0.15, 0.1, 0.7, 0.085, { font: 'PLAYFAIR', bold: true, color: gold, fit: true }),
    text(f, 'title', w.title, 0.2, 0.21, 0.6, 0.03, { font: 'RALEWAY', color: white, fit: true }),
    text(f, 'certifies', w.certifies, 0.2, 0.28, 0.6, 0.03, { font: 'RALEWAY', italic: true, color: white, fit: true }),
    text(f, 'name', NAME, 0.1, 0.33, 0.8, 0.1, { font: 'PLAYFAIR', color: white }),
    text(f, 'promoted', w.promoted, 0.2, 0.47, 0.6, 0.03, { font: 'RALEWAY', italic: true, color: white, fit: true }),
    rect(f, 'belt', 0, 0.53, 1, 0.1, '#000000', { stroke: gold, strokeWidth: Math.max(1, Math.round(f.S * 0.003)) }),
    rect(f, 'belt-bar', 0.8, 0.53, 0.06, 0.1, accent),
    text(f, 'rank', RANK, 0.1, 0.545, 0.68, 0.06, { font: 'PLAYFAIR', bold: true, color: gold }),
    text(f, 'program', PROGRAM, 0.2, 0.66, 0.6, 0.026, { font: 'RALEWAY', color: white }),
    ...signatures(f, 0.8, white, gold, 'RALEWAY', w),
  ] };
}

const LAYOUTS: Readonly<Record<CertificateStyle, (ctx: Ctx) => Page>> = { classic, modern, bold, kids, elegant, blackbelt };

/** A new certificate document at this size (meant for CERTIFICATE_LETTER, valid for every size). */
export function certificateDocument(id: CertificateTemplateId, code: CreativeDesignSizeCode, language: string, brand: Brand = NO_BRAND): CreativeDesignDocument {
  const size = CREATIVE_DESIGN_SIZES[code], doc = blankCreativeDesignDocument(code);
  const f: Frame = { W: size.width, H: size.height, S: Math.min(size.width, size.height), land: size.width > size.height * 1.15 };
  const page = LAYOUTS[certificateStyle(id)]({ f, w: certificateWords(language), accent: brand.accent ?? '#C8102E' });
  return { v: 1, pages: [page, ...doc.pages.slice(1)].map(p => ({ ...p, elements: p.elements.map(e => clampElement(e, code)) })) };
}

/** The document for any template the form can pick (null = blank). */
export function anyTemplateDocument(id: AnyTemplateId | null, code: CreativeDesignSizeCode, language: string, brand: Brand = NO_BRAND, copy: TemplateCopy | null = null): CreativeDesignDocument {
  if (id && isCertificateTemplateId(id)) return certificateDocument(id, code, language, brand);
  // 0778 a starter deck: every slide for a slide deck, only its title slide at a fixed-page size.
  if (id && isDeckTemplateId(id)) {
    const deck = deckDocument(id, code, language, brand);
    return creativeDesignIsDeck(code) ? deck : { v: 1, pages: [deck.pages[0]!, ...blankCreativeDesignDocument(code).pages.slice(1)] };
  }
  return templateDocument(id && isTemplateId(id) ? id : null, code, language, brand, copy);
}
/** The name a new design gets from any template. */
export function anyTemplateName(language: string, id: AnyTemplateId): string {
  return isCertificateTemplateId(id) ? certificateWords(language).name : isDeckTemplateId(id) ? deckTemplateName(language, id) : templateName(language, id);
}

/**
 * A certificate made from the school's own uploaded design (a PNG or JPG of the printed certificate): the picture fills the
 * page and is locked, and the fill-in fields sit on top in plain dark type, ready to be moved onto the blank lines in the editor.
 */
export function uploadedCertificateDocument(imageId: string, language: string): CreativeDesignDocument {
  const code: CreativeDesignSizeCode = 'CERTIFICATE_LETTER', size = CREATIVE_DESIGN_SIZES[code], w = certificateWords(language), ink = '#111111';
  const f: Frame = { W: size.width, H: size.height, S: Math.min(size.width, size.height), land: true };
  const picture: CreativeDesignElement = { ...base('uploaded-design'), kind: 'image', x: 0, y: 0, w: size.width, h: size.height, imageId, fit: 'cover', locked: true };
  const page: Page = { background: '#FFFFFF', elements: [
    picture,
    text(f, 'name', NAME, 0.12, 0.4, 0.76, 0.08, { font: 'PLAYFAIR', color: ink }),
    text(f, 'rank', RANK, 0.15, 0.56, 0.7, 0.05, { font: 'PLAYFAIR', bold: true, color: ink }),
    text(f, 'instructor', `${INSTRUCTOR}\n${w.instructor}`, 0.14, 0.8, 0.28, 0.026, { font: 'RALEWAY', color: ink, lineHeight: 1.3 }),
    text(f, 'date', `${w.awarded} ${DATE}`, 0.58, 0.8, 0.28, 0.026, { font: 'RALEWAY', color: ink }),
  ] };
  return { v: 1, pages: [{ ...page, elements: page.elements.map(e => clampElement(e, code)) }] };
}
