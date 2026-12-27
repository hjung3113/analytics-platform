import { AlertTriangle, MoreHorizontal, PanelsTopLeft } from 'lucide-react';
import { useId, useImperativeHandle, useLayoutEffect, useRef, useState, useSyncExternalStore, type KeyboardEvent, type Ref } from 'react';
import { useI18n, useMessages } from '@ap/kernel';
import { useHostPlatformSelector, useMainTab, type TabNote } from '@ap/kernel/host';
import { Button, cn, DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger, Input, Popover, PopoverContent, PopoverTrigger, useImeEnterGuard } from '@ap/ui';
import { boardText } from '../board/text';
import { SHELL_MESSAGES } from '../messages';
import { DRAWN_SCREENS } from './liveTabs';
import { FOCUS_RING, RAIL_BUTTON } from './railButton';
import type { TabName } from './tabNames';
import { tabsText } from './text';
import { useRunOnClose } from './useRunOnClose';
import type { LayoutMark, LayoutRefusal, LayoutRow, SavedLayouts } from './useSavedLayouts';

/** More rows than this get a search. */
const SEARCH_ABOVE = 6;
/** Room for the names of two screens. */
const NAME_LENGTH = 80;

/** The mark of a tab that has a saved layout: the dot, a shape beside the glyph, says that the tab changed since. The words are in the name of what it stands in. */
export function LayoutGlyph({ changed, className }: { changed: boolean; className?: string }) {
  return <span aria-hidden data-tab-layout={changed ? 'changed' : 'saved'} className="relative grid shrink-0 place-items-center">
    <PanelsTopLeft className={className} />
    {changed && <span className="absolute -right-1 -top-1 size-1.5 rounded-pill bg-accent-primary" />}
  </span>;
}
/** What a tab with a layout is called; its own name for one without. */
export const markedName = ({ layouts: text }: ReturnType<typeof tabsText>, name: TabName | undefined, mark: LayoutMark | undefined) =>
  (name && mark ? text.mark(name.full, mark.name === name.title ? null : mark.name, mark.changed) : name?.full);

type Panel = { focusFirst: () => void; back: () => boolean };
type Props = {
  ref?: Ref<{ focus: () => void }>;
  layouts: SavedLayouts;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Drawn in the rail, for the one tab there is: without text, and with the mark that its card would have. */
  rail: boolean;
  name: TabName | undefined;
  mark: LayoutMark | undefined;
  /** The screens of the shown tab; none at an address without a menu, where nothing can be saved. */
  screens: number;
  onOpen: (id: string) => void;
};

/** «탭 배치»: saves the shown tab as a layout and opens the saved ones (#4523). */
export function LayoutMenu({ ref, layouts, open, onOpenChange, rail, name, mark, screens, onOpen }: Props) {
  const text = tabsText(useI18n().lang);
  const label = useMessages(SHELL_MESSAGES)('tabLayouts');
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<Panel>(null);
  const picked = useRunOnClose();
  useImperativeHandle(ref, () => ({ focus: () => { trigger.current?.focus({ preventScroll: true }); } }));
  const railName = mark ? `${label}, ${markedName(text, name, mark)}` : label;
  return <Popover open={open} onOpenChange={next => { if (next) { picked.clear(); layouts.reload(); } onOpenChange(next); }}>
    <PopoverTrigger asChild>
      {rail
        ? <button ref={trigger} type="button" aria-label={railName} title={railName} className={RAIL_BUTTON}>
          {mark ? <LayoutGlyph changed={mark.changed} className="size-4" /> : <PanelsTopLeft className="size-4" aria-hidden />}
        </button>
        : <Button ref={trigger} type="button" variant="ghost" size="sm" aria-label={label} title={label}><PanelsTopLeft className="mr-1.5 size-4" aria-hidden />{text.layouts.button}</Button>}
    </PopoverTrigger>
    <PopoverContent align="end" side={rail ? 'right' : 'bottom'} padding="none" aria-label={label} className="flex max-h-[var(--radix-popover-content-available-height)] w-112 max-w-[calc(100vw-1rem)] flex-col break-keep"
      onOpenAutoFocus={event => { event.preventDefault(); panel.current?.focusFirst(); }}
      // The field that is open in it goes first. An Escape that ends a composition is not for either.
      onEscapeKeyDown={event => { if (event.isComposing || event.keyCode === 229 || panel.current?.back()) event.preventDefault(); }}
      onCloseAutoFocus={event => { picked.run(event, trigger.current); }}>
      <LayoutPanel ref={panel} {...{ layouts, name, mark, screens }} onSaved={() => { onOpenChange(false); }} onOpen={id => { picked.queue(() => { onOpen(id); }); onOpenChange(false); }} />
    </PopoverContent>
  </Popover>;
}

