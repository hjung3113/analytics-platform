import { useMeBridge } from '../../../../lib/api/me';
import { useVocDetail } from '../../../../lib/cross-system/useVocDetail';
import type { DetailParts, DetailPartsOptions } from '../../../../lib/host/detail-parts';
import { formatRecordDocumentTitle } from '../../../../lib/host/document-title-format';
import { useHostTitle } from '../../../../lib/host/host-seam';
import {
  type VocDetailEnvelope,
  type VocSummaryEnvelope,
  isTipTapDocStructurallyEmpty,
} from '@ap/feature-shared';
import { DirtyConfirmation, SkeletonBlocks } from '@ap/ui';
import * as React from 'react';

import { useComposerDraft } from '../../hooks/useComposerDraft';
import { VocHeaderActions } from './DetailHeader';
import { DetailPanelNotFound } from './DetailPanelNotFound';
import { RereadFailedNotice, rereadFailure } from './RereadFailedNotice';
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
  const { data, isLoading, isPending, fetchStatus, isError, isSuccess, isFetching, error } = detail;
  const detailLoading = isLoading || (isPending && fetchStatus === 'paused');
  const lost = isError && data === undefined;
  const summaryRef = React.useRef<HTMLDivElement>(null);
  // An error with data is a failure that may pass, or a 401: the content stays, and its name with it.
  const documentTitleRecord =
    ((isSuccess && !isFetching) || isError) && data?.id.toLowerCase() === vocId.toLowerCase() && 'title' in data
      ? formatRecordDocumentTitle({ displayId: data.display_id, title: data.title })
      : null;
  // `null` while the scope-exit effect clears `selected`: rendering the old record for that tick is the bug this closes.
  useHostTitle(documentTitleRecord);
  const { data: me } = useMeBridge();
  const selectedScopeExcludesVoc =
    managedSystemId !== undefined &&
    !detailLoading &&
    !lost &&
    data !== undefined &&
    data.primary_managed_system_id !== managedSystemId;

  // Keep typed text in memory while the detail is re-read for the same VOC and actor; drop it on refusal, summary, final failure or scope exit.
  const fullBodyShown =
    !detailLoading &&
    !lost &&
    data !== undefined &&
    !selectedScopeExcludesVoc &&
    !isSummaryEnvelope(data);
  const keepDraft = detailLoading || fullBodyShown;
  const composerDraft = useComposerDraft(
    keepDraft ? `${vocId.toLowerCase()}:${me?.actor.id ?? ''}` : `${vocId.toLowerCase()}:cleared`,
  );
  const hasLiftedDraft =
    !isTipTapDocStructurallyEmpty(composerDraft.state.public) ||
    !isTipTapDocStructurallyEmpty(composerDraft.state.reply) ||
    !isTipTapDocStructurallyEmpty(composerDraft.state.internal);
  // The guard follows the draft's lifetime: keep asking while lifted text can still return on a re-read,
  // and reset cleanly when the body and draft are discarded (lost, summary, hidden).
  const closeGuard = useDetailCloseGuard(onClose, keepDraft ? vocId : `${vocId}:no-body`, {
    liftedDirty: detailLoading && hasLiftedDraft,
    onLiftedDiscard: composerDraft.clearAll,
  });

  React.useEffect(() => {
    if (selectedScopeExcludesVoc) onClose();
  }, [onClose, selectedScopeExcludesVoc]);

  const { requestClose } = closeGuard;
  const base = { requestClose };

  if (detailLoading) {
    return {
      ...base,
      view: { kind: 'loading' },
      title: <SkeletonBlocks blocks={[{ kind: 'line', width: 'w24' }]} />,
      body: (
        <>
          <DetailPanelSkeleton />
          <DirtyConfirmation
            open={closeGuard.dirtyConfirmOpen}
            onConfirm={closeGuard.confirmClose}
            onCancel={closeGuard.cancelClose}
          />
          {closeGuard.guard}
        </>
      ),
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
    return {
      ...base,
      view: { kind: 'error' },
      title: 'VOC',
      body: (
        <div className="flex flex-col items-center justify-center py-16 px-6 text-center">
          <p className="text-sm text-text-danger">데이터를 불러오지 못했습니다.</p>
        </div>
      ),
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
        composerDraft={composerDraft}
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
        composerDraft={composerDraft}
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
