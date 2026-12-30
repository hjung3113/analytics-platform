import { Suspense, useEffect, useId, useLayoutEffect, useRef, useState, type ComponentProps, type KeyboardEvent, type PointerEvent, type ReactNode, type RefObject } from 'react';
import { ChevronRight, CornerDownLeft } from 'lucide-react';
import { IsolatedMenuReadProvider, useI18n, useMessages, usePlatformOptional } from '@ap/kernel';
import { Button, Checkbox, PopoverContent, SearchInput, Skeleton, cn, useImeEnterGuard } from '@ap/ui';
import { COMPONENTS_MESSAGES } from '../messages';
import type { PanelAddItem } from './PanelAdd';
import { PanelKindIcon, PanelKindPreview } from './PanelKindPreview';
import type { PanelListRowDrag } from './PanelListRows';
import { PanelPreviewContext } from './panelPreview';

export type PanelPickerRow = Pick<PanelAddItem, 'id' | 'category' | 'kind'> & {
  label: string; description?: string; reason?: string; note?: string; onSelect: () => void; /** Chosen in place of `onSelect` on a row with a `reason`, which can then be chosen. */ onShow?: () => void; drag?: PanelListRowDrag;
  renderPreview?: () => ReactNode;
  previewAction?: { label: string; onSelect: () => void };
};

/** Keys a section to the platform generation. As the old section retires it records whether it held focus: React removes its nodes before the content's own effects run. */
function GenerationSection({ generation, held, children }: { generation: string; held: RefObject<boolean>; children: ReactNode }) {
  return <RetiringSection key={generation} held={held}>{children}</RetiringSection>;
}

function RetiringSection({ held, children }: { held: RefObject<boolean>; children: ReactNode }) {
  const body = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const node = body.current;
    return () => { if (node?.contains(node.ownerDocument.activeElement)) held.current = true; };
  }, [held]);
  return <div ref={body} className="contents">{children}</div>;
}

function PreviewSkeleton() {
  return <div aria-busy="true" className="h-full rounded-sm bg-surface-card p-4">
    <Skeleton className="h-full w-full" />
  </div>;
}

function LivePanelPreview({ render }: { render: () => ReactNode }) {
  return render();
}

function RestedPreview({ render }: { render: () => ReactNode }) {
  const [ready, setReady] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setReady(true), 120);
    return () => clearTimeout(timer);
  }, []);
  return <div inert aria-hidden className="flex h-96 min-w-0 flex-col overflow-hidden rounded-sm bg-surface-card">
    {ready ? <IsolatedMenuReadProvider><PanelPreviewContext.Provider value>
      <Suspense fallback={<PreviewSkeleton />}><LivePanelPreview render={render} /></Suspense>
    </PanelPreviewContext.Provider></IsolatedMenuReadProvider> : <PreviewSkeleton />}
  </div>;
}

type Point = { x: number; y: number };

function towardRecovery(origin: Point, point: Point, button: DOMRect) {
  if (point.x <= origin.x || button.left <= origin.x || point.x >= button.left) return false;
  const fraction = (point.x - origin.x) / (button.left - origin.x);
  const top = origin.y + fraction * (button.top - origin.y);
  const bottom = origin.y + fraction * (button.bottom - origin.y);
  return point.y >= top - 8 && point.y <= bottom + 8;
}

