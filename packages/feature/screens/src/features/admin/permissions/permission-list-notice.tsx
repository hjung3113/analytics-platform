import { Button } from '@ap/ui';
import { ListStateMessage } from '../../../components/ListStateMessage';

import { adminListDenied, type useWorkspaceAdmin } from '../../../lib/api/admin-read-denial';

type Admin = Pick<ReturnType<typeof useWorkspaceAdmin>, 'allowed' | 'pending' | 'failed'>;
type ListQuery = { isPending: boolean; isError: boolean; error: unknown };

export function permissionListState(admin: Admin, query: ListQuery) {
  if (adminListDenied(admin, query.error)) return 'denied';
  if (admin.failed) return 'error';
  if (admin.pending || query.isPending) return 'loading';
  if (query.isError) return 'error';
  return 'ready';
}

/**
 * `panel` is the padded look of a full list screen (grants, requests); `inline`
 * is the compact look inside a section (department rules). The look is chosen
 * here, and `retry` only adds a retry button to the error state in either look.
 */
export type PermissionListNoticeLayout = 'panel' | 'inline';

export function PermissionListNotice({ admin, query, empty, copy, retry, layout = 'panel' }: {
  admin: Admin;
  query: ListQuery;
  empty: boolean;
  copy: { loading: string; denied: string; error: string; empty: string };
  retry?: { label: string; run: () => void };
  layout?: PermissionListNoticeLayout;
}) {
  const state = permissionListState(admin, query);
  const inline = layout === 'inline';
  const retryButton = retry && <Button size="sm" variant="secondary" onClick={retry.run}>{retry.label}</Button>;
  switch (state) {
    case 'loading':
      return inline
        ? <p role="status">{copy.loading}</p>
        : <p className="p-6 text-sm text-text-muted">{copy.loading}</p>;
    case 'denied':
      return inline
        ? <p role="alert">{copy.denied}</p>
        : <p role="alert" className="p-6 text-sm text-text-danger-label">{copy.denied}</p>;
    case 'error':
      if (inline) return <div role="alert">{copy.error}{retryButton && <> {retryButton}</>}</div>;
      return retryButton
        ? <div role="alert" className="p-6 text-sm text-text-danger-label">{copy.error} {retryButton}</div>
        : <p role="alert" className="p-6 text-sm text-text-danger-label">{copy.error}</p>;
    case 'ready':
      if (!empty) return null;
      return inline
        ? <div className="px-5 py-3"><ListStateMessage variant="empty" align="start" title={copy.empty} /></div>
        : <ListStateMessage variant="empty" title={copy.empty} />;
  }
}
