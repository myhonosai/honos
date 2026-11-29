// Unslop audit 2026-11-28: labels are sentence case, never uppercase with wide tracking.
// The app has no Node type definitions, so the two Node modules this source check needs are typed here.
declare const require: (id: 'fs' | 'path') => any;
declare const __dirname: string;
const { readdirSync, readFileSync } = require('fs') as { readdirSync(dir: string): string[]; readFileSync(file: string, enc: 'utf8'): string };
const { join } = require('path') as { join(...parts: string[]): string };

describe('staff app labels', () => {
  const dir = join(__dirname, '..', 'src');
  const files: string[] = readdirSync(dir).filter((f: string) => f.endsWith('.tsx'));
  it.each(files.map(f => [f]))('%s has no uppercase tracked labels', (file: string) => {
    expect(readFileSync(join(dir, file), 'utf8')).not.toMatch(/textTransform: 'uppercase'/);
  });
});
