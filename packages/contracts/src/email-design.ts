/**
 * AI email designer, M1 (owner request, David 2026-12-03: "email designer but in email section ... designed with ai first").
 * A designed email is still the ordinary email body text (0621 blast body, 0653 picture lines, 0654 video lines), so every
 * existing check, history view and template keeps working. Three more whole-line forms carry the design:
 *
 *   # Heading text          a heading (1-100 characters after "# ")
 *   [Label](https://...)    a button (label 1-60 characters, an https link of at most 500 characters)
 *   ---                     a divider
 *
 * Any other line is text; blank lines separate text blocks. The email adapter turns these lines into HTML
 * (apps/api/src/communication/delivery/email-pictures.ts) and the browser editor reads and writes them with
 * parseEmailBlocks / serializeEmailBlocks. Spec: /mnt/project-files/email-designer/SPEC.md.
 */
export type EmailBlock =
  | Readonly<{ kind: 'HEADING'; text: string }>
  | Readonly<{ kind: 'TEXT'; text: string }>
  | Readonly<{ kind: 'PICTURE'; assetId: string }>
  | Readonly<{ kind: 'VIDEO'; assetId: string }>
  | Readonly<{ kind: 'BUTTON'; label: string; url: string }>
  | Readonly<{ kind: 'DIVIDER' }>;
export type EmailBlockKind = EmailBlock['kind'];
export const EMAIL_BLOCK_KINDS = ['HEADING', 'TEXT', 'PICTURE', 'VIDEO', 'BUTTON', 'DIVIDER'] as const satisfies readonly EmailBlockKind[];
export const EMAIL_DESIGN_LIMITS = { heading: 100, buttonLabel: 60, buttonUrl: 500 } as const;

export const EMAIL_HEADING_LINE = /^# (\S(?:.{0,98}\S)?)$/;
export const EMAIL_BUTTON_LINE = /^\[([^[\]\s](?:[^[\]]{0,58}[^[\]\s])?)\]\((https:\/\/[^\s()<>"'`\\]{1,492})\)$/;
export const EMAIL_DIVIDER_LINE = /^---$/;
const MEDIA_LINE = /^\{\{(picture|video):([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\}\}$/;

/** True when the line is one of the design forms (heading, button or divider). */
export function isEmailDesignLine(line: string): boolean {
  return EMAIL_HEADING_LINE.test(line) || EMAIL_BUTTON_LINE.test(line) || EMAIL_DIVIDER_LINE.test(line);
}
/** True when a body holds at least one design line, so it is sent with an HTML part. */
export function emailBodyHasDesign(body: string): boolean {
  return body.replace(/\r\n?/g, '\n').split('\n').some(isEmailDesignLine);
}
/** The https link of a button, or null when the text is not one a button may hold. */
export function emailButtonUrl(value: string): string | null {
  const url = value.trim();
  return EMAIL_BUTTON_LINE.test(`[x](${url})`) ? url : null;
}

/** A body as blocks. Whole-line forms become their block; runs of other lines become one text block. */
export function parseEmailBlocks(body: string): EmailBlock[] {
  const blocks: EmailBlock[] = [];
  let text: string[] = [];
  const flush = () => { if (text.length) { blocks.push({ kind: 'TEXT', text: text.join('\n') }); text = []; } };
  for (const line of body.replace(/\r\n?/g, '\n').split('\n')) {
    const heading = EMAIL_HEADING_LINE.exec(line), button = EMAIL_BUTTON_LINE.exec(line), media = MEDIA_LINE.exec(line);
    if (heading) { flush(); blocks.push({ kind: 'HEADING', text: heading[1]! }); }
    else if (button) { flush(); blocks.push({ kind: 'BUTTON', label: button[1]!, url: button[2]! }); }
    else if (EMAIL_DIVIDER_LINE.test(line)) { flush(); blocks.push({ kind: 'DIVIDER' }); }
    else if (media) { flush(); blocks.push(media[1] === 'video' ? { kind: 'VIDEO', assetId: media[2]! } : { kind: 'PICTURE', assetId: media[2]! }); }
    else if (line.trim() === '') flush();
    else text.push(line);
  }
  flush();
  return blocks;
}

const oneLine = (value: string) => value.replace(/[\r\n\t]+/g, ' ').replace(/ {2,}/g, ' ').trim();

/**
 * Blocks as body text, one blank line between blocks. Empty blocks are left out. A heading or button that would not read back
 * as itself (too long, or a button without an https link) is written as plain text, so the body never changes meaning when
 * reopened. A text line that happens to read as a design line is written unchanged and becomes that block when reopened.
 */
export function serializeEmailBlocks(blocks: readonly EmailBlock[]): string {
  const out: string[] = [];
  for (const block of blocks) {
    switch (block.kind) {
      case 'HEADING': {
        const text = oneLine(block.text).slice(0, EMAIL_DESIGN_LIMITS.heading).trim();
        if (text) out.push(`# ${text}`);
        break;
      }
      case 'TEXT': {
        const lines = block.text.replace(/\r\n?/g, '\n').split('\n').map(l => l.replace(/\s+$/, '')).filter(l => l.trim() !== '');
        if (lines.length) out.push(lines.join('\n'));
        break;
      }
      case 'PICTURE': out.push(`{{picture:${block.assetId.toLowerCase()}}}`); break;
      case 'VIDEO': out.push(`{{video:${block.assetId.toLowerCase()}}}`); break;
      case 'BUTTON': {
        const label = oneLine(block.label).replace(/[[\]]/g, '').slice(0, EMAIL_DESIGN_LIMITS.buttonLabel).trim();
        const url = emailButtonUrl(block.url);
        if (label && url) out.push(`[${label}](${url})`);
        else if (label || block.url.trim()) out.push(oneLine([label, block.url.trim()].filter(Boolean).join(': ')));
        break;
      }
      case 'DIVIDER': out.push('---'); break;
    }
  }
  return out.join('\n\n');
}

