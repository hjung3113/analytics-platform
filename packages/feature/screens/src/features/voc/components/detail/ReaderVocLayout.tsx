// ReaderVocLayout — what a reader's VOC detail looks like, own (ReporterVocDetail) or someone else's (PublicVocDetail):
// header, body and the order of the parts, plus the states before there is a detail.

import { isTipTapDocStructurallyEmpty, type LinkedAttachment } from '@ap/feature-shared';
import { EmptyState, PanelSectionTitle, PanelTitleBlock, RichContentRenderer, SkeletonBlocks, type TipTapDoc, useDetachFocusFallback } from '@ap/ui';
import * as React from 'react';
import { FeatureTimestamp } from '../../../../components/FeatureTimestamp';
import { apiHref } from '../../../../lib/api/client';
import { apiPath, isApiPathId } from '../../../../lib/api/path';
import { ATTACHMENT_FALLBACK_LABEL } from '../../../../lib/copy/attachments';
import { VOC_DETAIL_BODY_EMPTY_LABEL, VOC_DETAIL_BODY_LABEL } from '../../../../lib/copy/voc';
import { ManagedSystemPill, type ReporterFacingStatusEnum } from '../../../../ui/index';
import { AttachmentChipList } from './AttachmentChip';
import { type ReadingOrder, readingOrderOf } from './ConversationEntries';
import { ReadAgainButton, type RereadFailure, RereadFailedNotice } from './RereadFailedNotice';
import { VocStageLine } from './VocStageLine';

/** `embedded` owns one pane inset and uses a flat body; `page` keeps its full-page frame and boxed body. */
export type ReaderVocVariant = 'page' | 'embedded';

const DETAIL_LAYER_SELECTOR = '[data-radix-popper-content-wrapper], [role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]';

function openDetailOverlayLayers(): readonly HTMLElement[] {
  return Array.from(document.querySelectorAll<HTMLElement>(DETAIL_LAYER_SELECTOR));
}

function canTakeFocus(target: HTMLElement | null | undefined): target is HTMLElement {
  return target?.isConnected === true && getComputedStyle(target).display !== 'none';
}

/**
 * Watches one rendered state of a VOC reader detail (`VocReadingPane` or `ReporterVocDetail`) through `useDetachFocusFallback`.
 * The page that swaps one VOC for another uses it too: only the component that renders in the removing commit can act.
 * When that state unmounts while holding focus (or while a portaled layer it opened holds focus) and nothing else claims focus
 * in the same commit, moves focus to the nearest visible focusable detail region (`[tabindex="-1"]`), or to
 * `whenHidden` when that region is no longer shown.
 */
export function useReaderDetailFocusFallback(whenHidden?: React.RefObject<HTMLElement | null>): (node: HTMLElement | null) => void {
  const regionRef = React.useRef<HTMLElement | null>(null);
  const watch = useDetachFocusFallback(() => {
    const target = [regionRef.current, whenHidden?.current].find(canTakeFocus);
    target?.focus({ preventScroll: true });
  }, openDetailOverlayLayers);
  return React.useCallback(
    (node: HTMLElement | null) => {
      if (node) regionRef.current = node.parentElement?.closest<HTMLElement>('[tabindex="-1"]') ?? null;
      watch(node);
    },
    [watch],
  );
}

/**
 * The order of a reader's detail, decided from the entries it opens with and kept while it stays mounted: an answer
 * that arrives by a refetch must not move the field the reader is typing in. Mount the caller with the VOC ID as key.
 */
export function useReadingOrder(entries: Parameters<typeof readingOrderOf>[0]): ReadingOrder {
  const [order] = React.useState(() => readingOrderOf(entries));
  return order;
}

export interface ReaderVocLayoutProps {
  voc: {
    display_id: string;
    title: string;
    reporter_facing_status: ReporterFacingStatusEnum;
    created_at: string;
    updated_at: string;
    description_rich_content?: unknown;
    attachments: ReadonlyArray<Pick<LinkedAttachment, 'id' | 'name' | 'size_bytes' | 'mime_type'>>;
  };
  systemName?: string | undefined;
  /** Actions of the page, at the right end of the header line. */
  actions?: React.ReactNode;
  /** A re-read behind this detail that failed: said above the content, which stays (#4757). */
  failure?: RereadFailure | null;
  variant: ReaderVocVariant;
  order: ReadingOrder;
  /** Heading, entries and, for the own VOC, the reply field. */
  conversation: React.ReactNode;
  /** Linked sections, always last. */
  children?: React.ReactNode;
  testId: string;
}

