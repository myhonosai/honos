import React, { type ReactElement } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { CrmLeadsWorkbench } from '../src/components/crm-leads-workbench';
vi.mock('../src/components/localization/provider', () => ({ useLocale: () => ({ date: (v: string) => `Viewer ${v}`, preferences: { language: 'en' } }) }));
const hooks = vi.hoisted(() => ({ values: [] as unknown[], cursor: 0, effects: [] as (() => void)[] }));
vi.mock('react', async () => { const actual = await vi.importActual<typeof import('react')>('react'); return { ...actual,
  useState: (initial: unknown) => { const i = hooks.cursor++; if (!(i in hooks.values)) hooks.values[i] = initial; return [hooks.values[i], (v: unknown) => { hooks.values[i] = typeof v === 'function' ? (v as Function)(hooks.values[i]) : v; }]; },
  useRef: (initial: unknown) => { const i = hooks.cursor++; if (!(i in hooks.values)) hooks.values[i] = { current: initial }; return hooks.values[i]; },
  useEffect: (effect: () => (() => void) | void, deps: unknown[]) => { const i = hooks.cursor++, prior = hooks.values[i] as { deps: unknown[]; cleanup?: (() => void) | undefined } | undefined; if (!prior || deps.some((v, j) => v !== prior.deps[j])) { prior?.cleanup?.(); const slot = { deps, cleanup: undefined as (() => void) | undefined }; hooks.values[i] = slot; hooks.effects.push(() => { const c = effect(); slot.cleanup = typeof c === 'function' ? c : undefined; }); } },
}; });
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const scope = { organizationId: id(1), schoolId: id(2) };
const row = { id: id(3), primaryPersonId: id(4), status: 'OPEN', pipelineStageId: id(8), version: 1, createdAt: '2026-07-01T19:30:00.000Z', nextFollowUpAt: '2026-07-02T16:00:00.000Z', givenName: 'Ari', familyName: 'Stone' };
const response = (data: unknown) => new Response(JSON.stringify({ data, meta: { requestId: id(8), correlationId: id(8), replayed: false } }), { status: 200, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'private, no-store' } });
type Element = ReactElement<Record<string, any>>;
function text(node: unknown): string { if (Array.isArray(node)) return node.map(text).join(''); if (React.isValidElement(node)) return text((node as Element).props.children); return typeof node === 'string' ? node : ''; }
const settle = async () => { for (let i = 0; i < 55; i++) await Promise.resolve(); };
function render(props: Record<string, unknown>): Element { hooks.cursor = 0; const t = CrmLeadsWorkbench(props as never) as Element; hooks.effects.splice(0).forEach(run => run()); return t; }
beforeEach(() => { hooks.values = []; hooks.cursor = 0; hooks.effects = []; vi.stubGlobal('window', new EventTarget()); vi.stubGlobal('document', new EventTarget()); });
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it('shows lead times in the school time zone the server names, without UTC', async () => {
  vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(response([row]));
  const clockReader = vi.fn(async (_scope: unknown) => ({ state: 'READY' as const, clock: { schoolId: scope.schoolId, schoolTimezone: 'America/Los_Angeles', localToday: '2026-07-01', asOf: '2026-07-01T20:00:00.000Z' } }));
  const props = { initialScope: { ...scope, fromSession: true }, clockReader };
  render(props); await settle(); render(props); await settle();
  const shown = text(render(props));
  expect(clockReader).toHaveBeenCalledTimes(1);
  expect(clockReader.mock.calls[0]![0]).toEqual(scope);
  expect(shown).toContain('Jul 1, 2026, 12:30');
  expect(shown).toContain('PDT');
  expect(shown).toContain('Next follow-up: Jul 2, 2026, 9:00');
  expect(shown).not.toContain('UTC');
  expect(shown).not.toContain('Viewer ');
  expect(shown).toContain('Status: Open');
});

it('keeps the viewer display zone when the school clock is unavailable', async () => {
  vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(response([row]));
  const clockReader = vi.fn(async () => ({ state: 'UNAVAILABLE' as const }));
  const props = { initialScope: { ...scope, fromSession: true }, clockReader };
  render(props); await settle(); render(props); await settle();
  expect(text(render(props))).toContain('Added: Viewer 2026-07-01T19:30:00.000Z');
});

it('does not read the school clock for a hand-entered scope', async () => {
  vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(response([row]));
  const clockReader = vi.fn();
  const props = { initialScope: scope, clockReader };
  render(props); await settle();
  expect(clockReader).not.toHaveBeenCalled();
});
