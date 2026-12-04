import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { emailButtonUrl, parseEmailBlocks, schoolBlastBodyOk, serializeEmailBlocks } from '@hon/contracts';
import { EmailDesigner, checkoutButtonPersonal, withPersonalCheckout } from '../src/components/email-designer/designer';
import { emailDesignerCopy } from '../src/components/email-designer/copy';

// Email designer + MT3 (0738): a checkout button can carry a personal link for each person (?c={{contact}}).
const site = 'https://app.example.test', pid = 'a1'.repeat(24), plain = `${site}/checkout/${pid}`;

describe('designer personal checkout link', () => {
  it('knows a checkout button link, and turns the personal marker on and off', () => {
    expect(checkoutButtonPersonal(plain)).toBe(false);
    expect(checkoutButtonPersonal(`${plain}?c={{contact}}`)).toBe(true);
    expect(checkoutButtonPersonal('https://dojo.example/book')).toBeNull();
    expect(checkoutButtonPersonal(`${plain}?x=1`)).toBeNull();
    expect(withPersonalCheckout(plain, true)).toBe(`${plain}?c={{contact}}`);
    expect(withPersonalCheckout(`${plain}?c={{contact}}`, true)).toBe(`${plain}?c={{contact}}`);
    expect(withPersonalCheckout(`${plain}?c={{contact}}`, false)).toBe(plain);
    expect(withPersonalCheckout('https://dojo.example/book', true)).toBe('https://dojo.example/book');
  });

  it('a personal checkout button is a valid button line and a valid blast body, and survives a round trip', () => {
    const url = withPersonalCheckout(plain, true);
    expect(emailButtonUrl(url)).toBe(url);
    const body = serializeEmailBlocks([{ kind: 'HEADING', text: 'Camp' }, { kind: 'BUTTON', label: 'Save a spot', url }]);
    expect(body).toContain(`[Save a spot](${url})`);
    expect(parseEmailBlocks(body)).toEqual([{ kind: 'HEADING', text: 'Camp' }, { kind: 'BUTTON', label: 'Save a spot', url }]);
    expect(schoolBlastBodyOk(body, 'EMAIL')).toBe(true);
  });

  it('shows the choice only on a checkout button, ticked when the link is personal, in every language', () => {
    const base = { language: 'en', subject: '', locked: false, pictures: undefined, checkouts: undefined, checkoutsOpen: false,
      onBody: () => undefined, onOpenCheckouts: () => undefined, checkoutLink: (x: string) => `${site}/checkout/${x}` };
    const on = renderToStaticMarkup(<EmailDesigner {...base} body={`[Pay](${plain}?c={{contact}})`}/>);
    expect(on).toMatch(/<input type="checkbox" data-button-personal="" checked=""\/>/);
    expect(on).toContain('Personal link for each person');
    expect(renderToStaticMarkup(<EmailDesigner {...base} body={`[Pay](${plain})`}/>)).toMatch(/<input type="checkbox" data-button-personal=""\/>/);
    expect(renderToStaticMarkup(<EmailDesigner {...base} body="[Book](https://dojo.example/book)"/>)).not.toContain('data-button-personal');
    for (const lang of ['en', 'ko', 'es']) { const c = emailDesignerCopy(lang); expect(c.personalLink.length).toBeGreaterThan(0); expect(c.personalLinkHint.length).toBeGreaterThan(0); }
  });
});
