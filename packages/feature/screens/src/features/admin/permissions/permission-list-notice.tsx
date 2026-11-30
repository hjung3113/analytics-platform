import { Button } from '@ap/ui';
import { ListStateMessage } from '../../../components/ListStateMessage';

import { isAdminForbidden, type useWorkspaceAdmin } from '../../../lib/api/admin-read-denial';

type Admin = Pick<ReturnType<typeof useWorkspaceAdmin>, 'allowed' | 'pending' | 'failed'>;
type ListQuery = { isPending: boolean; isError: boolean; error: unknown };

export function permissionListState(admin: Admin, query: ListQuery) {
  if (isAdminForbidden(query.error) || (!admin.allowed && !admin.pending && !admin.failed)) return 'denied';
  if (admin.failed) return 'error';
  if (admin.pending || query.isPending) return 'loading';
  if (query.isError) return 'error';
  return 'ready';
}

export function PermissionListNotice({ admin, query, empty, copy, retry }: {
  admin: Admin;
  query: ListQuery;
  empty: boolean;
  copy: { loading: string; denied: string; error: string; empty: string };
  retry?: { label: string; run: () => void };
}) {
  const state = permissionListState(admin, query);
  switch (state) {
    case 'loading':
      return retry
        ? <p role="status">{copy.loading}</p>
        : <p className="p-6 text-sm text-text-muted">{copy.loading}</p>;
    case 'denied':
      return retry
        ? <p role="alert">{copy.denied}</p>
        : <p role="alert" className="p-6 text-sm text-text-danger-label">{copy.denied}</p>;
    case 'error':
      return retry
        ? <div role="alert">{copy.error} <Button size="sm" variant="secondary" onClick={retry.run}>{retry.label}</Button></div>
        : <p role="alert" className="p-6 text-sm text-text-danger-label">{copy.error}</p>;
    case 'ready':
      if (!empty) return null;
      return retry
        ? <p className="px-5 py-4 text-xs text-text-secondary">{copy.empty}</p>
        : <ListStateMessage variant="empty" title={copy.empty} />;
  }
}
