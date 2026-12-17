import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { validateSaveSchoolBlast, type BeltTestPage, type CrmPipelineBoard, type SchoolBlast } from '@hon/contracts';
import { BLAST_COPY } from '../src/components/school-blasts/copy';
import { blastDraftOf, blastInput, blastProblems, filterCount, newBlastDraft, type BlastDraft } from '../src/components/school-blasts/format';
import { MAX_PIPELINES, readAudienceExtras, readStageChoices, testChoices } from '../src/components/school-blasts/audience-extras';
import { SchoolBlastsView, type SchoolBlastsViewProps } from '../src/components/school-blasts/view';
import { id, scope } from './account-status-fixtures';

// 0790 (Manus gap 10): reach leads in one pipeline stage, or the students of a belt test.
beforeEach(() => { vi.stubGlobal('window', new EventTarget()); });
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

const STAGE = id(81), TEST = id(82);
const base = (): BlastDraft => ({ ...newBlastDraft('SMS'), name: 'Belt test reminder', body: 'Hi {{first_name}}' });
const withFilters = (patch: Partial<BlastDraft['filters']>): BlastDraft => ({ ...base(), filters: { ...base().filters, ...patch } });
function props(over: Partial<SchoolBlastsViewProps> = {}): SchoolBlastsViewProps {
  return { language: 'en', waiting: false, concealed: false, hasSchool: true, list: { state: 'READY', blasts: [] }, selected: null, draft: base(),
    dirty: true, problems: [], preview: null, scheduleLocal: '', scheduleValid: false, ask: null, outcome: null, locked: false, canRetry: false,
    pictures: { state: 'READY', assets: [] }, filterOptions: { state: 'READY', options: { ranks: [], programs: [], plans: [], tags: [] } }, ...over };
}
const stage = (n: number, name: string, position: number) => ({ id: id(n), name, position, color: 'SLATE', hidden: false, terminalStatus: null, openCount: 0 });
const board = (pipeline: { id: string; name: string }, stages: ReturnType<typeof stage>[], pipelines = [pipeline]) =>
  ({ pipelines: pipelines.map(p => ({ ...p, version: 1 })), pipeline: { ...pipeline, version: 1 }, stages, totals: { open: 0, won: 0, lost: 0 },
    status: 'OPEN', leads: [], truncated: false, limit: 200 }) as unknown as CrmPipelineBoard;
const test = (n: number, name: string, status: string, startsAt: string) => ({ testId: id(n), name, status, startsAt, curriculumId: id(1), curriculumName: 'Karate',
  revision: 0, kind: 'REGULAR', feeCents: 0, paymentItem: null, location: null, dates: [startsAt] });

it('sends the stage, and a belt test with its group (Testing when none is picked); the contract accepts both', () => {
  expect(blastInput(base()).audience.filters).toBeUndefined();
  const d = withFilters({ stageId: STAGE, beltTestId: TEST });
  expect(blastInput(d).audience.filters).toEqual({ stageId: STAGE, beltTestId: TEST, beltTestGroup: 'TESTING' });
  expect(filterCount(d.filters)).toBe(2);
  expect(blastProblems(d)).toEqual([]);
  const unpaid = withFilters({ beltTestId: TEST, beltTestGroup: 'UNPAID' });
  expect(validateSaveSchoolBlast(blastInput(unpaid)).audience.filters).toEqual({ beltTestId: TEST, beltTestGroup: 'UNPAID' });
});

it('the contract refuses a group without a test, a test without a group, a bad group or a bad id', () => {
  const save = (filters: object) => () => validateSaveSchoolBlast({ ...blastInput(base()), audience: { groups: ['ALL_CONTACTS'], tags: [], filters } });
  expect(save({ beltTestGroup: 'TESTING' })).toThrow();
  expect(save({ beltTestId: TEST })).toThrow();
  expect(save({ beltTestId: TEST, beltTestGroup: 'ALL' })).toThrow();
  expect(save({ stageId: 'stage-1' })).toThrow();
  expect(save({ stageId: STAGE })).not.toThrow();
});

it('a saved draft reopens with its stage and test; an older draft has neither', () => {
  const blast = (audience: object) => ({ blastId: id(70), version: 2, name: 'x', channel: 'SMS', subject: null, body: 'Hi', audience }) as unknown as SchoolBlast;
  const f = blastDraftOf(blast({ groups: ['ALL_CONTACTS'], tags: [], filters: { stageId: STAGE, beltTestId: TEST, beltTestGroup: 'ELIGIBLE' } })).filters;
  expect([f.stageId, f.beltTestId, f.beltTestGroup]).toEqual([STAGE, TEST, 'ELIGIBLE']);
  const old = blastDraftOf(blast({ groups: ['ALL_CONTACTS'], tags: [] })).filters;
  expect([old.stageId, old.beltTestId, old.beltTestGroup]).toEqual(['', '', '']);
});

