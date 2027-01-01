import { useMemo, useRef, useLayoutEffect, useState, type RefObject } from 'react';
import { UNDO_WINDOW_MS, useI18n } from '@ap/kernel';
import { useHostPlatformSelector } from '@ap/kernel/host';
import { hasAddress, layoutWithSuccessors } from './layout/menus';
import { MAX_SHEETS, type TabLayoutDoc } from './layout/model';
import { reloadTabLayoutSession, useTabLayoutSession } from './layout/session';
import type { StorageNotice } from './layout/store';
import { layoutStorageText } from './layout/text';
import { useForPerson } from './forPerson';
import { projectionOf, type LiveTabs, type ShownTab } from './liveTabs';
import { changeLayouts, layoutList, layoutOfTab, readSavedBoard, readSavedBoardOutcome, unusedName, type LayoutAction, type LayoutAnswer, type LayoutItem, type LayoutUndo } from './savedLayouts';
import { tabNames } from './tabNames';
import { tabsText } from './text';

/** Why a change was not made, in words. `retry`: the same change may go through the next time. */
export type LayoutRefusal = { answer: Exclude<LayoutAnswer['answer'], 'saved' | 'unchanged'>; message: string; retry: boolean };
/**
 * A layout in the list. `about` tells two of one name apart: its screens with their places, the period the screens share, and its number while another
 * reads the same; screens of different periods are each told with theirs. A screen that the person may not open gives neither its title nor its place or period.
 */
export type LayoutRow = LayoutItem & { about: string };
/** The layout of an open tab, for its card: `name` is null where the tab says it already. */
export type LayoutMark = { name: string; changed: boolean };

/**
 * The person's saved layouts for the shell's one place that shows them (#4523). What a change writes is decided in `savedLayouts.ts`; this carries it
 * out, says that it was done only once it is stored, and gives the reason where it was not.
 */
export function useSavedLayouts({ tabs, held, shown, last, onList }: {
  /** `held`: `tabs`, or the one tab of a person who has no list yet, and who saves it all the same. */
  tabs: LiveTabs | null; held: LiveTabs; shown: ShownTab; last: RefObject<ShownTab | null>; onList: (change: LayoutAnswer['list']) => void;
}) {
  const { userId, registry, canOpen, toast } = useHostPlatformSelector(({ user, registry, canOpen, toast }) => ({ userId: user.id, registry, canOpen, toast }), 'shallow');
  const { lang, tx } = useI18n();
  const { layouts: text, undo: undoLabel, unknown, denied } = tabsText(lang);
  const layoutWords = layoutStorageText(lang);
  const prefix = layoutWords.sheetPrefix;
  const { doc: stored, storageNotice, unreadable } = useTabLayoutSession(userId, prefix);
  const board = useMemo(() => layoutWithSuccessors(registry, stored), [registry, stored]);
  const forPerson = useForPerson();

  const [copies] = useState(() => new Map<string, number>());
  const marks = useMemo(() => new Map(held.board.sheets.flatMap(({ id }): [string, LayoutMark][] => {
    const layout = layoutOfTab(held, id, board);
    return layout ? [[id, { name: layout.sheet.name, changed: layout.changed }]] : [];
  })), [held, board]);
  const words = useMemo(() => ({ lang, tx, unknown, denied, canOpen }), [lang, tx, unknown, denied, canOpen]);
  const rows = useMemo(() => {
    const names = tabNames(registry, board.sheets.map(sheet => ({ ...sheet, name: '' })), new Map(), words);
    // Once more with the layout's own name, for the number of two that share the name, the screens and the period.
    const whole = tabNames(registry, board.sheets.map(sheet => ({ ...sheet, name: `${sheet.name}\n${names.get(sheet.id)?.placed ?? ''}` })), copies, words);
    return layoutList(board, tabs, screen => hasAddress(registry, screen), screen => hasAddress(registry, screen) && canOpen(screen.menuId)).map((item): LayoutRow => {
      const name = names.get(item.id);
      return { ...item, about: [[name?.placed, name?.when].filter(Boolean).join(' · '), whole.get(item.id)?.twin].filter(Boolean).join(' ') };
    });
  }, [registry, board, tabs, copies, words, canOpen]);

  const reload = () => { reloadTabLayoutSession(userId, prefix); };
  const messageOf = (answer: LayoutRefusal['answer'], of: keyof typeof text.failed): string => {
    switch (answer) {
      case 'failed': return text.failed[of];
      case 'newer': return layoutWords.storageNewer;
      case 'full': return text.full(MAX_SHEETS);
      case 'needs-name': return text.needsName;
      case 'removed': return text.removedScreen;
      case 'blank': case 'duplicate': case 'conflict': case 'gone': case 'changed': case 'nothing': return text[answer];
    }
  };
  /** Null once it is stored, or when there is nothing to store. */
  const change = (action: LayoutAction): { refusal: LayoutRefusal | null; undo: LayoutUndo | null; done: boolean } => {
    const { answer, list, undo } = changeLayouts({ userId, prefix, registry, hasMenu: screen => hasAddress(registry, screen) }, { tabs, shown, last: last.current }, action);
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

  const storageNoticeText = (isUnreadable: boolean, noticeKind: StorageNotice | null, hasRows: boolean) =>
    (isUnreadable ? text.unreadable : noticeKind === 'newer' ? layoutWords.storageNewer : noticeKind === 'corrupt' && !hasRows ? layoutWords.storageCorrupt : null);

  return {
    rows, marks,
    /** Said in place of an empty list, which would be untrue. */
    notice: storageNoticeText(unreadable, storageNotice, rows.length > 0),
    /** The name a new layout of the shown tab starts from. The list shows it later, so it names no screen that the list would not. */
    suggested: () => {
      const sheet = held.board.sheets.find(({ id }) => id === shown.tab);
      const title = sheet && tabNames(registry, [sheet], new Map(), words).get(sheet.id)?.title;
      return unusedName(board.sheets, marks.get(shown.tab)?.name ?? title ?? '');
    },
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
      if (done) say(text.removed(step?.of === 'delete' ? step.removed.sheet.name : name), step);
      return refusal;
    },
    /** The saved tab layouts as stored now with their storage notice, with retired menu ids resolved to successors. */
    readBoard: (): { board: TabLayoutDoc; notice: string | null } => {
      reload();
      const read = readSavedBoardOutcome(userId, prefix, registry);
      const hasRows = read.board.sheets.some(sheet => projectionOf(sheet).screens.length > 0);
      return { board: read.board, notice: storageNoticeText(read.unreadable, read.storageNotice, hasRows) };
    },
    /** The saved tab layouts as stored now, for opening `id`. Null, and the person is told, when another window deleted it. */
    docWithSheet: (id: string): TabLayoutDoc | null => {
      reload();
      const now = readSavedBoard(userId, prefix, registry);
      if (now.sheets.some(sheet => sheet.id === id)) return now;
      toast(text.gone, { tone: 'warning' });
      return null;
    },
  };
}
export type SavedLayouts = ReturnType<typeof useSavedLayouts>;
