// PublicVocDetail — one VOC as the public projection shows it (ADR-0110 decision 3): title, status at its stage,
// description and the public updates with attachments. It renders `PublicVocView` and nothing else; reporter replies,
// internal comments and operator fields are not in that object, so there is nothing here to hide.
// Mount it with the VOC ID as key: the reading order is decided once per opening.

import { ATTACHMENT_FALLBACK_LABEL } from '../../../../lib/copy/attachments';
import { FeatureTimestamp } from '../../../../components/FeatureTimestamp';
import type { PublicVocEntry, PublicVocView } from '@ap/feature-shared';
import { PanelSectionTitle, RichContentRenderer, type TipTapDoc } from '@ap/ui';
import type * as React from 'react';
import { AttachmentChipList } from '../detail/AttachmentChip';
import { EntryList } from '../detail/ConversationEntries';
import { ReaderVocLayout, type ReaderVocVariant, useReadingOrder } from '../detail/ReaderVocLayout';
import type { RereadFailure } from '../detail/RereadFailedNotice';

export interface PublicVocDetailProps {
  voc: PublicVocView;
  variant?: ReaderVocVariant;
  /** Actions of the page, drawn in the header line. */
  actions?: React.ReactNode;
  /** A re-read of `voc` that failed: said above the content, which stays. */
  failure?: RereadFailure | null;
}

export function PublicVocDetail({ voc, variant = 'page', actions, failure = null }: PublicVocDetailProps): React.ReactElement {
  const order = useReadingOrder(voc.entries);
  return (
    <ReaderVocLayout
      testId="public-voc-detail"
      voc={voc}
      systemName={voc.managed_system.name}
      variant={variant}
      actions={actions}
      failure={failure}
      order={order}
      conversation={
        <>
          <PanelSectionTitle>담당자 답변</PanelSectionTitle>
          {voc.entries.length === 0 ? (
            <p className="text-sm text-text-muted">아직 답변이 없습니다.</p>
          ) : (
            <EntryList
              // GET /vocs/public/:id answers oldest first; EntryList expects newest first.
              inline={[...voc.entries].reverse()}
              order={order}
              listClassName="flex flex-col gap-3"
              renderEntry={(entry) => <PublicAnswer entry={entry} />}
            />
          )}
        </>
      }
    />
  );
}

function PublicAnswer({ entry }: { entry: PublicVocEntry }): React.ReactElement {
  return (
    <li
      tabIndex={-1}
      className="rounded-md bg-surface-card-elevated p-4 text-sm text-text-secondary outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-focus-ring"
    >
      <p className="mb-2 text-xs text-text-muted"><FeatureTimestamp at={entry.created_at} notation="feed" /></p>
      <RichContentRenderer doc={entry.body_rich_content as TipTapDoc} mode="reporter_visible" surface="public-update"
        attachments={entry.attachments} attachmentFallbackLabel={ATTACHMENT_FALLBACK_LABEL} />
      <AttachmentChipList attachments={entry.attachments} />
    </li>
  );
}
