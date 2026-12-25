import { useMemo, useRef, useLayoutEffect, type RefObject } from 'react';
import { UNDO_WINDOW_MS, useI18n } from '@ap/kernel';
import { useHostPlatformSelector } from '@ap/kernel/host';
import { MAX_SHEETS, type Board } from '../board/boardModel';
import { readBoardSession, reloadBoardSession, useBoardSession } from '../board/boardSession';
import { boardText } from '../board/text';
import { useForPerson } from './forPerson';
import { startTabs, type LiveTabs, type ShownTab } from './liveTabs';
import { changeLayouts, layoutList, layoutOfTab, unusedName, type LayoutAction, type LayoutAnswer, type LayoutItem, type LayoutUndo } from './savedLayouts';
import { tabNames } from './tabNames';
import { tabsText } from './text';

/** Why a change was not made, in words. `retry`: the same change may go through the next time. */
export type LayoutRefusal = { answer: Exclude<LayoutAnswer['answer'], 'saved' | 'unchanged'>; message: string; retry: boolean };
/** A layout in the list. `about` tells two of one name apart: the `titles` of its screens and `when`, the period of the first one. */
export type LayoutRow = LayoutItem & { about: string; titles: string; when: string | null };
/** The layout of an open tab, for its card: `name` is null where the tab says it already. */
export type LayoutMark = { name: string; changed: boolean };

/**
 * The person's saved layouts for the shell's one place that shows them (#4523). What a change writes is decided in `savedLayouts.ts`; this carries it
 * out, says that it was done only once it is stored, and gives the reason where it was not.
 */
export function useSavedLayouts({ tabs, shown, last, onList }: {
  tabs: LiveTabs | null; shown: ShownTab; last: RefObject<ShownTab | null>; onList: (change: LayoutAnswer['list']) => void;
}) {
  const { userId, registry, toast } = useHostPlatformSelector(({ user, registry, toast }) => ({ userId: user.id, registry, toast }), 'shallow');
  const { lang, tx } = useI18n();
  const { layouts: text, undo: undoLabel, unknown } = tabsText(lang);
  const boardWords = boardText(lang);
  const prefix = boardWords.sheetPrefix;
  const { board, storageNotice, unreadable } = useBoardSession(userId, prefix);
  const forPerson = useForPerson();

  // A person with one tab has no list yet, and saves that tab all the same.
  const held = useMemo(() => tabs ?? startTabs(null, shown), [tabs, shown]);
  const marks = useMemo(() => new Map(held.board.sheets.flatMap(({ id }): [string, LayoutMark][] => {
    const layout = layoutOfTab(held, id, board);
    return layout ? [[id, { name: layout.sheet.name, changed: layout.changed }]] : [];
  })), [held, board]);
  const rows = useMemo(() => {
    const names = tabNames(registry, board.sheets.map(sheet => ({ ...sheet, name: '' })), new Map(), { lang, tx, unknown });
    return layoutList(board, tabs).map((item): LayoutRow => { const { title: titles = '', when = null } = names.get(item.id) ?? {}; return { ...item, titles, when, about: [titles, when].filter(Boolean).join(' · ') }; });
  }, [registry, board, tabs, lang, tx, unknown]);

  const reload = () => { reloadBoardSession(userId, prefix); };
  const messageOf = (answer: LayoutRefusal['answer'], of: keyof typeof text.failed): string => {
    switch (answer) {
      case 'failed': return text.failed[of];
      case 'newer': return boardWords.storageNewer;
      case 'full': return text.full(MAX_SHEETS, rows.length < board.sheets.length);
      case 'needs-name': return text.needsName;
      case 'blank': case 'duplicate': case 'conflict': case 'gone': case 'changed': case 'nothing': return text[answer];
    }
  };
  /** Null once it is stored, or when there is nothing to store. */
  const change = (action: LayoutAction): { refusal: LayoutRefusal | null; undo: LayoutUndo | null; done: boolean } => {
    const { answer, list, undo } = changeLayouts({ userId, prefix }, { tabs, shown, last: last.current }, action);
    if (answer === 'saved') { onList(list); return { refusal: null, undo, done: true }; }
    // The refusal is about what is stored now, so that is what the list shows from here on.
    if (answer !== 'newer' && answer !== 'failed') reload();
    const of = action.do === 'save-as' ? 'save' : action.do;
    return { refusal: answer === 'unchanged' ? null : { answer, message: messageOf(answer, of), retry: answer === 'failed' }, undo: null, done: false };
  };
  /** Runs from a toast, so a refusal is told in one too. */
  const undo = (step: LayoutUndo) => {
    const { refusal } = change({ do: 'undo', step });
    if (refusal) toast(refusal.message, { tone: 'warning', ...(refusal.retry && { action: { label: text.retry, onAction: undoLater(step) } }) });
  };
  const latest = useRef(undo);
  useLayoutEffect(() => { latest.current = undo; });
  /** Made with its toast, for the person who is there then. */
  const undoLater = (step: LayoutUndo) => forPerson(() => { latest.current(step); });
  const say = (message: string, step: LayoutUndo | null) => {
    toast(message, { durationMs: UNDO_WINDOW_MS, ...(step && { action: { label: undoLabel, onAction: undoLater(step) } }) });
  };

  return {
    rows, marks,
    /** Said in place of an empty list, which would be untrue. */
    notice: unreadable ? text.unreadable : storageNotice === 'newer' ? boardWords.storageNewer : storageNotice === 'corrupt' && rows.length === 0 ? boardWords.storageCorrupt : null,
    unused: (name: string) => unusedName(board.sheets, name),
    reload,
    /** `name` null saves over the layout the tab has. `done` false without a refusal: it is stored like that already. */
    save: (name: string | null) => {
      const { refusal, undo: step, done } = change(name === null ? { do: 'save' } : { do: 'save-as', name });
      if (done) say(text.saved((name ?? marks.get(shown.tab)?.name ?? '').trim()), step);
      return { refusal, done };
    },
    rename: (id: string, name: string) => change({ do: 'rename', id, name }).refusal,
    remove: ({ id, name }: LayoutRow) => {
      const { refusal, undo: step, done } = change({ do: 'delete', id });
      if (done) say(text.removed(name), step);
      return refusal;
    },
    /** The Board as it is stored now, for opening `id`. Null, and the person is told, when another window deleted it. */
    boardWith: (id: string): Board | null => {
      reload();
      const now = readBoardSession(userId, prefix).board;
      if (now.sheets.some(sheet => sheet.id === id)) return now;
      toast(text.gone, { tone: 'warning' });
      return null;
    },
  };
}
export type SavedLayouts = ReturnType<typeof useSavedLayouts>;
