// ComposerReplyPreview — preview card shown inside PreviewModal for reporter-reply surface.
//
// C5.5 (slice3 #21)
// Spec: PLAN-21-SUBCHUNKS.md C5.5
// Prototype ref: docs/design/history/feedbackops-prototype/screen-voc.jsx:709-742
//
// Verbatim prototype JSX (lines 709-742, Pack 17 translation):
//
//   function ComposerReplyPreview({ voc, owner, reporter, draftHtml }) {
//     const trimmed = (draftHtml || '').replace(/<[^>]*>/g, '').trim();
//     return (
//       <div className="vstack" style={{ gap: 12 }}>
//         <span className="text-xs muted">Reporter 1:1 답장 화면 미리보기입니다. 공개 타임라인에도 기록됩니다.</span>
//         <div style={{ padding: 14, background: 'var(--color-pitch-black)', borderRadius: 8,
//           boxShadow: 'inset 0 0 0 1px var(--border-subtle)',
//           display: 'flex', flexDirection: 'column', gap: 10 }}>
//           {/* Reporter's original message bubble for context */}
//           <div className="hstack" style={{ gap: 8, alignItems: 'flex-start' }}>
//             <Avatar user={reporter} size="sm" />
//             <div style={{ flex: 1, background: 'var(--surface-card)', padding: 10,
//               borderRadius: 6, fontSize: 'var(--text-sm)' }}>
//               <div className="text-xs muted" style={{ marginBottom: 4 }}>{reporter.name} · {voc.createdAt}</div>
//               {voc.description.slice(0, 140)}{voc.description.length > 140 ? '…' : ''}
//             </div>
//           </div>
//           {/* The owner's reply */}
//           <div className="hstack" style={{ gap: 8, alignItems: 'flex-start' }}>
//             <Avatar user={owner} size="sm" />
//             <div style={{ flex: 1, background: 'rgba(94,106,210,0.12)', padding: 10,
//               borderRadius: 6, fontSize: 'var(--text-sm)' }}>
//               <div className="text-xs muted" style={{ marginBottom: 4 }}>{owner.name} · 방금</div>
//               {trimmed ? (
//                 <div dangerouslySetInnerHTML={{ __html: draftHtml }} />
//               ) : (
//                 <span style={{ fontStyle: 'italic' }}>(메시지 본문이 비어있습니다)</span>
//               )}
//             </div>
//           </div>
//         </div>
//       </div>
//     );
//   }
//
// Pack 17 notes:
//   - No dangerouslySetInnerHTML: render via <RichContentRenderer mode="reporter_visible">
//   - bg-surface-canvas replaces prototype's var(--color-pitch-black)
//   - bg-surface-card for reporter bubble
//   - bg-accent-primary/10 replaces rgba(94,106,210,0.12) (deep-violet @ 12% was the dark-pack
//     aether-blue; in Pack 17 use bg-accent-primary/10 per PROTOTYPE-TO-PACK17 §1 notes)

import { ATTACHMENT_FALLBACK_LABEL } from '../../../../lib/copy/attachments';
import { FeatureTimestamp } from '../../../../components/FeatureTimestamp';
import { type VocDetailEnvelope, isTipTapDocStructurallyEmpty } from '@ap/feature-shared';
import { RichContentRenderer, UserAvatar, personFallbackLabel } from '@ap/ui';
import type { TipTapDoc } from '@ap/ui';
import type { ReactElement } from 'react';

// ── Props ─────────────────────────────────────────────────────────────────────

export interface ComposerReplyPreviewActor {
  id: string;
  display_name: string;
  email?: string;
}

export interface ComposerReplyPreviewProps {
  voc: VocDetailEnvelope;
  owner: ComposerReplyPreviewActor;
  reporter: ComposerReplyPreviewActor;
  /** TipTap doc from the reporter-reply composer draft. Null/empty renders the placeholder. */
  draftDoc: TipTapDoc | null;
}

// ── Component ─────────────────────────────────────────────────────────────────

export function ComposerReplyPreview({
  voc,
  owner,
  reporter,
  draftDoc,
}: ComposerReplyPreviewProps): ReactElement {
  const empty = isTipTapDocStructurallyEmpty(draftDoc);
  const reporterLabel = personFallbackLabel({
    id: reporter.id,
    displayName: reporter.display_name,
    email: reporter.email,
    unavailableText: '',
  });
  const ownerLabel = personFallbackLabel({
    id: owner.id,
    displayName: owner.display_name,
    email: owner.email,
    unavailableText: '',
  });

  // Derive a short text excerpt from the description for the reporter bubble.
  // Prototype: voc.description.slice(0, 140) + '…' — we use voc.title as fallback
  // since description_rich_content is a TipTapDoc not a plain string.
  const descExcerpt = voc.title ?? '';

  return (
    <div className="flex flex-col gap-3">
      {/* Disclaimer */}
      <span className="text-xs text-text-muted">
        신고자 1:1 답장 화면 미리보기입니다. 신고자와 담당자에게만 보입니다.
      </span>

      {/* Preview card — prototype: padding 14, bg pitch-black, inset border */}
      <div className="flex flex-col gap-2.5 rounded-lg bg-surface-canvas border border-border-subtle p-3.5">
        {/* Reporter's original message bubble */}
        <div className="flex items-start gap-2">
          <UserAvatar
            user={reporterLabel ? { display_name: reporterLabel } : null}
            size="sm"
            decorative
          />
          <div className="flex-1 min-w-0 bg-surface-card rounded-md p-2.5 text-sm">
            <div className="text-xs text-text-muted mb-1">
              {reporterLabel || personFallbackLabel({})} · <FeatureTimestamp at={voc.created_at} notation="summary" />
            </div>
            <span className="text-text-secondary">
              {descExcerpt.length > 140 ? `${descExcerpt.slice(0, 140)}…` : descExcerpt}
            </span>
          </div>
        </div>

        {/* Owner's reply bubble — bg-accent-primary/10 per §1 notes */}
        <div className="flex items-start gap-2">
          <UserAvatar
            user={ownerLabel ? { display_name: ownerLabel } : null}
            size="sm"
            decorative
          />
          <div className="flex-1 min-w-0 bg-accent-primary/10 rounded-md p-2.5 text-sm">
            <div className="text-xs text-text-muted mb-1">
              {ownerLabel || personFallbackLabel({})} · 방금
            </div>
            {empty || draftDoc == null ? (
              <span className="text-text-muted italic">(메시지 본문이 비어있습니다)</span>
            ) : (
              <RichContentRenderer
                doc={draftDoc}
                mode="reporter_visible"
                surface="reporter-reply"
                size="sm"
                attachmentFallbackLabel={ATTACHMENT_FALLBACK_LABEL}
              />
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
