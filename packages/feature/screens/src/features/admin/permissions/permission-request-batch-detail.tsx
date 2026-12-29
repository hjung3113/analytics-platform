import { useContentQueries } from '../../../lib/query/use-read';
import { Button, personFallbackLabel } from '@ap/ui';
import type { ReactNode } from 'react';
import type { AdminPermissionRequestRow } from '../../../lib/api/permission-reads';
import { fetchPermissionRequestAdminDetail, permissionRequestAdminDetailKey } from '../../../lib/api/permission-admin';
import type { ClosableDetailParts } from '../../../lib/host/detail-parts';
import { PERMISSION_REVIEW_TEXT } from '../../../lib/copy/admin-permissions';
import { PERMISSION_GROUP_TEXT } from '../../../lib/copy/permission-groups';
import { useHostLang } from '../../../lib/host/host-seam';
import type { SystemNamesRead } from './permission-request-decision-form';
import { PermissionRequestDetail } from './permission-request-detail';
import { usePermissionReviewState } from './selected-permission-request-detail';

export function PermissionRequestBatchDetail({ rows, id, actorNames, actorsPending, managedSystemNames, approvalSystemNames, systemNamesRead, onClose, renderDetail }: { rows: AdminPermissionRequestRow[]; id: string; actorNames?: Record<string, string>; actorsPending?: boolean; managedSystemNames: Record<string, string>; approvalSystemNames?: Record<string, string> | undefined; systemNamesRead?: SystemNamesRead | undefined; onClose: () => void; renderDetail?: (parts: ClosableDetailParts) => ReactNode }) {
  const lang = useHostLang();
  const copy = PERMISSION_REVIEW_TEXT;
  const groupCopy = PERMISSION_GROUP_TEXT[lang];
  const reads = useContentQueries({ queries: rows.map(row => ({ queryKey: permissionRequestAdminDetailKey(row.id), queryFn: ({ signal }: { signal: AbortSignal }) => fetchPermissionRequestAdminDetail(row.id, signal), retry: false, staleTime: 0 })) });
  const failed = reads.some(read => read.isError);
  const items = reads.flatMap(read => read.data ? [read.data] : []);
  const { revisionKey, ...review } = usePermissionReviewState(items);
  if (failed || items.length !== rows.length || reads.some(read => !read.isFetchedAfterMount)) {
    const body = <div><p role={failed ? 'alert' : 'status'}>{failed ? copy.detailError[lang] : copy.detailLoading[lang]}</p>{failed ? <Button onClick={() => { for (const read of reads) void read.refetch(); }}>{copy.retry[lang]}</Button> : null}</div>;
    return renderDetail ? renderDetail({ title: groupCopy.requestTitle, body, requestClose: onClose }) : body;
  }
  const first = items.find(item => item.status === 'pending' || item.status === 'needs_more_info') ?? items[0];
  if (!first) return null;
  const decidable = items.filter(item => item.status === 'pending' || item.status === 'needs_more_info');
  const commonActions = [...new Set(decidable.flatMap(item => item.allowed_actions))].filter(action => action !== 'approve' || decidable.some(item => item.allowed_actions.includes('approve') && !item.effective_access.decision.allow));
  const request = { ...first, allowed_actions: commonActions };
  return <PermissionRequestDetail key={revisionKey} {...review} request={request} batch={{ id, items }} actorName={personFallbackLabel({ id: first.requester_actor_id, displayName: first.requester.display_name, unavailableText: '' })
    || personFallbackLabel({ displayName: actorNames?.[first.requester_actor_id], pending: actorsPending, unavailableText: copy.unknownName[lang] })} managedSystemNames={managedSystemNames} approvalSystemNames={approvalSystemNames} systemNamesRead={systemNamesRead} managedSystemName={first.requested_managed_system_id ? managedSystemNames[first.requested_managed_system_id] : undefined} onClose={onClose} {...(renderDetail ? { renderDetail: parts => renderDetail({ ...parts, title: first.permission_group ? groupCopy.origin(first.permission_group.name) : groupCopy.count(items.length) }) } : {})} />;
}
