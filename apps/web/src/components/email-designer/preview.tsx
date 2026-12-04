import React from 'react';
import type { EmailBlock, SchoolMediaAsset } from '@hon/contracts';
import type { EmailDesignerCopy } from './copy';
import styles from './email-designer.module.css';

/**
 * How the email will look: the same blocks the email adapter turns into HTML (apps/api/src/communication/delivery/
 * email-pictures.ts), on a white 600 pixel page. Links are shown, never followed, from here. A picture or video not chosen
 * yet shows as a dashed placeholder (with Marcus's note, when he wrote one); it is never part of the saved email.
 */
export function EmailPreview({ c, subject, blocks, assets }: { c: EmailDesignerCopy; subject: string; blocks: readonly (EmailBlock & { note?: string })[];
  assets: ReadonlyMap<string, SchoolMediaAsset> }): React.ReactElement {
  return <div className={styles.preview} data-testid="email-preview">
    <div className={styles.subject}><span>{c.subjectPreview}</span> <strong>{subject.trim() || c.noSubject}</strong></div>
    <div className={styles.paper}>
      {blocks.map((b, i) => {
        switch (b.kind) {
          case 'HEADING': return <h2 key={i} className={styles.pHeading}>{b.text}</h2>;
          case 'TEXT': return <p key={i} className={styles.pText}>{b.text}</p>;
          case 'DIVIDER': return <hr key={i} className={styles.pRule}/>;
          case 'BUTTON': return <p key={i} className={styles.pButtonRow}><span className={styles.pButton} title={b.url} data-preview-button="">{b.label}</span></p>;
          case 'PICTURE': case 'VIDEO': {
            if (!b.assetId) return <figure key={i} className={styles.pPending} data-preview-placeholder={b.kind}>
              <span>{b.kind === 'VIDEO' ? `▶ ${c.ai.pendingVideo}` : c.ai.pendingPicture}</span>{b.note ? <small>{b.note}</small> : null}
            </figure>;
            const a = assets.get(b.assetId);
            if (!a?.linkToken) return null;
            const src = b.kind === 'VIDEO' ? `/m/${a.linkToken}/poster` : `/m/${a.linkToken}`;
            return <figure key={i} className={styles.pMedia} data-preview-media={b.kind}>
              <img src={src} alt={a.title} referrerPolicy="no-referrer" loading="lazy"/>
              {b.kind === 'VIDEO' ? <figcaption>▶ {a.title}</figcaption> : null}
            </figure>;
          }
        }
      })}
    </div>
  </div>;
}
