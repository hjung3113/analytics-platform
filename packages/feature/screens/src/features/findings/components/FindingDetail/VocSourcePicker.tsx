import { apiPath } from '../../../../lib/api/path';
import { apiRequest } from '../../../../lib/api/client';
import { fetchNavResolve } from '../../../../lib/api/nav';
import { ApiError } from '../../../../lib/api/types';
import { PERMISSION_BLOCKED_REASONS } from '../../../../lib/copy/permission-reasons';
import { VOC_SOURCE_PICKER_COPY } from '../../../../lib/copy/voc';
import { searchDebounceMs } from '../../../../lib/forms/search-debounce';
import { settleRefused, withdrawOnRefusal, withdrawsRecord } from '../../../../lib/query/refused-read';
import { vocListItemSchema } from '@ap/feature-shared';
import { Button, Combobox } from '@ap/ui';
import { useQueryClient } from '@tanstack/react-query';
import { useCheckQuery } from '../../../../lib/query/use-read';
import { type ReactElement, useEffect, useMemo, useState } from 'react';
import { z } from 'zod';

const vocSourceListResponseSchema = z.object({
  items: z.array(vocListItemSchema),
  page: z.object({
    cursor: z.string().optional(),
    has_more: z.boolean(),
  }),
});

// #815 exact-display-ID supplement: the searched list exposes only the newest
// 100 prefix matches, so a short exact ID (VOC-1 among VOC-10…VOC-199) can be
// missing from page one and more typing cannot narrow it. The lookup reads
// only the fields the picker renders.
const resolvedVocScopeSchema = vocListItemSchema.pick({
  id: true,
  display_id: true,
  title: true,
  primary_managed_system_id: true,
});

interface VocSourcePickerProps {
  managedSystemId: string;
  value: string | null;
  onChange: (vocId: string | null) => void;
  id: string;
  invalid: boolean;
  describedBy?: string;
}

const EXACT_DISPLAY_ID_PATTERN = /^VOC-[1-9][0-9]*$/;

interface PickerOption {
  value: string;
  label: string;
  displayId: string;
}

type CandidateReadProps = Pick<VocSourcePickerProps, 'managedSystemId' | 'value' | 'onChange'>;

