import {
  CreativeProviderRuntimeError, UnconfiguredCreativeProviderRuntime, type AsyncCreativeProviderRuntime, type CreativeInvocation, type CreativePollResult,
  type CreativeProviderJob, type CreativeProviderRoute, type CreativeProviderRuntime, type CreativeResult, type CreativeSubmission,
} from '../creative-provider-runtime.js';
import { chooseCreativeModel, creativeModelsOff, type CreativeModelOffer, type CreativeRouteHints } from '../creative-model-choice.js';
import type { CreativeMediaStore } from '../media/creative-media-store.js';
import { HeyGenCreativeRuntime } from './heygen-runtime.js';
import { HiggsfieldCreativeRuntime } from './higgsfield-runtime.js';
import { OpenRouterHeyGenCreativeRuntime } from './openrouter-heygen-runtime.js';
import { OpenRouterVideoCreativeRuntime } from './openrouter-video-runtime.js';

/**
 * HeyGen reached two ways (owner decision 2026-11-29): through OpenRouter when that adapter is switched on, else
 * HeyGen's own API. New work goes to the first READY transport; each recorded job goes back to the transport its model
 * code names, so turning one off never strands a job that is already running.
 */
export class HeyGenTransports implements AsyncCreativeProviderRuntime {
  constructor(private readonly openRouter: OpenRouterHeyGenCreativeRuntime, private readonly direct: AsyncCreativeProviderRuntime) {}
  readiness(): 'READY' | 'CONFIGURATION_REQUIRED' {
    return this.openRouter.readiness() === 'READY' || this.direct.readiness() === 'READY' ? 'READY' : 'CONFIGURATION_REQUIRED';
  }
  route(operationCode: string): CreativeProviderRoute | null { return this.openRouter.route(operationCode) ?? this.direct.route(operationCode); }
  async generate(): Promise<CreativeResult> { throw new CreativeProviderRuntimeError('PRE_SEND', 'INVALID_REQUEST'); }
  async submit(input: CreativeInvocation): Promise<CreativeSubmission> {
    return this.openRouter.handles(input.modelCode) ? this.openRouter.submit(input) : this.direct.submit(input);
  }
  async poll(job: CreativeProviderJob): Promise<CreativePollResult> {
    return this.openRouter.handles(job.modelCode) ? this.openRouter.poll(job) : this.direct.poll(job);
  }
}

/**
 * One runtime over the real adapters (C2). The server picks the provider per operation (design doc §2.3); with the job's
 * prompt, shape and length it picks the best model across all READY adapters (creative-model-choice.ts), else each
 * adapter's fixed route. Each submit and poll goes only to the adapter named on the job. READY when at least one adapter
 * can take new work.
 */
export class CreativeProviderRouter implements AsyncCreativeProviderRuntime {
  constructor(
    private readonly adapters: Readonly<Record<string, AsyncCreativeProviderRuntime>>,
    private readonly modelsOff: () => ReadonlySet<string> = () => new Set(),
  ) {}
  readiness(): 'READY' | 'CONFIGURATION_REQUIRED' {
    return Object.values(this.adapters).some(a => a.readiness() === 'READY') ? 'READY' : 'CONFIGURATION_REQUIRED';
  }
  route(operationCode: string, hints?: CreativeRouteHints): CreativeProviderRoute | null {
    const off = this.modelsOff();
    if (hints) {
      // Only offers an adapter makes under its own provider id: an adapter can never route work to another provider.
      const offers: CreativeModelOffer[] = Object.entries(this.adapters)
        .flatMap(([providerId, adapter]) => (adapter.offers?.(operationCode) ?? []).filter(o => o.providerId === providerId));
      const chosen = chooseCreativeModel(operationCode, hints, offers, off);
      if (chosen) return { providerId: chosen.providerId, modelCode: chosen.modelCode };
    }
    for (const [providerId, adapter] of Object.entries(this.adapters)) {
      const route = adapter.route(operationCode);
      if (route && route.providerId === providerId && !off.has(route.modelCode)) return route;
    }
    return null;
  }
  async generate(): Promise<CreativeResult> { throw new CreativeProviderRuntimeError('PRE_SEND', 'INVALID_REQUEST'); }
  async submit(input: CreativeInvocation): Promise<CreativeSubmission> {
    const adapter = Object.hasOwn(this.adapters, input.providerId) ? this.adapters[input.providerId] : undefined;
    if (!adapter) throw new CreativeProviderRuntimeError('PRE_SEND', 'CONFIGURATION_REQUIRED');
    return adapter.submit(input);
  }
  async poll(job: CreativeProviderJob): Promise<CreativePollResult> {
    const adapter = Object.hasOwn(this.adapters, job.providerId) ? this.adapters[job.providerId] : undefined;
    if (!adapter) throw new Error('creative provider not available');
    return adapter.poll(job);
  }
}

/**
 * Production wiring. Real providers are used only when HON can copy their results into its own storage (C3); until then
 * this always answers with the unconfigured runtime (NOT_CONNECTED), whatever keys or switches are set. With storage, a
 * provider is still READY only with its key(s) present and its switch exactly "true" (HON_CREATIVE_HIGGSFIELD_APPROVED,
 * HON_CREATIVE_HEYGEN_APPROVED, HON_CREATIVE_OPENROUTER_HEYGEN_APPROVED or HON_CREATIVE_OPENROUTER_VIDEO_APPROVED, the
 * OpenRouter ones also with OPENROUTER_PAID_CALL_APPROVED). HON_CREATIVE_MODELS_OFF turns single models off, and the database still decides the program, wallet, pause and daily limits.
 */
export function createCreativeProviderRuntime(options: { mediaStorageReady: boolean; environment?: () => NodeJS.ProcessEnv }): CreativeProviderRuntime {
  if (options.mediaStorageReady !== true) return new UnconfiguredCreativeProviderRuntime();
  const environment = options.environment ?? (() => process.env);
  return new CreativeProviderRouter({ HIGGSFIELD: new HiggsfieldCreativeRuntime(environment),
    HEYGEN: new HeyGenTransports(new OpenRouterHeyGenCreativeRuntime(environment), new HeyGenCreativeRuntime(environment)),
    OPENROUTER: new OpenRouterVideoCreativeRuntime(environment) }, () => creativeModelsOff(environment()));
}

/**
 * The runtime hon-api uses: real providers only when HON's private result storage (C3) is READY, which needs
 * HON_CREATIVE_MEDIA_STORAGE_APPROVED exactly "true" plus a valid https URL and service key. Read once at start-up, so a
 * switch change takes effect when hon-api restarts. Moderation and human approval of results (C4) are on main.
 */
export function creativeProviderRuntimeForStore(store: Pick<CreativeMediaStore, 'readiness'>, environment?: () => NodeJS.ProcessEnv): CreativeProviderRuntime {
  const mediaStorageReady = store.readiness() === 'READY';
  return createCreativeProviderRuntime(environment ? { mediaStorageReady, environment } : { mediaStorageReady });
}