/** Where focus goes once a change is drawn: a control by its mark, or the row of a layout. */
type Spot = 'name' | 'rename' | 'save-as' | 'first' | { row: string | undefined };
/** What the person asked for, to ask it again. `to` null saves over the layout the tab has. */
type Attempt = { save: string | null } | { rename: string; to: string } | { remove: LayoutRow };
type Problem = LayoutRefusal & { tried: Attempt };

function LayoutPanel({ ref, layouts, name, mark, screens, onSaved, onOpen }: Pick<Props, 'layouts' | 'name' | 'mark' | 'screens' | 'onOpen'> & { ref: Ref<Panel>; onSaved: () => void }) {
  const { lang } = useI18n();
  const { layouts: text } = tabsText(lang);
  const root = useRef<HTMLDivElement>(null);
  const base = useId();
  /** The field for a new layout is open though the tab has one. */
  const [asNew, setAsNew] = useState(false);
  /** `from`: the name it had then. Submitting that one asks for no change, also when another window renamed it since. */
  const [renaming, setRenaming] = useState<{ id: string; from: string } | null>(null);
  const [query, setQuery] = useState('');
  const [problem, setProblem] = useState<{ save: Problem | null; list: Problem | null }>({ save: null, list: null });
  const naming = !mark || asNew;

  const find = (spot: string) => root.current?.querySelector<HTMLElement>(`[data-spot="${spot}"]:not([disabled])`);
  const rowOf = (id: string | undefined) => Array.from(root.current?.querySelectorAll<HTMLElement>('[data-layout]') ?? []).find(row => row.dataset.layout === id);
  const firstOf = () => find('name') ?? find('search') ?? find('save') ?? find('save-as') ?? root.current?.querySelector<HTMLElement>('[data-layout]') ?? root.current;
  const goTo = (spot: Spot) => { (typeof spot === 'object' ? rowOf(spot.row) ?? find('search') ?? root.current?.querySelector<HTMLElement>('[data-layout]') ?? firstOf() : find(spot) ?? firstOf())?.focus(); };
  const next = useRef<Spot | null>(null);
  useLayoutEffect(() => {
    const spot = next.current;
    next.current = null;
    if (spot !== null) goTo(spot);
  });

  const leaveNaming = () => { next.current = 'save-as'; setAsNew(false); setProblem({ save: null, list: null }); };
  const leaveRenaming = (id: string) => { next.current = { row: id }; setRenaming(null); setProblem({ save: null, list: null }); };
  useImperativeHandle(ref, () => ({
    focusFirst: () => { goTo('first'); },
    back: () => {
      if (renaming !== null) { leaveRenaming(renaming.id); return true; }
      if (mark && asNew) { leaveNaming(); return true; }
      return false;
    },
  }));

  const save = (to: string | null) => {
    const { refusal, done } = layouts.save(to);
    if (done) { onSaved(); return null; }
    // Its button is off from now on, or gone with the layout.
    if (!refusal) next.current = 'save-as';
    else if (refusal.answer === 'needs-name') next.current = 'name';
    setProblem({ save: refusal && { ...refusal, tried: { save: to } }, list: null });
    return refusal;
  };
  const rename = (id: string, to: string) => {
    const refusal = to.trim() === renaming?.from.trim() ? null : layouts.rename(id, to);
    if (!refusal) { leaveRenaming(id); return null; }
    if (refusal.answer === 'gone') { next.current = { row: undefined }; setRenaming(null); }
    setProblem({ save: null, list: { ...refusal, tried: { rename: id, to } } });
    return refusal;
  };
  const remove = (row: LayoutRow) => {
    // A row kept for another try may be older than the list.
    const at = rows.findIndex(({ id }) => id === row.id);
    const refusal = layouts.remove(row);
    if (!refusal || refusal.answer === 'gone') next.current = { row: (rows.at(at + 1) ?? rows[at - 1])?.id };
    setProblem({ save: null, list: refusal && { ...refusal, tried: { remove: row } } });
  };
  /** The name in the field now, which the person may have edited since. */
  const nameIn = (spot: 'name' | 'rename', tried: string) => { const field = find(spot); return field instanceof HTMLInputElement ? field.value : tried; };
  const again = (tried: Attempt) => {
    if ('remove' in tried) { remove(tried.remove); return; }
    const refusal = 'rename' in tried ? rename(tried.rename, nameIn('rename', tried.to)) : save(tried.save === null ? null : nameIn('name', tried.save));
    // The button that was pressed is gone with a reason that another try does not help.
    if (refusal && !refusal.retry) next.current ??= 'rename' in tried ? 'rename' : 'name';
  };

  /** Down from the search to the rows, between them, and up to it again. The other controls of a row keep their own keys. */
  const onArrow = (event: KeyboardEvent<HTMLElement>) => {
    const { key, target, nativeEvent } = event;
    if ((key !== 'ArrowDown' && key !== 'ArrowUp') || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || nativeEvent.isComposing || event.keyCode === 229) return;
    const stops = Array.from(root.current?.querySelectorAll<HTMLElement>('[data-spot="search"], [data-layout]') ?? []);
    const at = stops.findIndex(stop => stop === target);
    const to = at < 0 ? undefined : stops[at + (key === 'ArrowDown' ? 1 : -1)];
    if (!to) return;
    event.preventDefault();
    to.focus({ preventScroll: true });
    to.scrollIntoView({ block: 'nearest' });
  };

  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  // The row that is being renamed stays, with what was typed in it.
  const rows = layouts.rows.filter(({ id, name: own, about }) => { if (id === renaming?.id) return true; const all = `${own} ${about}`.toLowerCase(); return words.every(word => all.includes(word)); });
  const names = layouts.rows.map(row => row.name);
  return <div ref={root} tabIndex={-1} className="flex min-h-0 flex-1 flex-col outline-hidden">
    {screens > 0 && <section aria-label={text.saveTitle} className="grid shrink-0 gap-2 border-b border-border-subtle p-4">
      {naming
        ? <NameForm key={asNew ? 'new' : 'first'} spot="name" label={text.name} suggested={layouts.suggested()} submit={text.save} title={text.saveTitle} describedBy={`${base}-stores`}
          problem={problem.save} problemId={`${base}-save-problem`} onSubmit={save} onCancel={mark && leaveNaming} />
        : <div className="flex items-center gap-2">
          <div className="grid min-w-0 flex-1"><p className="truncate text-sm font-semibold text-text-primary" title={mark.name}>{mark.name}</p><p className="text-caption text-text-secondary">{mark.changed ? text.differs : text.same}</p></div>
          <Button type="button" variant="ghost" size="sm" data-spot="save-as" aria-describedby={`${base}-stores`} onClick={() => { next.current = 'name'; setAsNew(true); setProblem({ save: null, list: null }); }}>{text.saveNew}</Button>
          <Button type="button" size="sm" data-spot="save" disabled={!mark.changed} aria-describedby={`${base}-stores`} onClick={() => { save(null); }}>{text.save}</Button>
        </div>}
      <ProblemLine id={`${base}-save-problem`} problem={problem.save} onRetry={again} />
      <Stores id={`${base}-stores`} screens={screens} />
    </section>}
    <section aria-labelledby={`${base}-list`} className="flex min-h-0 flex-1 flex-col py-2" onKeyDown={onArrow}>
      <h2 id={`${base}-list`} className="px-4 py-1 t-nav-group text-text-muted">{text.list}</h2>
      {(layouts.rows.length > SEARCH_ABOVE || query !== '') && <div className="shrink-0 px-4 pb-2 pt-1">
        <Input inputSize="toolbar" data-spot="search" value={query} placeholder={text.find} aria-label={text.find} onChange={event => { setQuery(event.target.value); }} />
      </div>}
      <div className="px-4"><ProblemLine id={`${base}-list-problem`} problem={problem.list} onRetry={again} /></div>
      {layouts.notice ? <p className="px-4 py-2 text-sm text-text-secondary">{layouts.notice}</p>
        : layouts.rows.length === 0 && <p className="px-4 py-2 text-sm text-text-muted">{text.empty}</p>}
      {layouts.rows.length > 0 && rows.length === 0 && <div className="flex items-center gap-2 px-4 py-2 text-sm text-text-muted"><p role="status">{text.noMatch}</p>
        <Button type="button" variant="ghost" size="sm" onClick={() => { next.current = { row: undefined }; setQuery(''); }}>{text.clear}</Button></div>}
      {rows.length > 0 && <ul aria-labelledby={`${base}-list`} className="max-h-96 min-h-16 overflow-y-auto px-2 scrollbar-panel">
        {rows.map(row => row.id === renaming?.id
          ? <li key={row.id} className="px-2 py-1.5"><NameForm spot="rename" label={text.name} suggested={row.name} submit={text.renameSave} problem={problem.list} problemId={`${base}-list-problem`} onSubmit={to => { rename(row.id, to); }} onCancel={() => { leaveRenaming(row.id); }} /></li>
          : <Row key={row.id} row={row} twin={names.filter(one => one === row.name).length > 1} onOpen={() => { onOpen(row.id); }} onRemove={() => { remove(row); }}
            onRename={() => { next.current = 'rename'; setAsNew(false); setProblem({ save: null, list: null }); setRenaming({ id: row.id, from: row.name }); }} />)}
      </ul>}
    </section>
  </div>;
}