export function useVocSourceCandidates({
  managedSystemId, value, onChange, active,
}: CandidateReadProps & { active: boolean }) {
  const [search, setSearch] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const client = useQueryClient();
  // #821 fix1: once the search resets, the newest-100 page no longer contains
  // a search-only selection, so remember the option the user picked, keyed by
  // its value, to keep the trigger label.
  const [selectedOption, setSelectedOption] = useState<(PickerOption & {
    managedSystemId: string;
    source: { kind: 'list' | 'exact'; term: string };
  }) | null>(null);

  // #821: keystrokes settle for this long before the debounced text goes to the
  // server as `q` on GET /vocs (display-ID prefix + title substring search).
  // The #815 exact-display-ID lookup runs as a supplement on the same debounce.
  useEffect(() => {
    const timeoutId = window.setTimeout(
      () => setDebouncedSearch(search.trim()),
      searchDebounceMs(search),
    );
    return () => window.clearTimeout(timeoutId);
  }, [search]);

  const listOptions = (term: string) => ({
    queryKey: ['findings', 'voc-source-picker', managedSystemId, term] as const,
    queryFn: async ({ signal }: { signal: AbortSignal }) => {
      const query = new URLSearchParams({
        view: 'inbox',
        managed_system_id: managedSystemId,
        limit: '100',
      });
      if (term !== '') query.set('q', term);
      const response = await apiRequest(
        'GET',
        '/vocs?' + query.toString(),
        vocSourceListResponseSchema,
        { signal },
      );
      return response.data;
    },
    retry: false,
    behavior: withdrawOnRefusal<z.infer<typeof vocSourceListResponseSchema>>((error) => {
      if (error instanceof ApiError && error.status === 403) {
        // A scope refusal applies to every search for this system. Retire
        // other reads before they can replay a withdrawn answer.
        const cache = client.getQueryCache();
        const current = cache.find({ queryKey: ['findings', 'voc-source-picker', managedSystemId, term], exact: true });
        for (const query of [
          ...cache.findAll({ queryKey: ['findings', 'voc-source-picker', managedSystemId] }),
          ...cache.findAll({ queryKey: ['findings', 'voc-source-picker-exact', managedSystemId] }),
        ]) {
          if (query !== current) settleRefused(query, error);
        }
      }
      return [];
    }),
    staleTime: 30_000,
  });

  const vocsQuery = useCheckQuery({ ...listOptions(debouncedSearch), enabled: active && managedSystemId.length > 0 });

  const normalizedSearch = debouncedSearch.toUpperCase();
  const displayId = EXACT_DISPLAY_ID_PATTERN.test(normalizedSearch) ? normalizedSearch : null;

  // #815 supplement: resolve the exact display ID after the same debounce. A
  // non-VOC entity, another Managed System, or any error adds nothing.
  const exactOptions = (displayId: string | null) => ({
    queryKey: ['findings', 'voc-source-picker-exact', managedSystemId, displayId],
    queryFn: async ({ signal }: { signal: AbortSignal }): Promise<PickerOption | null> => {
      if (displayId === null) return null;
      try {
        const resolved = await fetchNavResolve(displayId, { signal });
        if (resolved.entity_type !== 'voc') return null;
        const { data } = await apiRequest(
          'GET', apiPath`/vocs/${resolved.id}`, resolvedVocScopeSchema, { signal },
        );
        if (data.primary_managed_system_id !== managedSystemId) return null;
        return { value: data.id, displayId: data.display_id, label: `${data.display_id} · ${data.title}` };
      } catch (error) {
        if (!signal.aborted && withdrawsRecord(error)) {
          const lists = client.getQueriesData<z.infer<typeof vocSourceListResponseSchema>>({
            queryKey: ['findings', 'voc-source-picker', managedSystemId],
          });
          for (const [queryKey, page] of lists) {
            const items = page?.items.filter(item => item.display_id.toUpperCase() !== displayId);
            if (page && items && items.length !== page.items.length) {
              const query = client.getQueryCache().find({ queryKey, exact: true });
              // Cancel the in-flight copy before changing the cached projection.
              void query?.cancel({ revert: true });
              query?.setState({ data: { ...page, items } });
            }
          }
        }
        throw error;
      }
    },
    retry: false,
    staleTime: 30_000,
  });

  const exactQuery = useCheckQuery({ ...exactOptions(displayId), enabled: active && displayId !== null && managedSystemId.length > 0 });
  const selection = active && selectedOption?.value === value && selectedOption.managedSystemId === managedSystemId
    ? selectedOption : undefined;
  const selectedList = useCheckQuery({
    ...listOptions(selection?.source.kind === 'list' ? selection.source.term : debouncedSearch),
    enabled: selection?.source.kind === 'list',
  });
  const selectedExact = useCheckQuery({
    ...exactOptions(selection?.displayId.toUpperCase() ?? null),
    enabled: selection?.source.kind === 'exact',
  });
  const selectedRead = selection?.source.kind === 'exact' ? selectedExact : selectedList;
  const confirmed = selection && selectedRead.confirmed !== undefined &&
    (selection.source.kind === 'exact'
      ? selectedExact.shown?.value === value
      : selectedList.shown?.items.some(item => item.id === value && item.primary_managed_system_id === managedSystemId))
    ? selection : undefined;

  // Server results are rendered as returned — the request is already scoped by
  // managed_system_id and searched by q. The exact-ID lookup result is only
  // prepended when the searched page lacks that display_id.
  const listRefused = withdrawsRecord(vocsQuery.error);
  const exactRefused = withdrawsRecord(exactQuery.error);
  const selectionRefused = listRefused || withdrawsRecord(selectedRead.error) || (
    exactRefused && selection?.displayId.toUpperCase() === displayId
  );
  useEffect(() => {
    if (selectionRefused && value !== null) onChange(null);
  }, [selectionRefused, value, onChange]);
  if (selectedOption !== null && (!selection || selectionRefused)) setSelectedOption(null);

  const options = useMemo((): PickerOption[] => {
    const items = (vocsQuery.shown?.items ?? []).filter(voc =>
      !exactRefused || voc.display_id.toUpperCase() !== displayId,
    );
    const serverOptions = items.map((voc) => ({
      value: voc.id,
      displayId: voc.display_id,
      label: `${voc.display_id} · ${voc.title}`,
    }));
    const exact = exactRefused ? undefined : exactQuery.shown;
    if (
      displayId !== null &&
      exact != null &&
      !items.some((voc) => voc.display_id.toUpperCase() === displayId)
    ) {
      return [exact, ...serverOptions];
    }
    return serverOptions;
  }, [vocsQuery.shown, exactQuery.shown, displayId, exactRefused]);

  // Keep the selected VOC's identity visible: when the current value is the
  // remembered selection and the server page no longer lists it, prepend it.
  const optionsWithSelected = useMemo((): PickerOption[] => {
    if (
      value !== null &&
      !selectionRefused &&
      selectedOption !== null &&
      selectedOption.value === value &&
      !options.some((option) => option.value === value)
    ) {
      return [selectedOption, ...options];
    }
    return options;
  }, [options, selectedOption, value, selectionRefused]);

  const handleChange = (nextValue: string) => {
    const picked = options.find((option) => option.value === nextValue);
    if (picked !== undefined) {
      setSelectedOption({
        ...picked, managedSystemId,
        source: exactQuery.shown === picked && displayId !== null
          ? { kind: 'exact', term: displayId }
          : { kind: 'list', term: debouncedSearch },
      });
    }
    onChange(nextValue);
  };

  const selectedReadIsSeparate = selection?.source.kind === 'list'
    ? selection.source.term !== debouncedSearch
    : selection !== undefined && selection.displayId.toUpperCase() !== displayId;
  return {
    confirmed: selectionRefused ? undefined : confirmed,
    options: optionsWithSelected,
    handleChange,
    setSearch,
    searching: debouncedSearch !== '',
    list: vocsQuery,
    failedReads: [vocsQuery, exactQuery, ...(selectedReadIsSeparate ? [selectedRead] : [])]
      .filter(read => (read.failed || read.rereadFailed) && !withdrawsRecord(read.error))
      .map(read => read.refetch),
  };
}

