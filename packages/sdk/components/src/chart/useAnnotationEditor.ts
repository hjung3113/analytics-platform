import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, type RefObject } from 'react';
import { useMessages, usePlatform, usePlatformQuery, type QueryState } from '@ap/kernel';
import type { AnnotationQuery, PlatformAdapter } from '@ap/contracts';
import { COMPONENTS_MESSAGES } from '../messages';
import type { Selection } from './useChartRange';
import { useContextState } from './useContextState';

type AnnotationList = Awaited<ReturnType<PlatformAdapter['listAnnotations']>>['data'];
/** What the editor reads and writes: the platform's annotation port, or nothing outside a platform (#1953 C). */
type AnnotationIo = {
  query: Pick<QueryState<AnnotationList>, 'response' | 'refetch'>;
  adapter: Pick<PlatformAdapter, 'saveAnnotation' | 'deleteAnnotation'> | null;
  toast: (text: string) => void;
};
type EditorArgs = { contextKey: string; chartId: string; scopeId: string | null; canAnnotate: boolean; axisKind?: AnnotationQuery['axisKind']; from?: string | null; to?: string | null };
type AnnotationTarget = { chartId: string; scopeId: string };
type Deletion = {
  deletingId: string | null;
  settled: { id: string; nextId: string | null } | null;
  restoreFocus: string | null;
};
const EMPTY_DELETION: Deletion = { deletingId: null, settled: null, restoreFocus: null };

/**
 * The annotation editor: the persisted notes (server-owned, keyed by chartId + Scope), the draft text, save, and the
 * inline delete confirm. The draft and pre-submit confirmation belong to the Context while editing is available.
 * Submitted writes also belong to the chart and Scope that received them.
 */
export function useAnnotationEditor({ contextKey, chartId, scopeId, canAnnotate, axisKind, from, to }: EditorArgs) {
  const { adapter, toast } = usePlatform();
  const target = canAnnotate && scopeId !== null ? { chartId, scopeId } : null;
  // A row belongs to one site: the Scope is part of the query identity, so a site switch hides the previous site's notes.
  const query = usePlatformQuery(signal => adapter.listAnnotations({ chartId, scopeId, axisKind, from, to }, signal), { pageInputs: [chartId, scopeId, axisKind, from, to], enabled: target !== null, identity: 'session' });
  return useEditorState(JSON.stringify([contextKey, target !== null]), target, { query, adapter, toast });
}

const NO_ANNOTATIONS: AnnotationIo = { query: { response: null, refetch: () => {} }, adapter: null, toast: () => {} };
/** Outside a platform there is no annotation store: the same editor shape with no notes, and save or delete do nothing (Annotate is not drawn). */
export function useNoAnnotationEditor() {
  return useEditorState('', null, NO_ANNOTATIONS);
}

