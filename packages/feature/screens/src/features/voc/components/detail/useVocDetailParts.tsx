import { useMeBridge } from '../../../../lib/api/me';
import { useVocDetail } from '../../../../lib/cross-system/useVocDetail';
import type { DetailParts, DetailPartsOptions } from '../../../../lib/host/detail-parts';
import { formatRecordDocumentTitle } from '../../../../lib/host/document-title-format';
import { useHostTitle } from '../../../../lib/host/host-seam';
import { withdrawsRecord } from '../../../../lib/query/refused-read';
import type { VocDetailEnvelope, VocSummaryEnvelope } from '@ap/feature-shared';
import { SkeletonBlocks } from '@ap/ui';
import * as React from 'react';

import { VocHeaderActions } from './DetailHeader';
import { DetailPanelNotFound } from './DetailPanelNotFound';
import { ReadAgainButton, type RereadFailure, RereadFailedNotice, rereadFailure, useReadAgain } from './RereadFailedNotice';
import { SummaryPermissionBody } from './SummaryPermissionView';
import { VocDetailBody, type RenderVocDetailRegions } from './VocDetailBody';
import { useDetailCloseGuard } from './useDetailCloseGuard';

export interface UseVocDetailPartsArgs extends DetailPartsOptions {
  vocId: string;
  /** Current Managed System URL scope; an out-of-scope cached selection closes. */
  managedSystemId?: string;
  /** Called when the actor closes the panel (after the dirty-composer confirmation) or a 404 selection clears. */
  onClose: () => void;
}

/** Which read state the parts show; the standalone panel picks its frame from it. */
export type VocDetailView =
  | { kind: 'loading' }
  | { kind: 'error' }
  | { kind: 'not-found' }
  | { kind: 'hidden' }
  | { kind: 'summary'; data: VocSummaryEnvelope }
  | { kind: 'full'; voc: VocDetailEnvelope };

export type VocDetailParts = DetailParts & {
  view: VocDetailView;
  /** Render the same stateful body with semantic regions in a host-owned frame. Render this OR body, never both. */
  renderRegions?: (renderLayout: RenderVocDetailRegions) => React.ReactNode;
  /** The close a header X calls: asks first while a composer holds an unsent draft. */
  requestClose: () => void;
};

/** A summary envelope has permission_decisions but no title field. */
function isSummaryEnvelope(
  data: VocDetailEnvelope | VocSummaryEnvelope,
): data is VocSummaryEnvelope {
  return !('title' in data);
}

function DetailPanelSkeleton(): React.ReactElement {
  return (
    <div className="flex flex-col gap-4 p-4" aria-label="VOC 상세 불러오는 중">
      <SkeletonBlocks
        blocks={[
          { kind: 'title', size: 'small', width: 'third' },
          { kind: 'line', width: 'full' },
          { kind: 'line', width: 'two-thirds' },
          { kind: 'body', size: 'compact', width: 'full' },
          { kind: 'line', width: 'full' },
          { kind: 'line', width: 'three-quarters' },
          { kind: 'body', size: 'large', width: 'full' },
        ]}
      />
    </div>
  );
}

function DetailPanelLoadError({
  failure,
}: {
  failure?: RereadFailure;
}): React.ReactElement {
  const retryButton = React.useRef<HTMLButtonElement>(null);
  React.useLayoutEffect(() => {
    const button = retryButton.current;
    return () => {
      if (button !== null && button === document.activeElement) {
        button.closest<HTMLElement>('[tabindex="-1"]')?.focus({ preventScroll: true });
      }
    };
  }, []);
  return (
    <div role="alert" className="flex flex-col items-center justify-center gap-3 px-6 py-16 text-center">
      <p key={failure?.count} className="text-sm text-text-danger">데이터를 불러오지 못했습니다.</p>
      {failure ? <ReadAgainButton ref={retryButton} failure={failure} /> : null}
    </div>
  );
}

/**
 * The VOC detail as the parts a host places in its own frame (`DetailParts`): the standalone panel and the platform
 * bridge both render these. Needs a `HostSeamProvider` (navigation, notices, title) and the feature providers.
 */