type CandidatePicker = ReturnType<typeof useVocSourceCandidates>;

export function VocSourcePicker(props: VocSourcePickerProps): ReactElement {
  const candidates = useVocSourceCandidates({ ...props, active: true });
  return <VocSourceField {...props} candidates={candidates} />;
}

export function VocSourceField({
  id, value, invalid, describedBy, candidates,
}: Pick<VocSourcePickerProps, 'id' | 'value' | 'invalid' | 'describedBy'> & { candidates: CandidatePicker }) {
  const { list: vocsQuery, options, handleChange, setSearch, searching, failedReads } = candidates;
  const hasPermissionListError =
    vocsQuery.error instanceof ApiError && vocsQuery.error.envelope.code.startsWith('permission.');
  const listErrorText = hasPermissionListError
    ? PERMISSION_BLOCKED_REASONS.vocInboxManagedSystem
    : VOC_SOURCE_PICKER_COPY.error;

  return (
    <div className="flex flex-col gap-1.5">
      <Combobox
        id={id}
        aria-invalid={invalid}
        {...(describedBy ? { 'aria-describedby': describedBy } : {})}
        options={options}
        value={value}
        onChange={handleChange}
        onSearchChange={setSearch}
        filterOptions={false}
        placeholder={VOC_SOURCE_PICKER_COPY.placeholder}
        searchPlaceholder={VOC_SOURCE_PICKER_COPY.searchPlaceholder}
        listboxLabel={VOC_SOURCE_PICKER_COPY.listboxLabel}
        emptyText={
          vocsQuery.isPending && vocsQuery.isFetching
            ? VOC_SOURCE_PICKER_COPY.loading
            : (vocsQuery.failed || vocsQuery.rereadFailed)
              ? listErrorText
              : VOC_SOURCE_PICKER_COPY.emptyText
        }
        {...(vocsQuery.shown?.page.has_more
          ? {
              footerText: searching
                ? VOC_SOURCE_PICKER_COPY.searchLimitHint
                : VOC_SOURCE_PICKER_COPY.limitHint,
            }
          : {})}
      />
      {vocsQuery.isPending && vocsQuery.isFetching && (
        <output className="text-xs text-text-muted">{VOC_SOURCE_PICKER_COPY.loading}</output>
      )}
      {(vocsQuery.failed || vocsQuery.rereadFailed) && (
        <p className="text-xs text-text-danger" role="alert">
          {listErrorText}
        </p>
      )}
      {failedReads.length > 0 && (
        <Button type="button" size="sm" variant="secondary" onClick={() => {
          for (const retry of failedReads) void retry();
        }}>다시 시도</Button>
      )}
      {vocsQuery.confirmed !== undefined && options.length === 0 && (
        <output className="text-xs text-text-muted">{VOC_SOURCE_PICKER_COPY.empty}</output>
      )}
    </div>
  );
}

VocSourcePicker.displayName = 'VocSourcePicker';