/** The field for the name of a layout. Its text stays until it is stored or given up. */
function NameForm({ spot, label, suggested, submit, title, describedBy, problem, problemId, onSubmit, onCancel }: {
  spot: 'name' | 'rename'; label: string; suggested: string; submit: string; title?: string; describedBy?: string; problem: Problem | null; problemId: string; onSubmit: (name: string) => void; onCancel: (() => void) | undefined;
}) {
  const { layouts: text } = tabsText(useI18n().lang);
  const ime = useImeEnterGuard();
  const [value, setValue] = useState(suggested);
  const wrong = problem?.answer === 'blank' || problem?.answer === 'duplicate';
  return <form className="grid gap-1.5" noValidate onKeyDown={ime.onKeyDown} onCompositionStart={ime.onCompositionStart} onCompositionEnd={ime.onCompositionEnd} onSubmit={event => { event.preventDefault(); onSubmit(value); }}>
    {title && <p className="text-caption text-text-secondary">{title}</p>}
    <div className="flex items-center gap-2">
      <Input inputSize="toolbar" type="text" data-spot={spot} className="min-w-0 flex-1" aria-label={label} maxLength={NAME_LENGTH} value={value} aria-invalid={wrong || undefined}
        aria-describedby={[wrong && problemId, describedBy].filter(Boolean).join(' ') || undefined} onFocus={event => { event.currentTarget.select(); }} onChange={event => { setValue(event.target.value); }} />
      {onCancel && <Button type="button" variant="ghost" size="sm" onClick={onCancel}>{text.cancel}</Button>}
      <Button type="submit" size="sm" aria-describedby={describedBy}>{submit}</Button>
    </div>
  </form>;
}