function useEditorState(owner: string, target: AnnotationTarget | null, { query, adapter, toast }: AnnotationIo) {
  const m = useMessages(COMPONENTS_MESSAGES);
  const enabled = target !== null;
  const annotations = useMemo(() => (enabled ? query.response?.data?.items ?? [] : []), [enabled, query.response]);
  const refetch = query.refetch;
  const targetKey = target && JSON.stringify([target.chartId, target.scopeId]);
  const writeOwner = JSON.stringify([owner, targetKey]);
  const [note, setDraft] = useContextState<string | null>(owner, null);
  const [pending, setPending] = useContextState<string | null>(owner, null);
  const [savingGeneration, setSavingGeneration] = useContextState<number | null>(writeOwner, null);
  const [{ deletingId, settled, restoreFocus }, setDeletion] = useContextState(writeOwner, EMPTY_DELETION);
  const saving = savingGeneration !== null;
  const deleting = deletingId !== null;
  const pendingDelete = pending ?? deletingId;
  // A completion stays stale even if the editor returns to the same write target.
  const draftGen = useRef(0);
  const deleteGen = useRef(0);
  const deleteButtons = useRef(new Map<string, HTMLButtonElement>());
  const focusOnConfirm = useRef(false);
  const committed = useRef({ writeOwner, targetKey, refetch });
  useLayoutEffect(() => {
    // Suspense can disconnect layout effects while keeping the same editor and its pending operations.
    if (committed.current.writeOwner !== writeOwner) {
      draftGen.current++;
      deleteGen.current++;
      focusOnConfirm.current = false;
    }
    committed.current = { writeOwner, targetKey, refetch };
  }, [writeOwner, targetKey, refetch]);

  function refreshAfterWrite() {
    // A visible matching target needs a refresh even if the initiating editor is stale.
    // An inactive target is re-read when its query is observed again.
    if (committed.current.targetKey === targetKey) committed.current.refetch();
  }

  const openEditor = useCallback(() => {
    if (!enabled) return;
    draftGen.current++;
    setDraft('');
    setSavingGeneration(null);
  }, [enabled, setDraft, setSavingGeneration]);
  const closeEditor = useCallback(() => {
    draftGen.current++;
    setDraft(null);
    setSavingGeneration(null);
  }, [setDraft, setSavingGeneration]);

  async function saveNote(range: Selection) {
    const text = (note ?? '').trim();
    if (!target || !text || saving || !adapter) return;
    const gen = draftGen.current;
    const failed = () => { if (gen === draftGen.current) toast(m('chartAnnotationSaveError')); };
    setSavingGeneration(gen);
    try {
      const res = await adapter.saveAnnotation({ ...target, from: range.from, to: range.to, text });
      if (res.outcome !== 'ok') failed();
      else {
        refreshAfterWrite();
        if (gen === draftGen.current) { closeEditor(); toast(m('chartAnnotationSaved')); }
      }
    } catch { failed(); } finally {
      setSavingGeneration(previous => previous === gen ? null : previous);
    }
  }

  async function deleteNote(id: string) {
    if (!target || deleting || !adapter) return;
    const mineIds = annotations.filter(a => a.mine).map(a => a.id);
    const nextId = mineIds[mineIds.indexOf(id) + 1] ?? null;
    const gen = deleteGen.current;
    const stale = () => gen !== deleteGen.current;
    const failed = () => {
      if (stale()) return;
      toast(m('chartAnnotationDeleteError'));
      const restore = focusOnConfirm.current;
      setPending(null);
      setDeletion(previous => ({ ...previous, deletingId: null, restoreFocus: restore ? id : previous.restoreFocus }));
      focusOnConfirm.current = false;
    };
    setPending(null);
    setDeletion(previous => ({ ...previous, deletingId: id }));
    try {
      const res = await adapter.deleteAnnotation({ ...target, id });
      if (res.outcome !== 'ok') { failed(); return; }
      if (!stale()) {
        toast(m('chartAnnotationDeleted'));
        setDeletion(previous => ({ ...previous, settled: { id, nextId } }));
      }
      refreshAfterWrite();
    } catch { failed(); }
  }

  /** The delete the server accepted is gone from the list: drop the settled marker and the confirm. */
  const endSettled = useCallback(() => {
    setPending(null);
    setDeletion(previous => ({ ...EMPTY_DELETION, restoreFocus: previous.restoreFocus }));
  }, [setPending, setDeletion]);
  const setRestoreFocus = useCallback((restoreFocus: string | null) => {
    setDeletion(previous => ({ ...previous, restoreFocus }));
  }, [setDeletion]);

  /** The confirm row's Cancel: keep the note and hand focus back to the button that opened the confirm. */
  function cancelConfirm(id: string) {
    if (deleting) return;
    setPending(null);
    setRestoreFocus(id);
  }

  return {
    query, annotations, refetch,
    note, setNote: (text: string) => setDraft(text), saving, openEditor, closeEditor, saveNote,
    pendingDelete, startDelete: (pending: string) => {
      if (enabled) setPending(pending);
    }, deleting, deleteNote, cancelConfirm,
    deleteButtons, focusOnConfirm,
    settled, endSettled, restoreFocus, setRestoreFocus,
  };
}

export type AnnotationEditor = ReturnType<typeof useEditorState>;

/**
 * Focus handoff after a delete (06 §26). The Frame supplies its own return targets.
 */
export function useAnnotationDeleteFocus(editor: AnnotationEditor, anchors: { annotateButton: RefObject<HTMLButtonElement | null>; brushToggle: RefObject<HTMLButtonElement | null>; returnToAnnotate?: () => void }) {
  const { annotations, settled, endSettled, restoreFocus, setRestoreFocus, deleteButtons, focusOnConfirm } = editor;
  const { annotateButton, brushToggle, returnToAnnotate } = anchors;
  // 06 §26: the confirm row unmounts, so focus moves only if it is still on that row — the next note's delete button, else Annotate.
  useEffect(() => {
    if (!settled || annotations.some(a => a.id === settled.id)) return;
    const onConfirm = focusOnConfirm.current;
    focusOnConfirm.current = false;
    endSettled();
    if (!onConfirm) return;
    const next = settled.nextId ? deleteButtons.current.get(settled.nextId) : undefined;
    if (!next && returnToAnnotate) { returnToAnnotate(); return; }
    const fallback = annotateButton.current && !annotateButton.current.disabled ? annotateButton.current : brushToggle.current;
    (next ?? fallback)?.focus({ preventScroll: true });
  }, [annotations, settled, endSettled, focusOnConfirm, deleteButtons, annotateButton, brushToggle, returnToAnnotate]);
  // Cancel and failure keep the note: focus goes back to the button that opened the confirm.
  useEffect(() => {
    if (restoreFocus === null) return;
    deleteButtons.current.get(restoreFocus)?.focus({ preventScroll: true });
    setRestoreFocus(null);
  }, [restoreFocus, deleteButtons, setRestoreFocus]);
}
