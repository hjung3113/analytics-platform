import { ArrowLeft, ArrowRight, CopyPlus, Ellipsis, PanelRightOpen, Plus, X } from 'lucide-react';
import { useId, useImperativeHandle, useLayoutEffect, useState, type CSSProperties, type KeyboardEvent, type ReactNode, type Ref } from 'react';
import { useHostPlatformSelector } from '@ap/kernel/host';
import { Button, cn, DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger, FocusTooltip, isFocusUnclaimed } from '@ap/ui';
import type { Sheet } from './layout/model';
import { useElementWidth } from './layout/geometry';
import { useTabRow } from './layout/useTabRow';
import { LayoutGlyph, markedName } from './LayoutMenu';
import { useMenuPick } from './menuPick';
import { PartName } from './PartName';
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
  putReason: (id: string) => string | undefined;
  onPut: (id: string) => void;
  onMove: (id: string, toIndex: number) => void;
};
type MenuAt = { id: string; x: number; y: number; button?: HTMLButtonElement };

/** The row of live tabs above the screens (#4523): the shown one is a card like the page below it. */
export function TabStrip({ ref, sheets, entryId, onScreen, names, marks, flash, text, list: tabList, hasClosed, layouts, onShow, onClose, onDuplicate, putReason, onPut, onMove }: Props) {
  const { list, dragging, tabOf, onKeyDown, dragProps, dropProps } = useTabRow({ ids: sheets.map(({ id }) => id), onMove });
  const setPaletteOpen = useHostPlatformSelector(platform => platform.setPaletteOpen);
  const { setNextInNewTab } = useMenuPick();
  const [menuAt, setMenuAt] = useState<MenuAt | null>(null);
  const [focusedCard, setFocusedCard] = useState<string>();
  const picked = useRunOnClose();
  const putReasonId = useId();
  const [overflows, setOverflows] = useState(false);
  const width = useElementWidth(list);
  useImperativeHandle(ref, () => ({ focus: id => { const tab = tabOf(id); tab?.focus(); return tab !== undefined; } }));
  useLayoutEffect(() => {
    const row = list.current;
    if (row) setOverflows(row.scrollWidth > row.clientWidth);
  }, [list, width, names]);
  useLayoutEffect(() => { tabOf(entryId)?.parentElement?.scrollIntoView({ block: 'nearest', inline: 'nearest' }); // eslint-disable-next-line react-hooks/exhaustive-deps -- only a change of the shown tab, or of the row it sits in, brings it into view
  }, [entryId, sheets.length, width]);
  const openMenu = (at: MenuAt) => { picked.clear(); setMenuAt(at); };
  const onKey = (event: KeyboardEvent<HTMLDivElement>) => {
    const active = document.activeElement;
    const id = active instanceof HTMLElement ? active.dataset.sheetId : undefined;
    if (event.key === 'Delete' && id !== undefined) { event.preventDefault(); onClose(id); return; }
    // Not every browser sends `contextmenu` for these keys.
    if (active && id !== undefined && (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10'))) {
      event.preventDefault();
      const box = (active.parentElement ?? active).getBoundingClientRect();
      openMenu({ id, x: box.left, y: box.bottom });
      return;
    }
    onKeyDown(event);
  };
  /** The tab first gets the focus that a refused question gives back. */
  const closeFrom = (id: string) => { tabOf(id)?.focus({ preventScroll: true }); onClose(id); };
  const stopId = stopOf(sheets, entryId);
  /** In the row, the stop is the card with the focus, as long as it is there. */
  const tabStop = sheets.some(({ id }) => id === focusedCard) ? focusedCard : stopId;
  const menuIndex = sheets.findIndex(({ id }) => id === menuAt?.id);
  const menuSheet = menuIndex === -1 ? null : sheets[menuIndex];
  const canOfferPut = menuSheet !== null && menuSheet.id !== entryId;
  const putOff = canOfferPut ? putReason(menuSheet.id) : undefined;

  return <div data-tab-strip className="flex h-10 shrink-0 items-center gap-1 bg-surface-canvas px-2">
    <div ref={list} role="tablist" aria-label={text.tabs} onKeyDown={onKey} className="flex min-w-0 items-center gap-1 overflow-x-auto [scrollbar-width:none]">
      {sheets.map(sheet => {
        const { id } = sheet;
        const name = names.get(id);
        const mark = marks.get(id);
        const label = markedName(text, name, mark);
        const shown = onScreen && id === entryId;
        const menuOpen = menuAt?.id === id;
        const openAtButton = (button: HTMLButtonElement) => {
          const box = button.getBoundingClientRect();
          openMenu({ id, x: box.left, y: box.bottom, button });
        };
        return <div key={id} role="presentation" data-tab-card data-shown={shown || undefined} data-flash={flash === id || undefined} {...dropProps(id)}
          onFocus={() => setFocusedCard(id)}
          onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) setFocusedCard(undefined); }}
          onContextMenu={event => { event.preventDefault(); if (!menuOpen) openMenu({ id, x: event.clientX, y: event.clientY }); }}
          onAuxClick={event => { if (event.button === 1) { event.preventDefault(); closeFrom(id); } }}
          // A short name gives up the width it does not need before the row scrolls: 10rem wide, down to its content. Only the name of a menu is cut:
          // its place and its period tell it from another tab.
          className={cn('group/tab relative flex h-8 w-40 min-w-max items-center rounded-md border transition-colors duration-300 motion-reduce:transition-none',
            shown ? 'border-border-subtle bg-surface-card' : 'border-transparent hover:bg-surface-row-hover', flash === id && 'bg-accent-primary-soft', dragging === id && 'opacity-50')}>
          <FocusTooltip label={label ?? ''}><button type="button" role="tab" id={`live-tab-${id}`} data-sheet-id={id} aria-selected={shown} aria-controls="platform-main" aria-label={label}
            onFocus={event => { if (event.currentTarget.matches(':focus-visible')) event.currentTarget.parentElement?.scrollIntoView({ block: 'nearest', inline: 'nearest' }); }}
            tabIndex={id === tabStop ? 0 : -1} {...dragProps(id)} onClick={() => { onShow(id); }}
            className={cn('flex h-full flex-1 items-center gap-1.5 rounded-md pl-3 pr-1 text-sm focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-focus-ring', shown ? 'font-semibold text-text-primary' : 'text-text-secondary')}>
            {name?.parts.map((part, at) => {
              const Icon = part.menu?.icon;
              return <span key={at} className={cn('flex min-w-0 items-center gap-1.5', at > 0 && 'border-l border-border-subtle pl-1.5')}>
                {Icon && <Icon className="size-3.5 shrink-0" aria-hidden />}<PartName part={part} width={name.parts.length > 1 ? 'max-w-60' : 'max-w-80'} />
              </span>;
            })}
            {name?.others && <span className="shrink-0 whitespace-nowrap text-caption font-normal text-text-muted">{name.others}</span>}
            {mark && <LayoutGlyph changed={mark.changed} className="size-3.5" />}
            {name?.copy && <span className="shrink-0 text-caption font-normal text-text-muted">{name.copy}</span>}
          </button></FocusTooltip>
          <span className={cn('flex shrink-0',
            !menuOpen && 'pointer-events-none opacity-0 group-hover/tab:pointer-events-auto group-hover/tab:opacity-100 group-focus-within/tab:pointer-events-auto group-focus-within/tab:opacity-100',
            id === stopId && '[@media(hover:none)]:pointer-events-auto [@media(hover:none)]:opacity-100')}>
            <Button type="button" variant="ghost" size="icon-xs" data-tab-menu={id} tabIndex={focusedCard === id ? 0 : -1}
              aria-label={text.menuOf(name?.full ?? '')} title={text.menuOf(name?.full ?? '')} aria-haspopup="menu" aria-expanded={menuOpen}
              onClick={event => { if (menuOpen) setMenuAt(null); else openAtButton(event.currentTarget); }}
              onContextMenu={event => {
                event.preventDefault();
                event.stopPropagation();
                if (!menuOpen) openAtButton(event.currentTarget);
              }}><Ellipsis className="size-3.5" aria-hidden /></Button>
          </span>
          {/* The keyboard closes a tab with Delete or its menu. */}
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
        // The button of this tab closes the menu itself, however it was opened: its press and its focus are not outside.
        onInteractOutside={event => { if ((event.target as Element).closest('[data-tab-menu]')?.getAttribute('data-tab-menu') === menuSheet.id) event.preventDefault(); }}
        // The key that opened the menu can send its `contextmenu` here, where focus is by then.
        onContextMenu={event => { event.preventDefault(); }}
        onCloseAutoFocus={event => {
          event.preventDefault();
          const opener = menuAt?.button?.isConnected ? menuAt.button : tabOf(menuSheet.id);
          if (isFocusUnclaimed()) opener?.focus({ preventScroll: true });
          picked.run(event, opener);
        }}>
        <DropdownMenuItem onSelect={() => { picked.queue(() => { onDuplicate(menuSheet.id); }); }}><CopyPlus className="mr-2 size-3.5" aria-hidden />{text.duplicate}</DropdownMenuItem>
        {/* Put belongs to the receiving entry at selection. Menu cleanup only handles focus. */}
        {canOfferPut && <DropdownMenuItem aria-label={text.put} aria-disabled={putOff ? true : undefined} aria-describedby={putOff ? putReasonId : undefined}
          onSelect={event => { if (putOff) event.preventDefault(); else onPut(menuSheet.id); }}>
          <PanelRightOpen className={cn('mr-2 size-3.5 shrink-0', putOff && 'text-text-muted')} aria-hidden />
          <span className={putOff && 'text-text-muted'}>{text.put}{putOff && <span id={putReasonId} className="block text-caption text-text-secondary">{putOff}</span>}</span>
        </DropdownMenuItem>}
        <DropdownMenuItem disabled={menuIndex === 0} onSelect={() => { onMove(menuSheet.id, menuIndex - 1); }}><ArrowLeft className="mr-2 size-3.5" aria-hidden />{text.moveLeft}</DropdownMenuItem>
        <DropdownMenuItem disabled={menuIndex === sheets.length - 1} onSelect={() => { onMove(menuSheet.id, menuIndex + 1); }}><ArrowRight className="mr-2 size-3.5" aria-hidden />{text.moveRight}</DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={() => { picked.queue(() => { onClose(menuSheet.id); }); }}><X className="mr-2 size-3.5" aria-hidden />{text.close}</DropdownMenuItem>
      </DropdownMenuContent>}
    </DropdownMenu>
  </div>;
}
