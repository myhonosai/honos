import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { CREATIVE_DESIGN_SIZES, CREATIVE_DESIGN_SIZE_CODES, validateCreativeDesignDocument, type CreativeDesignDocument } from '@hon/contracts';

vi.mock('../src/components/localization/provider', () => ({ useLocale: () => ({ preferences: { language: 'en' } }) }));
vi.mock('../src/components/school-shell/context', () => ({
  useSchoolShell: () => ({ phase: 'READY', schoolName: 'Ideal Martial Arts', selection: { organizationId: '11111111-1111-4111-8111-111111111111', schoolId: '22222222-2222-4222-8222-222222222222' } }),
}));

import {
  CERTIFICATE_FIELDS, cleanValue, designFields, fieldTag, fillCertificatePage, fillCertificates, fillText, type CertificateValues, type MeasureLine,
} from '../src/components/design-editor/certificate-fields';
import {
  CERTIFICATE_TEMPLATE_IDS, anyTemplateDocument, anyTemplateName, certificateDocument, isCertificateTemplateId,
} from '../src/components/design-editor/certificate-templates';
import { galleryItems } from '../src/components/design-editor/gallery';
import { TEMPLATE_IDS, lineEms } from '../src/components/design-editor/templates';
import { Properties, withField } from '../src/components/design-editor/editor';
import { createInput } from '../src/components/design-editor/designs';
import { buildPrintPdf, printBoxes } from '../src/components/design-editor/pdf';
import { certificatePrintText, certificateValues, testDays } from '../src/components/design-editor/certificate-print';
import { verifyCertificateCandidates, CERTIFICATE_LIMIT } from '../src/components/school-pickers/http';
import { sizeMeasure, sizeName } from '../src/components/design-editor/copy';

const id = (n: string) => `${n.repeat(8)}-${n.repeat(4)}-4${n.repeat(3)}-8${n.repeat(3)}-${n.repeat(12)}`;
const values: CertificateValues = { student_name: 'Ana Rivera', rank: 'Blue belt', program: 'Kids Taekwondo', date: 'December 4, 2026', school_name: 'Ideal Martial Arts', instructor: 'Master Kim' };
/** A rough measure: 0.6 em per character, like the template estimate. */
const estimate: MeasureLine = (e, line) => lineEms(line, e.bold) * e.size;
const texts = (page: CreativeDesignDocument['pages'][number]) => page.elements.flatMap(e => e.kind === 'text' ? [e] : []);

describe('fill-in fields', () => {
  it('fills every known field, case-insensitive and with spaces inside the braces; unknown tags stay as typed', () => {
    expect(CERTIFICATE_FIELDS).toEqual(['student_name', 'rank', 'program', 'date', 'school_name', 'instructor']);
    expect(fillText('{{student_name}} earned {{ RANK }} at {{school_name}} ({{program}}, {{date}}) by {{instructor}}', values))
      .toBe('Ana Rivera earned Blue belt at Ideal Martial Arts (Kids Taekwondo, December 4, 2026) by Master Kim');
    expect(fillText('Hi {{first_name}} {{student_name}}', values)).toBe('Hi {{first_name}} Ana Rivera');
    expect(fillText('{{student_name}}', { ...values, student_name: '김민준' })).toBe('김민준');
  });
  it('a value is one clean line: control and direction-override characters become spaces, capped at 120', () => {
    expect(cleanValue('Ana\n‮Rivera\u0000  ')).toBe('Ana Rivera');
    expect(cleanValue('x'.repeat(300))).toHaveLength(120);
  });
  it('lists the fields a design uses and any unknown tags', () => {
    const doc = certificateDocument('certificate-classic', 'CERTIFICATE_LETTER', 'en');
    expect(designFields(doc).used).toEqual(['student_name', 'rank', 'program', 'date', 'school_name', 'instructor']);
    expect(designFields(doc).unknown).toEqual([]);
    const page = doc.pages[0]!;
    const extra = { ...doc, pages: [{ ...page, elements: [...page.elements, { ...texts(page)[0]!, id: 'odd', text: '{{belt_color}}' }] }] };
    expect(designFields(extra).unknown).toEqual(['{{belt_color}}']);
  });
  it('one page per student in order; a long name shrinks to fit its box, never below 40%; other items are untouched', () => {
    const doc = certificateDocument('certificate-modern', 'CERTIFICATE_LETTER', 'en');
    const long = { ...values, student_name: 'Maximiliano Fernández-Castellanos' };
    const huge = { ...values, student_name: 'Maximiliano Alessandro Fernández-Castellanos de la Vega Montenegro' };
    const pages = fillCertificates(doc, [values, long, huge], estimate);
    expect(pages).toHaveLength(3);
    const name = (i: number) => texts(pages[i]!).find(e => e.id === 'name')!;
    const designed = texts(doc.pages[0]!).find(e => e.id === 'name')!;
    expect(name(0).text).toBe('Ana Rivera'); expect(name(0).size).toBe(designed.size);
    expect(name(1).size).toBeLessThan(designed.size); expect(name(1).size).toBeGreaterThanOrEqual(designed.size * 0.4 - 0.01);
    expect(estimate(name(1), name(1).text)).toBeLessThanOrEqual(name(1).w * 0.98 + 1);
    // Too long even at 40%: it stops there and the canvas wraps it inside its box.
    expect(name(2).size).toBe(Math.round(designed.size * 0.4 * 100) / 100);
    expect(pages[1]!.elements.filter(e => e.kind !== 'text')).toEqual(doc.pages[0]!.elements.filter(e => e.kind !== 'text'));
    for (const page of pages) expect(validateCreativeDesignDocument({ v: 1, pages: [page] }, 'CERTIFICATE_LETTER')).not.toBeNull();
    expect(fillCertificatePage(doc, values, estimate).elements.some(e => e.kind === 'text' && e.text.includes('{{'))).toBe(false);
  });
});

