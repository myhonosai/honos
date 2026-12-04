// HQ Creative Studio digital twins (migration 0724) closed contracts. An HQ marketing staff member saves THEIR OWN photo and
// voice recording once, after signing the likeness + voice consent below (owner decisions 2026-11-30 and 2026-12-02). Later
// pieces speak typed scripts in that copied voice. The database ties the consent, the photo and the voice to the signed-in
// person: there is no subject field. The person (or an HQ marketing manager) can delete it at any time, which erases both.
import { championsDrift as drift, championsExactKeys as exactKeys, championsIsTimestamp as isTimestamp,
  championsIsUuid as isUuid, championsRecord as record } from './champions-club.js';
import { CREATIVE_PHOTO_CONTENT_TYPES, creativePhotoBase64Bytes, isCreativeAvatarName, isCreativePhotoSignature,
  type CreativePhotoContentType } from './creative-studio-avatars.js';
import { isCreativePrompt } from './creative-studio.js';
import type { HqMarketingPerson } from './hq-marketing.js';

export const HQ_CREATIVE_TWIN_CONSENT_VERSION = 'HON-LIKENESS-VOICE-2026-12';
export const HQ_CREATIVE_TWIN_STATUSES = ['ACTIVE', 'WITHDRAWN', 'INACTIVE'] as const;
export type HqCreativeTwinStatus = typeof HQ_CREATIVE_TWIN_STATUSES[number];
export const HQ_CREATIVE_TWIN_WITHDRAWN_REASONS = ['DELETED_BY_SUBJECT', 'DELETED_BY_HQ', 'REPLACED'] as const;
export type HqCreativeTwinWithdrawnReason = typeof HQ_CREATIVE_TWIN_WITHDRAWN_REASONS[number];
export const HQ_CREATIVE_TWIN_MEDIA_KINDS = ['PHOTO', 'VOICE'] as const;
export type HqCreativeTwinMediaKind = typeof HQ_CREATIVE_TWIN_MEDIA_KINDS[number];
/**
 * Limits shared by the database (0724), the API and the web recorder. One save (photo + voice as base64 JSON) fits the API's
 * 2 MB JSON limit. The recorder makes 16 kHz mono 16-bit WAV, so 900 KiB is about 28 seconds.
 */
export const HQ_CREATIVE_TWIN_LIMITS = {
  photoMinBytes: 64, photoMaxBytes: 524_288, voiceMinBytes: 16_384, voiceMaxBytes: 921_600, recordSeconds: 25, listLimit: 50,
} as const;

/** What the person signs: four attestations, their typed name and a name for the twin, with one photo and one recording. */
export interface HqCreativeTwinInput {
  consentVersion: typeof HQ_CREATIVE_TWIN_CONSENT_VERSION; ownLikeness: true; ownVoice: true; adult: true; marketingUse: true;
  signatureName: string; name: string; photoContentType: CreativePhotoContentType;
  /** The words read aloud in the recording (helps the voice copy). */
  voiceTranscript: string;
  /** Base64 bytes (no data: prefix). */
  photo: string; voice: string;
}
export interface HqCreativeTwin {
  twinId: string; name: string; mine: boolean; person: HqMarketingPerson; signatureName: string; consentVersion: string;
  photoContentType: CreativePhotoContentType; photoByteSize: number; voiceByteSize: number; voiceTranscript: string;
  status: HqCreativeTwinStatus; withdrawnReason: HqCreativeTwinWithdrawnReason | null; withdrawnAt: string | null; createdAt: string;
}
export interface HqCreativeTwinRecords { twins: HqCreativeTwin[]; canManage: boolean; limit: 50 }
export interface HqCreativeTwinReceipt { twin: HqCreativeTwin; replayed: boolean }
export interface HqCreativeTwinDeleted { twin: HqCreativeTwin }
export interface HqCreativeTwinMedia { twinId: string; kind: HqCreativeTwinMediaKind; contentType: string; data: string }

const invalid = (): never => { throw new Error('INVALID_SAAS_INPUT'); };
const has = (list: readonly unknown[], v: unknown) => list.includes(v);
const L = HQ_CREATIVE_TWIN_LIMITS;
const within = (n: unknown, min: number, max: number) => Number.isInteger(n) && (n as number) >= min && (n as number) <= max;

/** The voice must be a RIFF/WAVE file (checked again by the database). */
export function isHqCreativeTwinWav(bytes: Uint8Array): boolean {
  const tag = (at: number) => String.fromCharCode(...bytes.subarray(at, at + 4));
  return bytes.length >= 12 && tag(0) === 'RIFF' && tag(8) === 'WAVE';
}

