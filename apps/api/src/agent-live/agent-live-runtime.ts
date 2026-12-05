import { AGENT_LIVE_LIMITS, AGENT_LIVE_TOKEN } from '@hon/contracts';
import { EianProviderRuntimeError as LiveProviderRuntimeError } from '../eian/eian-provider-runtime.js';

export { LiveProviderRuntimeError };
export const AGENT_LIVE_RUNTIME = Symbol('AGENT_LIVE_RUNTIME');

/** One token window: everything Google needs to lock the call, built by the service from begin/extend (0742). */
export interface AgentLiveTokenRequest {
  providerId: string; modelId: string; voice: string; providerRequestId: string;
  /** HON's rules, the agent's role and the facts snapshot; locked into the token so the browser cannot change it. */
  systemInstruction: string;
  /** The end of this window: Google refuses messages on the open call after it (proved by a real TEST call before switch-on). */
  windowEndsAt: Date;
  /** When this window was asked for; a new connection must start within 60 s of it and before the window ends. */
  now: Date;
}
export interface AgentLiveToken { token: string; model: string }

/** Provider-neutral boundary: makes one single-use, locked token for one window. The key never leaves the server. */
export interface AgentLiveRuntime {
  readiness(): 'READY' | 'CONFIGURATION_REQUIRED';
  token(input: AgentLiveTokenRequest): Promise<AgentLiveToken>;
}

const tokenEndpoint = 'https://generativelanguage.googleapis.com/v1alpha/auth_tokens';
const VOICE = /^[A-Z][a-z]{1,30}$/;
const TOKEN_TIMEOUT_MS = 10_000;
/** The facts snapshot is the same size class as a written answer's facts; the whole instruction stays well under Google's limits. */
export const MAX_LIVE_INSTRUCTION_BYTES = 48_000;
const NEW_SESSION_SECONDS = 60;

/** The exact token body (0742 spec): one use, the window's end, every setup field it sets locked (no tools, audio only). */
export function liveTokenBody(input: AgentLiveTokenRequest): Record<string, unknown> {
  const newSessionEnd = new Date(Math.min(input.now.getTime() + NEW_SESSION_SECONDS * 1000, input.windowEndsAt.getTime()));
  return {
    uses: 1,
    expireTime: input.windowEndsAt.toISOString(),
    newSessionExpireTime: newSessionEnd.toISOString(),
    bidiGenerateContentSetup: {
      model: `models/${input.modelId}`,
      generationConfig: { responseModalities: ['AUDIO'], speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: input.voice } } } },
      systemInstruction: { parts: [{ text: input.systemInstruction }] },
      tools: [],
    },
    // Lock exactly the fields set above. sessionResumption stays open so the browser can carry the call into the next
    // window with its resumption handle; nothing it can set there changes the model, voice, instructions, tools or time.
    fieldMask: 'model,generationConfig.responseModalities,generationConfig.speechConfig,systemInstruction,tools',
  };
}

/**
 * Gemini Live token runtime. Inactive unless GEMINI_API_KEY is set, GEMINI_LIVE_PAID_CALL_APPROVED is exactly 'true' and
 * HON_LIVE_VOICE_APPROVED is exactly 'true'. Fixed endpoint and model, no redirects, one attempt, a 10-second limit.
 * A refusal before Google could have made a token is FAILED; anything after the request may have reached Google is
 * UNKNOWN (the window's hold stays and settles at the token time issued).
 */
export class GeminiLiveTokenRuntime implements AgentLiveRuntime {
  constructor(private readonly environment: () => Record<string, string | undefined> = () => process.env, private readonly transport: typeof fetch = fetch) {}

  readiness() {
    const env = this.environment();
    return env.GEMINI_API_KEY?.trim() && env.GEMINI_LIVE_PAID_CALL_APPROVED === 'true' && env.HON_LIVE_VOICE_APPROVED === 'true'
      ? 'READY' as const : 'CONFIGURATION_REQUIRED' as const;
  }

  async token(input: AgentLiveTokenRequest): Promise<AgentLiveToken> {
    if (this.readiness() !== 'READY') throw new LiveProviderRuntimeError('PRE_SEND', 'CONFIGURATION_REQUIRED');
    if (input.providerId !== AGENT_LIVE_LIMITS.providerId) throw new LiveProviderRuntimeError('PRE_SEND', 'UNSUPPORTED_PROVIDER');
    const now = input.now.getTime(), ends = input.windowEndsAt.getTime();
    if (input.modelId !== AGENT_LIVE_LIMITS.modelId || !VOICE.test(input.voice) || typeof input.systemInstruction !== 'string'
      || input.systemInstruction.length < 1 || Buffer.byteLength(input.systemInstruction, 'utf8') > MAX_LIVE_INSTRUCTION_BYTES
      || !Number.isFinite(now) || !Number.isFinite(ends) || ends <= now || ends - now > (AGENT_LIVE_LIMITS.tokenWindowSeconds + 5) * 1000) {
      throw new LiveProviderRuntimeError('PRE_SEND', 'INVALID_REQUEST');
    }
    const key = this.environment().GEMINI_API_KEY!;
    const controller = new AbortController(), timer = setTimeout(() => controller.abort(), TOKEN_TIMEOUT_MS);
    try {
      const response = await this.transport(tokenEndpoint, {
        method: 'POST', redirect: 'error', signal: controller.signal,
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key, 'X-Request-Id': input.providerRequestId },
        body: JSON.stringify(liveTokenBody(input)),
      });
      if (response.status === 404 || response.status === 429 || response.status === 503) throw new LiveProviderRuntimeError('FAILED', 'PROVIDER_UNAVAILABLE');
      if ([400, 401, 403].includes(response.status)) throw new LiveProviderRuntimeError('FAILED', 'PROVIDER_REJECTED');
      if (!response.ok) throw new Error('UNCERTAIN');
      const name = (await response.json() as { name?: unknown }).name;
      if (typeof name !== 'string' || !AGENT_LIVE_TOKEN.test(name)) throw new Error('UNVERIFIED');
      return { token: name, model: `models/${input.modelId}` };
    } catch (error) {
      if (error instanceof LiveProviderRuntimeError) throw error;
      throw new LiveProviderRuntimeError('UNKNOWN', 'PROVIDER_UNKNOWN');
    } finally { clearTimeout(timer); }
  }
}