it('reads stages of every pipeline (labelled by pipeline when there are several) and open tests soonest first', async () => {
  const kids = { id: id(91), name: 'Kids' }, adults = { id: id(92), name: 'Adults' };
  const boardRead = vi.fn(async (_s: unknown, pipelineId: string | null) => pipelineId === adults.id
    ? board(adults, [stage(5, 'New', 0)], [kids, adults]) : board(kids, [stage(3, 'No-show', 2), stage(2, 'New', 0)], [kids, adults]));
  const signal = new AbortController().signal;
  expect(await readStageChoices({ board: boardRead, beltTests: vi.fn() }, scope, signal))
    .toEqual([{ value: id(2), label: 'Kids: New' }, { value: id(3), label: 'Kids: No-show' }, { value: id(5), label: 'Adults: New' }]);
  expect(boardRead.mock.calls.map(c => c[1])).toEqual([null, adults.id]);
  const one = vi.fn(async () => board(kids, [stage(3, 'No-show', 0)]));
  expect(await readStageChoices({ board: one, beltTests: vi.fn() }, scope, signal)).toEqual([{ value: id(3), label: 'No-show' }]);
  expect(MAX_PIPELINES).toBe(10);
  const page = { canPromote: false, curricula: [], test: null, tests: [test(11, 'Spring test', 'OPEN', '2027-03-20T18:00:00.000Z'),
    test(12, 'Winter test', 'COMPLETED', '2026-12-01T18:00:00.000Z'), test(13, 'February test', 'DRAFT', '2027-02-14T18:00:00.000Z'),
    test(14, 'Cancelled', 'CANCELLED', '2027-01-01T18:00:00.000Z')] } as unknown as BeltTestPage;
  expect(testChoices(page, 'en').map(t => t.value)).toEqual([id(13), id(11)]);
  expect(testChoices(page, 'en')[0]!.label).toMatch(/^February test · Feb 1[45], 2027$/);
});

it('a refused read leaves that list empty and keeps the other', async () => {
  const signal = new AbortController().signal;
  const extras = await readAudienceExtras({ board: vi.fn(async () => { throw new Error('403'); }),
    beltTests: vi.fn(async () => ({ canPromote: false, curricula: [], test: null, tests: [test(11, 'Spring test', 'OPEN', '2027-03-20T18:00:00.000Z')] }) as unknown as BeltTestPage) },
  scope, 'en', signal);
  expect(extras.stages).toBeNull();
  expect(extras.tests?.map(t => t.value)).toEqual([id(11)]);
});

it('shows Pipeline stage and Belt test only when there are choices, and Who on the test once a test is picked, in every language', () => {
  const none = renderToStaticMarkup(<SchoolBlastsView {...props()}/>);
  expect(none).not.toContain('data-filter="stageId"'); expect(none).not.toContain('data-filter="beltTestId"');
  const extras = { stages: [{ value: STAGE, label: 'No-show' }], tests: [{ value: TEST, label: 'Spring test · Mar 20, 2027' }] };
  const html = renderToStaticMarkup(<SchoolBlastsView {...props({ audienceExtras: extras, draft: withFilters({ beltTestId: TEST, beltTestGroup: 'UNPAID' }) })}/>);
  expect(html).toContain('data-filter="stageId"'); expect(html).toContain('>No-show<');
  expect(html).toContain('data-filter="beltTestId"'); expect(html).toContain('data-filter="beltTestGroup"');
  expect(html).toMatch(/<option value="UNPAID" selected="">Testing, fee not paid<\/option>/);
  const saved = renderToStaticMarkup(<SchoolBlastsView {...props({ draft: withFilters({ stageId: STAGE }) })}/>);
  expect(saved).toContain('data-filter="stageId"'); expect(saved).toContain(BLAST_COPY.en.savedChoice);
  for (const language of ['en', 'ko', 'es'] as const) {
    const c = BLAST_COPY[language];
    expect(c.fieldStage && c.fieldBeltTest && c.fieldBeltTestGroup && c.beltTestGroup.TESTING && c.beltTestGroup.ELIGIBLE && c.beltTestGroup.UNPAID).toBeTruthy();
  }
});
