import { fromConfirmed, type Decided } from '../../../../lib/query/use-read';
import { ListStateMessage } from '../../../../components/ListStateMessage';
import { mapUnknownError } from '../../../../lib/api/errorMapper';
import { mintIdempotencyKey } from '../../../../lib/api/idempotency';
import { ApiError } from '../../../../lib/api/types';
import { CLUSTER_SUGGESTION_COPY as COPY } from '../../../../lib/copy/voc-cluster';
import { useHostNavigate, useHostNotice, useHostSeam, useHostSearch } from '../../../../lib/host/host-seam';
import { searchHref } from '../../../../lib/host/search';
import type {
  DiscardVocClusterSuggestionResponse,
  VocClusterSuggestionItem,
  VocClusterSuggestionsResponse,
} from '@ap/feature-shared';
import { Button, ObjectRow, PermissionBlockedPanel, SkeletonRows } from '@ap/ui';
import { useQueryClient } from '@tanstack/react-query';
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { clusterSuggestionsKey, useClusterSuggestions } from '../../hooks/useClusterSuggestions';
import { useConfirmClusterSuggestion } from '../../hooks/useConfirmClusterSuggestion';
import { useDiscardClusterSuggestion } from '../../hooks/useDiscardClusterSuggestion';
import { useRestoreClusterSuggestion } from '../../hooks/useRestoreClusterSuggestion';
import { ClusterSuggestionPanel } from './ClusterSuggestionPanel';

type ReviewedSuggestion = Pick<
  VocClusterSuggestionItem,
  'id' | 'revision' | 'embedding_version' | 'source_hashes'
>;
type SuggestionRow =
  | { kind: 'pair'; item: VocClusterSuggestionItem }
  | { kind: 'undo'; item: ReviewedSuggestion; undo: UndoRecord };
type UndoRecord = {
  item: ReviewedSuggestion;
  position: number;
  result: DiscardVocClusterSuggestionResponse;
};
type FocusTarget = { kind: 'row' | 'undo' | 'list'; id: string; restored?: boolean };
function reviewedBody(item: ReviewedSuggestion, revision = item.revision) {
  return {
    expected_revision: revision,
    embedding_version: item.embedding_version,
    source_hashes: item.source_hashes,
  };
}
function reviewedFingerprint(item: ReviewedSuggestion) {
  return JSON.stringify({ id: item.id, body: reviewedBody(item) });
}
function denied(error: unknown) {
  return error instanceof ApiError && (error.status === 403 || error.status === 404);
}

