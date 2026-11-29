import type { CreativeAvatarStyle, CreativeGenerationFormat } from '@hon/contracts';
import {
  CreativeProviderRuntimeError, type AsyncCreativeProviderRuntime, type CreativeInvocation, type CreativePollResult, type CreativeProviderJob,
  type CreativeProviderRoute, type CreativeResult, type CreativeSubmission,
} from '../creative-provider-runtime.js';
import { allowedDownloadUrl, creativeRequestJson, CreativeTransportError, isRecord, SUBMIT_REFUSED_STATUSES, type CreativeFetch } from './creative-provider-http.js';

/**
 * HeyGen talking avatar video through OpenRouter (owner decision 2026-11-29: OpenRouter for talking video, Higgsfield for
 * the rest). The provider is still HeyGen, so jobs, the daily provider limit and the cost guard are HeyGen's; OpenRouter
 * is only the transport and bill, on the OPENROUTER_API_KEY hon-api already holds.
 *
 * Checked against OpenRouter's public video API on 2026-11-29 (POST /api/v1/videos, GET /api/v1/videos/{id}, model list
 * /api/v1/videos/models): heygen/avatar-iv turns one photo into a lip-synced talking video at $0.05 per second, takes
 * 16:9, 9:16 or 1:1 at 720p or 1080p, and passes `voice_id` through under provider.options.heygen. Still **to confirm**
 * with the first owner-approved test call: that the photo goes in `input_references`, and the host of the signed
 * download links in `urls`. Every such fact lives in this one object.
 */
export const OPENROUTER_VIDEO_API = {
  baseUrl: 'https://openrouter.ai',
  submitPath: '/api/v1/videos',
  statusPath: (jobId: string) => `/api/v1/videos/${encodeURIComponent(jobId)}`,
  /** HON model code (recorded on the job) -> OpenRouter model slug. Server configuration, never chosen by a client. */
  models: { 'openrouter:heygen/avatar-iv': 'heygen/avatar-iv' } as Record<string, string>,
  operations: { 'avatar.video': 'openrouter:heygen/avatar-iv' } as Record<string, string>,
  providerSlug: 'heygen',
  resolution: '1080p',
  pendingStatuses: ['pending', 'in_progress'] as readonly string[],
  refusedStatuses: ['failed', 'cancelled', 'expired'] as readonly string[],
  completedStatus: 'completed',
  downloadHosts: ['openrouter.ai'] as readonly string[],
  /** OpenRouter's listed price ($0.05 per second, 2026-11-29). Used only when the answer states no cost. */
  costMicrosPerSecond: { 'avatar.video': 50_000 } as Record<string, number>,
} as const;

/** OpenRouter's video job id format. */
export const OPENROUTER_VIDEO_JOB_ID = /^gen-vid-\d{1,20}-[0-9A-Za-z]{20}$/;
const ID = /^[A-Za-z0-9_-]{1,100}$/;
const ASPECT: Readonly<Record<CreativeGenerationFormat, string>> = { SQUARE: '1:1', PORTRAIT: '9:16', LANDSCAPE: '16:9' };
const SIZE: Readonly<Record<CreativeGenerationFormat, [number, number]>> = { SQUARE: [1080, 1080], PORTRAIT: [1080, 1920], LANDSCAPE: [1920, 1080] };
/** One presenter photo per HON look style: an https link to a stock or HON-owned picture (never a real person's photo). */
const STYLE_ENV: Readonly<Record<CreativeAvatarStyle, string>> = {
  REALISTIC: 'HON_CREATIVE_OPENROUTER_AVATAR_REALISTIC_IMAGE_URL', ILLUSTRATED: 'HON_CREATIVE_OPENROUTER_AVATAR_ILLUSTRATED_IMAGE_URL',
  CHIBI: 'HON_CREATIVE_OPENROUTER_AVATAR_CHIBI_IMAGE_URL',
};

function httpsUrl(value: string | undefined): string | null {
  if (!value || value.length > 2048) return null;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password && !url.port ? url.toString() : null;
  } catch { return null; }
}

