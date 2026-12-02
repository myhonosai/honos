import type { CreativeGenerationFormat } from '@hon/contracts';

/**
 * Per-job model choice (owner decision 2026-11-29: "Choose best model for the job needed from prompt"). The server reads
 * the prompt, the shape and the length, and picks the first model on the job kind's list that is switched on, can make
 * that shape and length, and costs no more than the credit price the owner approved for the operation. Clients never
 * choose a provider or a model. The choice is a plain keyword reading: same prompt, same choice, nothing sent anywhere.
 */
export type CreativeJobKind = 'GENERAL' | 'CINEMATIC' | 'SOUND' | 'PRODUCT' | 'PHOTO' | 'TEXT';
export interface CreativeRouteHints { prompt: string; format: CreativeGenerationFormat; units: number }

/** What an adapter can run for an operation right now (READY and switched on), with what it can make and its cost. */
export interface CreativeModelOffer {
  providerId: string; modelCode: string; costMicrosPerUnit: number;
  formats: readonly CreativeGenerationFormat[];
  /** Allowed unit counts (seconds for video). Absent = any count the operation allows. */
  units?: readonly number[] | { min: number; max: number };
}

/**
 * The most HON may pay a provider per unit: the owner-approved credit price (1 credit = $0.01 = 10,000 micro-USD).
 * Image 10 credits per image, video 20 per second, avatar 10, talking video 15 per second, photo talking video 8 per second.
 */
export const CREATIVE_MODEL_COST_CEILING_MICROS: Readonly<Record<string, number>> = Object.freeze({
  'image.generate': 100_000, 'video.generate': 200_000, 'avatar.create': 100_000, 'avatar.video': 150_000, 'avatar.photo.video': 80_000,
});

/**
 * Best first, per operation and job kind. A kind with no list, or whose models are all unavailable, falls back to the
 * GENERAL list. Model codes not offered by any READY adapter are skipped.
 */
export const CREATIVE_MODEL_PREFERENCE: Readonly<Record<string, Partial<Record<CreativeJobKind, readonly string[]>>>> = Object.freeze({
  'video.generate': {
    CINEMATIC: ['openrouter:google/veo-3.1-fast:720p-audio', 'openrouter:alibaba/wan-3.0:720p', 'hf-video-kling-1'],
    SOUND: ['openrouter:google/veo-3.1-lite:720p-audio', 'openrouter:alibaba/wan-3.0:720p', 'openrouter:google/veo-3.1-fast:720p-audio'],
    GENERAL: ['openrouter:google/veo-3.1-lite:720p', 'openrouter:x-ai/grok-imagine-video-1.5-lite:720p', 'openrouter:alibaba/wan-3.0:720p', 'hf-video-kling-1'],
  },
  // One picture model is connected today; product, photo and poster models join these lists as they are added.
  'image.generate': { GENERAL: ['hf-image-soul-1'] },
});

const CINEMATIC = /\b(cinematic|film(ic)?|movie|trailer|epic|dramatic|slow[- ]?mo(tion)?|drone|aerial|tracking shot|dolly|35 ?mm|anamorphic|golden hour|establishing shot|cinematogr\w*)\b|영화|시네마틱/i;
const SOUND = /\b(with (sound|audio)|sound effects?|sfx|music|soundtrack|audio|dialogue|speaking|talking|says?|narrat\w*|voice ?over|kiai|shout\w*|yell\w*|applause|cheer\w*|crowd noise)\b|con (sonido|música)|소리|음악/i;
const TEXT = /\b(poster|flyer|banner|headline|caption|text|words?|lettering|typograph\w*|sign|logo|title)\b|["“][^"”]{2,}["”]/i;
const PRODUCT = /\b(product|merch\w*|uniform|gi|belt|t-?shirt|hoodie|gear|equipment|packshot|ad|advert\w*|promo\w*)\b/i;
const PHOTO = /\b(photo\w*|realistic|photoreal\w*|portrait|headshot|candid|dslr)\b/i;

/** The job kind a prompt asks for. Video: cinematic, then sound, else general. Pictures: text, product, photo, else general. */
export function creativeJobKind(operationCode: string, prompt: string): CreativeJobKind {
  if (operationCode === 'video.generate') return CINEMATIC.test(prompt) ? 'CINEMATIC' : SOUND.test(prompt) ? 'SOUND' : 'GENERAL';
  if (operationCode === 'image.generate') return TEXT.test(prompt) ? 'TEXT' : PRODUCT.test(prompt) ? 'PRODUCT' : PHOTO.test(prompt) ? 'PHOTO' : 'GENERAL';
  return 'GENERAL';
}

function fits(offer: CreativeModelOffer, hints: CreativeRouteHints): boolean {
  if (!offer.formats.includes(hints.format)) return false;
  const u = offer.units;
  if (!u) return true;
  return Array.isArray(u) ? u.includes(hints.units) : hints.units >= (u as { min: number }).min && hints.units <= (u as { max: number }).max;
}

/**
 * The chosen offer, or null when the operation has no preference list or nothing on it can run (the caller then uses
 * the adapters' fixed routes). Never an offer above the cost ceiling or one the owner turned off.
 */
export function chooseCreativeModel(operationCode: string, hints: CreativeRouteHints, offers: readonly CreativeModelOffer[], modelsOff: ReadonlySet<string> = new Set()): CreativeModelOffer | null {
  const lists = CREATIVE_MODEL_PREFERENCE[operationCode];
  const ceiling = CREATIVE_MODEL_COST_CEILING_MICROS[operationCode];
  if (!lists || ceiling === undefined) return null;
  const usable = offers.filter(o => !modelsOff.has(o.modelCode) && Number.isSafeInteger(o.costMicrosPerUnit) && o.costMicrosPerUnit >= 0 && o.costMicrosPerUnit <= ceiling && fits(o, hints));
  const kind = creativeJobKind(operationCode, hints.prompt);
  for (const list of [lists[kind], lists.GENERAL]) {
    for (const code of list ?? []) {
      const offer = usable.find(o => o.modelCode === code);
      if (offer) return offer;
    }
  }
  return null;
}

/** HON_CREATIVE_MODELS_OFF: comma-separated HON model codes the owner has turned off. */
export function creativeModelsOff(env: NodeJS.ProcessEnv): Set<string> {
  return new Set((env.HON_CREATIVE_MODELS_OFF ?? '').split(',').map(s => s.trim()).filter(s => /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,119}$/.test(s)));
}
