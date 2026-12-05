import { CREATIVE_DESIGN_LIMITS, type CreativeDesignDocument, type CreativeDesignElement } from '@hon/contracts';

/**
 * Belt certificate fill-in fields (0741 spec docs/architecture/BELT_CERTIFICATE_MAKER.md). A school types a field such as
 * {{student_name}} into any text box of a design; printing for a test day makes one copy of the page per student with the
 * fields filled in. Everything here is pure and runs in the staff browser: nothing is stored, sent or uploaded.
 */
export const CERTIFICATE_FIELDS = ['student_name', 'rank', 'program', 'date', 'school_name', 'instructor'] as const;
export type CertificateField = (typeof CERTIFICATE_FIELDS)[number];
export type CertificateValues = Readonly<Record<CertificateField, string>>;

const TAG = /\{\{\s*([A-Za-z_]+)\s*\}\}/g;
const isField = (name: string): name is CertificateField => (CERTIFICATE_FIELDS as readonly string[]).includes(name);

/** The text a field is written as in a design. */
export function fieldTag(field: CertificateField): string { return `{{${field}}}`; }

type Text = Extract<CreativeDesignElement, { kind: 'text' }>;
const texts = (doc: CreativeDesignDocument): Text[] => doc.pages.flatMap(p => p.elements.filter((e): e is Text => e.kind === 'text'));

/** Which known fields a design uses, and any {{tag}} it has that is not a field (shown before printing, left as typed). */
export function designFields(doc: CreativeDesignDocument): { used: CertificateField[]; unknown: string[] } {
  const used = new Set<CertificateField>(), unknown = new Set<string>();
  for (const e of texts(doc)) for (const m of e.text.matchAll(TAG)) { const name = m[1]!.toLowerCase(); if (isField(name)) used.add(name); else unknown.add(m[0]); }
  return { used: CERTIFICATE_FIELDS.filter(f => used.has(f)), unknown: [...unknown] };
}

/** One value, made safe to draw: one line, no control or direction-override characters, bounded. */
export function cleanValue(value: string): string {
  // eslint-disable-next-line no-control-regex
  return value.replace(/[\u0000-\u001f\u007f-\u009f​-‏‪-‮⁠-⁯﻿]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120);
}

/** Text with every known field replaced; unknown tags stay exactly as typed. Matching is case-insensitive. */
export function fillText(text: string, values: CertificateValues): string {
  const out = text.replace(TAG, (whole, name: string) => { const key = name.toLowerCase(); return isField(key) ? cleanValue(values[key]) : whole; });
  return out.slice(0, CREATIVE_DESIGN_LIMITS.text);
}

/** Measures one line of a text element in points at its own size (the print page passes the canvas; tests pass an estimate). */
export type MeasureLine = (e: Text, line: string) => number;

/**
 * The design's first page for one student. A text box that held a field and now has a line wider than its box (a long
 * name) shrinks its font until every line fits, down to 40% of the designed size; nothing else moves.
 */
export function fillCertificatePage(doc: CreativeDesignDocument, values: CertificateValues, measure: MeasureLine): CreativeDesignDocument['pages'][number] {
  const page = doc.pages[0]!;
  return { ...page, elements: page.elements.map(e => {
    if (e.kind !== 'text' || !e.text.match(TAG)) return e;
    const filled = { ...e, text: fillText(e.text, values) };
    const widest = (size: number) => Math.max(0, ...filled.text.split('\n').map(line => measure({ ...filled, size }, line)));
    let size = filled.size;
    const floor = Math.max(4, Math.round(e.size * 0.4 * 100) / 100);
    while (size > floor && widest(size) > filled.w * 0.98) size = Math.max(floor, Math.round(size * 0.95 * 100) / 100);
    return { ...filled, size };
  }) };
}

/** A whole print run: one page per student, in the order given. */
export function fillCertificates(doc: CreativeDesignDocument, students: readonly CertificateValues[], measure: MeasureLine): CreativeDesignDocument['pages'] {
  return students.map(values => fillCertificatePage(doc, values, measure));
}
