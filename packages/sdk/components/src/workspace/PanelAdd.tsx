import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type SyntheticEvent } from 'react';
import { Plus } from 'lucide-react';
import { Button, DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuContent, DropdownMenuSeparator, DropdownMenuTrigger, Popover, PopoverTrigger, isFocusUnclaimed } from '@ap/ui';
import { useI18n, useMessages, usePageParams, usePlatformSelector, usePlatformOptional, type Text } from '@ap/kernel';
import { COMPONENTS_MESSAGES } from '../messages';
import type { PageKeyRule } from '../table/tableUrlWarning';
import type { AnalysisSelection, MenuChartFields, PanelInstance } from '@ap/contracts';
import { programmaticFocus } from '../dock/programmaticFocus';
import { ChartPanelPicker } from './ChartPanelPicker';
import { PanelAddDragContext } from './PanelAddDrag';
import { PanelListRows } from './PanelListRows';
import { PanelPickerContent, type PanelPickerRow } from './PanelPicker';

export type AnalysisPanelDraft = {
  source: `${string}/${string}`;
  inputs: Readonly<Record<string, AnalysisSelection>>;
  /** `follow` (absent) keeps reading the selection in the URL; `hold` fixes the panel to `inputs` as they are now (#2862). */
  mode?: 'follow' | 'hold';
};

export type AnalysisPanelAddition = {
  items: readonly PanelAddItem[];
  /** Adds the panel. Its return value is ignored unless `returnsOpened` is set. */
  onAdd: (draft: AnalysisPanelDraft) => void;
  /**
   * Opt-in (#2862 ②): `onAdd` returns the workspace panel id it opened (a string) when that is not the item id, such as a second instance.
   * When the «새 패널» row button is no longer there to keep focus (its chart is covered or the row lost its last choice), focus goes to
   * that tab instead of the item id's. Without it, any value `onAdd` returns is ignored.
   */
  returnsOpened?: boolean;
  /** Offers «선택 유지» beside each panel of «새 패널». The menu keeps the held inputs and wraps that panel in `HeldAnalysisSelections` (#2862). */
  hold?: boolean;
  /**
   * Shows «새 패널» in the workspace toolbar using inputs the caller already resolved. The caller checks availability and permission
   * for its draft and uses the item's `disabledReason` to display any restriction. Offer each add in one place, the toolbar or selection row.
   */
  toolbarDraft?: (item: PanelAddItem) => Omit<AnalysisPanelDraft, 'mode'> | undefined;
};
/** What the workspace hands «새 패널»: the items still offered, each with `placed` computed by the workspace (SDK internal, #2862 ②). */
export type AnalysisPanelDestinations = Omit<AnalysisPanelAddition, 'items'> & {
  items: readonly (PanelAddItem & { placed: boolean })[];
  /** The catalog opts in before placement or input matching can remove its categorized entries. */
  categorized?: boolean;
};

export const AnalysisPanelAddContext = createContext<AnalysisPanelDestinations | null>(null);

/**
 * Panels a menu keeps across its drill steps (#2398, #2391), in one repeated page key (`pageKey`, kernel identifier rule, declared in the
 * menu's `pageKeys` and `repeatedPageKeys`, usually also `hiddenPageKeys`). Share links and saved views carry the key like any declared page
 * key. `known` is the menu's own list of pinnable panel ids: an unknown id in the address is ignored when read and never rewritten here
 * (the menu rejects it with `usePageKeyRules(rules)`). The order is the order of pinning; nothing is pinned by default (the key's absence).
 */