/** The region stands before there is a reason, so that one is read out; the button beside it stays while the same reason comes again. */
function ProblemLine({ id, problem, onRetry }: { id: string; problem: Problem | null; onRetry: (tried: Attempt) => void }) {
  const { layouts: text } = tabsText(useI18n().lang);
  return <div className={cn('flex items-center gap-2', !problem && 'sr-only')}>
    <p id={id} role="alert" className="min-w-0 flex-1 text-caption text-accent-danger">{problem?.message}</p>
    {problem?.retry && <Button type="button" variant="ghost" size="sm" onClick={() => { onRetry(problem.tried); }}>{text.retry}</Button>}
  </div>;
}

/** What a save takes, and what of the shown tab it leaves out. */
function Stores({ id, screens }: { id: string; screens: number }) {
  const { lang } = useI18n();
  const { layouts: text } = tabsText(lang);
  const { unsavedWork, sides } = useMainTab();
  const beside = sides[0] ? (`side:${sides[0].id}` as const) : null;
  const useHas = (place: Parameters<typeof unsavedWork.read>[0] | null, what: TabNote | 'made') =>
    useSyncExternalStore(unsavedWork.subscribe, () => (place !== null && unsavedWork.read(place, what)));
  const [viewOpen, canSaveView, made, madeBeside, unappliedBeside] = [useHas('main', 'viewOpen'), useHas('main', 'viewControl'), useHas('main', 'made'), useHas(beside, 'made'), useHas(beside, 'unapplied')];
  const unapplied = useHostPlatformSelector(({ queryDraft }) => queryDraft.dirty.length > 0);
  const alone = screens === 1;
  const left = [viewOpen && text.viewOpen(alone), made && (canSaveView ? text.panelsMain : text.panelsMainNoViews)(alone), madeBeside && text.panelsSide, unapplied && text.unappliedMain(alone), unappliedBeside && text.unappliedSide].filter(line => line !== false);
  return <div id={id} className="grid gap-1.5 text-caption text-text-secondary">
    <p>{screens > 1 ? text.storesTwo : text.storesOne}</p>
    <p>{boardText(lang).browserOnly}</p>
    {left.map(line => <p key={line} data-not-stored className="flex gap-1.5 text-text-primary"><AlertTriangle className="mt-0.5 size-3.5 shrink-0 text-accent-warn" aria-hidden />{line}</p>)}
  </div>;
}

