import { History, List } from 'lucide-react';
import { useId, useRef, useState } from 'react';
import { Button, cn, Popover, PopoverContent, PopoverTrigger, useImeEnterGuard } from '@ap/ui';
import type { LiveTabs } from './liveTabs';
import type { TabName } from './tabNames';
import type { TabsText } from './text';
import { useRunOnClose } from './useRunOnClose';

/** Every open tab and the last closed ones by their full names, with a search (#4523). Without a strip it holds the closed ones only. */
export function TabList({ tabs, shownId, names, open, onOpenChange, text, onShow, onReopen }: {
  tabs: LiveTabs; shownId: string; names: ReadonlyMap<string, TabName>; open: boolean; onOpenChange: (open: boolean) => void; text: TabsText;
  onShow: (id: string) => void; onReopen: (id: string) => void;
}) {
  const sheets = tabs.board.sheets.length > 1 ? tabs.board.sheets : [];
  const name = sheets.length > 0 ? text.list(sheets.length) : text.recent;
  const trigger = useRef<HTMLButtonElement>(null);
  const picked = useRunOnClose();
  return <Popover open={open} onOpenChange={next => { if (next) picked.clear(); onOpenChange(next); }}>
    <PopoverTrigger asChild>
      {sheets.length > 0
        ? <Button ref={trigger} type="button" variant="ghost" size="sm" aria-label={name} title={name}><List className="mr-1.5 size-4" aria-hidden />{sheets.length}</Button>
        : <button ref={trigger} type="button" aria-label={name} title={name} className="grid size-8 shrink-0 place-items-center rounded-md text-text-muted hover:bg-surface-row-hover"><History className="size-4" aria-hidden /></button>}
    </PopoverTrigger>
    <PopoverContent align="end" side={sheets.length > 0 ? 'bottom' : 'right'} padding="none" className="w-112 max-w-[calc(100vw-1rem)]" aria-label={name} onCloseAutoFocus={event => { picked.run(event, trigger.current); }}>
      <Rows open={sheets.map(({ id }) => id)} closed={tabs.closed.map(({ sheet }) => sheet.id)} {...{ shownId, names, text }}
        onPick={(id, isOpen) => { picked.queue(() => { if (isOpen) onShow(id); else onReopen(id); }); onOpenChange(false); }} />
    </PopoverContent>
  </Popover>;
}

function Rows({ open, closed, shownId, names, text, onPick }: {
  open: readonly string[]; closed: readonly string[]; shownId: string; names: ReadonlyMap<string, TabName>; text: TabsText; onPick: (id: string, isOpen: boolean) => void;
}) {
  const [query, setQuery] = useState('');
  const base = useId();
  const ime = useImeEnterGuard();
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const matches = (id: string) => { const name = (names.get(id)?.full ?? '').toLowerCase(); return words.every(word => name.includes(word)); };
  const groups = [{ key: 'open', label: text.open, ids: open.filter(matches) }, { key: 'closed', label: text.recent, ids: closed.filter(matches) }].filter(({ ids }) => ids.length > 0);
  const rows = groups.flatMap(({ key, ids }) => ids.map(id => ({ id, isOpen: key === 'open' })));
  const [picked, setPicked] = useState<string | null>(open.includes(shownId) ? shownId : null);
  const at = Math.max(0, rows.findIndex(({ id }) => id === picked));
  const current = rows.at(at);
  const move = (to: number) => { setPicked(rows[Math.max(0, Math.min(rows.length - 1, to))]?.id ?? null); };
  return <>
    <div className="popup-search-inset py-3">
      <input value={query} onChange={event => { setQuery(event.target.value); }} placeholder={text.find} aria-label={text.find} role="combobox" aria-expanded aria-controls={`${base}-list`}
        aria-activedescendant={current && `${base}-${current.id}`} className="popup-search-field rounded-md" onCompositionStart={ime.onCompositionStart} onCompositionEnd={ime.onCompositionEnd}
        onKeyDown={event => {
          if (ime.isComposingEnter(event)) return;
          if (event.key === 'ArrowDown') { event.preventDefault(); move(at + 1); }
          else if (event.key === 'ArrowUp') { event.preventDefault(); move(at - 1); }
          else if (event.key === 'Enter' && current) { event.preventDefault(); onPick(current.id, current.isOpen); }
        }} />
    </div>
    <div id={`${base}-list`} role="listbox" aria-label={text.find} className="popup-search-inset max-h-96 overflow-y-auto pb-2">
      {groups.length === 0 && <p role="presentation" className="px-2 py-4 text-center text-sm text-text-muted">{text.noMatch}</p>}
      {groups.map(({ key, label, ids }) => <div key={key} role="group" aria-label={label}>
        <p role="presentation" className="px-2 pb-1 pt-1.5 t-nav-group text-text-muted">{label}</p>
        {ids.map(id => <div key={id} id={`${base}-${id}`} role="option" aria-selected={id === current?.id} aria-current={id === shownId || undefined} title={names.get(id)?.full}
          // The row a key moved to, and the shown tab once the list opens. It wraps, so that a long name is read in full without a pointer.
          ref={id === current?.id ? row => { row?.scrollIntoView({ block: 'nearest' }); } : undefined}
          onClick={() => { onPick(id, key === 'open'); }}
          className={cn('cursor-pointer rounded-md px-2 py-1.5 text-sm hover:bg-surface-row-hover', id === current?.id ? 'popup-search-option-active forced-active-outline break-words' : 'truncate', id === shownId && 'font-semibold')}>{names.get(id)?.full}</div>)}
      </div>)}
    </div>
  </>;
}