export function usePinnedPanels(pageKey: string, known: readonly string[]): {
  pinned: readonly string[];
  isPinned: (id: string) => boolean;
  pin: (id: string) => void;
  unpin: (id: string) => void;
  toggle: (id: string) => void;
  rules: PageKeyRule[];
} {
  const setPage = usePlatformSelector(platform => platform.setPage);
  const raw = usePageParams(pageKey);
  const knownKey = JSON.stringify(known);
  const rawKey = JSON.stringify(raw);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- `rawKey`/`knownKey` are the value identities of `raw`/`known`
  const pinned = useMemo(() => [...new Set(raw.filter(id => known.includes(id)))], [rawKey, knownKey]);
  // Several changes in one event (two pins in one callback) build on each other: each starts from the set the last change of this address
  // wrote, not from the render's `pinned`. A new address (the write landed, Back/Forward, a link) starts again from what it holds.
  const pending = useRef<readonly string[] | null>(null);
  useEffect(() => { pending.current = null; }, [rawKey, pageKey]);
  const change = useCallback((edit: (list: readonly string[]) => readonly string[] | undefined) => {
    const next = edit(pending.current ?? pinned);
    if (next === undefined) return;
    pending.current = next;
    setPage({ [pageKey]: next.length > 0 ? [...next] : null });
  }, [pinned, pageKey, setPage]);
  const pin = useCallback((id: string) => { change(list => (known.includes(id) && !list.includes(id) ? [...list, id] : undefined)); }, [known, change]);
  const unpin = useCallback((id: string) => { change(list => (list.includes(id) ? list.filter(other => other !== id) : undefined)); }, [change]);
  const toggle = useCallback((id: string) => { change(list => (list.includes(id) ? list.filter(other => other !== id) : known.includes(id) ? [...list, id] : undefined)); }, [known, change]);
  const isPinned = useCallback((id: string) => pinned.includes(id), [pinned]);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- `knownKey` is the value identity of `known`
  const rules = useMemo(() => [{ key: pageKey, label: COMPONENTS_MESSAGES.panelPinnedKey, valid: (value: string) => known.includes(value), repeated: true }], [pageKey, knownKey]);
  return { pinned, isPinned, pin, unpin, toggle, rules };
}

/**
 * One panel the menu offers in «패널 추가». `disabledReason` disables the item and says why (for example «이 단계에서는 쓸 수 없음»). A disabled item
 * stays a focusable `aria-disabled` item, so arrow keys reach it and its reason is read; choosing it does nothing and keeps the menu open.
 */
export type PanelAddItem = {
  id: string; title: Text; description?: Text; disabledReason?: Text;
  /** Localized short form for consumers that summarize the disabled reason. */
  shortDisabledReason?: Text;
  /** Flat group in the picker, in first declaration order. */
  category?: { id: string; title: Text };
  /** Kind shown in the row icon and preview. */
  kind?: 'heatmap' | 'line' | 'bar' | 'scatter' | 'histogram' | 'table' | 'donut' | 'pareto' | 'history';
  /**
   * «새 패널» of `AnalysisPanelAddition` only (#2862 ②): a panel already placed is normally not offered; with `again` it still offers that one
   * mode, and the menu adds a second instance beside it (a held one beside a following one, or the reverse). A placed item with `'hold'`
   * needs the addition's `hold`: without it that item is not offered (`'follow'` still is). A panel collapsed or floating with none of
   * its slots in view is not offered. `PanelAddMenu` ignores this option.
   */
  again?: 'follow' | 'hold';
  /**
   * «새 패널» only: the workspace panel ids that show this item when they are not just `id` (its instances, a restored slot). The item is
   * placed when one of them is in view; when none is in view but one is collapsed or floating, it is not offered. Default `[id]`.
   */
  slots?: readonly string[];
  /** «새 패널» only: the page keys whose value this panel can hold. For another key the row offers no «선택 유지». Default: every key. */
  holds?: readonly string[];
};

export function hasCategorizedPanels(items: readonly PanelAddItem[]): boolean {
  return items.some(item => item.category !== undefined);
}

export type PanelAddMenuProps = {
  items: readonly PanelAddItem[];
  /** Ids already in the workspace: marked «이미 있음» and not added again. Choosing one does nothing unless `showAction` answers for it. */
  shown?: readonly string[];
  /** What choosing a `shown` item does, such as bringing its open panel forward. Its row can then be chosen; the menu closes. */
  showAction?: (id: string) => (() => void) | undefined;
  /** Adds and pins when requested. With `panelAddDrag`, return the added workspace id if it differs. Only chart creation supplies `instance`. */
  onAdd: (id: string, pin: boolean, instance?: PanelInstance) => void;
  /** Pass the menu's `MenuMeta.chartFields` to offer charts made from settings. Permissions come from the active Platform session. */
  chartFields?: MenuChartFields;
  /** Existing instance ids outside `shown`, including hidden or collapsed panels. Reserved for new chart ids. */
  existingIds?: readonly string[];
  /** Why no more charts can be made now: every kind is disabled with it. */
  chartDisabledReason?: Text;
  /** Offers «추가하면 고정». Default true. Without it `onAdd` always gets `false`. */
  pinnable?: boolean;
  /** Initial state of «추가하면 고정». Default true. The choice is kept while the menu stays mounted, not stored. */
  pinByDefault?: boolean;
  /** @deprecated Categorized rows always show the full disabled reason. */
  reasonDisplay?: 'row';
  /** Optional action in a disabled item in a popover picker. Already shown items do not offer an action. */
  reasonAction?: (item: PanelAddItem) => { label: Text; onSelect: () => void } | undefined;
  /** Renders an available panel with the current conditions in a read-only popover. Reads are allowed. The renderer must avoid writes. */
  preview?: (item: PanelAddItem) => ReactNode;
  className?: string;
};