function Row({ row: { id, name, about, titles, number, when, screens, tab, changed, opens, removed }, twin, onOpen, onRename, onRemove }: { row: LayoutRow; twin: boolean; onOpen: () => void; onRename: () => void; onRemove: () => void }) {
  const { layouts: text } = tabsText(useI18n().lang);
  const menu = useRef<HTMLButtonElement>(null);
  const picked = useRunOnClose();
  const helpId = useId();
  const does = opens === 'board' ? text.opensBoard(screens.length > DRAWN_SCREENS ? screens.length : null, removed) : tab === null ? text.opensNew : changed ? text.goesToChanged : text.goesTo;
  const menuName = text.menuOf(twin ? `${name} (${about})` : name);
  return <li className="flex items-center gap-1">
    <button type="button" data-layout={id} aria-label={`${name}, ${about}, ${does}`} title={`${name}\n${about}`} onClick={onOpen}
      className={cn('flex min-w-0 flex-1 items-center gap-2 rounded-md px-2 py-1.5 text-left hover:bg-surface-row-hover', FOCUS_RING)}>
      <PanelsTopLeft className="size-4 shrink-0 text-text-muted" aria-hidden />
      <span className="grid min-w-0 flex-1">
        <span data-line className="flex min-w-0 items-baseline gap-2"><span className="min-w-0 flex-1 truncate text-sm text-text-primary">{name}</span><span className="shrink-0 text-caption text-text-secondary">{does}</span></span>
        {/* The number and the period tell two layouts of the same screens apart, so the screens are cut first. */}
        <span data-line className="flex min-w-0 text-caption text-text-secondary"><span className="min-w-0 truncate">{titles}</span>{(number ?? when) && <span className="shrink-0 whitespace-pre">{`${number ? ` ${number}` : ''}${when ? ` · ${when}` : ''}`}</span>}</span>
      </span>
    </button>
    <DropdownMenu modal={false} onOpenChange={open => { if (open) picked.clear(); }}>
      <DropdownMenuTrigger asChild><Button ref={menu} type="button" variant="ghost" size="icon-sm" aria-label={menuName} title={menuName}><MoreHorizontal className="size-3.5" aria-hidden /></Button></DropdownMenuTrigger>
      <DropdownMenuContent align="end" onCloseAutoFocus={event => { picked.run(event, menu.current); }}>
        <DropdownMenuItem onSelect={() => { picked.queue(onRename); }}>{text.rename}</DropdownMenuItem>
        <DropdownMenuItem aria-describedby={helpId} onSelect={() => { picked.queue(onRemove); }}>
          <span className="grid gap-0.5"><span>{text.remove}</span><span id={helpId} aria-hidden className="text-xs text-text-secondary">{text.removeHelp}</span></span>
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  </li>;
}