/** Mounted only for the fourth tab; query data never owns undo or safe notices. */
export function ClusterSuggestionSession({
  managedSystemId,
  actorContext,
  children,
  onSlots,
}: {
  managedSystemId?: string | undefined;
  actorContext?: string | undefined;
  onSlots?: (slots: { panel: ReactNode; count: number | undefined }) => void;
  children: (slots: { list: ReactNode; panel: ReactNode; count: number | undefined }) => ReactNode;
}) {
  const query = useClusterSuggestions(managedSystemId, actorContext);
  const client = useQueryClient();
  const { notify } = useHostNotice();
  const { canLink } = useHostSeam();
  const navigate = useHostNavigate();
  const search = useHostSearch();
  // The host's hooks may return a new function or object each render; actOn feeds an effect, so it reads them here.
  const host = useRef({ notify, canLink, navigate, search });
  useEffect(() => {
    host.current = { notify, canLink, navigate, search };
  });
  const { mutateAsync: confirmSuggestion } = useConfirmClusterSuggestion();
  const { mutateAsync: discardSuggestion } = useDiscardClusterSuggestion();
  const { mutateAsync: restoreSuggestion } = useRestoreClusterSuggestion();
  const refetch = query.refetch;
  const readError = query.failed || query.rereadFailed;
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [undos, setUndos] = useState<UndoRecord[]>([]);
  const [removed, setRemoved] = useState<Set<string>>(new Set());
  const [{ message: notice, eventId: noticeId }, setNoticeEvent] = useState<{
    message: string | null;
    eventId: number;
  }>({ message: null, eventId: 0 });
  const setNotice = useCallback((message: string | null) => {
    setNoticeEvent((current) => ({
      message,
      eventId: current.eventId + (message === null ? 0 : 1),
    }));
  }, []);
  const [pending, setPending] = useState<Set<string>>(new Set());
  const [blocked, setBlocked] = useState<Set<string>>(new Set());
  const [focus, setFocus] = useState<FocusTarget | null>(null);
  const alive = useRef(false);
  const locks = useRef(new Set<string>());
  const intents = useRef(new Map<string, { fingerprint: string; key: string }>());
  const rowNodes = useRef(new Map<string, HTMLDivElement>());
  const undoNodes = useRef(new Map<string, HTMLButtonElement>());
  const listNode = useRef<HTMLDivElement>(null);
  const readDenied = readError && denied(query.error);
  const items = useMemo(
    () => (query.shown?.items ?? []).filter((item) => !removed.has(item.id)),
    [query.shown, removed],
  );
  const rows = useMemo(() => {
    const rows: SuggestionRow[] = items
      .filter((entry) => !undos.some((undo) => undo.item.id === entry.id))
      .map((entry) => ({ kind: 'pair', item: entry }));
    for (const undo of [...undos].sort((a, b) => a.position - b.position))
      rows.splice(Math.max(0, undo.position), 0, { kind: 'undo', item: undo.item, undo });
    return rows;
  }, [items, undos]);
  const item = items.find((candidate) => candidate.id === selectedId) ?? null;
  const confirmed = query.confirmed;

  useEffect(() => {
    alive.current = true;
    // The Set and Map are created once and never replaced, so the cleanup clears the same instances.
    const lockedIds = locks.current;
    const submitIntents = intents.current;
    return () => {
      alive.current = false;
      lockedIds.clear();
      submitIntents.clear();
    };
  }, []);
  useEffect(() => {
    if (!readDenied) return;
    setUndos([]);
    setSelectedId(null);
    setNotice(mapUnknownError(query.error).message);
    intents.current.clear();
  }, [readDenied, query.error, setNotice]);
  useEffect(() => {
    if (
      query.confirmed !== undefined &&
      selectedId &&
      !query.confirmed.items.some((entry) => entry.id === selectedId)
    ) {
      setSelectedId(null);
      if (!locks.current.has(selectedId)) intents.current.delete(selectedId);
    }
  }, [query.confirmed, selectedId]);
  useEffect(() => {
    const cancelTimers = undos.map((undo) => {
      let timer: ReturnType<typeof setTimeout>;
      const expire = () => {
        const remaining = Date.parse(undo.result.undo_until) - Date.now();
        if (remaining > 0) {
          timer = setTimeout(expire, remaining);
          return;
        }
        if (undoNodes.current.get(undo.item.id) === document.activeElement)
          setFocus({ kind: 'list', id: '' });
        setUndos((current) => current.filter((entry) => entry.item.id !== undo.item.id));
        intents.current.delete(undo.item.id);
      };
      timer = setTimeout(expire, Math.max(0, Date.parse(undo.result.undo_until) - Date.now()));
      return () => clearTimeout(timer);
    });
    return () => {
      for (const cancel of cancelTimers) cancel();
    };
  }, [undos]);
  useEffect(() => {
    if (!focus) return;
    const target =
      focus.kind === 'row'
        ? rowNodes.current.get(focus.id)
        : focus.kind === 'undo'
          ? undoNodes.current.get(focus.id)
          : listNode.current;
    // Focus that waits for a restored row ends when the person goes on to another control (#4819).
    const onFocusIn = () => {
      if (focus.restored) setFocus(null);
    };
    if (target) {
      target.focus();
      setFocus(null);
      return;
    }
    const fallback = setTimeout(() => {
      listNode.current?.focus();
      setFocus(null);
    }, 1000);
    document.addEventListener('focusin', onFocusIn);
    return () => {
      clearTimeout(fallback);
      document.removeEventListener('focusin', onFocusIn);
    };
  }, [focus]);

  const removePair = useCallback(
    (id: string) => {
      setRemoved((current) => new Set(current).add(id));
      setUndos((current) => current.filter((entry) => entry.item.id !== id));
      client.setQueryData<VocClusterSuggestionsResponse>(
        clusterSuggestionsKey(managedSystemId, actorContext),
        (data) =>
          data?.available
            ? { ...data, items: data.items.filter((entry) => entry.id !== id) }
            : data,
      );
    },
    [client, managedSystemId, actorContext],
  );
  const actOn = useCallback(
    async (
      ...args: [action: 'confirm' | 'discard', target: Decided<ReviewedSuggestion>] | [action: 'restore', undo: UndoRecord]
    ) => {
      const [action, input] = args;
      const undo = action === 'restore' ? input : undefined;
      const captured = action === 'restore' ? input.item : input.value;
      if (locks.current.has(captured.id)) return;
      if (undo && Date.now() >= Date.parse(undo.result.undo_until)) {
        setUndos((current) => current.filter((entry) => entry.item.id !== captured.id));
        return;
      }
      locks.current.add(captured.id);
      setPending((current) => new Set(current).add(captured.id));
      const body =
        action === 'discard'
          ? { expected_revision: captured.revision }
          : reviewedBody(captured, undo?.result.revision ?? captured.revision);
      const fingerprint = JSON.stringify({ suggestionId: captured.id, action, exactBody: body });
      const previous = intents.current.get(captured.id);
      const key = previous?.fingerprint === fingerprint ? previous.key : mintIdempotencyKey();
      intents.current.set(captured.id, { fingerprint, key });
      const position = rows.findIndex((entry) => entry.item.id === captured.id);
      try {
        const intent = { id: captured.id, idempotencyKey: key, actorContext };
        if (action === 'confirm') {
          const result = await confirmSuggestion({ ...intent, target: input });
          if (!alive.current) return;
          removePair(captured.id);
          setSelectedId(null);
          setNotice(null);
          const nextId = items.find((entry) => entry.id !== captured.id)?.id;
          setFocus(nextId ? { kind: 'row', id: nextId } : null);
          const clusterPath = `/voc-clusters/${result.voc_cluster_id}`;
          const { notify, canLink, navigate, search } = host.current;
          notify({
            tone: 'success',
            message: COPY.created,
            action: {
              label: COPY.clusterLink,
              onAction: () =>
                navigate(
                  canLink(clusterPath)
                    ? clusterPath
                    : searchHref('/voc-clusters', { ...search, selected: result.voc_cluster_id }),
                ),
            },
          });
        } else if (action === 'discard') {
          const result = await discardSuggestion({
            ...intent,
            target: input,
          });
          if (!alive.current) return;
          setRemoved((current) => new Set(current).add(captured.id));
          setSelectedId(null);
          setNotice(null);
          if (Date.parse(result.undo_until) > Date.now()) {
            setUndos((current) => [
              ...current.filter((entry) => entry.item.id !== captured.id),
              {
                item: {
                  id: captured.id,
                  revision: captured.revision,
                  embedding_version: captured.embedding_version,
                  source_hashes: captured.source_hashes,
                },
                position,
                result,
              },
            ]);
            setFocus({ kind: 'undo', id: captured.id });
          } else setFocus({ kind: 'list', id: '' });
        } else {
          await restoreSuggestion({
            ...intent,
            body: reviewedBody(captured, undo?.result.revision ?? captured.revision),
          });
          if (!alive.current) return;
          const undoHadFocus = undoNodes.current.get(captured.id) === document.activeElement;
          setUndos((current) => current.filter((entry) => entry.item.id !== captured.id));
          setRemoved((current) => {
            const next = new Set(current);
            next.delete(captured.id);
            return next;
          });
          if (undoHadFocus) setFocus({ kind: 'row', id: captured.id, restored: true });
        }
        intents.current.delete(captured.id);
      } catch (error) {
        if (!alive.current) return;
        setNotice(mapUnknownError(error).message);
        if (error instanceof ApiError && error.code === 'conflict.stale_write') {
          setBlocked((current) => new Set(current).add(reviewedFingerprint(captured)));
          setNotice(COPY.stale);
          void refetch();
        }
        if (denied(error)) {
          removePair(captured.id);
          setSelectedId(null);
        }
        if (
          action === 'restore' &&
          error instanceof ApiError &&
          [403, 404, 409].includes(error.status)
        ) {
          setUndos((current) => current.filter((entry) => entry.item.id !== captured.id));
        }
        if (error instanceof ApiError && error.status >= 400 && error.status < 500)
          intents.current.delete(captured.id);
      } finally {
        locks.current.delete(captured.id);
        if (alive.current)
          setPending((current) => {
            const next = new Set(current);
            next.delete(captured.id);
            return next;
          });
      }
    },
    [
      actorContext,
      rows,
      items,
      confirmSuggestion,
      discardSuggestion,
      restoreSuggestion,
      removePair,
      refetch,
      setNotice,
    ],
  );

  const list = (
    <div ref={listNode} tabIndex={-1} aria-label={COPY.tab}>
      {readError && !readDenied && (
        <ListStateMessage
          variant="error"
          title={COPY.error}
          body={COPY.retryBody}
          action={{ label: COPY.retry, onClick: () => void refetch() }}
        />
      )}
      {query.isPending ? (
        <SkeletonRows count={3} size="compact" />
      ) : readDenied ? (
        <PermissionBlockedPanel
          state="denied"
          category={COPY.tab}
          reason={COPY.denied}
          className="m-4"
        />
      ) : readError && rows.length === 0 ? null : query.shown?.available === false ? (
        <ListStateMessage variant="empty" title={COPY.unavailable} body={COPY.unavailableBody} />
      ) : rows.length === 0 ? (
        <ListStateMessage variant="empty" title={COPY.empty} body={COPY.emptyBody} />
      ) : (
        rows.map((row) =>
          row.kind === 'undo' ? (
            <div
              key={row.item.id}
              className="flex items-center gap-3 border-b border-border-subtle px-5 py-3"
            >
              <output className="text-sm text-text-muted">{COPY.discarded}</output>
              <Button
                variant="secondary"
                size="sm"
                aria-disabled={pending.has(row.item.id) || undefined}
                className="aria-disabled:cursor-not-allowed aria-disabled:opacity-50"
                ref={(node) => {
                  if (node) {
                    undoNodes.current.set(row.item.id, node);
                    if (focus?.kind === 'undo' && focus.id === row.item.id) {
                      node.focus();
                      setFocus(null);
                    }
                  } else undoNodes.current.delete(row.item.id);
                }}
                onClick={() => {
                  if (!pending.has(row.item.id)) void actOn('restore', row.undo);
                }}
              >
                {COPY.undo}
              </Button>
            </div>
          ) : (
            <ObjectRow
              key={row.item.id}
              selected={selectedId === row.item.id}
              title={`${row.item.vocs[0].display_id} · ${row.item.vocs[0].title}`}
              meta={`${row.item.vocs[1].display_id} · ${row.item.vocs[1].title}`}
              density="default"
              ref={(node) => {
                if (node) {
                  rowNodes.current.set(row.item.id, node);
                  if (focus?.kind === 'row' && focus.id === row.item.id) {
                    node.focus();
                    setFocus(null);
                  }
                } else rowNodes.current.delete(row.item.id);
              }}
              onClick={() => {
                setSelectedId(row.item.id);
                if (!blocked.has(reviewedFingerprint(row.item))) setNotice(null);
                if (selectedId !== row.item.id) intents.current.delete(row.item.id);
              }}
            />
          ),
        )
      )}
    </div>
  );
  const panel = useMemo(() => {
    if (!item && !notice) return null;
    const fingerprint = item && reviewedFingerprint(item);
    const reviewed = fingerprint && !readError && !blocked.has(fingerprint)
      ? fromConfirmed({ suggestions: { confirmed } }, ({ suggestions }) =>
          suggestions.items.find((candidate) => reviewedFingerprint(candidate) === fingerprint))
      : undefined;
    return (
      <ClusterSuggestionPanel
        item={readDenied ? null : item}
        notice={notice}
        noticeId={noticeId}
        fallbackRef={listNode}
        pending={item ? pending.has(item.id) : false}
        blocked={!reviewed}
        onConfirm={() => {
          if (reviewed) void actOn('confirm', reviewed);
        }}
        onDiscard={() => {
          if (reviewed) void actOn('discard', reviewed);
        }}
        onClose={() => {
          setSelectedId(null);
          setNotice(null);
          setFocus({ kind: 'list', id: '' });
        }}
        onReload={() => void refetch()}
      />
    );
  }, [item, notice, noticeId, readDenied, pending, confirmed, readError, blocked, actOn, refetch, setNotice]);
  const count = query.shown?.available === true && !readDenied
    ? items.filter((entry) => !undos.some((undo) => undo.item.id === entry.id)).length
    : undefined;
  useEffect(() => {
    onSlots?.({ panel, count });
  }, [onSlots, panel, count]);
  useEffect(() => () => onSlots?.({ panel: null, count: undefined }), [onSlots]);
  return children({ list, panel, count });
}
