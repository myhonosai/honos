// HQ Creative Studio avatars (migration 0723) closed contracts. HON's own presenter looks and talking videos, made by ONE
// HQ generation (0253) each with the published operations avatar.create (IMAGE, 1 unit, PORTRAIT) and avatar.video (VIDEO,
// one unit per second) and paid from the HQ creative budget, never a school wallet. Clients never choose the operation,
// units, provider, model or price. Statuses are derived from the generation. No provider identity, model or cost is shown.
import { championsDrift as drift, championsExactKeys as exactKeys, championsIsTimestamp as isTimestamp,
  championsIsUuid as isUuid, championsRecord as record } from './champions-club.js';
import { CREATIVE_AVATAR_OPERATION, CREATIVE_AVATAR_STATUSES, CREATIVE_AVATAR_STYLES, CREATIVE_AVATAR_VIDEO_LIMITS,
  CREATIVE_AVATAR_VIDEO_OPERATION, isCreativeAvatarName, validateCreativeAvatarInput, validateCreativeAvatarVideoInput,
  type CreativeAvatarInput, type CreativeAvatarStatus, type CreativeAvatarStyle, type CreativeAvatarVideoInput } from './creative-studio-avatars.js';
import { CREATIVE_GENERATION_FORMATS, isCreativePrompt, type CreativeGenerationFormat } from './creative-studio.js';
import { HQ_CREATIVE_PROVIDER_STATES, validateHqCreativeGeneration, type HqCreativeGeneration, type HqCreativeProviderState,
  type HqCreativeStatus } from './hq-creative.js';
import type { HqMarketingPerson } from './hq-marketing.js';

export const HQ_CREATIVE_AVATAR_LIMITS = { maxLive: 12, listLimit: 50 } as const;

/** The avatar status HQ sees for its generation's status (a resolved-charged result is a made look). */
export function hqCreativeAvatarStatus(status: HqCreativeStatus): CreativeAvatarStatus {
  switch (status) {
    case 'GENERATING': return 'CREATING';
    case 'SUCCEEDED': case 'RESOLVED_CHARGED': return 'READY';
    case 'UNDER_REVIEW': return 'UNDER_REVIEW';
    default: return 'NOT_CREATED';
  }
}

export type HqCreativeAvatarInput = CreativeAvatarInput;
export type HqCreativeAvatarVideoInput = CreativeAvatarVideoInput;
export const validateHqCreativeAvatarInput = validateCreativeAvatarInput;
export const validateHqCreativeAvatarVideoInput = validateCreativeAvatarVideoInput;

export interface HqCreativeAvatar {
  avatarId: string; name: string; style: CreativeAvatarStyle; description: string; status: CreativeAvatarStatus; createdBy: HqMarketingPerson; createdAt: string;
  generation: HqCreativeGeneration;
}
export interface HqCreativeAvatarVideo {
  videoId: string; avatarId: string; script: string; seconds: number; format: CreativeGenerationFormat; status: CreativeAvatarStatus;
  createdBy: HqMarketingPerson; createdAt: string; generation: HqCreativeGeneration;
}
export interface HqCreativeAvatarRecords { avatars: HqCreativeAvatar[]; videos: HqCreativeAvatarVideo[]; limit: 50 }
export interface HqCreativeAvatarList extends HqCreativeAvatarRecords { provider: HqCreativeProviderState }
export interface HqCreativeAvatarReceipt { avatar: HqCreativeAvatar; replayed: boolean }
export interface HqCreativeAvatarVideoReceipt { video: HqCreativeAvatarVideo; replayed: boolean }

const has = (list: readonly unknown[], v: unknown) => list.includes(v);
function samePerson(a: unknown, b: HqMarketingPerson): void {
  const p = record(a, drift); exactKeys(p, ['principalId', 'displayName'], drift);
  if (p.principalId !== b.principalId || p.displayName !== b.displayName) drift();
}
const isSeconds = (v: unknown) => typeof v === 'number' && Number.isInteger(v) && v >= CREATIVE_AVATAR_VIDEO_LIMITS.minSeconds && v <= CREATIVE_AVATAR_VIDEO_LIMITS.maxSeconds;

