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
type Draft = { note: string | null; savingGeneration: number | null };
type Deletion = {
  pending: string | null;
  deleting: boolean;
  settled: { id: string; nextId: string | null } | null;
  restoreFocus: string | null;
};
const EMPTY_DRAFT: Draft = { note: null, savingGeneration: null };
const EMPTY_DELETION: Deletion = { pending: null, deleting: false, settled: null, restoreFocus: null };

/**
 * The annotation editor: the persisted notes (server-owned, keyed by chartId + Scope), the draft text, save, and the
 * inline delete confirm. The editor's local state belongs to the Context while editing is available.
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
  const [{ note, savingGeneration }, setDraft] = useContextState(owner, EMPTY_DRAFT);
  const [{ pending: pendingDelete, deleting, settled, restoreFocus }, setDeletion] = useContextState(owner, EMPTY_DELETION);
  const saving = savingGeneration !== null;
  // A completion from a cancelled or replaced operation must not change the active editor.
  const draftGen = useRef(0);
  const deleteGen = useRef(0);
  const deleteButtons = useRef(new Map<string, HTMLButtonElement>());
  const focusOnConfirm = useRef(false);
  const committedOwner = useRef(owner);
  useLayoutEffect(() => {
    // Suspense can disconnect layout effects while keeping the same editor and its pending operations.
    if (committedOwner.current === owner) return;
    committedOwner.current = owner;
    draftGen.current++;
    deleteGen.current++;
    focusOnConfirm.current = false;
  }, [owner]);

  const openEditor = useCallback(() => {
    if (!enabled) return;
    draftGen.current++;
    setDraft({ note: '', savingGeneration: null });
  }, [enabled, setDraft]);
  const closeEditor = useCallback(() => {
    draftGen.current++;
    setDraft(EMPTY_DRAFT);
  }, [setDraft]);
  const setNote = (note: string) => setDraft(previous => ({ ...previous, note }));

  async function saveNote(range: Selection) {
    const text = (note ?? '').trim();
    if (!target || !text || saving || !adapter) return;
    const gen = draftGen.current;
    const failed = () => { if (gen === draftGen.current) toast(m('chartAnnotationSaveError')); };
    setDraft(previous => ({ ...previous, savingGeneration: gen }));
    try {
      const res = await adapter.saveAnnotation({ ...target, from: range.from, to: range.to, text });
      if (res.outcome !== 'ok') failed();
      else {
        refetch();
        if (gen === draftGen.current) { closeEditor(); toast(m('chartAnnotationSaved')); }
      }
    } catch { failed(); } finally {
      setDraft(previous => previous.savingGeneration === gen ? { ...previous, savingGeneration: null } : previous);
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
      setDeletion(previous => ({ ...previous, pending: null, deleting: false, restoreFocus: restore ? id : previous.restoreFocus }));
      focusOnConfirm.current = false;
    };
    setDeletion(previous => ({ ...previous, deleting: true }));
    try {
      const res = await adapter.deleteAnnotation({ ...target, id });
      if (stale()) {
        // The server removed the note; the session list is keyed by chart and Scope only, so it must still reload.
        if (res.outcome === 'ok') refetch();
        return;
      }
      if (res.outcome !== 'ok') { failed(); return; }
      toast(m('chartAnnotationDeleted'));
      setDeletion(previous => ({ ...previous, settled: { id, nextId } }));
      refetch();
    } catch { failed(); }
  }

  /** The delete the server accepted is gone from the list: drop the settled marker and the confirm. */
  const endSettled = useCallback(() => {
    setDeletion(previous => ({ ...EMPTY_DELETION, restoreFocus: previous.restoreFocus }));
  }, [setDeletion]);
  const setRestoreFocus = useCallback((restoreFocus: string | null) => {
    setDeletion(previous => ({ ...previous, restoreFocus }));
  }, [setDeletion]);

  /** The confirm row's Cancel: keep the note and hand focus back to the button that opened the confirm. */
  function cancelConfirm(id: string) {
    if (deleting) return;
    setDeletion(previous => ({ ...previous, pending: null, restoreFocus: id }));
  }

  return {
    query, annotations, refetch,
    note, setNote, saving, openEditor, closeEditor, saveNote,
    pendingDelete, startDelete: (pending: string) => {
      if (enabled) setDeletion(previous => ({ ...previous, pending }));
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
