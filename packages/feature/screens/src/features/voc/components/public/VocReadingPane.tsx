// VocReadingPane — the right side of 소통 › VOC and its full page (ADR-0110). Which detail to mount is decided by the
// server: the public projection of the VOC is read first, and only its own `mine: true` answer mounts the reporter
// detail (conversation and reply input). A VOC that is not the actor's own is drawn from that projection alone, so no
// reporter or operator route is requested for it. While the answer is pending, or when it is a denial, the reporter detail is never mounted.

import { ApiError } from '../../../../lib/api/types';
import { withdrawOnRefusal } from '../../../../lib/query/refused-read';
import type { PublicVocView } from '@ap/feature-shared';
import { useQuery } from '@tanstack/react-query';
import type * as React from 'react';
import { ReaderVocFailed, ReaderVocLoading, ReaderVocNotFound, type ReaderVocVariant } from '../detail/ReaderVocLayout';
import { rereadFailure } from '../detail/RereadFailedNotice';
import { ReporterVocDetail } from '../reporter/ReporterVocDetail';
import { PublicVocDetail } from './PublicVocDetail';
import { fetchPublicVoc } from './public-voc-api';

export interface VocReadingPaneProps {
  vocId: string;
  variant?: ReaderVocVariant;
  /** Actions of the page. They stand in the header line of the detail and stay while it loads, fails or is not found. */
  actions?: React.ReactNode;
}

export function VocReadingPane({ vocId, variant = 'page', actions }: VocReadingPaneProps): React.ReactElement {
  const query = useQuery<PublicVocView>({
    queryKey: ['voc-public', vocId] as const,
    queryFn: ({ signal }) => fetchPublicVoc(vocId, signal),
    staleTime: 30_000,
    retry: (count, err) => !(err instanceof ApiError && err.status < 500) && count < 1,
    behavior: withdrawOnRefusal<PublicVocView>(),
  });
  const { data, isLoading, error } = query;
  if (isLoading) return <ReaderVocLoading actions={actions} />;
  if (data === undefined) {
    return error instanceof ApiError && (error.status === 404 || error.status === 403)
      ? <ReaderVocNotFound actions={actions} />
      : <ReaderVocFailed actions={actions} />;
  }
  // The reporter detail reads the VOC itself and announces its own failures; nothing on it comes from this answer.
  return data.mine
    ? <ReporterVocDetail vocId={vocId} variant={variant} actions={actions} />
    : <PublicVocDetail key={data.id} voc={data} variant={variant} actions={actions} failure={rereadFailure(query)} />;
}