export function useVocDetailParts({
  vocId,
  managedSystemId,
  onClose,
  titleInHeader,
}: UseVocDetailPartsArgs): VocDetailParts {
  const detail = useVocDetail(vocId);
  const { data, isLoading, isPending, isError, isSuccess, isFetching, error } = detail;
  const loading = Boolean(vocId) && (isPending || isLoading);
  const lost = isError && data === undefined;
  const readAgain = useReadAgain(vocId, detail);
  const summaryRef = React.useRef<HTMLDivElement>(null);
  // An error with data is a failure that may pass, or a 401: the content stays, and its name with it.
  const documentTitleRecord =
    ((isSuccess && !isFetching) || isError) && data?.id === vocId && 'title' in data
      ? formatRecordDocumentTitle({ displayId: data.display_id, title: data.title })
      : null;
  // `null` while the scope-exit effect clears `selected`: rendering the old record for that tick is the bug this closes.
  useHostTitle(documentTitleRecord);
  const { data: me } = useMeBridge();
  const selectedScopeExcludesVoc =
    managedSystemId !== undefined &&
    !loading &&
    !lost &&
    data !== undefined &&
    data.primary_managed_system_id !== managedSystemId;

  // The guard follows the full body's lifetime: any state that discards the body (lost, summary, hidden, loading)
  // gives the next full body a clean guard, as the keyed full view did.
  const fullBodyShown =
    !loading &&
    !lost &&
    data !== undefined &&
    !selectedScopeExcludesVoc &&
    !isSummaryEnvelope(data);
  const closeGuard = useDetailCloseGuard(onClose, fullBodyShown ? vocId : `${vocId}:no-body`);

  React.useEffect(() => {
    if (selectedScopeExcludesVoc) onClose();
  }, [onClose, selectedScopeExcludesVoc]);

  const { requestClose } = closeGuard;
  const base = { requestClose };

  if (data === undefined && readAgain.retrying) {
    return {
      ...base,
      view: { kind: 'error' },
      title: 'VOC',
      body: <DetailPanelLoadError failure={readAgain} />,
    };
  }

  if (loading) {
    return {
      ...base,
      view: { kind: 'loading' },
      title: <SkeletonBlocks blocks={[{ kind: 'line', width: 'w24' }]} />,
      body: <DetailPanelSkeleton />,
    };
  }

  if (lost) {
    const code = (error as { code?: string } | null)?.code;
    if (code === 'not_found.record') {
      return {
        ...base,
        view: { kind: 'not-found' },
        title: 'VOC',
        body: <DetailPanelNotFound onClearSelection={onClose} />,
      };
    }
    const canRetry = !withdrawsRecord(error);
    return {
      ...base,
      view: { kind: 'error' },
      title: 'VOC',
      body: <DetailPanelLoadError {...(canRetry ? { failure: readAgain } : {})} />,
    };
  }

  if (!data) {
    return {
      ...base,
      view: { kind: 'not-found' },
      title: 'VOC',
      body: <DetailPanelNotFound onClearSelection={onClose} />,
    };
  }

  if (selectedScopeExcludesVoc) {
    return { ...base, view: { kind: 'hidden' }, title: 'VOC', body: null };
  }

  const failure = rereadFailure(detail);

  if (isSummaryEnvelope(data)) {
    return {
      ...base,
      view: { kind: 'summary', data },
      id: data.display_id,
      title: data.display_id,
      headerActions: <VocHeaderActions vocId={vocId} displayId={data.display_id} />,
      body: (
        <div ref={summaryRef} tabIndex={-1} className="flex flex-1 flex-col outline-hidden">
          {failure ? <RereadFailedNotice failure={failure} detailRef={summaryRef} /> : null}
          <SummaryPermissionBody data={data} />
        </div>
      ),
    };
  }

  const voc: VocDetailEnvelope = data;
  const isReporterOnOwnVoc = me?.actor.id === voc.reporter_id && voc.triage_state === 'untriaged';
  // Raw Task DTOs are an operator-only surface. Identity uncertainty and every
  // User role fail closed, including the reporter who owns this VOC.
  const canRenderAllowedTask =
    me?.actor.role_level === 'admin' || me?.actor.role_level === 'developer';

  return {
    ...base,
    view: { kind: 'full', voc },
    id: voc.display_id,
    objectTitle: voc.title,
    title:
      formatRecordDocumentTitle({ displayId: voc.display_id, title: voc.title }) ?? voc.display_id,
    headerActions: <VocHeaderActions vocId={vocId} displayId={voc.display_id} />,
    renderRegions: (renderLayout) => (
      <VocDetailBody
        key={voc.id}
        renderRegions={renderLayout}
        voc={voc}
        vocId={vocId}
        closeGuard={closeGuard}
        failure={failure}
        {...(managedSystemId !== undefined ? { managedSystemId } : {})}
        isReporterOnOwnVoc={isReporterOnOwnVoc}
        canRenderAllowedTask={canRenderAllowedTask}
        me={me ?? null}
        {...(titleInHeader ? { titleInHeader } : {})}
      />
    ),
    body: (
      <VocDetailBody
        key={voc.id}
        voc={voc}
        vocId={vocId}
        closeGuard={closeGuard}
        failure={failure}
        {...(managedSystemId !== undefined ? { managedSystemId } : {})}
        isReporterOnOwnVoc={isReporterOnOwnVoc}
        canRenderAllowedTask={canRenderAllowedTask}
        me={me ?? null}
        {...(titleInHeader ? { titleInHeader } : {})}
      />
    ),
  };
}