/**
 * «+ 패널 추가» (#2398, #2761): declared panels and, when opted in, a chart picker with the same pin choice.
 */
export function PanelAddMenu({ items, shown = [], showAction, onAdd, chartFields, existingIds = [], chartDisabledReason, pinnable = true, pinByDefault = true, reasonAction, preview, className }: PanelAddMenuProps) {
  const m = useMessages(COMPONENTS_MESSAGES);
  const { lang } = useI18n();
  const [pinChoice, setPinOnAdd] = useState(pinByDefault);
  const pinOnAdd = pinnable && pinChoice;
  const categorized = hasCategorizedPanels(items);
  const popover = categorized || !!chartFields || (!!preview && items.length > 0);
  const rows = items.map(item => {
    const { id, title, description, disabledReason, category, kind } = item;
    const isShown = shown.includes(id);
    const reason = isShown ? m('panelAddShown') : disabledReason?.[lang];
    const canExplain = popover && !isShown && reason !== undefined;
    const action = canExplain ? reasonAction?.(item) : undefined;
    return { id, label: title[lang], reason, onShow: isShown ? showAction?.(id) : undefined, category, kind,
      renderPreview: preview && reason === undefined ? () => preview(item) : undefined,
      previewAction: action && { label: action.label[lang], onSelect: action.onSelect }, description: categorized ? description?.[lang] : undefined,
      note: !categorized && reason === undefined ? description?.[lang] : undefined, onSelect: () => onAdd(id, pinOnAdd) };
  });
  const trigger = <Button type="button" variant="ghost" size="toolbar" className={className} data-panel-add><Plus className="size-3.5" aria-hidden />{m('panelAdd')}</Button>;
  if (popover) return <PanelAddPopover rows={rows} trigger={trigger} chartFields={chartFields} chartDisabledReason={chartDisabledReason} categorized={categorized}
    pinnable={pinnable} pinOnAdd={pinOnAdd} setPinOnAdd={setPinOnAdd} existingIds={[...existingIds, ...shown, ...items.map(item => item.id)]}
    onAdd={instance => onAdd(instance.id, pinOnAdd, instance)} />;
  return items.length > 0 ? <PanelAddDropdown rows={rows} trigger={trigger} pinnable={pinnable} pinOnAdd={pinOnAdd} setPinOnAdd={setPinOnAdd} /> : null;
}

type PickerProps = {
  trigger: React.ReactElement; rows: readonly PanelPickerRow[];
  pinnable: boolean; pinOnAdd: boolean; setPinOnAdd: (pin: boolean) => void;
};

function guardDragSelection(event: SyntheticEvent<HTMLElement>) {
  if (!event.currentTarget.hasAttribute('data-panel-add-dragging')) return;
  event.preventDefault();
  event.stopPropagation();
}

function usePanelAddSurface(rows: PickerProps['rows']) {
  const [open, setOpen] = useState(false);
  const drag = useContext(PanelAddDragContext);
  const currentRows = useRef(rows);
  useLayoutEffect(() => { currentRows.current = rows; }, [rows]);
  const addRow = (id: string) => {
    const row = currentRows.current.find(item => item.id === id);
    if (!row?.onSelect || row.reason !== undefined) return;
    const opened: unknown = row.onSelect();
    setOpen(false);
    return typeof opened === 'string' ? opened : id;
  };
  if (!drag) return { open, setOpen, rows, contentProps: undefined };
  return { open, setOpen, rows: rows.map(row => ({ ...row,
    drag: row.reason === undefined ? { id: row.id, onPointerDown: (event: React.PointerEvent<HTMLElement>) => { drag(event, row.id, addRow); } } : undefined,
  })), contentProps: {
    'data-panel-add-content': '',
    onClickCapture: guardDragSelection,
    onKeyDownCapture: (event: React.KeyboardEvent<HTMLElement>) => { if (event.key !== 'Tab') guardDragSelection(event); },
  } };
}

