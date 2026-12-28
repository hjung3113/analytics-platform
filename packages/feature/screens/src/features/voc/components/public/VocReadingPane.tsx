// VocReadingPane — the right side of 소통 › VOC and its full page (ADR-0110). Which detail to mount is decided by the
// server: the public projection of the VOC is read first, and only its own `mine: true` answer mounts the reporter
// detail (conversation and reply input). A VOC that is not the actor's own is drawn from that projection alone, so no
// reporter or operator route is requested for it. While the answer is pending, or when it is a denial, the reporter detail is never mounted.

import { vocPublicQueryKey } from '../../../../lib/cross-system/vocQueryKeys';
import { ApiError } from '../../../../lib/api/types';
import { isFinalAnswer, withdrawOnRefusal } from '../../../../lib/query/refused-read';
import type { PublicVocView } from '@ap/feature-shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type * as React from 'react';
import { removePublicVocFromPages } from '../../hooks/publicVocRefusal';
import { ReaderVocFailed, ReaderVocLoading, ReaderVocNotFound, type ReaderVocVariant, useReaderDetailFocusFallback } from '../detail/ReaderVocLayout';
import { rereadFailure, useReadAgain } from '../detail/RereadFailedNotice';
import { ReporterVocDetail } from '../reporter/ReporterVocDetail';
import { PublicVocDetail } from './PublicVocDetail';
import { fetchPublicVoc } from './public-voc-api';

export interface VocReadingPaneProps {
  vocId: string;
  variant?: ReaderVocVariant;
  /** Actions of the page. They stand in the header line of the detail, and are there while it loads. */
  actions?: React.ReactNode;
  /** The actions when the VOC is not found or did not load, for a page where some of them need the VOC. Default: `actions`. */
  unavailableActions?: React.ReactNode;
}

export function VocReadingPane({ vocId, variant = 'page', actions, unavailableActions = actions }: VocReadingPaneProps): React.ReactElement {
  const client = useQueryClient();
  const query = useQuery<PublicVocView>({
    queryKey: vocPublicQueryKey(vocId),
    queryFn: ({ signal }) => fetchPublicVoc(vocId, signal),
    staleTime: 30_000,
    retry: (count, err) => !isFinalAnswer(err) && count < 1,
    behavior: withdrawOnRefusal<PublicVocView>(() => {
      removePublicVocFromPages(client, vocId);
      return [];
    }),
  });
  const { data, isLoading, error } = query;
  const readAgain = useReadAgain(vocId, query);
  const watchDetail = useReaderDetailFocusFallback();
  let branchKey: string;
  let content: React.ReactElement;
  if (data === undefined && readAgain.retrying) {
    branchKey = 'failed';
    content = <ReaderVocFailed actions={unavailableActions} failure={readAgain} />;
  } else if (isLoading) {
    branchKey = 'loading';
    content = <ReaderVocLoading actions={actions} />;
  } else if (data === undefined) {
    const isNotFound = error instanceof ApiError && (error.status === 404 || error.status === 403);
    branchKey = isNotFound ? 'not-found' : 'failed';
    content = isNotFound
      ? <ReaderVocNotFound actions={unavailableActions} />
      : <ReaderVocFailed actions={unavailableActions} failure={readAgain} />;
  } else if (data.mine) {
    // The reporter detail reads the VOC itself, while the system name comes from this public read; pass the query so a
    // transient failure here joins the detail's single re-read notice.
    branchKey = `reporter:${data.id}`;
    content = (
      <ReporterVocDetail
        vocId={vocId}
        systemName={data.managed_system.name}
        publicRead={query}
        variant={variant}
        actions={actions}
        unavailableActions={unavailableActions}
      />
    );
  } else {
    branchKey = `public:${data.id}`;
    content = <PublicVocDetail key={data.id} voc={data} variant={variant} actions={actions} failure={rereadFailure(query)} />;
  }
  return <div key={branchKey} ref={watchDetail}>{content}</div>;
}
