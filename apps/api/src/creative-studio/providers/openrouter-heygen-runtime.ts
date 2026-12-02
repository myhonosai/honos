import type { CreativeAvatarStyle, CreativeGenerationFormat } from '@hon/contracts';
import {
  CreativeProviderRuntimeError, type AsyncCreativeProviderRuntime, type CreativeInvocation, type CreativePollResult, type CreativeProviderJob,
  type CreativeProviderRoute, type CreativeResult, type CreativeSubmission,
} from '../creative-provider-runtime.js';
import type { CreativeFetch } from './creative-provider-http.js';
import { OPENROUTER_VIDEO_HTTP, OPENROUTER_VIDEO_JOB_ID, openRouterKey, pollOpenRouterVideo, submitOpenRouterVideo } from './openrouter-video-http.js';

export { OPENROUTER_VIDEO_JOB_ID } from './openrouter-video-http.js';

/**
 * HeyGen talking avatar video through OpenRouter (owner decision 2026-11-29: OpenRouter for talking video, Higgsfield for
 * the rest). The provider is still HeyGen, so jobs, the daily provider limit and the cost guard are HeyGen's; OpenRouter
 * is only the transport and bill, on the OPENROUTER_API_KEY hon-api already holds.
 *
 * Checked against OpenRouter's public video API on 2026-11-29 (POST /api/v1/videos, GET /api/v1/videos/{id}, model list
 * /api/v1/videos/models): heygen/avatar-iv turns one photo into a lip-synced talking video at $0.05 per second, 16:9, 9:16
 * or 1:1 at 720p or 1080p. The owner-approved test call the same day showed it needs a recorded voice as an https
 * `audio_url` input next to the `image_url` photo, and does not speak the prompt; so this route stays off
 * (`speechInput: false`) until HON makes the speech first. Every such fact lives in this one object.
 */
export const OPENROUTER_VIDEO_API = {
  ...OPENROUTER_VIDEO_HTTP,
  /** HON model code (recorded on the job) -> OpenRouter model slug. Server configuration, never chosen by a client. */
  models: { 'openrouter:heygen/avatar-iv': 'heygen/avatar-iv' } as Record<string, string>,
  operations: { 'avatar.video': 'openrouter:heygen/avatar-iv' } as Record<string, string>,
  providerSlug: 'heygen',
  resolution: '1080p',
  /** HON sends a recorded voice (audio_url) with the picture. False until the speech step exists: the route stays off. */
  speechInput: false as boolean,
  /** OpenRouter's listed price ($0.05 per second, 2026-11-29). Used only when the answer states no cost. */
  costMicrosPerSecond: { 'avatar.video': 50_000 } as Record<string, number>,
} as const;