export function validateHqCreativeTwinInput(value: unknown): HqCreativeTwinInput {
  const input = record(value, invalid);
  exactKeys(input, ['consentVersion', 'ownLikeness', 'ownVoice', 'adult', 'marketingUse', 'signatureName', 'name', 'photoContentType',
    'voiceTranscript', 'photo', 'voice'], invalid);
  if (input.consentVersion !== HQ_CREATIVE_TWIN_CONSENT_VERSION || input.ownLikeness !== true || input.ownVoice !== true || input.adult !== true
    || input.marketingUse !== true || !isCreativePhotoSignature(input.signatureName) || !isCreativeAvatarName(input.name)
    || !has(CREATIVE_PHOTO_CONTENT_TYPES, input.photoContentType) || !isCreativePrompt(input.voiceTranscript)
    || !within(creativePhotoBase64Bytes(input.photo), L.photoMinBytes, L.photoMaxBytes)
    || !within(creativePhotoBase64Bytes(input.voice), L.voiceMinBytes, L.voiceMaxBytes)) invalid();
  return { consentVersion: HQ_CREATIVE_TWIN_CONSENT_VERSION, ownLikeness: true, ownVoice: true, adult: true, marketingUse: true,
    signatureName: input.signatureName as string, name: input.name as string, photoContentType: input.photoContentType as CreativePhotoContentType,
    voiceTranscript: input.voiceTranscript as string, photo: input.photo as string, voice: input.voice as string };
}

function person(value: unknown): void {
  const p = record(value, drift); exactKeys(p, ['principalId', 'displayName'], drift);
  if (!isUuid(p.principalId) || typeof p.displayName !== 'string' || p.displayName.length < 1 || p.displayName.length > 120) drift();
}
export function validateHqCreativeTwin(value: unknown): HqCreativeTwin {
  const t = record(value, drift);
  exactKeys(t, ['twinId', 'name', 'mine', 'person', 'signatureName', 'consentVersion', 'photoContentType', 'photoByteSize', 'voiceByteSize',
    'voiceTranscript', 'status', 'withdrawnReason', 'withdrawnAt', 'createdAt'], drift);
  person(t.person);
  if (!isUuid(t.twinId) || !isCreativeAvatarName(t.name) || typeof t.mine !== 'boolean' || !isCreativePhotoSignature(t.signatureName)
    || t.consentVersion !== HQ_CREATIVE_TWIN_CONSENT_VERSION || !has(CREATIVE_PHOTO_CONTENT_TYPES, t.photoContentType)
    || !within(t.photoByteSize, L.photoMinBytes, L.photoMaxBytes) || !within(t.voiceByteSize, L.voiceMinBytes, L.voiceMaxBytes)
    || !isCreativePrompt(t.voiceTranscript) || !has(HQ_CREATIVE_TWIN_STATUSES, t.status) || !isTimestamp(t.createdAt)) drift();
  if (t.withdrawnReason !== null ? !has(HQ_CREATIVE_TWIN_WITHDRAWN_REASONS, t.withdrawnReason) || !isTimestamp(t.withdrawnAt) || t.status !== 'WITHDRAWN'
    : t.withdrawnAt !== null) drift();
  return t as unknown as HqCreativeTwin;
}
export function validateHqCreativeTwinRecords(value: unknown): HqCreativeTwinRecords {
  const r = record(value, drift); exactKeys(r, ['twins', 'canManage', 'limit'], drift);
  if (r.limit !== L.listLimit || typeof r.canManage !== 'boolean' || !Array.isArray(r.twins) || r.twins.length > L.listLimit) drift();
  const list = (r.twins as unknown[]).map(validateHqCreativeTwin);
  if (new Set(list.map(t => t.twinId)).size !== list.length) drift();
  for (let i = 1; i < list.length; i++) if (Date.parse(list[i - 1]!.createdAt) < Date.parse(list[i]!.createdAt)) drift();
  return r as unknown as HqCreativeTwinRecords;
}
export function validateHqCreativeTwinReceipt(value: unknown): HqCreativeTwinReceipt {
  const r = record(value, drift); exactKeys(r, ['twin', 'replayed'], drift);
  if (typeof r.replayed !== 'boolean' || validateHqCreativeTwin(r.twin).mine !== true) drift();
  return r as unknown as HqCreativeTwinReceipt;
}
export function validateHqCreativeTwinDeleted(value: unknown): HqCreativeTwinDeleted {
  const r = record(value, drift); exactKeys(r, ['twin'], drift);
  if (validateHqCreativeTwin(r.twin).status !== 'WITHDRAWN') drift();
  return r as unknown as HqCreativeTwinDeleted;
}
export function validateHqCreativeTwinMedia(value: unknown): HqCreativeTwinMedia {
  const r = record(value, drift); exactKeys(r, ['twinId', 'kind', 'contentType', 'data'], drift);
  const size = creativePhotoBase64Bytes(r.data);
  if (!isUuid(r.twinId)) drift();
  if (r.kind === 'PHOTO') { if (!has(CREATIVE_PHOTO_CONTENT_TYPES, r.contentType) || !within(size, L.photoMinBytes, L.photoMaxBytes)) drift(); }
  else if (r.kind === 'VOICE') { if (r.contentType !== 'audio/wav' || !within(size, L.voiceMinBytes, L.voiceMaxBytes)) drift(); }
  else drift();
  return r as unknown as HqCreativeTwinMedia;
}
