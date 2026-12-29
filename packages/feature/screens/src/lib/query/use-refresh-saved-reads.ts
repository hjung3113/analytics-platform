import { type InvalidateQueryFilters, useQueryClient } from '@tanstack/react-query';
import { captureApiSession } from '../api/client';
import { useHostSeam } from '../host/host-seam';

const SAVED_READ_FAILED = '저장했습니다. 최신 내용을 불러오지 못했습니다.';
type SavedRead = Pick<InvalidateQueryFilters, 'queryKey' | 'exact'> & { refetchType?: 'all' };

/** Wait for the affected reads without turning a failed read into a failed write. */
export function useRefreshSavedReads() {
  const client = useQueryClient();
  const { notify, notifySuccess } = useHostSeam();
  const isSessionCurrent = captureApiSession();

  return async (...reads: SavedRead[]): Promise<void> => {
    if (!isSessionCurrent()) return;
    const cache = client.getQueryCache();
    const observed = reads.flatMap(filters =>
      cache.findAll({ ...filters, type: filters.refetchType ?? 'active' })
        .map(query => ({ query, errorCount: query.state.errorUpdateCount })),
    );
    await Promise.all(reads.map(filters => client.invalidateQueries(filters)));
    if (!isSessionCurrent()) return;
    if (observed.some(({ query, errorCount }) =>
      query.state.status === 'error' && query.state.errorUpdateCount > errorCount
    )) {
      if (notify) notify({ tone: 'warning', message: SAVED_READ_FAILED });
      else notifySuccess(SAVED_READ_FAILED);
    }
  };
}