describe('certificate size and templates', () => {
  it('CERTIFICATE_LETTER is 11 x 8.5 in landscape with words in every language', () => {
    expect(CREATIVE_DESIGN_SIZES.CERTIFICATE_LETTER).toEqual({ code: 'CERTIFICATE_LETTER', medium: 'PRINT', width: 792, height: 612, sides: 1 });
    expect(sizeName('en', 'CERTIFICATE_LETTER')).toBe('Certificate'); expect(sizeName('ko', 'CERTIFICATE_LETTER')).toBe('수료증');
    expect(sizeName('es', 'CERTIFICATE_LETTER')).toBe('Certificado'); expect(sizeMeasure('CERTIFICATE_LETTER')).toBe('11 × 8.5 in');
  });
  it('four looks, each a valid document at every size and language, carrying the student name and rank fields', () => {
    expect(CERTIFICATE_TEMPLATE_IDS).toEqual(['certificate-classic', 'certificate-modern', 'certificate-bold', 'certificate-kids', 'certificate-elegant', 'certificate-blackbelt']);
    for (const tid of CERTIFICATE_TEMPLATE_IDS) for (const code of CREATIVE_DESIGN_SIZE_CODES) for (const language of ['en', 'ko', 'es']) {
      const doc = certificateDocument(tid, code, language, { accent: '#123456', contactLine: null });
      expect(validateCreativeDesignDocument(doc, code), `${tid} ${code} ${language}`).not.toBeNull();
      const words = texts(doc.pages[0]!).map(e => e.text).join(' ');
      expect(words).toContain(fieldTag('student_name')); expect(words).toContain(fieldTag('rank'));
    }
    expect(JSON.stringify(certificateDocument('certificate-classic', 'CERTIFICATE_LETTER', 'en', { accent: '#123456', contactLine: null }))).toContain('#123456');
  });
  it('the gallery shows the certificate looks first only at certificate size; the form saves them as ordinary designs', () => {
    expect(galleryItems('all', 'CERTIFICATE_LETTER').slice(0, 6)).toEqual(CERTIFICATE_TEMPLATE_IDS);
    expect(galleryItems('all', 'CERTIFICATE_LETTER')).toHaveLength(46);
    expect(galleryItems('all', 'FLYER_LETTER')).toEqual(TEMPLATE_IDS); expect(galleryItems('all')).toEqual(TEMPLATE_IDS);
    expect(isCertificateTemplateId('certificate-kids')).toBe(true); expect(isCertificateTemplateId('trial-bold')).toBe(false);
    expect(anyTemplateName('ko', 'certificate-bold')).toBe('승급 증서'); expect(anyTemplateName('en', 'trial-bold')).toBe('Free trial class');
    expect(anyTemplateDocument(null, 'CERTIFICATE_LETTER', 'en').pages[0]!.elements).toEqual([]);
    const input = createInput('Spring test', 'CERTIFICATE_LETTER', 'certificate-classic');
    expect(input!.document).toEqual(certificateDocument('certificate-classic', 'CERTIFICATE_LETTER', 'en'));
  });
});

