import type { BeltTestPage, CrmPipelineBoard } from '@hon/contracts';
import { boardApi } from '../lead-pipeline/http';
import { beltTestApi } from '../belt-tests/http';

/**
 * 0790 (Manus gap 10, owner 2026-12-15): the choices for "Pipeline stage" and "Belt test" on a blast. Read through the
 * existing lead pipeline board and belt test page reads, each under its own permission; a role without one simply gets no
 * choices for it. Nothing new on the server and nothing is changed.
 */
export type AudienceChoice = Readonly<{ value: string; label: string }>;
export type AudienceExtras = Readonly<{ stages: readonly AudienceChoice[] | null; tests: readonly AudienceChoice[] | null }>;
export type AudienceExtrasApi = Readonly<{
  board: (scope: Scope, pipelineId: string | null, signal: AbortSignal) => Promise<CrmPipelineBoard>;
  beltTests: (scope: Scope, signal: AbortSignal) => Promise<BeltTestPage>;
}>;
type Scope = Readonly<{ organizationId: string; schoolId: string }>;
/** A school with more pipelines than this shows the first ones only. */
export const MAX_PIPELINES = 10;

export const audienceExtrasApi: AudienceExtrasApi = {
  board: (scope, pipelineId, signal) => boardApi.read(scope, pipelineId, 'OPEN', signal, () => !signal.aborted),
  beltTests: (scope, signal) => beltTestApi.read(scope, null, signal, () => !signal.aborted),
};

/** Every stage of every pipeline ("Pipeline: Stage" when the school has more than one), in board order. */
export async function readStageChoices(api: AudienceExtrasApi, scope: Scope, signal: AbortSignal): Promise<AudienceChoice[]> {
  const first = await api.board(scope, null, signal);
  const pipelines = first.pipelines.slice(0, MAX_PIPELINES);
  const boards = [first];
  for (const p of pipelines) if (p.id !== first.pipeline?.id) boards.push(await api.board(scope, p.id, signal));
  const many = pipelines.length > 1;
  return boards.flatMap(b => [...b.stages].sort((x, y) => x.position - y.position)
    .map(s => ({ value: s.id, label: many && b.pipeline ? `${b.pipeline.name}: ${s.name}` : s.name })));
}

/** Tests not finished or cancelled, soonest first, labelled "Name · date". */
export function testChoices(page: BeltTestPage, language: string): AudienceChoice[] {
  const date = new Intl.DateTimeFormat(language, { dateStyle: 'medium' });
  return page.tests.filter(t => t.status !== 'COMPLETED' && t.status !== 'CANCELLED')
    .sort((a, b) => a.startsAt.localeCompare(b.startsAt))
    .map(t => { const at = Date.parse(t.startsAt); return { value: t.testId, label: Number.isFinite(at) ? `${t.name} · ${date.format(new Date(at))}` : t.name }; });
}

/** Both lists; each is null when its read is refused or fails, so the other still shows. */
export async function readAudienceExtras(api: AudienceExtrasApi, scope: Scope, language: string, signal: AbortSignal): Promise<AudienceExtras> {
  const [stages, tests] = await Promise.all([
    readStageChoices(api, scope, signal).catch(() => null),
    api.beltTests(scope, signal).then(page => testChoices(page, language), () => null),
  ]);
  return { stages, tests };
}
