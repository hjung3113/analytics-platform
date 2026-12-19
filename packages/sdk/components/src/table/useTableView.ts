import { useCallback, useState, type RefObject } from 'react';
import type { ColumnFilter, PageSort } from '@ap/contracts';
import type { TableUrlState } from './PlatformDataTable';

const NO_FILTERS: ColumnFilter[] = [];

type ViewPatch = { page?: number; sorting?: PageSort[]; filters?: ColumnFilter[] };
export type TableViewChange = (patch: ViewPatch, reason: Parameters<TableUrlState['onChange']>[1]) => void;

/** A controlled preview follows the caller's inputs and keeps automatic view changes to itself. */
export function usePreviewTableUrlState(urlState: TableUrlState | undefined, resultKey: readonly unknown[] | null): TableUrlState | undefined {
  const seed = resultKey && urlState ? JSON.stringify([resultKey, urlState.page, urlState.sorting, urlState.filters]) : null;
  const [local, setLocal] = useState<{ seed: string; view: Parameters<TableUrlState['onChange']>[0] } | null>(null);
  if (local && local.seed !== seed) setLocal(null);
  if (seed === null || !urlState) return urlState;
  const onChange: TableUrlState['onChange'] = view => {
    setLocal(previous => ({ seed, view: { ...(previous?.seed === seed ? previous.view : {}), ...view } }));
  };
  return { ...urlState, ...(local?.seed === seed ? local.view : {}), onChange };
}

export function useTableSortAndFilters(urlState: TableUrlState | undefined, { filtersIgnored }: { filtersIgnored: boolean }) {
  const [ownSorting, setSorting] = useState<PageSort[]>([]);
  const [ownFilters, setFilters] = useState<ColumnFilter[]>([]);
  const sorting = urlState?.sorting ?? ownSorting;
  const filters = urlState?.filters ?? ownFilters;
  const effectiveFilters = filtersIgnored ? NO_FILTERS : filters;
  return { sorting, filters, effectiveFilters, setSorting, setFilters };
}

type Options = {
  sortAndFilters: ReturnType<typeof useTableSortAndFilters>;
  ownPage: number;
  setPage: (page: number) => void;
  viewport: RefObject<HTMLDivElement | null>;
};

/** Gestures use a zero-based page. Only the address adapter encodes page 1 as null. */
export function useTableView(urlState: TableUrlState | undefined, { sortAndFilters, ownPage, setPage, viewport }: Options) {
  const { sorting, filters, effectiveFilters, setSorting, setFilters } = sortAndFilters;
  const page = urlState ? (urlState.page ?? 1) - 1 : ownPage;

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
  }, [urlState, sorting, setSorting, setFilters, setPage, scrollToTop]);

  return { page, sorting, filters, effectiveFilters, controlled: urlState !== undefined, change, scrollToTop };
}
