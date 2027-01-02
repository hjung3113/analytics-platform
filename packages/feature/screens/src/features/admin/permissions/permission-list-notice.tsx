import { Button } from '@ap/ui';
import { ListStateMessage } from '../../../components/ListStateMessage';

import { type ListRead, type ListView, listView } from '../../../lib/query/list-view';
import { adminListDenied, type useWorkspaceAdmin } from '../../../lib/api/admin-read-denial';

type Admin = Pick<ReturnType<typeof useWorkspaceAdmin>, 'allowed' | 'pending' | 'failed'>;

/** The workspace-admin check stands in front of the whole list, so callers hold rows back until it allows them. */
export function permissionListView(admin: Admin & { refetch?: () => unknown }, query: ListRead, rows: number): ListView {
  return listView({
    reads: [query],
    rows,
    denied: adminListDenied(admin, query.error),
    gate: { state: admin.failed ? 'error' : admin.pending ? 'checking' : 'unchecked', retry: () => void admin.refetch?.() },
  });
}

/**
 * `panel` is the padded look of a full list screen (grants, requests); `inline`
 * is the compact look inside a section (department rules). The look is chosen
 * here, and `retry` only adds a retry button to the error state in either look.
 */
export type PermissionListNoticeLayout = 'panel' | 'inline';

export function PermissionListNotice({ view, copy, retry, layout = 'panel' }: {
  view: ListView;
  copy: { loading: string; denied: string; error: string; empty: string };
  retry?: string;
  layout?: PermissionListNoticeLayout;
}) {
  const inline = layout === 'inline';
  const retryButton = retry && <Button size="sm" variant="secondary" onClick={view.retry}>{retry}</Button>;
  switch (view.body) {
    case 'waiting':
      return inline
        ? <p role="status">{copy.loading}</p>
        : <p className="p-6 text-sm text-text-muted">{copy.loading}</p>;
    case 'refused':
      return inline
        ? <p role="alert">{copy.denied}</p>
        : <p role="alert" className="p-6 text-sm text-text-danger-label">{copy.denied}</p>;
    case 'failed':
      if (inline) return <div role="alert">{copy.error}{retryButton && <> {retryButton}</>}</div>;
      return retryButton
        ? <div role="alert" className="p-6 text-sm text-text-danger-label">{copy.error} {retryButton}</div>
        : <p role="alert" className="p-6 text-sm text-text-danger-label">{copy.error}</p>;
    case 'rows':
      return null;
    case 'empty':
      return inline
        ? <div className="px-5 py-3"><ListStateMessage variant="empty" align="start" title={copy.empty} /></div>
        : <ListStateMessage variant="empty" title={copy.empty} />;
  }
}
