import { personFallbackLabel } from '@ap/ui';
import { Button } from '@ap/ui';
import { queryOptions, useQuery } from '@tanstack/react-query';
import * as React from 'react';

import { fetchPermissionRequestAdminDetail } from '../../../lib/api/permission-admin';
import { permissionRequestAdminDetailKey } from '../../../lib/api/permission-requests';
import { PERMISSION_REVIEW_TEXT as COPY } from '../../../lib/copy/admin-permissions';
import type { ClosableDetailParts } from '../../../lib/host/detail-parts';
import { useHostLang } from '../../../lib/host/host-seam';
import type { SystemNamesRead } from './permission-request-decision-form';
import { withdrawOnRefusal } from '../../../lib/query/refused-read';
import { PermissionRequestDetail } from './permission-request-detail';

export function permissionReviewDetailOptions(id: string) {
  return queryOptions({
    queryKey: permissionRequestAdminDetailKey(id),
    queryFn: ({ signal }) => fetchPermissionRequestAdminDetail(id, signal),
    behavior: withdrawOnRefusal<Awaited<ReturnType<typeof fetchPermissionRequestAdminDetail>>>(),
    retry: false,
    staleTime: 0,
  });
}

type ReviewMember = { id: string; revision: number };
export function usePermissionReviewState(members: ReviewMember[]) {
  const revisionKey = members.map(item => `${item.id}:${item.revision}`).sort().join('|');
  const [staleReview, setStaleReview] = React.useState(false);
  const [draft, setDraft] = React.useState<{
    key: string; nonEmpty: boolean; reason: string;
  } | null>(null);
  const [discardedReason, setDiscardedReason] = React.useState<string | null>(null);
  const [ownDecision, setOwnDecision] = React.useState<Record<string, number> | null>(null);
  const onDraftChanged = React.useCallback((next: { revision: number; nonEmpty: boolean; reason: string }) => {
    setDraft({ ...next, key: revisionKey });
  }, [revisionKey]);
  if (draft && draft.key !== revisionKey) {
    // Member queries may settle separately. A member is this panel's own transition when it is unchanged since the
    // draft (still unrefreshed, or closed and never sent) or sits at the exact revision this panel's decision returned.
    const previousMembers = new Set(draft.key.split('|'));
    const ownRevision = ownDecision !== null && members.length === previousMembers.size && members.every(item =>
      previousMembers.has(`${item.id}:${item.revision}`) || ownDecision[item.id] === item.revision);
    if (draft.nonEmpty && !ownRevision) setDiscardedReason(draft.reason);
    setDraft(null);
  }
  return {
    revisionKey,
    ...(staleReview ? { staleNotice: true } : {}),
    ...(discardedReason !== null ? { discardedReason } : {}),
    onDraftChanged,
    onStaleConflict: () => {
      setStaleReview(true);
      if (draft?.nonEmpty) setDiscardedReason(draft.reason);
    },
    onDecisionSucceeded: (result: ReviewMember & { reviewRevisions?: Record<string, number> }) => setOwnDecision(result.reviewRevisions ?? { [result.id]: result.revision }),
    onActionPicked: () => { setStaleReview(false); setDiscardedReason(null); },
  };
}

export function SelectedPermissionRequestDetail({
  id,
  actorNames,
  actorsPending,
  managedSystemNames,
  approvalSystemNames,
  systemNamesRead,
  onClose,
  renderDetail,
}: {
  id: string;
  actorNames: Record<string, string>;
  actorsPending?: boolean;
  managedSystemNames: Record<string, string>;
  approvalSystemNames?: Record<string, string> | undefined;
  systemNamesRead?: SystemNamesRead | undefined;
  onClose: () => void;
  /** Absent = the standalone panel. Present = the host draws the parts in place (the screen stays mounted, so the draft survives). */
  renderDetail?: (parts: ClosableDetailParts) => React.ReactNode;
}) {
  const lang = useHostLang();
  const query = useQuery(permissionReviewDetailOptions(id));
  const detail = query.data;
  const { revisionKey, ...review } = usePermissionReviewState(detail ? [detail] : []);
  if (!detail || !query.isFetchedAfterMount) {
    if (renderDetail) {
      return renderDetail({
        title: COPY.request[lang],
        body: (
          <div className="flex flex-col gap-3" data-testid="permission-request-detail-panel">
            <p role={query.isError ? 'alert' : 'status'}>
              {query.isError
                ? COPY.detailError[lang]
                : COPY.detailLoading[lang]}
            </p>
            {query.isError ? (
              <Button onClick={() => void query.refetch()}>{COPY.retry[lang]}</Button>
            ) : null}
          </div>
        ),
        requestClose: onClose,
      });
    }
    return (
      <aside className="flex flex-col gap-3 p-5" data-testid="permission-request-detail-panel">
        <Button variant="ghost" aria-label={COPY.closePanel[lang]} onClick={onClose}>
          {COPY.close[lang]}
        </Button>
        <p role={query.isError ? 'alert' : 'status'}>
          {query.isError
            ? COPY.detailError[lang]
            : COPY.detailLoading[lang]}
        </p>
        {query.isError ? (
          <Button onClick={() => void query.refetch()}>{COPY.retry[lang]}</Button>
        ) : null}
      </aside>
    );
  }
  return (
    <PermissionRequestDetail
      key={revisionKey}
      request={detail}
      reads={[query]}
      canDecide={query.isSuccess}
      actorName={personFallbackLabel({ id: detail.requester_actor_id, displayName: detail.requester.display_name, unavailableText: '' })
        || personFallbackLabel({ displayName: actorNames[detail.requester_actor_id], pending: actorsPending, unavailableText: COPY.unknownName[lang] })}
      managedSystemNames={managedSystemNames}
      approvalSystemNames={approvalSystemNames}
      systemNamesRead={systemNamesRead}
      managedSystemName={
        detail.requested_managed_system_id
          ? managedSystemNames[detail.requested_managed_system_id]
          : undefined
      }
      {...review}
      onClose={onClose}
      {...(renderDetail ? { renderDetail } : {})}
    />
  );
}
