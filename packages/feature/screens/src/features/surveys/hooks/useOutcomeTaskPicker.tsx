import { behindGate } from '../../../lib/query/read-retention';
import { useQueryClient } from '@tanstack/react-query';
import * as React from 'react';

import { listTasks } from '../../../lib/api/tasks';
import { isPermissionDenied } from '../../../lib/api/types';
import { SURVEY_OUTCOME_LINK_COPY as COPY } from '../../../lib/copy/survey-builder';
import { useCheckQuery } from '../../../lib/query/use-read';
import { useOutcomeTaskSearch } from './useOutcomeTaskSearch';

function PickerStatus({
  onShowingChange,
  selectionError,
  loading,
  failed,
  empty,
}: {
  onShowingChange: (open: boolean) => void;
  selectionError?: string | undefined;
  loading: boolean;
  failed: boolean;
  empty: boolean;
}) {
  // Combobox mounts emptyContent for the lifetime of the popup, even with options.
  React.useLayoutEffect(() => {
    onShowingChange(true);
    return () => onShowingChange(false);
  }, [onShowingChange]);

  return (
    <>
      {selectionError && <p role="alert" className="px-3 py-2 text-sm text-text-muted">{selectionError}</p>}
      {failed && (
        <p role="alert" className="px-3 py-2 text-sm text-text-muted">
          {selectionError ? COPY.taskSearchLoadError : COPY.taskLoadError}
        </p>
      )}
      {(loading || empty) && (
        <p role="status" className="px-3 py-2 text-sm text-text-muted">
          {loading ? '불러오는 중…' : COPY.taskSearchEmpty}
        </p>
      )}
    </>
  );
}

export function useOutcomeTaskPicker({
  enabled,
  scope,
  systemId,
  taskId,
  selectionError,
}: {
  enabled: boolean;
  scope: string;
  systemId: string;
  taskId: string | null;
  selectionError?: string | undefined;
}) {
  const { term, waiting, setDraft } = useOutcomeTaskSearch(scope);
  const pickerId = React.useId();
  const [showing, setShowing] = React.useState({ open: false, generation: 0 });
  const onShowingChange = React.useCallback((open: boolean) => {
    setShowing((previous) => ({
      open,
      generation: previous.generation + Number(open),
    }));
  }, []);
  const client = useQueryClient();
  const ready = enabled && showing.open && !waiting;
  const query = useCheckQuery({
    queryKey: ['tasks', 'survey-outcome-picker', pickerId, showing.generation, scope, systemId, ready ? term : null],
    meta: behindGate('tasks', systemId),
    enabled: ready,
    staleTime: 0,
    retry: false,
    queryFn: ({ signal }) => listTasks({
      managed_system_id: systemId,
      ...(term ? { q: term } : {}),
      limit: 20,
      signal,
    }),
  });

  // A key switch can expose that key's old success while its replacement read is running.
  const settled = ready && query.fetchStatus === 'idle';
  const failure = settled && (query.failed || query.rereadFailed) ? query.error : null;
  // Only the current showing can reset the current selection's exact read.
  React.useLayoutEffect(() => {
    if (taskId && isPermissionDenied(failure) && failure.detail?.reason === 'role_required') {
      void client.resetQueries({ queryKey: ['task', taskId], exact: true });
    }
  }, [client, failure, taskId]);

  const candidates = settled && query.confirmed
    ? query.confirmed.items.filter((task) => task.primary_managed_system_id === systemId && task.id !== taskId)
    : [];
  const loading = enabled && (!settled || query.isPending);
  return {
    candidates,
    loading,
    onSearchChange: setDraft,
    emptyContent: (
      <PickerStatus
        onShowingChange={onShowingChange}
        selectionError={selectionError}
        loading={loading}
        failed={failure !== null}
        empty={settled && query.confirmed !== undefined && candidates.length === 0}
      />
    ),
  };
}