const ID = /^[A-Za-z0-9_-]{1,100}$/;
const ASPECT: Readonly<Record<CreativeGenerationFormat, string>> = { SQUARE: '1:1', PORTRAIT: '9:16', LANDSCAPE: '16:9' };
const SIZE: Readonly<Record<CreativeGenerationFormat, [number, number]>> = { SQUARE: [1080, 1080], PORTRAIT: [1080, 1920], LANDSCAPE: [1920, 1080] };
/** Fallback presenter per HON look style, for avatars with no saved picture: a stock or HON-owned picture (never a real person's photo). */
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

  private key(): string | null { return openRouterKey(this.environment()); }
  private voice(): string | null { const v = this.environment().HON_CREATIVE_OPENROUTER_HEYGEN_VOICE_ID; return v && ID.test(v) ? v : null; }
  private photoFor(style: CreativeAvatarStyle | undefined): string | null {
    const name = style ? STYLE_ENV[style] : undefined;
    return name ? httpsUrl(this.environment()[name]) : null;
  }
  /**
   * READY only with the OpenRouter key, the shared OpenRouter paid-call switch AND this adapter's own switch, both exactly
   * "true". The presenter is the avatar's own saved picture; the per-look stock photos are only a fallback for avatars
   * without one, and a job with neither is refused before anything is sent. A voice id is optional.
   */
  readiness(): 'READY' | 'CONFIGURATION_REQUIRED' {
    const env = this.environment();
    return this.key() && env.OPENROUTER_PAID_CALL_APPROVED === 'true' && env.HON_CREATIVE_OPENROUTER_HEYGEN_APPROVED === 'true'
      ? 'READY' : 'CONFIGURATION_REQUIRED';
  }
  route(operationCode: string): CreativeProviderRoute | null {
    const modelCode = OPENROUTER_VIDEO_API.operations[operationCode];
    // Not routed until HON makes the speech first (the owner-approved test, 2026-11-29: OpenRouter refuses heygen/avatar-iv
    // without an audio_url input and does not speak the prompt). Running jobs, if any, are still polled.
    return modelCode && OPENROUTER_VIDEO_API.speechInput && this.readiness() === 'READY' ? { providerId: 'HEYGEN', modelCode } : null;
  }
  /** Whether a recorded job belongs to this transport (the router sends its polls here, even after the switch is off). */
  handles(modelCode: string): boolean { return Object.hasOwn(OPENROUTER_VIDEO_API.models, modelCode); }
  async generate(): Promise<CreativeResult> { throw new CreativeProviderRuntimeError('PRE_SEND', 'INVALID_REQUEST'); }

  async submit(input: CreativeInvocation): Promise<CreativeSubmission> {
    const key = this.key();
    if (!key || this.readiness() !== 'READY' || !OPENROUTER_VIDEO_API.speechInput) throw new CreativeProviderRuntimeError('PRE_SEND', 'CONFIGURATION_REQUIRED');
    const model = OPENROUTER_VIDEO_API.models[input.modelCode];
    if (input.providerId !== 'HEYGEN' || OPENROUTER_VIDEO_API.operations[input.operationCode] !== input.modelCode || !model || input.mediaKind !== 'VIDEO')
      throw new CreativeProviderRuntimeError('PRE_SEND', 'INVALID_REQUEST');
    // The avatar's own saved picture first (same face on every model), else the look's configured stock presenter.
    const photo = httpsUrl(input.avatar?.imageUrl) ?? this.photoFor(input.avatar?.style);
    if (!photo) throw new CreativeProviderRuntimeError('PRE_SEND', 'CONFIGURATION_REQUIRED');
    const voice = this.voice();
    // Only the script, the look's presenter photo and fixed parameters: no school, person, avatar name or HON identifier.
    const body = {
      model, prompt: input.prompt, aspect_ratio: ASPECT[input.format], resolution: OPENROUTER_VIDEO_API.resolution,
      input_references: [{ type: 'image_url', image_url: { url: photo } }],
      provider: { only: [OPENROUTER_VIDEO_API.providerSlug], ...(voice ? { options: { [OPENROUTER_VIDEO_API.providerSlug]: { voice_id: voice } } } : {}) },
    };
    const id = await submitOpenRouterVideo(this.transport(), key, body);
    return { providerJobId: id };
  }

  async poll(job: CreativeProviderJob): Promise<CreativePollResult> {
    const key = this.key();
    if (!key || job.providerId !== 'HEYGEN' || !this.handles(job.modelCode) || !OPENROUTER_VIDEO_JOB_ID.test(job.providerJobId)) throw new Error('openrouter video poll unavailable');
    const hosts = this.options.downloadHosts ?? OPENROUTER_VIDEO_API.downloadHosts;
    const answer = await pollOpenRouterVideo(this.transport(), key, job.providerJobId, hosts);
    if (answer.state === 'PENDING') return answer;
    const { url, costMicros: cost } = answer;
    // The answer has no length: claim the reserved seconds. The worker measures the stored file and charges the measured
    // length when it is shorter; longer than reserved is held for HQ.
    const seconds = job.units;
    const [width, height] = SIZE[job.format];
    return { state: 'DONE', downloads: [{ url, mediaType: 'video/mp4', allowedHosts: [...hosts, ...OPENROUTER_VIDEO_HTTP.redirectHosts] }], result: { finalUnits: seconds,
      providerCostMicrounits: cost ?? (OPENROUTER_VIDEO_API.costMicrosPerSecond[job.operationCode] ?? 0) * seconds,
      providerCostBasis: cost === null ? 'HON_ESTIMATE' : 'PROVIDER_REPORTED',
      assets: [{ mediaType: 'video/mp4', width, height, durationSeconds: seconds, providerAssetReference: `openrouter:${job.providerJobId}:1` }] } };
  }

  private transport() { return { send: this.send, base: (this.options.baseUrl ?? OPENROUTER_VIDEO_API.baseUrl).replace(/\/+$/, ''), timeoutMs: this.options.timeoutMs }; }
}
