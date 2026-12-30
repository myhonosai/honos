// @vitest-environment jsdom
// Golden master for area 3 of the code cleanup: the three import screens (students, classes and attendance history,
// memberships and balances) share one copied page controller. Each is driven through the same script with a fake API and
// the view replaced by a recorder; every API call (with its key) and every set of view props is pinned as it is today.
// Expected values come from the current code (characterization), not from a spec.
// Re-record on purpose only: npx vitest run test/import-workbench-golden.test.tsx -u
import React from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { act } from 'react';
import { Blob as NodeBlob } from 'node:buffer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { HON_SCHOOL_CONTEXT_CHANGED_EVENT } from '../src/components/session-invalidation';

const shell = vi.hoisted(() => ({ state: { phase: 'READY', selection: { organizationId: '', schoolId: '' } } as Record<string, unknown> }));
const seen = vi.hoisted(() => ({ props: [] as Record<string, unknown>[] }));
const recorder = vi.hoisted(() => (props: Record<string, unknown>) => { seen.props.push(props); return null; });
vi.mock('../src/components/school-shell/context', () => ({ useSchoolShell: () => shell.state }));
vi.mock('../src/components/localization/provider', () => ({ useLocale: () => ({ preferences: { language: 'en' } }) }));
vi.mock('../src/components/student-import/view', async (original) => ({ ...(await original<object>()), StudentImportView: recorder }));
vi.mock('../src/components/history-import/view', async (original) => ({ ...(await original<object>()), HistoryImportView: recorder }));
vi.mock('../src/components/billing-import/view', async (original) => ({ ...(await original<object>()), BillingImportView: recorder }));

import { StudentImport } from '../src/components/student-import/student-import';
import { HistoryImport } from '../src/components/history-import/history-import';
import { BillingImport } from '../src/components/billing-import/billing-import';
import { ImportError as StudentError } from '../src/components/student-import/http';
import { ImportError as HistoryError } from '../src/components/history-import/http';
import { ImportError as BillingError } from '../src/components/billing-import/http';

const U = (n: number) => `${String(n).repeat(8)}-${String(n).repeat(4)}-4${String(n).repeat(3)}-8${String(n).repeat(3)}-${String(n).repeat(12)}`;
const ORG = U(1), SCHOOL = U(2), OTHER_SCHOOL = U(3), BATCH = U(4);
const detail = (choice: string | null) => ({ batch: { id: BATCH, version: 1, status: 'STAGED' },
  rows: [{ index: 1, errors: [], choice }, { index: 2, errors: ['student:MISSING'], choice: choice && 'SKIP' }] });

type Answer = { ok: unknown } | { fail: string };
/** A fake API that logs every call and answers each method from its own script, in order; past the script a call never settles. */
function fakeApi(ErrorClass: new (kind: never) => Error, log: unknown[], answers: Record<string, Answer[]>) {
  const answer = (method: string, args: unknown[]) => {
    log.push({ call: method, args: args.map((a) => a instanceof AbortSignal ? '<signal>' : typeof a === 'function' ? '<owned>' : a) });
    const next = answers[method]?.shift();
    if (!next) return new Promise(() => undefined);
    return 'ok' in next ? Promise.resolve(next.ok) : Promise.reject(new ErrorClass(next.fail as never));
  };
  return new Proxy({}, { get: (_t, method: string) => (...args: unknown[]) => answer(method, args) });
}

let root: Root, container: HTMLElement, keys = 0;
beforeEach(() => {
  container = document.createElement('div'); document.body.append(container); root = createRoot(container);
  seen.props = []; keys = 0;
  vi.spyOn(globalThis.crypto, 'randomUUID').mockImplementation(() => U(5 + (keys++ % 4)) as `${string}-${string}-${string}-${string}-${string}`);
  shell.state = { phase: 'READY', selection: { organizationId: ORG, schoolId: SCHOOL } };
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});
afterEach(() => { act(() => root.unmount()); container.remove(); vi.restoreAllMocks(); });

