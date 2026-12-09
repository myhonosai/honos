import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { CREATIVE_DESIGN_MAX_SLIDES, CREATIVE_DESIGN_SIZES, CREATIVE_DESIGN_SIZE_CODES, blankCreativeDesignDocument, creativeDesignPageCountOk,
  validateCreativeDesignDocument, type CreativeDesignDocument } from '@hon/contracts';
import { addSlide, duplicateSlide, moveSlide, removeSlide } from '../src/components/design-editor/model';
import { DECK_TEMPLATE_IDS, deckDocument } from '../src/components/design-editor/deck-templates';
import { anyTemplateDocument, anyTemplateName } from '../src/components/design-editor/certificate-templates';
import { galleryItems } from '../src/components/design-editor/gallery';
import { Presenter, slideForKey } from '../src/components/design-editor/present';
import { designText, sizeName } from '../src/components/design-editor/copy';
import { downloadName } from '../src/components/design-editor/editor';

const ids = (d: CreativeDesignDocument) => d.pages.flatMap(p => p.elements.map(e => e.id));
const deck = () => deckDocument('deck-openhouse', 'SLIDES_16_9', 'en');

describe('0778 slide decks', () => {
  it('a SLIDES_16_9 deck holds 1 to 20 slides; every other size keeps its exact sides', () => {
    expect(CREATIVE_DESIGN_SIZES.SLIDES_16_9).toEqual({ code: 'SLIDES_16_9', medium: 'SCREEN', width: 1920, height: 1080, sides: 1 });
    expect(CREATIVE_DESIGN_MAX_SLIDES).toBe(20);
    for (const n of [1, 2, 20]) expect(creativeDesignPageCountOk('SLIDES_16_9', n)).toBe(true);
    for (const n of [0, 21, 1.5]) expect(creativeDesignPageCountOk('SLIDES_16_9', n)).toBe(false);
    for (const code of CREATIVE_DESIGN_SIZE_CODES.filter(c => c !== 'SLIDES_16_9')) {
      expect(creativeDesignPageCountOk(code, CREATIVE_DESIGN_SIZES[code].sides)).toBe(true);
      expect(creativeDesignPageCountOk(code, CREATIVE_DESIGN_SIZES[code].sides + 1)).toBe(false);
    }
    const page = { background: '#FFFFFF', elements: [] };
    expect(validateCreativeDesignDocument({ v: 1, pages: Array(20).fill(page) }, 'SLIDES_16_9').pages).toHaveLength(20);
    expect(() => validateCreativeDesignDocument({ v: 1, pages: Array(21).fill(page) }, 'SLIDES_16_9')).toThrow();
    expect(() => validateCreativeDesignDocument({ v: 1, pages: [] }, 'SLIDES_16_9')).toThrow();
    expect(() => validateCreativeDesignDocument({ v: 1, pages: [page, page] }, 'FLYER_LETTER')).toThrow();
    expect(blankCreativeDesignDocument('SLIDES_16_9').pages).toHaveLength(1);
  });

  it('adds, duplicates with new ids, moves and deletes slides inside the 1-20 rule', () => {
    const d = deck(), n = d.pages.length;
    const added = addSlide(d, 0);
    expect(added.pages).toHaveLength(n + 1); expect(added.pages[1]).toEqual({ background: '#FFFFFF', elements: [] });
    const copied = duplicateSlide(d, 1);
    expect(copied.pages).toHaveLength(n + 1);
    expect(copied.pages[2]!.elements.map(e => ({ ...e, id: '' }))).toEqual(d.pages[1]!.elements.map(e => ({ ...e, id: '' })));
    expect(new Set(ids(copied)).size).toBe(ids(copied).length);
    expect(validateCreativeDesignDocument(copied, 'SLIDES_16_9')).toEqual(copied);
    const moved = moveSlide(d, 0, 1);
    expect(moved.pages[1]).toBe(d.pages[0]); expect(moveSlide(d, 0, -1)).toBe(d); expect(moveSlide(d, n - 1, 1)).toBe(d);
    expect(removeSlide(d, 0).pages).toHaveLength(n - 1);
    const one = blankCreativeDesignDocument('SLIDES_16_9');
    expect(removeSlide(one, 0)).toBe(one);
    let full = one;
    for (let i = 0; i < 30; i++) full = duplicateSlide(addSlide(full, 0), 0);
    expect(full.pages).toHaveLength(20); expect(addSlide(full, 0)).toBe(full); expect(duplicateSlide(full, 0)).toBe(full);
  });

  it('five starter decks are valid in every language, and fall back to their title slide at other sizes', () => {
    expect(DECK_TEMPLATE_IDS).toHaveLength(5);
    for (const language of ['en', 'ko', 'es']) for (const id of DECK_TEMPLATE_IDS) {
      const doc = anyTemplateDocument(id, 'SLIDES_16_9', language, { accent: '#123456', contactLine: 'Synthetic Dojo · 555-0100' });
      expect(doc.pages.length).toBeGreaterThanOrEqual(4);
      expect(validateCreativeDesignDocument(doc, 'SLIDES_16_9')).toEqual(doc);
      expect(JSON.stringify(doc)).toContain('Synthetic Dojo · 555-0100');
      for (const code of ['FLYER_LETTER', 'POSTCARD_4X6', 'SOCIAL_SQUARE'] as const)
        expect(validateCreativeDesignDocument(anyTemplateDocument(id, code, language), code).pages).toHaveLength(CREATIVE_DESIGN_SIZES[code].sides);
      expect(anyTemplateName(language, id)).toBeTruthy();
    }
    expect(anyTemplateName('es', 'deck-belttest')).toBe('Día de examen de cinturón');
    expect(galleryItems('all', 'SLIDES_16_9').slice(0, 5)).toEqual(DECK_TEMPLATE_IDS);
    expect(galleryItems('all', 'SLIDES_16_9')).toHaveLength(45);
    const themed = anyTemplateDocument('camp-bold', 'SLIDES_16_9', 'en');
    expect(validateCreativeDesignDocument(themed, 'SLIDES_16_9').pages).toHaveLength(1);
  });

  it('present keys move between slides, stop at the ends, and wrap on a loop', () => {
    expect(slideForKey('ArrowRight', 0, 4, false)).toBe(1); expect(slideForKey(' ', 3, 4, false)).toBe(3);
    expect(slideForKey('ArrowLeft', 0, 4, false)).toBe(0); expect(slideForKey('PageUp', 2, 4, false)).toBe(1);
    expect(slideForKey('ArrowRight', 3, 4, true)).toBe(0); expect(slideForKey('ArrowLeft', 0, 4, true)).toBe(3);
    expect(slideForKey('End', 0, 4, false)).toBe(3); expect(slideForKey('Home', 3, 4, false)).toBe(0); expect(slideForKey('x', 1, 4, false)).toBeNull();
    const html = renderToStaticMarkup(<Presenter doc={deck()} size={CREATIVE_DESIGN_SIZES.SLIDES_16_9} photos={new Map()} language="en" start={1} onExit={() => undefined} />);
    expect(html).toContain('2 of 5'); expect(html).toContain('Play on a loop'); expect(html).toContain('Exit (Esc)'); expect(html).toContain('aria-modal="true"');
  });

  it('has words in Korean and Spanish, the size name, and slide file names', () => {
    for (const k of ['addSlide', 'present', 'presentLoop', 'downloadPptx', 'slideLimit'] as const) {
      expect(designText('ko', k)).not.toBe(designText('en', k)); expect(designText('es', k)).not.toBe(designText('en', k));
    }
    expect(designText('es', 'slideCount', { n: '2', total: '5' })).toBe('2 de 5');
    expect(sizeName('en', 'SLIDES_16_9')).toBe('Slide show'); expect(sizeName('ko', 'SLIDES_16_9')).toBe('슬라이드 쇼');
    expect(downloadName('Open house', 'slide-3')).toBe('open-house-slide-3.png'); expect(downloadName('Open house', '', 'pptx')).toBe('open-house.pptx');
  });
});