export function validateHqCreativeAvatar(value: unknown): HqCreativeAvatar {
  const a = record(value, drift);
  exactKeys(a, ['avatarId', 'name', 'style', 'description', 'status', 'createdBy', 'createdAt', 'generation'], drift);
  if (!isUuid(a.avatarId) || !isCreativeAvatarName(a.name) || !has(CREATIVE_AVATAR_STYLES, a.style) || !isCreativePrompt(a.description)
    || !has(CREATIVE_AVATAR_STATUSES, a.status) || !isTimestamp(a.createdAt)) drift();
  const g = validateHqCreativeGeneration(a.generation);
  samePerson(a.createdBy, g.requestedBy);
  if (g.operationCode !== CREATIVE_AVATAR_OPERATION || g.mediaKind !== 'IMAGE' || g.units !== 1 || g.format !== 'PORTRAIT' || g.campaign !== null
    || g.prompt !== a.description || g.createdAt !== a.createdAt || hqCreativeAvatarStatus(g.status) !== a.status) drift();
  return a as unknown as HqCreativeAvatar;
}
export function validateHqCreativeAvatarVideo(value: unknown): HqCreativeAvatarVideo {
  const v = record(value, drift);
  exactKeys(v, ['videoId', 'avatarId', 'script', 'seconds', 'format', 'status', 'createdBy', 'createdAt', 'generation'], drift);
  if (!isUuid(v.videoId) || !isUuid(v.avatarId) || !isCreativePrompt(v.script) || !isSeconds(v.seconds) || !has(CREATIVE_GENERATION_FORMATS, v.format)
    || !has(CREATIVE_AVATAR_STATUSES, v.status) || !isTimestamp(v.createdAt)) drift();
  const g = validateHqCreativeGeneration(v.generation);
  samePerson(v.createdBy, g.requestedBy);
  if (g.operationCode !== CREATIVE_AVATAR_VIDEO_OPERATION || g.mediaKind !== 'VIDEO' || g.units !== v.seconds || g.format !== v.format || g.campaign !== null
    || g.prompt !== v.script || g.createdAt !== v.createdAt || hqCreativeAvatarStatus(g.status) !== v.status) drift();
  return v as unknown as HqCreativeAvatarVideo;
}
function newestFirst<T extends { createdAt: string }>(list: T[], id: (x: T) => string): void {
  if (new Set(list.map(id)).size !== list.length) drift();
  for (let i = 1; i < list.length; i++) if (Date.parse(list[i - 1]!.createdAt) < Date.parse(list[i]!.createdAt)) drift();
}
function lists(r: Record<string, unknown>): void {
  if (r.limit !== HQ_CREATIVE_AVATAR_LIMITS.listLimit || !Array.isArray(r.avatars) || !Array.isArray(r.videos)
    || r.avatars.length > HQ_CREATIVE_AVATAR_LIMITS.listLimit || r.videos.length > HQ_CREATIVE_AVATAR_LIMITS.listLimit) drift();
  newestFirst((r.avatars as unknown[]).map(validateHqCreativeAvatar), a => a.avatarId);
  newestFirst((r.videos as unknown[]).map(validateHqCreativeAvatarVideo), v => v.videoId);
}
/** The database read (0723). */
export function validateHqCreativeAvatarRecords(value: unknown): HqCreativeAvatarRecords {
  const r = record(value, drift); exactKeys(r, ['avatars', 'videos', 'limit'], drift); lists(r);
  return r as unknown as HqCreativeAvatarRecords;
}
/** The API view: the records plus whether a generation provider is connected (server runtime, never a client choice). */
export function validateHqCreativeAvatarList(value: unknown): HqCreativeAvatarList {
  const r = record(value, drift); exactKeys(r, ['provider', 'avatars', 'videos', 'limit'], drift);
  if (!has(HQ_CREATIVE_PROVIDER_STATES, r.provider)) drift();
  lists(r); return r as unknown as HqCreativeAvatarList;
}
export function validateHqCreativeAvatarReceipt(value: unknown): HqCreativeAvatarReceipt {
  const r = record(value, drift); exactKeys(r, ['avatar', 'replayed'], drift);
  if (typeof r.replayed !== 'boolean') drift();
  validateHqCreativeAvatar(r.avatar); return r as unknown as HqCreativeAvatarReceipt;
}
export function validateHqCreativeAvatarVideoReceipt(value: unknown): HqCreativeAvatarVideoReceipt {
  const r = record(value, drift); exactKeys(r, ['video', 'replayed'], drift);
  if (typeof r.replayed !== 'boolean') drift();
  validateHqCreativeAvatarVideo(r.video); return r as unknown as HqCreativeAvatarVideoReceipt;
}
