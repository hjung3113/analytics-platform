import { ArrowLeft, ArrowRight, CopyPlus, Plus, X } from 'lucide-react';
import { useImperativeHandle, useLayoutEffect, useState, type CSSProperties, type KeyboardEvent, type ReactNode, type Ref } from 'react';
import { useHostPlatformSelector } from '@ap/kernel/host';
import { Button, cn, DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger, FocusTooltip } from '@ap/ui';
import type { Sheet } from '../board/boardModel';
import { useElementWidth } from '../board/layout';
import { useTabRow } from '../board/useTabRow';
import { LayoutGlyph, markedName } from './LayoutMenu';
import { useMenuPick } from './menuPick';
import { stopOf } from './tabMoves';
import type { TabName } from './tabNames';
import type { TabsText } from './text';
import { useRunOnClose } from './useRunOnClose';
import type { LayoutMark } from './useSavedLayouts';

type Props = {
  ref?: Ref<{ focus: (id: string) => boolean }>;
  sheets: readonly Sheet[];
  /** The tab the history entry belongs to; `onScreen` is false while it shows no tab's screen, such as the board. */
  entryId: string;
  onScreen: boolean;
  names: ReadonlyMap<string, TabName>;
  /** The tabs that have a saved layout. */
  marks: ReadonlyMap<string, LayoutMark>;
  /** The tab a menu click just led to. */
  flash: string | null;
  text: TabsText;
  list: ReactNode;
  hasClosed: boolean;
  /** «탭 배치», always there. */
  layouts: ReactNode;
  onShow: (id: string) => void;
  onClose: (id: string) => void;
  onDuplicate: (id: string) => void;
  onMove: (id: string, toIndex: number) => void;
};
type MenuAt = { id: string; x: number; y: number };

