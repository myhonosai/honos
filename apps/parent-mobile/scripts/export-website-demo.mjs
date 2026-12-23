// Builds the web version of HON Family for the myhonos.com live demo (/live-demo/) and copies it into the
// marketing site's source: apps/website/src/live-demo/parent-app/. The web build opens only on the made-up sample
// family (web-demo.tsx): no HON API, no sign-in, nothing saved or sent. Run it again after changing the app:
//   npm run export:website-demo
import { execFileSync } from 'node:child_process';
import { cpSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const app = new URL('..', import.meta.url).pathname;
const target = join(app, '../website/src/live-demo/parent-app');
// The only Nunito weights App and web-demo load; the other font files are never fetched, so they are not copied.
const FONTS = new Set(['400Regular', '600SemiBold', '700Bold', '800ExtraBold', '900Black']);

const out = mkdtempSync(join(tmpdir(), 'hon-family-web-'));
try {
  execFileSync('npx', ['expo', 'export', '--platform', 'web', '--output-dir', out, '--clear'], {
    cwd: app, stdio: 'inherit', env: { ...process.env, EXPO_PUBLIC_HON_API_URL: 'https://api.example.invalid', EXPO_PUBLIC_HON_SAMPLE_MODE: '1' },
  });
  rmSync(target, { recursive: true, force: true });
  mkdirSync(target, { recursive: true });
  const js = join(out, '_expo/static/js/web');
  const bundles = readdirSync(js).filter((f) => f.endsWith('.js'));
  if (bundles.length !== 1) throw new Error(`expected one web bundle, found ${bundles.length}`);
  // Git ignores every node_modules folder, so package assets move to assets/modules and the bundle points there.
  const bundle = readFileSync(join(js, bundles[0]), 'utf8').replaceAll('/live-demo/parent-app/assets/node_modules/', '/live-demo/parent-app/assets/modules/');
  writeFileSync(join(target, 'parent-app.js'), bundle);
  cpSync(join(out, 'assets'), join(target, 'assets'), {
    recursive: true,
    filter: (path) => !/nunito\/[^/]+$/.test(path) || FONTS.has(path.split('/').pop()),
  });
  renameSync(join(target, 'assets/node_modules'), join(target, 'assets/modules'));
  console.log(`HON Family web demo copied to ${target}`);
} finally {
  rmSync(out, { recursive: true, force: true });
}
