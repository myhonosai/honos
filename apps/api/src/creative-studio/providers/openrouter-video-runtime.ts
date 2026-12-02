import type { CreativeGenerationFormat } from '@hon/contracts';
import {
  CreativeProviderRuntimeError, type AsyncCreativeProviderRuntime, type CreativeInvocation, type CreativePollResult, type CreativeProviderJob,
  type CreativeProviderRoute, type CreativeResult, type CreativeSubmission,
} from '../creative-provider-runtime.js';
import type { CreativeModelOffer } from '../creative-model-choice.js';
import type { CreativeFetch } from './creative-provider-http.js';
import { OPENROUTER_VIDEO_HTTP, OPENROUTER_VIDEO_JOB_ID, openRouterKey, pollOpenRouterVideo, submitOpenRouterVideo } from './openrouter-video-http.js';

const ALL: readonly CreativeGenerationFormat[] = ['SQUARE', 'PORTRAIT', 'LANDSCAPE'];
const TALL_WIDE: readonly CreativeGenerationFormat[] = ['PORTRAIT', 'LANDSCAPE'];
const range = (min: number, max: number) => ({ min, max });

export interface OpenRouterVideoModel {
  slug: string; resolution: '720p'; audio: boolean; formats: readonly CreativeGenerationFormat[];
  units: readonly number[] | { min: number; max: number }; costMicrosPerSecond: number;
}

/**
 * Short video (video.generate) through OpenRouter, provider OPENROUTER. Every model fact (slug, lengths, shapes, price per
 * second at 720p) is from OpenRouter's public /api/v1/videos/models list, read 2026-11-29. Prices are what HON estimates
 * when the answer states no cost; the answer's own `usage.cost` is recorded when present.
 */
export const OPENROUTER_GENERAL_VIDEO_MODELS: Readonly<Record<string, OpenRouterVideoModel>> = Object.freeze({
  'openrouter:google/veo-3.1-lite:720p': { slug: 'google/veo-3.1-lite', resolution: '720p', audio: false, formats: TALL_WIDE, units: [4, 6, 8], costMicrosPerSecond: 30_000 },
  'openrouter:google/veo-3.1-lite:720p-audio': { slug: 'google/veo-3.1-lite', resolution: '720p', audio: true, formats: TALL_WIDE, units: [4, 6, 8], costMicrosPerSecond: 50_000 },
  'openrouter:google/veo-3.1-fast:720p-audio': { slug: 'google/veo-3.1-fast', resolution: '720p', audio: true, formats: TALL_WIDE, units: [4, 6, 8], costMicrosPerSecond: 100_000 },
  'openrouter:x-ai/grok-imagine-video-1.5-lite:720p': { slug: 'x-ai/grok-imagine-video-1.5-lite', resolution: '720p', audio: false, formats: ALL, units: range(1, 15), costMicrosPerSecond: 30_000 },
  'openrouter:alibaba/wan-3.0:720p': { slug: 'alibaba/wan-3.0', resolution: '720p', audio: true, formats: ALL, units: range(2, 30), costMicrosPerSecond: 100_000 },
});
const OPERATION = 'video.generate';
const ASPECT: Readonly<Record<CreativeGenerationFormat, string>> = { SQUARE: '1:1', PORTRAIT: '9:16', LANDSCAPE: '16:9' };
const SIZE: Readonly<Record<CreativeGenerationFormat, [number, number]>> = { SQUARE: [720, 720], PORTRAIT: [720, 1280], LANDSCAPE: [1280, 720] };

function fitsModel(m: OpenRouterVideoModel, format: CreativeGenerationFormat, units: number): boolean {
  const u = m.units;
  return m.formats.includes(format) && (Array.isArray(u) ? u.includes(units) : units >= (u as { min: number }).min && units <= (u as { max: number }).max);
}

export interface OpenRouterVideoOptions { send?: CreativeFetch; baseUrl?: string; downloadHosts?: readonly string[]; timeoutMs?: number }

export class OpenRouterVideoCreativeRuntime implements AsyncCreativeProviderRuntime {
  private readonly send: CreativeFetch;
  constructor(private readonly environment: () => NodeJS.ProcessEnv = () => process.env, private readonly options: OpenRouterVideoOptions = {}) {
    this.send = options.send ?? ((url, init) => fetch(url, init));
  }

