import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';

const css = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap(e => e.isDirectory() ? css(join(dir, e.name)) : e.name.endsWith('.css') ? [join(dir, e.name)] : []);
const files = css('src/components');

it('uses one filled button colour and plain surfaces, not the old teal and navy gradients (UX review 2026-12-26)', () => {
  const old = files.filter(f => /#8de3d8, #5fb8f0|#10263b, #0b1828/.test(readFileSync(f, 'utf8')));
  expect(old).toEqual([]);
});

it('keeps the top bar light and the contact card tabs underlined', () => {
  const shell = readFileSync('src/components/school-shell/shell.module.css', 'utf8');
  expect(shell).toMatch(/\.topbar \{[^}]*min-height: 56px/);
  expect(shell).toMatch(/\.views button\[aria-pressed='true'\] \{ background: var\(--hon-surface-2\)/);
  expect(readFileSync('src/components/people/people.module.css', 'utf8')).toMatch(/\.tab\[aria-pressed="true"\] \{ border-bottom-color:/);
});