const settle = async () => { for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, 0)); };
const last = () => seen.props[seen.props.length - 1]!;
const shown = () => Object.fromEntries(Object.entries(last()).filter(([, v]) => typeof v !== 'function'));
async function step(name: string, record: unknown[], run: () => unknown) {
  await act(async () => { await run(); await settle(); });
  record.push({ step: name, props: shown() });
}
const handler = (name: string) => last()[name] as (...args: unknown[]) => unknown;
// jsdom's File has no arrayBuffer(); Node's Blob with a name is what the page reads.
const csvFile = (text: string | Uint8Array, name = 'export.csv') => Object.assign(new NodeBlob([text]), { name });

type Screen = { name: string; render: (api: unknown) => React.ReactElement; ErrorClass: new (kind: never) => Error;
  narrow: string; wide: string; extra?: (record: unknown[]) => Promise<void> };
const wideHeader = (base: string[]) => [...base, ...Array.from({ length: 30 }, (_, i) => `Extra ${i + 1}`)];
const wideCsv = (base: string[], cells: string[]) => `${wideHeader(base).join(',')}\n${[...cells, ...Array.from({ length: 30 }, () => 'x')].join(',')}\n`;
const SCREENS: Screen[] = [
  { name: 'students', ErrorClass: StudentError, render: (api) => <StudentImport api={api as never}/>,
    narrow: 'First Name,Last Name,Parent First Name,Parent Last Name,Parent Email\nAva,Stone,Sam,Stone,sam@example.com\n',
    wide: wideCsv(['First Name', 'Last Name'], ['Ava', 'Stone']),
    extra: async (record) => { await step('consent off', record, () => handler('onConsent')(false)); } },
  { name: 'history', ErrorClass: HistoryError, render: (api) => <HistoryImport api={api as never}/>,
    narrow: 'Class,Program,Days,Start time,Duration\nTigers,Kids,Mon Wed,17:00,45\n',
    wide: wideCsv(['Class', 'Days', 'Start time', 'Duration'], ['Tigers', 'Mon', '17:00', '45']),
    extra: async (record) => { await step('kind attendance', record, () => handler('onKind')('ATTENDANCE')); await step('kind classes', record, () => handler('onKind')('CLASSES')); } },
  { name: 'billing', ErrorClass: BillingError, render: (api) => <BillingImport api={api as never}/>,
    narrow: 'First,Last,Plan,Price,Frequency,Start,Next charge,Balance\nAva,Stone,Club,149,monthly,2026-01-05,2026-12-01,75.50\n',
    wide: wideCsv(['First', 'Last', 'Plan', 'Price', 'Frequency', 'Start', 'Next charge'], ['Ava', 'Stone', 'Club', '149', 'monthly', '2026-01-05', '2026-12-01']) },
];