  /**
   * READY only with the OpenRouter key, the shared OpenRouter paid-call switch AND this adapter's own switch
   * (HON_CREATIVE_OPENROUTER_VIDEO_APPROVED), both exactly "true". The daily provider limit for OPENROUTER (0720) must
   * also be set in HQ, or the database refuses every permit.
   */
  readiness(): 'READY' | 'CONFIGURATION_REQUIRED' {
    const env = this.environment();
    return openRouterKey(env) && env.OPENROUTER_PAID_CALL_APPROVED === 'true' && env.HON_CREATIVE_OPENROUTER_VIDEO_APPROVED === 'true' ? 'READY' : 'CONFIGURATION_REQUIRED';
  }
  /** No fixed route: this adapter is used only through the per-job model choice. */
  route(): CreativeProviderRoute | null { return null; }
  offers(operationCode: string): CreativeModelOffer[] {
    if (operationCode !== OPERATION || this.readiness() !== 'READY') return [];
    return Object.entries(OPENROUTER_GENERAL_VIDEO_MODELS).map(([modelCode, m]) => ({ providerId: 'OPENROUTER', modelCode, costMicrosPerUnit: m.costMicrosPerSecond, formats: m.formats, units: m.units }));
  }
  handles(modelCode: string): boolean { return Object.hasOwn(OPENROUTER_GENERAL_VIDEO_MODELS, modelCode); }
  async generate(): Promise<CreativeResult> { throw new CreativeProviderRuntimeError('PRE_SEND', 'INVALID_REQUEST'); }

  async submit(input: CreativeInvocation): Promise<CreativeSubmission> {
    const key = openRouterKey(this.environment());
    if (!key || this.readiness() !== 'READY') throw new CreativeProviderRuntimeError('PRE_SEND', 'CONFIGURATION_REQUIRED');
    const model = this.handles(input.modelCode) ? OPENROUTER_GENERAL_VIDEO_MODELS[input.modelCode] : undefined;
    if (input.providerId !== 'OPENROUTER' || input.operationCode !== OPERATION || input.mediaKind !== 'VIDEO' || !model || !fitsModel(model, input.format, input.units))
      throw new CreativeProviderRuntimeError('PRE_SEND', 'INVALID_REQUEST');
    // Only the prompt and fixed parameters: no school, person or HON identifier.
    const body = { model: model.slug, prompt: input.prompt, duration: input.units, resolution: model.resolution, aspect_ratio: ASPECT[input.format], generate_audio: model.audio };
    return { providerJobId: await submitOpenRouterVideo(this.transport(), key, body) };
  }

  async poll(job: CreativeProviderJob): Promise<CreativePollResult> {
    const key = openRouterKey(this.environment());
    // Polling needs only the key: a job already submitted is still followed after the switch is turned off.
    const model = this.handles(job.modelCode) ? OPENROUTER_GENERAL_VIDEO_MODELS[job.modelCode] : undefined;
    if (!key || job.providerId !== 'OPENROUTER' || !model || !OPENROUTER_VIDEO_JOB_ID.test(job.providerJobId)) throw new Error('openrouter video poll unavailable');
    const hosts = this.options.downloadHosts ?? OPENROUTER_VIDEO_HTTP.downloadHosts;
    const answer = await pollOpenRouterVideo(this.transport(), key, job.providerJobId, hosts);
    if (answer.state === 'PENDING') return answer;
    // The answer has no length: claim the reserved seconds; the worker charges the measured length when it is shorter.
    const seconds = job.units;
    const [width, height] = SIZE[job.format];
    return { state: 'DONE', downloads: [{ url: answer.url, mediaType: 'video/mp4', allowedHosts: [...hosts, ...OPENROUTER_VIDEO_HTTP.redirectHosts] }], result: { finalUnits: seconds,
      providerCostMicrounits: answer.costMicros ?? model.costMicrosPerSecond * seconds,
      providerCostBasis: answer.costMicros === null ? 'HON_ESTIMATE' : 'PROVIDER_REPORTED',
      assets: [{ mediaType: 'video/mp4', width, height, durationSeconds: seconds, providerAssetReference: `openrouter:${job.providerJobId}:1` }] } };
  }

  private transport() { return { send: this.send, base: (this.options.baseUrl ?? OPENROUTER_VIDEO_HTTP.baseUrl).replace(/\/+$/, ''), timeoutMs: this.options.timeoutMs }; }
}