function PanelChoices({ rows, categorized, live, close }: {
  rows: readonly PanelPickerRow[]; categorized: boolean; live: boolean; close: () => void;
}) {
  const id = useId();
  const searchList = useRef<HTMLDivElement>(null);
  const recoveryButton = useRef<HTMLButtonElement>(null);
  const recoveryPath = useRef<{
    row: string; origin: Point; last: Point;
    pending?: { row: string; timer: ReturnType<typeof setTimeout> };
  } | null>(null);
  useLayoutEffect(() => () => clearTimeout(recoveryPath.current?.pending?.timer), []);
  const { lang, t } = useI18n();
  const m = useMessages(COMPONENTS_MESSAGES);
  const ime = useImeEnterGuard();
  const [query, setQuery] = useState('');
  const [picked, setPicked] = useState<string>();
  const [pointed, setPointed] = useState<string>();
  const match = query.trim().toLocaleLowerCase();
  const groups = new Map<string, { title?: string; rows: PanelPickerRow[] }>();
  const kindLabel = (row: PanelPickerRow) => row.kind && m(`panelAddKind_${row.kind}`);
  for (const row of rows) {
    const title = categorized ? row.category?.title[lang] ?? m('panelAddOther') : undefined;
    const key = row.category ? `category-${row.category.id}` : 'other';
    const group = groups.get(key) ?? { title, rows: [] };
    groups.set(key, group);
    const words = [row.label, title, kindLabel(row)].filter(Boolean).join(' ').toLocaleLowerCase();
    if (words.includes(match)) group.rows.push(row);
  }
  const matches = [...groups.values()].flatMap(group => group.rows);
  const active = matches.find(row => row.id === (pointed ?? picked)) ?? matches.find(row => row.reason === undefined) ?? matches[0];
  const optionId = (row: PanelPickerRow) => `${id}-${row.id}`;
  /** The wide picker says the reason and its action inside the picture of the kind; without a picture they stand alone. */
  const inBox = live && active?.kind !== undefined;
  const action = active?.previewAction;
  const recovery = action && <Button ref={recoveryButton} type="button" variant="secondary" size="toolbar" wrapText
    onClick={() => { close(); action.onSelect(); }}>{action.label}</Button>;

  function clearRecoveryPath() {
    clearTimeout(recoveryPath.current?.pending?.timer);
    recoveryPath.current = null;
  }

  function pointAt(row: PanelPickerRow, event: PointerEvent<HTMLDivElement>) {
    const point = { x: event.clientX, y: event.clientY };
    const path = recoveryPath.current;
    if (path && active?.id === path.row && row.id !== path.row) {
      const button = recoveryButton.current?.getBoundingClientRect();
      if (path.pending?.row === row.id && point.x === path.last.x && point.y === path.last.y) return;
      // Delay only movement inside the triangle from the actionable row to the button. A stop promotes the crossed row.
      if (button && point.x > path.last.x && towardRecovery(path.origin, point, button)) {
        clearTimeout(path.pending?.timer);
        path.last = point;
        path.pending = { row: row.id, timer: setTimeout(() => { recoveryPath.current = null; setPointed(row.id); }, 100) };
        return;
      }
    }
    clearRecoveryPath();
    if (row.previewAction) recoveryPath.current = { row: row.id, origin: point, last: point };
    setPointed(row.id);
  }

  function leaveRow(row: PanelPickerRow) {
    const path = recoveryPath.current;
    if (path?.pending?.row === row.id) {
      clearTimeout(path.pending.timer);
      // Keep the corridor origin for a diagonal that crosses another row.
      delete path.pending;
    } else if (!row.previewAction) {
      setPointed(undefined);
    }
  }

  function choose(row: PanelPickerRow | undefined) {
    if (row) (row.reason === undefined ? row.onSelect : row.onShow)?.();
  }

  function keys(event: KeyboardEvent<HTMLInputElement>) {
    clearRecoveryPath();
    if (ime.isComposingEnter(event)) { event.preventDefault(); return; }
    if (event.nativeEvent.isComposing || event.altKey || event.ctrlKey || event.metaKey) return;
    if (event.key === 'Enter') { event.preventDefault(); choose(active); return; }
    if (matches.length === 0 || (event.key !== 'ArrowDown' && event.key !== 'ArrowUp')) return;
    event.preventDefault();
    const index = matches.findIndex(row => row === active);
    const next = matches[(index + (event.key === 'ArrowDown' ? 1 : -1) + matches.length) % matches.length];
    setPointed(undefined);
    setPicked(next?.id);
    if (next) searchList.current?.ownerDocument.getElementById(optionId(next))?.scrollIntoView?.({ block: 'nearest' });
  }

  return <div className="space-y-2" onPointerLeave={clearRecoveryPath} onPointerCancel={clearRecoveryPath}
    onCompositionStart={ime.onCompositionStart} onCompositionEnd={ime.onCompositionEnd}>
    <h2 id={id} className="font-semibold">{m('panelAddDeclared')}</h2>
    <SearchInput size="toolbar" className="w-full" placeholder={m('panelAddSearch')} clearLabel={t('clear')} value={query}
      role="combobox" aria-expanded={matches.length > 0} aria-autocomplete="list" aria-controls={`${id}-list`}
      aria-activedescendant={active && optionId(active)}
      onValueChange={value => { clearRecoveryPath(); setQuery(value); setPicked(undefined); setPointed(undefined); }} onKeyDown={keys} />
    {match && <p role="status" className={matches.length ? 'sr-only' : 'px-2 py-3 text-text-secondary'}>
      {matches.length ? m('panelAddMatches', { count: matches.length }) : m('panelAddNoMatch')}
    </p>}
    <div className={cn('flex gap-3', !matches.length && 'hidden')}>
      <div ref={searchList} id={`${id}-list`} role="listbox" aria-labelledby={id}
        className={cn('max-h-[min(34rem,60vh)] min-w-0 overflow-y-auto overscroll-contain p-px scrollbar-panel', live ? 'w-2/7 shrink-0' : 'flex-1')}>
        {[...groups].filter(([, group]) => group.rows.length > 0).map(([key, group]) => <div key={key} role="group" aria-label={group.title} className="mb-2">
          {group.title && <h3 className="px-2 pb-1 text-xs font-semibold text-text-secondary">{group.title}</h3>}
          {group.rows.map(row => {
            const selected = row === active;
            const status = row.reason ?? row.note;
            const detail = [kindLabel(row), row.description].filter(Boolean).join(' · ');
            return <div key={row.id} id={optionId(row)} role="option" aria-label={row.label} aria-selected={selected}
              aria-disabled={(row.reason !== undefined && !row.onShow) || undefined} aria-describedby={status || detail ? `${optionId(row)}-detail` : undefined}
              data-list-row data-selected={selected ? '' : undefined} data-panel-row={row.id} data-panel-add-source={row.drag?.id}
              title={row.label} className={cn('flex min-w-0 items-start gap-2 rounded-md px-2 py-1',
                selected && 'popup-search-option-active forced-active-outline', row.drag && 'cursor-grab touch-none select-none')}
              onPointerEnter={event => pointAt(row, event)} onPointerMove={event => pointAt(row, event)}
              onPointerLeave={() => leaveRow(row)}
              onPointerDown={row.drag?.onPointerDown} onMouseDown={event => { event.preventDefault(); }}
              onClick={() => choose(row)}>
              <span className="mt-0.5 shrink-0 text-text-secondary"><PanelKindIcon kind={row.kind} /></span>
              <span className="min-w-0 flex-1">
                <span className="block truncate">{row.label}</span>
                {(status || detail) && <span id={`${optionId(row)}-detail`} className="block text-xs">
                  {status && <span className={cn('block', row.reason ? 'whitespace-normal break-keep wrap-anywhere text-text-secondary' : 'row-meta')}>{status}</span>}
                  {detail && <>{status && ' '}<span className="sr-only">{status ? '· ' : ''}{detail}</span></>}
                </span>}
              </span>
            </div>;
          })}
        </div>)}
      </div>
      <aside onPointerEnter={clearRecoveryPath} className={cn('flex min-w-0 flex-col gap-2 self-start rounded-md border border-border-subtle bg-surface-sunken p-3 break-keep wrap-anywhere', live ? 'flex-1' : 'w-44 shrink-0')}>
        {active && <>
          <div className={cn('flex gap-2', live ? 'items-baseline justify-between' : 'flex-col')}>
            <p className="font-semibold">{active.label}</p>
            {active.reason === undefined && <span className="flex shrink-0 items-center gap-1 text-xs text-text-secondary"><CornerDownLeft className="size-3" aria-hidden />{m('panelAddEnter')}</span>}
          </div>
          {active.description && <p className="text-xs text-text-secondary">{active.description}</p>}
          {active.renderPreview ? <RestedPreview key={active.id} render={active.renderPreview} />
            : active.kind && <div className={cn('flex flex-col items-center justify-center gap-3 rounded-sm bg-surface-card text-center', live ? 'h-96 p-4' : 'order-first aspect-5/3')}>
              <div className={live ? 'w-40 max-w-full' : 'w-full'}><PanelKindPreview kind={active.kind} /></div>
              {live && active.reason && <p className="text-xs text-text-secondary">{active.reason}</p>}
              {live && recovery}
            </div>}
          {!inBox && active.reason && <p className="text-xs text-text-secondary">{active.reason}</p>}
          {!inBox && recovery}
        </>}
      </aside>
    </div>
  </div>;
}