/** After a choice that brings a panel forward, the closing list leaves the focus with that panel. */
function usePanelFocus() {
  const opener = useRef<HTMLButtonElement>(null);
  const chosePanel = useRef(false);
  return { opener, chose: () => { chosePanel.current = true; }, onCloseAutoFocus: (event: Event) => {
    if (!chosePanel.current) return;
    chosePanel.current = false;
    const trigger = opener.current;
    if (event.defaultPrevented || !trigger) return;
    event.preventDefault();
    const { activeElement } = trigger.ownerDocument;
    // Preserve focus already handed to a panel. If it is still mounting, let the reveal watch finish after this fallback.
    if (!isFocusUnclaimed(trigger.ownerDocument) && !(event.target instanceof Node && event.target.contains(activeElement))) return;
    programmaticFocus(() => { trigger.focus({ preventScroll: true }); }, 'recovery');
  } };
}

function PanelAddDropdown({ trigger, rows, pinnable, pinOnAdd, setPinOnAdd }: PickerProps) {
  const m = useMessages(COMPONENTS_MESSAGES);
  const { open, setOpen, rows: offered, contentProps } = usePanelAddSurface(rows);
  const { opener, chose, onCloseAutoFocus } = usePanelFocus();
  return <DropdownMenu modal={false} open={open} onOpenChange={setOpen}>
    <DropdownMenuTrigger asChild ref={opener}>{trigger}</DropdownMenuTrigger>
    <DropdownMenuContent align="end" onCloseAutoFocus={onCloseAutoFocus} {...contentProps}>
      <PanelListRows rows={offered.map(row => ({ ...row, onShow: row.onShow && (() => { chose(); row.onShow?.(); }) }))} />
      {pinnable && <><DropdownMenuSeparator />
      <DropdownMenuCheckboxItem checked={pinOnAdd} onSelect={event => { event.preventDefault(); }} onCheckedChange={checked => { setPinOnAdd(checked === true); }}>
        {m('panelAddPins')}
      </DropdownMenuCheckboxItem></>}
    </DropdownMenuContent>
  </DropdownMenu>;
}

function PanelAddPopover({ trigger, chartFields, chartDisabledReason, rows, categorized, pinnable, pinOnAdd, setPinOnAdd, existingIds, onAdd }: PickerProps & {
  chartFields?: MenuChartFields; chartDisabledReason?: Text; categorized: boolean; existingIds: readonly string[]; onAdd: (instance: PanelInstance) => void;
}) {
  const m = useMessages(COMPONENTS_MESSAGES);
  const platform = usePlatformOptional();
  const { open, setOpen, rows: offered, contentProps } = usePanelAddSurface(rows);
  const { opener, chose, onCloseAutoFocus } = usePanelFocus();
  return <Popover open={open} onOpenChange={setOpen}>
    {/* ArrowDown opens it as it opens the plain dropdown this replaces. */}
    <PopoverTrigger asChild ref={opener} onKeyDown={event => { if (event.key === 'ArrowDown') { event.preventDefault(); setOpen(true); } }}>{trigger}</PopoverTrigger>
    <PanelPickerContent rows={offered.map(row => ({ ...row, onSelect: () => { chose(); row.onSelect(); },
      onShow: row.onShow && (() => { chose(); row.onShow?.(); }) }))}
      categorized={categorized} label={m('panelAdd')} onCloseAutoFocus={onCloseAutoFocus}
      pinning={pinnable ? { checked: pinOnAdd, onChange: setPinOnAdd } : undefined} close={() => setOpen(false)} contentProps={contentProps}>
      {chartFields && <ChartPanelPicker heading={false} disabledReason={chartDisabledReason} fields={chartFields} granted={permission => platform?.can(permission) === true} existingIds={existingIds}
        onAdd={instance => { onAdd(instance); setOpen(false); }} />}
    </PanelPickerContent>
  </Popover>;
}