describe('editor field menu', () => {
  it('adds a field at the end with one space; unknown fields and overlong text are refused', () => {
    expect(withField('', 'student_name')).toBe('{{student_name}}');
    expect(withField('Congratulations', 'rank')).toBe('Congratulations {{rank}}');
    expect(withField('Hi ', 'rank')).toBe('Hi {{rank}}');
    expect(withField('x', 'first_name')).toBeNull(); expect(withField('x'.repeat(1995), 'student_name')).toBeNull();
  });
  it('shows the menu only for certificate designs', () => {
    const text = texts(certificateDocument('certificate-bold', 'CERTIFICATE_LETTER', 'en').pages[0]!)[0]!;
    const props = { element: text, language: 'en', editable: true, patch: () => {}, layer: () => {}, remove: () => {}, duplicate: () => {} };
    expect(renderToStaticMarkup(<Properties {...props} fields />)).toContain('name="insertField"');
    expect(renderToStaticMarkup(<Properties {...props} />)).not.toContain('name="insertField"');
  });
});

describe('print for a test day', () => {
  const row = (n: string, event = id('e'), over: Record<string, unknown> = {}) => ({ candidateId: id(n), version: 1, result: 'PASSED', testingEventId: event, testingEventName: 'December test',
    startsAt: '2026-12-04T18:00:00.000Z', studentProfileId: id(n === 'a' ? 'b' : 'c'), givenName: 'Ana', familyName: 'Rivera', curriculumName: 'Kids Taekwondo', targetRankId: id('f'), targetRankName: 'Blue belt', ...over });
  const body = (data: unknown[], limit = CERTIFICATE_LIMIT) => ({ data, meta: { requestId: id('9'), correlationId: id('9'), limit } });
  it('accepts only PASSED rows with the 200 cap, and only the asked test day', () => {
    expect(verifyCertificateCandidates(body([row('a')]), id('e'))).toHaveLength(1);
    expect(() => verifyCertificateCandidates(body([row('a', id('e'), { result: 'DEFERRED' })]))).toThrow();
    expect(() => verifyCertificateCandidates(body([row('a')], 50))).toThrow();
    expect(() => verifyCertificateCandidates(body([row('a', id('d'))]), id('e'))).toThrow();
    expect(() => verifyCertificateCandidates(body([row('a', id('e'), { extra: 1 })]))).toThrow();
  });
  it('groups test days newest first and builds each student\'s values', () => {
    const rows = verifyCertificateCandidates(body([row('a', id('e')), row('b', id('e')), row('c', id('d'), { testingEventName: 'November test' })]));
    expect(testDays(rows).map(d => d.name)).toEqual(['December test', 'November test']);
    expect(certificateValues(rows[0]!, { date: 'Dec 4', schoolName: 'Ideal Martial Arts', instructor: 'Master Kim' }))
      .toEqual({ student_name: 'Ana Rivera', rank: 'Blue belt', program: 'Kids Taekwondo', date: 'Dec 4', school_name: 'Ideal Martial Arts', instructor: 'Master Kim' });
  });
  it('a home-print PDF is exactly letter landscape, one page per student, with no trim marks', () => {
    const size = CREATIVE_DESIGN_SIZES.CERTIFICATE_LETTER, jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xd9]);
    expect(printBoxes(size, true)).toEqual({ media: [0, 0, 792, 612], bleed: [0, 0, 792, 612], trim: [0, 0, 792, 612] });
    const pdf = new TextDecoder('latin1').decode(buildPrintPdf(size, [{ jpeg, width: 3300, height: 2550 }, { jpeg, width: 3300, height: 2550 }, { jpeg, width: 3300, height: 2550 }], 'Certificates', true));
    expect(pdf).toContain('/Count 3'); expect(pdf).toContain('/MediaBox [0 0 792 612]'); expect(pdf).not.toMatch(/ l S/);
    const marked = new TextDecoder('latin1').decode(buildPrintPdf(size, [{ jpeg, width: 3300, height: 2550 }], 'Certificates'));
    expect(marked).toMatch(/ l S/);
  });
  it('the page exists in every language and promise nothing is sent', () => {
    for (const language of ['en', 'ko', 'es']) expect(certificatePrintText(language, 'download', { count: '3' })).toMatch(/3/);
    expect(certificatePrintText('en', 'nothingSent')).toMatch(/does not change any grade, rank or certificate record/);
  });
});
