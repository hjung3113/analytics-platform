import type { QueryClient } from '@tanstack/react-query';

export const vocListPagesKey = (view: 'inbox' | 'my' | 'triage') => ['vocs', view, 'pages'] as const;

export function refreshInboxPagesAfterOwnershipChange(queryClient: QueryClient): void {
  const queryKey = vocListPagesKey('inbox');
  const isMine = ({ queryKey: key }: { queryKey: readonly unknown[] }) => {
    const params = key[queryKey.length];
    return typeof params === 'object' && params !== null && 'tab' in params && params.tab === 'mine';
  };

  // Reset every Mine key so neither warm pages nor their cursors survive a
  // membership change. Active observers read page one immediately.
  void queryClient.resetQueries({ queryKey, predicate: isMine });
  void queryClient.invalidateQueries({ queryKey, predicate: (query) => !isMine(query) });
}
