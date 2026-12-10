import {
  CREATIVE_DESIGN_MAX_SLIDES, creativeDesignNameOk, validateAddCreativeDesignPhotoInput, validateCreativeDesignDocument,
  type CreativeDesignDocument, type CreativeDesignPhotoType,
} from './creative-designs.js';

/**
 * 0779 slide show S2: the lobby TV link. A school makes one unguessable, revocable, read-only link per slide deck; the TV
 * page (/tv/<token>) loops the deck full screen with no login. Commands are human-only and same-origin; the public read is
 * named by the token alone.
 */
export const DESIGN_TV_COMMAND = 'creative.design.tv';
export const DESIGN_TV_ACTIONS = ['NEW', 'SECONDS', 'OFF'] as const;
export type DesignTvAction = (typeof DESIGN_TV_ACTIONS)[number];
export const DESIGN_TV_SECONDS = { min: 5, max: 60, default: 10 } as const;
export const DESIGN_TV_TOKEN = /^[A-Za-z0-9_-]{43}$/;
/** How often the TV page asks again, so an edit shows up and a turned-off link goes dark. */
export const DESIGN_TV_REFRESH_SECONDS = 120;

export interface DesignTvLink { linkId: string; token: string; secondsPerSlide: number; createdAt: string }
export interface DesignTvState { designId: string; link: DesignTvLink | null }
export interface DesignTvReceipt { state: DesignTvState; replayed: boolean }
export interface SetDesignTvInput { designId: string; action: DesignTvAction; secondsPerSlide: number | null }
export interface DesignTvShow { schoolName: string; name: string; version: number; secondsPerSlide: number; document: CreativeDesignDocument }
export interface DesignTvPhoto { mediaType: CreativeDesignPhotoType; data: string }

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/;

function invalid(): never { throw new Error('Invalid design TV data.'); }
function record(value: unknown, keys: readonly string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid();
  const row = value as Record<string, unknown>;
  const own = Object.keys(row);
  if (own.length !== keys.length || own.some(key => !keys.includes(key))) invalid();
  return row;
}
function uuid(value: unknown): string { if (typeof value !== 'string' || !UUID.test(value)) invalid(); return value; }
export function designTvSecondsOk(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= DESIGN_TV_SECONDS.min && value <= DESIGN_TV_SECONDS.max;
}
function seconds(value: unknown): number { if (!designTvSecondsOk(value)) invalid(); return value; }
function text(value: unknown, max: number): string {
  if (typeof value !== 'string' || value.length < 1 || [...value].length > max || CONTROL.test(value)) invalid();
  return value;
}

/** NEW and SECONDS carry 5-60 seconds; OFF carries null. Every key is required. */
export function validateSetDesignTvInput(value: unknown): SetDesignTvInput {
  const row = record(value, ['designId', 'action', 'secondsPerSlide']);
  const designId = uuid(row.designId);
  if (typeof row.action !== 'string' || !(DESIGN_TV_ACTIONS as readonly string[]).includes(row.action)) invalid();
  const action = row.action as DesignTvAction;
  if (action === 'OFF') { if (row.secondsPerSlide !== null) invalid(); return { designId, action, secondsPerSlide: null }; }
  return { designId, action, secondsPerSlide: seconds(row.secondsPerSlide) };
}

function link(value: unknown): DesignTvLink {
  const row = record(value, ['linkId', 'token', 'secondsPerSlide', 'createdAt']);
  if (typeof row.token !== 'string' || !DESIGN_TV_TOKEN.test(row.token)) invalid();
  if (typeof row.createdAt !== 'string' || !INSTANT.test(row.createdAt) || new Date(row.createdAt).toISOString() !== row.createdAt) invalid();
  return { linkId: uuid(row.linkId), token: row.token, secondsPerSlide: seconds(row.secondsPerSlide), createdAt: row.createdAt };
}

export function verifyDesignTvState(value: unknown, designId: string): DesignTvState {
  const row = record(value, ['designId', 'link']);
  if (uuid(row.designId) !== designId) invalid();
  return { designId, link: row.link === null ? null : link(row.link) };
}

/** A command answer must match what was asked: OFF leaves no link, NEW and SECONDS leave one with the asked seconds. */
export function verifyDesignTvReceipt(value: unknown, input: SetDesignTvInput): DesignTvReceipt {
  const row = record(value, ['result', 'replayed']);
  if (typeof row.replayed !== 'boolean') invalid();
  const state = verifyDesignTvState(row.result, input.designId);
  if (input.action === 'OFF' ? state.link !== null : state.link?.secondsPerSlide !== input.secondsPerSlide) invalid();
  return { state, replayed: row.replayed };
}

/** The public TV answer: a 1-20 slide deck and only the names the screen shows. */
export function verifyDesignTvShow(value: unknown): DesignTvShow {
  const row = record(value, ['schoolName', 'name', 'version', 'secondsPerSlide', 'document']);
  if (typeof row.version !== 'number' || !Number.isInteger(row.version) || row.version < 1 || row.version > 999_999_999) invalid();
  const document = validateCreativeDesignDocument(row.document, 'SLIDES_16_9');
  if (document.pages.length < 1 || document.pages.length > CREATIVE_DESIGN_MAX_SLIDES) invalid();
  return { schoolName: text(row.schoolName, 200), name: creativeDesignNameOk(row.name) ? row.name : invalid(), version: row.version, secondsPerSlide: seconds(row.secondsPerSlide), document };
}

export function verifyDesignTvPhoto(value: unknown): DesignTvPhoto {
  const row = record(value, ['mediaType', 'data']);
  return validateAddCreativeDesignPhotoInput({ mediaType: row.mediaType, data: row.data });
}
