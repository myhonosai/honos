import { MERCH_AI_STATUSES, type MerchAiStatus } from './shopify-merch-ai.js';
import { DESIGN_DRAFT_LANGUAGES, DESIGN_DRAFT_REASONS, designDraftWordOk, verifyDesignDraftPrice, type DesignDraftLanguage, type DesignDraftPrice, type DesignDraftReason } from './design-draft.js';

/**
 * Email AI draft (0731, email designer M2). In Email > Send > New blast a school describes the email it wants and Marcus
 * answers with up to three options on the shared AI text proposals (0550): a subject and 1-12 blocks. Marcus never picks a
 * picture, a video or a link: picture and video blocks carry a short note of what to show, a button only its words. A draft
 * changes nothing until a person picks an option, finishes it in the designer and saves it with the ordinary blast save.
 * 2 creative credits each once HQ publishes email.generate (owner decision 2026-12-03); included AI until then.
 */
export const EMAIL_DRAFT_COMMAND = 'email-draft';
export const EMAIL_DRAFT_LIMITS = { inputTokens: 6000, outputTokens: 6000, maxProviderCostMicrounits: 60000, maxResultBytes: 16384, brief: 600, options: 3,
  blocks: 12, subject: 150, draftChars: 15000 } as const;
export const EMAIL_DRAFT_BLOCK_KINDS = ['HEADING', 'TEXT', 'PICTURE', 'VIDEO', 'BUTTON', 'DIVIDER'] as const;
/** Characters, line breaks and whether empty is allowed, per block kind (0731 hon.email_draft_ok). */
export const EMAIL_DRAFT_TEXT = {
  HEADING: { max: 100, lines: 0, empty: false }, TEXT: { max: 600, lines: 8, empty: false }, BUTTON: { max: 60, lines: 0, empty: false },
  PICTURE: { max: 80, lines: 0, empty: true }, VIDEO: { max: 80, lines: 0, empty: true }, DIVIDER: { max: 0, lines: 0, empty: true },
} as const;
export type EmailDraftBlockKind = (typeof EMAIL_DRAFT_BLOCK_KINDS)[number];
export interface EmailDraftBlock { kind: EmailDraftBlockKind; text: string }
export interface EmailDraftOption { subject: string; blocks: EmailDraftBlock[] }
export interface EmailDraft { options: EmailDraftOption[] }
export interface EmailDraftBrief { brief: string; language: DesignDraftLanguage }
export type EmailDraftReason = DesignDraftReason;
export type EmailDraftPrice = DesignDraftPrice;
export const verifyEmailDraftPrice = verifyDesignDraftPrice;
export interface EmailDraftView {
  id: string; status: MerchAiStatus; reason: EmailDraftReason | null; brief: EmailDraftBrief; mine: boolean;
  draft: EmailDraft | null; problems: string[]; createdAt: string; updatedAt: string;
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const exactKeys = (v: Record<string, unknown>, keys: readonly string[]) => Object.keys(v).sort().join(',') === [...keys].sort().join(',');
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const CONTROL = /[\u0001-\u0008\u000b\u000c\u000e-\u001f\u007f]/;
const SECRETISH = /(-----BEGIN|Bearer\s+|\bsk[-_][A-Za-z0-9_-]+|\beyJ[A-Za-z0-9_-]+\.eyJ|(?:api[ _-]?key|password|secret|authorization)\s*[:=])/i;
const MERGE = /\{\{(first_name|last_name|school_name|staff_name)\}\}/g;
const fail = (what: string): never => { throw new Error(`Invalid email draft ${what}.`); };

/** One piece of email text, exactly as 0731 hon.email_draft_text_ok takes it. */
export function emailDraftTextOk(v: unknown, max: number, lines: number, mayBeEmpty = false): v is string {
  return designDraftWordOk(v, max, lines, mayBeEmpty) && !/(\{\{|\}\})/.test(v.replace(MERGE, ''));
}
function blockOk(b: unknown): b is EmailDraftBlock {
  if (!isObject(b) || !exactKeys(b, ['kind', 'text']) || typeof b.kind !== 'string' || !(EMAIL_DRAFT_BLOCK_KINDS as readonly string[]).includes(b.kind)) return false;
  const kind = b.kind as EmailDraftBlockKind, text = b.text;
  if (kind === 'DIVIDER') return text === '';
  const rule = EMAIL_DRAFT_TEXT[kind];
  if (!emailDraftTextOk(text, rule.max, rule.lines, rule.empty)) return false;
  if (kind === 'HEADING') return !/^(# |\[|---$)/.test(text);
  if (kind === 'TEXT') return !/(^|\n)(# |\[|---(\n|$))/.test(text);
  if (kind === 'BUTTON') return !/[[\]]/.test(text);
  return true;
}

/** The brief, exactly as the database takes it (0731 hon.email_draft_brief_ok). */
export function validateEmailDraftBrief(value: unknown): EmailDraftBrief {
  if (!isObject(value) || !exactKeys(value, ['brief', 'language'])) return fail('brief');
  const { brief, language } = value;
  if (typeof brief !== 'string' || brief !== brief.trim()) return fail('brief');
  const n = [...brief].length;
  if (n < 1 || n > EMAIL_DRAFT_LIMITS.brief || CONTROL.test(brief) || SECRETISH.test(brief)) return fail('brief');
  if (typeof language !== 'string' || !(DESIGN_DRAFT_LANGUAGES as readonly string[]).includes(language)) return fail('brief');
  return { brief, language: language as DesignDraftLanguage };
}

/** The closed shape the database stores (0731 hon.email_draft_ok). */
export function validateEmailDraft(value: unknown): EmailDraft {
  if (!isObject(value) || !exactKeys(value, ['options']) || !Array.isArray(value.options) || value.options.length < 1 || value.options.length > EMAIL_DRAFT_LIMITS.options) return fail('draft');
  const options = value.options.map((o: unknown): EmailDraftOption => {
    if (!isObject(o) || !exactKeys(o, ['subject', 'blocks'])) return fail('draft');
    if (!emailDraftTextOk(o.subject, EMAIL_DRAFT_LIMITS.subject, 0)) return fail('draft');
    if (!Array.isArray(o.blocks) || o.blocks.length < 1 || o.blocks.length > EMAIL_DRAFT_LIMITS.blocks || !o.blocks.every(blockOk)) return fail('draft');
    return { subject: o.subject, blocks: o.blocks.map((b: EmailDraftBlock) => ({ kind: b.kind, text: b.text })) };
  });
  // The database measures jsonb text (a space after each colon and comma); compact JSON under 15,000 stays under its 16,384.
  if (JSON.stringify(value).length > EMAIL_DRAFT_LIMITS.draftChars) return fail('draft');
  return { options };
}

/** Tidies what a model commonly gets slightly wrong before validation: padded text, "\r\n", lower-case kinds, a missing
 * divider text. Nothing else is repaired. */
export function normalizeEmailDraftAnswer(value: unknown): unknown {
  if (!isObject(value) || !Array.isArray(value.options)) return value;
  const text = (v: unknown) => typeof v === 'string' ? v.replace(/\r\n?/g, '\n').split('\n').map(l => l.trim()).filter(l => l !== '').join('\n').trim() : v;
  return { ...value, options: value.options.map((o: unknown) => {
    if (!isObject(o)) return o;
    const blocks = Array.isArray(o.blocks) ? o.blocks.map((b: unknown) => {
      if (!isObject(b)) return b;
      const kind = typeof b.kind === 'string' ? b.kind.trim().toUpperCase() : b.kind;
      return { ...b, kind, text: kind === 'DIVIDER' && (b.text === undefined || b.text === null) ? '' : text(b.text) };
    }) : o.blocks;
    return { ...o, subject: text(o.subject), blocks };
  }) };
}

export function verifyEmailDraftView(value: unknown): EmailDraftView {
  if (!isObject(value) || !exactKeys(value, ['id', 'status', 'reason', 'brief', 'mine', 'draft', 'problems', 'createdAt', 'updatedAt'])) return fail('view');
  const v = value;
  if (typeof v.id !== 'string' || !UUID.test(v.id) || typeof v.status !== 'string' || !(MERCH_AI_STATUSES as readonly string[]).includes(v.status)
    || !(v.reason === null || (typeof v.reason === 'string' && (DESIGN_DRAFT_REASONS as readonly string[]).includes(v.reason))) || typeof v.mine !== 'boolean'
    || typeof v.createdAt !== 'string' || !ISO.test(v.createdAt) || typeof v.updatedAt !== 'string' || !ISO.test(v.updatedAt)
    || !Array.isArray(v.problems) || v.problems.some(x => typeof x !== 'string' || x.length < 1 || x.length > 160)) return fail('view');
  const brief = validateEmailDraftBrief(v.brief);
  const open = v.status === 'RESULT_RECORDED' || v.status === 'APPLIED';
  if (!open && v.draft !== null) return fail('view');
  const draft = open ? validateEmailDraft(v.draft) : null;
  return { id: v.id, status: v.status as MerchAiStatus, reason: v.reason as EmailDraftReason | null, brief, mine: v.mine, draft,
    problems: v.problems as string[], createdAt: v.createdAt, updatedAt: v.updatedAt };
}
export function verifyEmailDraftList(value: unknown): EmailDraftView[] {
  if (!Array.isArray(value) || value.length > 5) return fail('list');
  return value.map(verifyEmailDraftView);
}
