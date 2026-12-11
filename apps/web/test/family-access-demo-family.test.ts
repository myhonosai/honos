import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { familyText } from '../src/components/family-access/copy';

// QA 2026-12-11: inviting a parent to a demo family showed "This read or command is not authorized. Private information
// is hidden." The database refuses demo families on purpose (0459); the owner now sees why, in each language.
it('explains a demo family refusal in plain words in every language', () => {
  expect(familyText('en', 'DEMO_FAMILY_NOT_INVITABLE' as never)).toMatch(/demo family/);
  for (const language of ['ko', 'es']) expect(familyText(language, 'DEMO_FAMILY_NOT_INVITABLE' as never)).toBeTruthy();
  expect(readFileSync('src/components/family-access/workbench.tsx', 'utf8')).toContain("'ACCOUNT_BUSY','DEMO_FAMILY_NOT_INVITABLE']");
});