export function ReaderVocLayout({
  voc,
  systemName,
  actions,
  failure = null,
  variant,
  order,
  conversation,
  children,
  testId,
}: ReaderVocLayoutProps): React.ReactElement {
  const embedded = variant === 'embedded';
  const root = React.useRef<HTMLDivElement>(null);
  const body = (
    <section>
      <PanelSectionTitle>{VOC_DETAIL_BODY_LABEL}</PanelSectionTitle>
      <div
        className={
          embedded
            ? 'text-sm text-text-secondary leading-relaxed'
            : 'rounded-md bg-surface-card-elevated p-4 text-sm text-text-secondary leading-relaxed'
        }
      >
        {isTipTapDocStructurallyEmpty(voc.description_rich_content) ? (
          <p className="text-text-muted">{VOC_DETAIL_BODY_EMPTY_LABEL}</p>
        ) : (
          <RichContentRenderer
            doc={voc.description_rich_content as TipTapDoc}
            mode="reporter_visible"
            surface="voc-description"
            attachments={voc.attachments}
            attachmentFallbackLabel={ATTACHMENT_FALLBACK_LABEL}
            resolveAttachmentUrl={(id) => (isApiPathId(id) ? apiHref(apiPath`/attachments/${id}/download`) : null)}
          />
        )}
      </div>
      <AttachmentChipList attachments={voc.attachments} />
    </section>
  );
  return (
    <div
      ref={root}
      tabIndex={-1}
      className={embedded ? 'flex flex-col p-4 outline-hidden' : 'flex flex-col px-6 pt-7 pb-16 outline-hidden'}
      data-testid={testId}
    >
      {failure ? <RereadFailedNotice failure={failure} detailRef={root} surface={embedded ? 'card' : 'canvas'} /> : null}
      <PanelTitleBlock title={voc.title} inset="none" className="mb-1 min-w-0 wrap-anywhere" />
      <div className="flex items-start gap-4 text-xs text-text-muted">
        {/* Half of the line at least: in a narrow pane the actions wrap at their end of it, not onto a line of their own. */}
        <div className="flex min-w-1/2 flex-1 flex-wrap items-center gap-x-3 gap-y-1">
          <span className="font-mono">{voc.display_id}</span>
          {systemName !== undefined && <ManagedSystemPill name={systemName} className="max-w-full min-w-0 wrap-anywhere" />}
          <VocStageLine status={voc.reporter_facing_status} />
        </div>
        {actions}
      </div>
      <dl className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-text-muted">
        <div className="flex gap-1">
          <dt>접수</dt>
          <dd><FeatureTimestamp at={voc.created_at} notation="summary" /></dd>
        </div>
        <div className="flex gap-1">
          <dt>최근 변경</dt>
          <dd><FeatureTimestamp at={voc.updated_at} notation="summary" /></dd>
        </div>
      </dl>
      <div className="mt-8 flex flex-col gap-8">
        {order === 'newest-first' && body}
        <section>{conversation}</section>
        {order === 'answer-first' && body}
      </div>
      {children}
    </div>
  );
}

/** A state without a detail; the actions of the page stay at the right end of its first line. */
function StateFrame({ actions, children }: { actions?: React.ReactNode; children: React.ReactElement }): React.ReactElement {
  if (actions === undefined) return children;
  return (
    <div className="flex items-start gap-4 p-4">
      <div className="min-w-1/2 flex-1">{children}</div>
      {actions}
    </div>
  );
}

export function ReaderVocLoading({ actions }: { actions?: React.ReactNode }): React.ReactElement {
  return (
    <StateFrame actions={actions}>
      <div className={actions === undefined ? 'flex flex-col gap-4 p-4' : 'flex flex-col gap-4'} aria-label="VOC 상세 불러오는 중">
        <SkeletonBlocks
          blocks={[
            { kind: 'title', size: 'small', width: 'third' },
            { kind: 'line', width: 'full' },
            { kind: 'body', size: 'compact', width: 'full' },
            { kind: 'body', size: 'large', width: 'full' },
          ]}
        />
      </div>
    </StateFrame>
  );
}

export function ReaderVocNotFound({ actions }: { actions?: React.ReactNode }): React.ReactElement {
  return (
    <StateFrame actions={actions}>
      <EmptyState title="VOC를 찾을 수 없습니다" body="해당 VOC는 삭제되었거나 접근 권한이 없습니다." />
    </StateFrame>
  );
}

/**
 * The first read failed. When the button leaves with the focus (the read succeeded, or is now refused), the region around it takes the
 * focus: the pane or the page content, which stay while the states inside them change.
 */
export function ReaderVocFailed({ actions, failure }: { actions?: React.ReactNode; failure: RereadFailure }): React.ReactElement {
  return (
    <StateFrame actions={actions}>
      <div role="alert" className="flex flex-col items-center justify-center gap-3 px-6 py-16 text-center">
        {/* Keyed: a live region says the same words again only for a new element. */}
        <p key={failure.count} className="text-sm text-text-danger">데이터를 불러오지 못했습니다.</p>
        <ReadAgainButton failure={failure} />
      </div>
    </StateFrame>
  );
}