for (const screen of SCREENS) {
  it(`${screen.name} import page keeps its exact calls, keys and view states`, async () => {
    const log: unknown[] = [], record: unknown[] = [];
    const list = { batches: [{ id: BATCH }] };
    const answers: Record<string, Answer[]> = {
      list: [{ ok: { batches: [] } }, { ok: list }, { ok: list }, { ok: list }, { ok: list }, { ok: list }, { fail: 'DENIED' }],
      detail: [{ ok: detail(null) }, { ok: detail('IMPORT') }, { ok: detail('IMPORT') }, { ok: detail('IMPORT') }, { ok: detail('IMPORT') }, { fail: 'GONE' }],
      // The first stage's outcome is unknown (kept for Try again); the wide file's stage is refused.
      stage: [{ fail: 'UNKNOWN' }, { ok: { id: BATCH } }, { fail: 'INVALID' }],
      decide: [{ ok: { id: BATCH } }],
      finalize: [{ fail: 'CHANGED' }],
    };
    const api = fakeApi(screen.ErrorClass, log, answers);
    await step('mount', record, () => root.render(screen.render(api)));
    await step('file', record, () => handler('onFile')(csvFile(screen.narrow)));
    const firstHeader = (last().upload as { headers: string[] }).headers[0]!;
    await step('map ignore', record, () => handler('onMap')(firstHeader, 'ignore'));
    await step('map back', record, () => handler('onMap')(firstHeader, (seen.props[seen.props.length - 2]!.upload as { mapping: Record<string, string> }).mapping[firstHeader]));
    await screen.extra?.(record);
    await step('stage (unknown)', record, () => handler('onStage')());
    await step('try again', record, () => handler('onTryAgain')());
    await step('all valid', record, () => handler('onAll')('VALID'));
    await step('choice row 1 skip', record, () => handler('onChoice')(1, 'SKIP'));
    await step('choice row 1 import', record, () => handler('onChoice')(1, 'IMPORT'));
    await step('save', record, () => handler('onSave')());
    await step('choice row 1 import (as saved)', record, () => handler('onChoice')(1, 'IMPORT'));
    await step('finalize (changed)', record, () => handler('onFinalize')());
    await step('wide file', record, () => handler('onFile')(csvFile(screen.wide)));
    await step('stage wide (invalid)', record, () => handler('onStage')());
    await step('too large', record, () => handler('onFile')(csvFile(new Uint8Array(262145), 'big.csv')));
    await step('cancel upload', record, () => handler('onCancelUpload')());
    await step('refresh', record, () => handler('onRefresh')());
    await step('open none', record, () => handler('onOpen')(null));
    await step('school change', record, () => {
      shell.state = { phase: 'READY', selection: { organizationId: ORG, schoolId: OTHER_SCHOOL } };
      root.render(screen.render(api));
    });
    await step('open batch', record, () => handler('onOpen')(BATCH));
    await step('privacy event', record, () => window.dispatchEvent(new Event(HON_SCHOOL_CONTEXT_CHANGED_EVENT)));
    await step('concealed shell', record, () => { shell.state = { phase: 'CONCEALED' }; root.render(screen.render(api)); });
    expect({ calls: log, views: record }).toMatchSnapshot();
  });
}

import * as studentHttp from '../src/components/student-import/http';
import * as historyHttp from '../src/components/history-import/http';
import * as billingHttp from '../src/components/billing-import/http';
it('each import request layer keeps its exact error meaning, retry rule, header reading and paths', async () => {
  const statuses = [200, 400, 401, 403, 404, 409, 422, 429, 500, 503];
  const codes = [null, 'VERSION_CONFLICT', 'IDEMPOTENCY_KEY_REUSED', 'IDEMPOTENCY_KEY_REQUIRED', 'SCHOOL_TIMEZONE_INVALID',
    ...['STUDENT', 'HISTORY', 'BILLING'].flatMap((p) => ['ROW_NOT_IMPORTABLE', 'SELECTION_REQUIRED', 'STALE', 'BUSY', 'CONFLICT'].map((c) => `${p}_IMPORT_${c}`))];
  const headerSamples = ['First,Last\nA,B', '\uFEFF"Na,me","Qu""ote"\r\nx', '"open', 'a,a', ',b', `${'x'.repeat(81)},b`, Array.from({ length: 30 }, (_, i) => `c${i}`).join(',')];
  const out: Record<string, unknown> = {};
  for (const [name, http] of Object.entries({ student: studentHttp, history: historyHttp, billing: billingHttp })) {
    const { importErrorFor, keepForRetry, ImportError } = http as typeof studentHttp;
    out[name] = {
      errors: statuses.flatMap((s) => codes.map((c) => { const e = importErrorFor(s, c); return `${s} ${c} -> ${e.kind} ${e.code}`; })),
      retry: ['SESSION', 'DENIED', 'GONE', 'CHANGED', 'STALE', 'NOT_IMPORTABLE', 'SELECTION', 'TIMEZONE', 'INVALID', 'RATE', 'UNKNOWN']
        .map((k) => `${k} ${keepForRetry(new ImportError(k as never))}`).concat(`plain ${keepForRetry(new Error('x'))}`),
      headers: headerSamples.map((t) => studentHttp.csvHeaders(t)),
    };
  }
  expect(out).toMatchSnapshot();
});