export interface OpenRouterHeyGenOptions { send?: CreativeFetch; baseUrl?: string; downloadHosts?: readonly string[]; timeoutMs?: number }

export class OpenRouterHeyGenCreativeRuntime implements AsyncCreativeProviderRuntime {
  private readonly send: CreativeFetch;
  constructor(private readonly environment: () => NodeJS.ProcessEnv = () => process.env, private readonly options: OpenRouterHeyGenOptions = {}) {
    this.send = options.send ?? ((url, init) => fetch(url, init));
  }

  private key(): string | null { const k = this.environment().OPENROUTER_API_KEY?.trim(); return k && /^[A-Za-z0-9_-]{16,200}$/.test(k) ? k : null; }
  private voice(): string | null { const v = this.environment().HON_CREATIVE_OPENROUTER_HEYGEN_VOICE_ID; return v && ID.test(v) ? v : null; }
  private photoFor(style: CreativeAvatarStyle | undefined): string | null {
    const name = style ? STYLE_ENV[style] : undefined;
    return name ? httpsUrl(this.environment()[name]) : null;
  }
  /**
   * READY only with the OpenRouter key, at least one presenter photo, the shared OpenRouter paid-call switch AND this
   * adapter's own switch, both exactly "true". A voice id is optional (HeyGen's default voice is used without one).
   */
  readiness(): 'READY' | 'CONFIGURATION_REQUIRED' {
    const env = this.environment();
    const anyPhoto = (Object.keys(STYLE_ENV) as CreativeAvatarStyle[]).some(s => this.photoFor(s));
    return this.key() && anyPhoto && env.OPENROUTER_PAID_CALL_APPROVED === 'true' && env.HON_CREATIVE_OPENROUTER_HEYGEN_APPROVED === 'true'
      ? 'READY' : 'CONFIGURATION_REQUIRED';
  }
  route(operationCode: string): CreativeProviderRoute | null {
    const modelCode = OPENROUTER_VIDEO_API.operations[operationCode];
    return modelCode && this.readiness() === 'READY' ? { providerId: 'HEYGEN', modelCode } : null;
  }
  /** Whether a recorded job belongs to this transport (the router sends its polls here, even after the switch is off). */
  handles(modelCode: string): boolean { return Object.hasOwn(OPENROUTER_VIDEO_API.models, modelCode); }
  async generate(): Promise<CreativeResult> { throw new CreativeProviderRuntimeError('PRE_SEND', 'INVALID_REQUEST'); }

  async submit(input: CreativeInvocation): Promise<CreativeSubmission> {
    const key = this.key();
    if (!key || this.readiness() !== 'READY') throw new CreativeProviderRuntimeError('PRE_SEND', 'CONFIGURATION_REQUIRED');
    const model = OPENROUTER_VIDEO_API.models[input.modelCode];
    if (input.providerId !== 'HEYGEN' || OPENROUTER_VIDEO_API.operations[input.operationCode] !== input.modelCode || !model || input.mediaKind !== 'VIDEO')
      throw new CreativeProviderRuntimeError('PRE_SEND', 'INVALID_REQUEST');
    const photo = this.photoFor(input.avatar?.style);
    if (!photo) throw new CreativeProviderRuntimeError('PRE_SEND', 'CONFIGURATION_REQUIRED');
    const voice = this.voice();
    // Only the script, the look's presenter photo and fixed parameters: no school, person, avatar name or HON identifier.
    const body = {
      model, prompt: input.prompt, aspect_ratio: ASPECT[input.format], resolution: OPENROUTER_VIDEO_API.resolution,
      input_references: [{ type: 'image_url', image_url: { url: photo } }],
      provider: { only: [OPENROUTER_VIDEO_API.providerSlug], ...(voice ? { options: { [OPENROUTER_VIDEO_API.providerSlug]: { voice_id: voice } } } : {}) },
    };
    let answer;
    try {
      answer = await creativeRequestJson(this.send, `${this.base()}${OPENROUTER_VIDEO_API.submitPath}`, { method: 'POST', body, headers: { Authorization: `Bearer ${key}` } },
        { timeoutMs: this.options.timeoutMs ?? 20_000, maxBytes: 16_384 });
    } catch (error) {
      if (error instanceof CreativeTransportError) throw new CreativeProviderRuntimeError('UNKNOWN', 'PROVIDER_UNKNOWN');
      throw error;
    }
    if (SUBMIT_REFUSED_STATUSES.includes(answer.status)) throw new CreativeProviderRuntimeError('FAILED', 'PROVIDER_REJECTED');
    const id = isRecord(answer.body) ? answer.body.id : undefined;
    if (answer.status !== 200 && answer.status !== 202) throw new CreativeProviderRuntimeError('UNKNOWN', 'PROVIDER_UNKNOWN');
    if (typeof id !== 'string' || !OPENROUTER_VIDEO_JOB_ID.test(id)) throw new CreativeProviderRuntimeError('UNKNOWN', 'PROVIDER_UNKNOWN');
    return { providerJobId: id };
  }