/** The row of live tabs above the screens (#4523): the shown one is a card like the page below it. */
export function TabStrip({ ref, sheets, entryId, onScreen, names, marks, flash, text, list: tabList, hasClosed, layouts, onShow, onClose, onDuplicate, onMove }: Props) {
  const { list, dragging, tabOf, onKeyDown, dragProps } = useTabRow({ ids: sheets.map(({ id }) => id), onMove });
  const setPaletteOpen = useHostPlatformSelector(platform => platform.setPaletteOpen);
  const { setNextInNewTab } = useMenuPick();
  const [menuAt, setMenuAt] = useState<MenuAt | null>(null);
  const picked = useRunOnClose();
  const [overflows, setOverflows] = useState(false);
  const width = useElementWidth(list);
  useImperativeHandle(ref, () => ({ focus: id => { const tab = tabOf(id); tab?.focus(); return tab !== undefined; } }));
  useLayoutEffect(() => {
    const row = list.current;
    if (row) setOverflows(row.scrollWidth > row.clientWidth);
  }, [list, width, names]);
  useLayoutEffect(() => { tabOf(entryId)?.parentElement?.scrollIntoView({ block: 'nearest', inline: 'nearest' }); // eslint-disable-next-line react-hooks/exhaustive-deps -- only a change of the shown tab, or of the row it sits in, brings it into view
  }, [entryId, sheets.length, width]);
  const onKey = (event: KeyboardEvent<HTMLDivElement>) => {
    const id = document.activeElement instanceof HTMLElement ? document.activeElement.dataset.sheetId : undefined;
    if (event.key === 'Delete' && id !== undefined) { event.preventDefault(); onClose(id); return; }
    onKeyDown(event);
  };
  /** The tab first gets the focus that a refused question gives back. */
  const closeFrom = (id: string) => { tabOf(id)?.focus({ preventScroll: true }); onClose(id); };
  const stopId = stopOf(sheets, entryId);
  const menuIndex = sheets.findIndex(({ id }) => id === menuAt?.id);
  const menuSheet = menuIndex === -1 ? null : sheets[menuIndex];

  return <div data-tab-strip className="flex h-10 shrink-0 items-center gap-1 bg-surface-canvas px-2">
    <div ref={list} role="tablist" aria-label={text.tabs} onKeyDown={onKey} className="flex min-w-0 items-center gap-1 overflow-x-auto [scrollbar-width:none]">
      {sheets.map(sheet => {
        const { id } = sheet;
        const name = names.get(id);
        const mark = marks.get(id);
        const label = markedName(text, name, mark);
        const shown = onScreen && id === entryId;
        return <div key={id} role="presentation" data-tab-card data-shown={shown || undefined} data-flash={flash === id || undefined}
          onContextMenu={event => { event.preventDefault(); picked.clear(); setMenuAt({ id, x: event.clientX, y: event.clientY }); }}
          onAuxClick={event => { if (event.button === 1) { event.preventDefault(); closeFrom(id); } }}
          // A short name gives up the width it does not need before the row scrolls: 10rem wide, down to its content. Only the name of a menu is cut:
          // its place and its period tell it from another tab.
          className={cn('group/tab relative flex h-8 w-40 min-w-max items-center rounded-md border transition-colors duration-300 motion-reduce:transition-none',
            shown ? 'border-border-subtle bg-surface-card' : 'border-transparent hover:bg-surface-row-hover', flash === id && 'bg-accent-primary-soft', dragging === id && 'opacity-50')}>
          <FocusTooltip label={label ?? ''}><button type="button" role="tab" id={`live-tab-${id}`} data-sheet-id={id} aria-selected={shown} aria-controls="platform-main" aria-label={label}
            onFocus={event => { if (event.currentTarget.matches(':focus-visible')) event.currentTarget.parentElement?.scrollIntoView({ block: 'nearest', inline: 'nearest' }); }}
            tabIndex={id === stopId ? 0 : -1} {...dragProps(id)} onClick={() => { onShow(id); }}
            className={cn('flex h-full flex-1 items-center gap-1.5 rounded-md pl-3 pr-1 text-sm focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-focus-ring', shown ? 'font-semibold text-text-primary' : 'text-text-secondary')}>
            {name?.parts.map(({ menu, title, place, period }, at) => {
              const Icon = menu?.icon;
              return <span key={at} className={cn('flex min-w-0 items-center gap-1.5', at > 0 && 'border-l border-border-subtle pl-1.5')}>
                {Icon && <Icon className="size-3.5 shrink-0" aria-hidden />}<span className={cn('truncate', place || period ? 'max-w-40' : name.parts.length > 1 ? 'max-w-60' : 'max-w-80')}>{title}</span>
                {[place, period].map((text, key) => text && <span key={key} className="shrink-0 whitespace-nowrap text-caption font-normal text-text-muted">{text}</span>)}
              </span>;
            })}
            {mark && <LayoutGlyph changed={mark.changed} className="size-3.5" />}
            {name?.copy && <span className="shrink-0 text-caption font-normal text-text-muted">{name.copy}</span>}
          </button></FocusTooltip>
          {/* The keyboard closes a tab with Delete or its menu: a tab list may hold tabs only. */}
          <span aria-hidden className={cn('shrink-0 pr-2', !shown && 'opacity-0 group-hover/tab:opacity-100')}>
            <button type="button" tabIndex={-1} data-tab-close title={text.close} onClick={() => { closeFrom(id); }} className="grid size-5 place-items-center rounded-sm text-text-primary hover:bg-surface-row-hover"><X className="size-3.5" /></button>
          </span>
          {shown && <span aria-hidden className="absolute inset-x-3 bottom-0 h-0.5 bg-accent-primary" />}
        </div>;
      })}
    </div>
    <Button type="button" variant="ghost" size="icon-sm" aria-label={text.add} title={text.add} aria-haspopup="dialog" onClick={() => { setNextInNewTab?.(true); setPaletteOpen(true); }}><Plus className="size-4" aria-hidden /></Button>
    <div className="ml-auto flex shrink-0 items-center gap-1">{(overflows || hasClosed) && tabList}{layouts}</div>
    <DropdownMenu modal={false} open={menuSheet !== null} onOpenChange={open => { if (!open) setMenuAt(null); }}>
      <DropdownMenuTrigger asChild><span aria-hidden className="pointer-events-none fixed left-(--tab-menu-x) top-(--tab-menu-y) size-0" style={{ '--tab-menu-x': `${menuAt?.x ?? 0}px`, '--tab-menu-y': `${menuAt?.y ?? 0}px` } as CSSProperties} /></DropdownMenuTrigger>
      {menuSheet && <DropdownMenuContent align="start" aria-labelledby={undefined} aria-label={text.menuOf(names.get(menuSheet.id)?.full ?? '')}
        onCloseAutoFocus={event => { event.preventDefault(); const tab = tabOf(menuSheet.id); tab?.focus(); picked.run(event, tab); }}>
        <DropdownMenuItem onSelect={() => { picked.queue(() => { onDuplicate(menuSheet.id); }); }}><CopyPlus className="mr-2 size-3.5" aria-hidden />{text.duplicate}</DropdownMenuItem>
        <DropdownMenuItem disabled={menuIndex === 0} onSelect={() => { onMove(menuSheet.id, menuIndex - 1); }}><ArrowLeft className="mr-2 size-3.5" aria-hidden />{text.moveLeft}</DropdownMenuItem>
        <DropdownMenuItem disabled={menuIndex === sheets.length - 1} onSelect={() => { onMove(menuSheet.id, menuIndex + 1); }}><ArrowRight className="mr-2 size-3.5" aria-hidden />{text.moveRight}</DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={() => { picked.queue(() => { onClose(menuSheet.id); }); }}><X className="mr-2 size-3.5" aria-hidden />{text.close}</DropdownMenuItem>
      </DropdownMenuContent>}
    </DropdownMenu>
  </div>;
}
