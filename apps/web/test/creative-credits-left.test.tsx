import { describe, expect, it } from 'vitest';
import { CREATIVE_NO_LIMIT_CREDITS } from '@hon/contracts';
import { CREATIVE_NO_LIMIT_FLOOR, creditsLeft } from '../src/components/creative-credits-left';
import { creditLine } from '../src/components/design-editor/ai-draft';
import { designText } from '../src/components/design-editor/copy';
import { emailCreditLine } from '../src/components/email-designer/ai-draft';
import { emailDesignerCopy } from '../src/components/email-designer/copy';
import { websiteCreditLine } from '../src/components/school-website/ai-panel';

describe('credits left on AI price lines (HON_OWN no-limit lot)', () => {
  it('groups a real balance and turns the no-limit lot into no number at all', () => {
    expect(creditsLeft(1240, 'en')).toBe('1,240');
    expect(creditsLeft(0, 'en')).toBe('0');
    expect(creditsLeft(CREATIVE_NO_LIMIT_CREDITS, 'en')).toBeNull();
    // The HON_OWN lot's available count goes down as the school spends: still "no limit".
    expect(creditsLeft(999_999_995, 'en')).toBeNull();
    expect(creditsLeft(CREATIVE_NO_LIMIT_FLOOR, 'en')).toBeNull();
    expect(creditsLeft(CREATIVE_NO_LIMIT_FLOOR - 1, 'en')).toBe('899,999,999');
  });

  it('design, email and website price lines say "no limit" in every language and never show a billion', () => {
    for (const language of ['en', 'ko', 'es']) {
      const design = creditLine(2, creditsLeft(CREATIVE_NO_LIMIT_CREDITS, language), (k, v) => designText(language, k, v));
      const email = emailCreditLine(2, creditsLeft(CREATIVE_NO_LIMIT_CREDITS, language), emailDesignerCopy(language).ai);
      const site = websiteCreditLine(language, 5, creditsLeft(CREATIVE_NO_LIMIT_CREDITS, language));
      for (const line of [design, email, site]) { expect(line).not.toMatch(/\d{4}/); expect(line).not.toMatch(/\{/); }
    }
    expect(creditLine(2, null, (k, v) => designText('en', k, v))).toBe('Each design uses 2 creative credits. Your school has no limit.');
    expect(creditLine(2, '40', (k, v) => designText('en', k, v))).toBe('Each design uses 2 creative credits. You have 40.');
    expect(emailCreditLine(2, '1,240', emailDesignerCopy('en').ai)).toBe('Each AI email uses 2 creative credits. You have 1,240.');
    expect(websiteCreditLine('en', 5, null)).toBe('Each message uses 5 creative credits. Your school has no limit.');
  });
});
