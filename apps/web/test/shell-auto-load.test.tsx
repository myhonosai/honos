import { readFileSync } from 'node:fs';
import { beforeEach, expect, it, vi } from 'vitest';

// QA 2026-12-10: Health Score and School Command Center opened empty with a "Load ..." button even though the shell
// had already verified the school. useShellAutoLoad runs the page's own read once its fields hold that school.
const hooks = vi.hoisted(() => ({ refs: [] as { current: unknown }[], cursor: 0, effects: [] as { deps: unknown[]; run: () => void }[], shell: null as unknown }));
vi.mock('react', async () => { const actual = await vi.importActual<typeof import('react')>('react'); return { ...actual,
  useRef: (initial: unknown) => { const i = hooks.cursor++; hooks.refs[i] ??= { current: initial }; return hooks.refs[i]; },
  useEffect: (run: () => void, deps: unknown[]) => { const i = hooks.cursor++; const prior = hooks.effects[i]; if (!prior || deps.some((v, j) => v !== prior.deps[j])) { hooks.effects[i] = { deps, run }; run(); } },
}; });
vi.mock('../src/components/school-shell/context', () => ({ useSchoolShell: () => hooks.shell }));
const { useShellAutoLoad } = await import('../src/components/school-shell/page-school');

const scope = { organizationId: 'AAAAAAAA-0000-4000-8000-000000000001', schoolId: 'bbbbbbbb-0000-4000-8000-000000000002' };
const render = (org: string, school: string, load: () => void) => { hooks.cursor = 0; useShellAutoLoad(org, school, load); };
beforeEach(() => { hooks.refs = []; hooks.effects = []; hooks.cursor = 0; hooks.shell = { phase: 'READY', selection: scope }; });

it('loads once when the page fields hold the shell school, and not again on re-render', () => {
  const load = vi.fn();
  render('', '', load); expect(load).not.toHaveBeenCalled();
  render(scope.organizationId.toLowerCase(), scope.schoolId, load); expect(load).toHaveBeenCalledTimes(1);
  render(scope.organizationId.toLowerCase(), scope.schoolId, load); expect(load).toHaveBeenCalledTimes(1);
});

it('does not load for typed IDs that are not the shell school, or without a verified shell school', () => {
  const load = vi.fn();
  render(scope.organizationId, 'cccccccc-0000-4000-8000-000000000003', load); expect(load).not.toHaveBeenCalled();
  hooks.refs = []; hooks.effects = []; hooks.shell = { phase: 'LOADING', selection: null };
  render(scope.organizationId, scope.schoolId, load); expect(load).not.toHaveBeenCalled();
});

it('Health Score and School Command Center use it', () => {
  for (const file of ['school-health-score.tsx', 'school-command-center.tsx'])
    expect(readFileSync(`src/components/${file}`, 'utf8')).toContain('useShellAutoLoad(organizationId, schoolId, () => { void submit(');
});
