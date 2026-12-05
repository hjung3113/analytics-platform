import { useCallback, useState, type RefObject } from 'react';
import type { ColumnFilter, PageSort } from '@ap/contracts';
import type { TableUrlState } from './PlatformDataTable';
import { useTableContextState } from './useTableContextState';

const NO_FILTERS: ColumnFilter[] = [];

type ViewPatch = { page?: number; sorting?: PageSort[]; filters?: ColumnFilter[] };
export type TableViewChange = (patch: ViewPatch, reason: Parameters<TableUrlState['onChange']>[1]) => void;

type Options = {
  filterKey: string;
  filtersIgnored: boolean;
  grid: boolean;
  viewport: RefObject<HTMLDivElement | null>;
};

/** Gestures use a zero-based page. Only the address adapter encodes page 1 as null. */
export function useTableView(urlState: TableUrlState | undefined, { filterKey, filtersIgnored, grid, viewport }: Options) {
  const [ownSorting, setSorting] = useState<PageSort[]>([]);
  const [ownFilters, setFilters] = useState<ColumnFilter[]>([]);
  const sorting = urlState?.sorting ?? ownSorting;
  const filters = urlState?.filters ?? ownFilters;
  const effectiveFilters = filtersIgnored ? NO_FILTERS : filters;
  const context = useTableContextState({ filterKey, filters: effectiveFilters, grid });
  const { setPage } = context;
  const page = urlState ? (urlState.page ?? 1) - 1 : context.page;

  const scrollToTop = useCallback(() => {
    if (viewport.current) viewport.current.scrollTop = 0;
  }, [viewport]);

  const change = useCallback<TableViewChange>((patch, reason) => {
    const filterEdit = patch.filters !== undefined;
    const addressFilters = filterEdit && urlState?.filters !== undefined;
    if (patch.filters !== undefined && !addressFilters) setFilters(patch.filters);

    if (urlState) {
      // Table-owned filters only ask the address to return to its default page.
      const addressReason = filterEdit && !addressFilters ? 'reset' : reason;
      if (addressReason !== 'reset' || urlState.page !== null || addressFilters) {
        const pageIndex = patch.page ?? 0;
        urlState.onChange({
          sorting: patch.sorting ?? sorting,
          page: pageIndex === 0 ? null : pageIndex + 1,
          ...(addressFilters ? { filters: patch.filters } : {}),
        }, addressReason);
      }
    } else {
      if (patch.sorting !== undefined) setSorting(patch.sorting);
      if (patch.page !== undefined) setPage(patch.page);
    }

    // Effective filter changes already scroll on Context commit. Clamping never scrolls.
    if (!filterEdit && reason !== 'clamp') scrollToTop();
  }, [urlState, sorting, setPage, scrollToTop]);

  return { page, sorting, filters, effectiveFilters, controlled: urlState !== undefined, context, change, scrollToTop };
}