function ChartBuilderDisclosure({ children }: { children: ReactNode }) {
  const m = useMessages(COMPONENTS_MESSAGES);
  const id = useId();
  const [open, setOpen] = useState(false);
  return <div className="border-t border-border-subtle pt-2">
    <Button type="button" variant="link" size="toolbar" padding="compact" aria-expanded={open} aria-controls={id}
      onClick={() => setOpen(!open)}>
      <ChevronRight className={cn('size-4', open && 'rotate-90')} aria-hidden />{m('chartPanelCreate')}
    </Button>
    <div id={id} hidden={!open}>{children}</div>
  </div>;
}

export function PanelPickerContent({ rows, categorized, label, inputLabel, pinning, close, onCloseAutoFocus, contentProps, id, children }: {
  rows: readonly PanelPickerRow[]; categorized: boolean; label: string; inputLabel?: string;
  pinning?: { checked: boolean; onChange: (pin: boolean) => void };
  close: () => void; onCloseAutoFocus?: (event: Event) => void; children?: ReactNode;
  contentProps?: Pick<ComponentProps<typeof PopoverContent>, 'onClickCapture' | 'onKeyDownCapture'> & { 'data-panel-add-content': string };
  /** For an opener that is only the popover's anchor: Radix's own content id stays when this is omitted. */
  id?: string;
}) {
  const m = useMessages(COMPONENTS_MESSAGES);
  const platform = usePlatformOptional();
  const generation = JSON.stringify([platform?.route?.menu.id, platform?.user.id, platform?.revision, platform?.scope.scopeId]);
  const content = useRef<HTMLDivElement>(null);
  const held = useRef(false);
  const actionClosed = useRef(false);
  // A menu, user, revision or Scope change replaces the list and the chart builder while the popover stays open. If either
  // held focus, hand it to the replacement search so it never falls to the page behind the dialog.
  useLayoutEffect(() => {
    const node = content.current;
    if (!held.current || !node) return;
    held.current = false;
    if (node.contains(node.ownerDocument.activeElement)) return;
    node.querySelector<HTMLElement>('input[type="search"]')?.focus();
  }, [generation]);
  const live = rows.some(row => row.renderPreview !== undefined);
  const actions = rows.map(row => ({ ...row, onSelect: () => { row.onSelect(); close(); }, onShow: row.onShow && (() => { row.onShow?.(); close(); }) }));
  return <PopoverContent align="end" aria-label={label} onCloseAutoFocus={event => {
    if (actionClosed.current) {
      actionClosed.current = false;
      event.preventDefault();
    }
    onCloseAutoFocus?.(event);
  }} {...contentProps} {...(id === undefined ? undefined : { id })}
    className={cn('max-h-[var(--radix-popover-content-available-height)] max-w-[var(--radix-popover-content-available-width)] overflow-y-auto', live ? 'w-[58rem]' : 'w-[34rem]')}>
    <div ref={content} className="text-sm">
      {inputLabel !== undefined && <p className="mb-3 w-fit max-w-full rounded-full bg-accent-primary-soft px-2 py-1 text-xs font-medium text-accent-primary-label wrap-anywhere">
        {m('panelAddInput', { selection: inputLabel })}
      </p>}
      <GenerationSection generation={generation} held={held}><PanelChoices rows={actions} categorized={categorized} live={live}
        close={() => { actionClosed.current = true; close(); }} /></GenerationSection>
      {pinning && <label className="my-2 flex min-h-6 w-fit items-center gap-2">
        <Checkbox checked={pinning.checked} onCheckedChange={checked => pinning.onChange(checked === true)} />{m('panelAddPins')}
      </label>}
      {children && <GenerationSection generation={generation} held={held}><ChartBuilderDisclosure>{children}</ChartBuilderDisclosure></GenerationSection>}
    </div>
  </PopoverContent>;
}