  async poll(job: CreativeProviderJob): Promise<CreativePollResult> {
    const key = this.key();
    if (!key || job.providerId !== 'HEYGEN' || !this.handles(job.modelCode) || !OPENROUTER_VIDEO_JOB_ID.test(job.providerJobId)) throw new Error('openrouter video poll unavailable');
    const answer = await creativeRequestJson(this.send, `${this.base()}${OPENROUTER_VIDEO_API.statusPath(job.providerJobId)}`, { method: 'GET', headers: { Authorization: `Bearer ${key}` } },
      { timeoutMs: this.options.timeoutMs ?? 15_000, maxBytes: 65_536 });
    const data = answer.status === 200 && isRecord(answer.body) ? answer.body : undefined;
    if (!data || typeof data.status !== 'string' || data.id !== job.providerJobId) throw new Error('openrouter video poll unanswered');
    const status = data.status.toLowerCase();
    const cost = isRecord(data.usage) && typeof data.usage.cost === 'number' && Number.isFinite(data.usage.cost) && data.usage.cost >= 0 && data.usage.cost < 1_000_000
      ? Math.round(data.usage.cost * 1_000_000) : null;
    if (OPENROUTER_VIDEO_API.pendingStatuses.includes(status)) return { state: 'PENDING' };
    if (OPENROUTER_VIDEO_API.refusedStatuses.includes(status)) throw new CreativeProviderRuntimeError('FAILED', 'PROVIDER_REJECTED', cost, cost === null ? 'HON_ESTIMATE' : 'PROVIDER_REPORTED');
    if (status !== OPENROUTER_VIDEO_API.completedStatus) throw new CreativeProviderRuntimeError('UNKNOWN', 'PROVIDER_UNKNOWN');
    const hosts = this.options.downloadHosts ?? OPENROUTER_VIDEO_API.downloadHosts;
    // Only the signed link (no key needed); the key is never handed to the download step.
    const url = Array.isArray(data.urls) ? allowedDownloadUrl(data.urls[0], hosts) : null;
    if (!url) throw new CreativeProviderRuntimeError('UNKNOWN', 'PROVIDER_UNKNOWN');
    // The answer has no length: claim the reserved seconds. The worker measures the stored file and charges the measured
    // length when it is shorter; longer than reserved is held for HQ.
    const seconds = job.units;
    const [width, height] = SIZE[job.format];
    return { state: 'DONE', downloads: [{ url, mediaType: 'video/mp4', allowedHosts: hosts }], result: { finalUnits: seconds,
      providerCostMicrounits: cost ?? (OPENROUTER_VIDEO_API.costMicrosPerSecond[job.operationCode] ?? 0) * seconds,
      providerCostBasis: cost === null ? 'HON_ESTIMATE' : 'PROVIDER_REPORTED',
      assets: [{ mediaType: 'video/mp4', width, height, durationSeconds: seconds, providerAssetReference: `openrouter:${job.providerJobId}:1` }] } };
  }

  private base(): string { return (this.options.baseUrl ?? OPENROUTER_VIDEO_API.baseUrl).replace(/\/+$/, ''); }
}
