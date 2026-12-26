import { AlertTriangle, ChevronDown, ChevronRight } from 'lucide-react';
import { createContext, useCallback, useContext, useId, useLayoutEffect, useRef, useState, type ReactNode, type Ref, type RefObject } from 'react';
import { RETURN_CONTEXT_LABELS, PlatformLink, type ReturnOrigin, invalidValueSentence, useDrill, useI18n, useMessages, usePlatform, type DrillNavigationOptions, type DrillTrailStep } from '@ap/kernel';
import { useHasRecentScreens, useHostPlatformSelector, useKeepsRecentScreens, useRecentScreens, type RecentScreenRow } from '@ap/kernel/host';
import { formatPeriod } from '@ap/contracts';
import {
  Button, cn,
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger,
} from '@ap/ui';
import { COMPONENTS_MESSAGES } from '../messages';
import { drillDestinationOf, drillScopeOf, focusPageFallback, requestReturnFocus } from '../state/pageFocus';
import { useDetachFocusFallback } from '../state/useDetachFocusFallback';
import { StateMessage } from '../StateView';
import { WorkspaceEdgeSlotContext, useWorkspaceEdgeSlotHost } from '../workspace/edgeSlot';

/** One sibling choice. `hint` is already display text; this layer does not know the domain. */
export type DrillSibling = { value: string; hint?: string };
/** Sibling lists keyed by drill level. Omit a key, or pass an empty list, to hide its menu. */
export type DrillSiblings = Readonly<Record<string, readonly DrillSibling[]>>;

/** What the menu says of a screen the person saw: the words of its own domain, and whether its current data still has it. */
export type DrillRecentScreen = {
  /** Name of the view of the step (`drill.viewKeys`), after the steps. */
  view?: string;
  /** What was selected in it. */
  selection?: string;
  /** Its period; the query period when left out. A row shows it only where it differs from the period of the current screen. */
  period?: string;
  /** The current result lacks it, or has not come yet. The row then says so and does not open. */
  target?: 'missing' | 'checking';
};

export type DrillPathProps = {
  siblings?: DrillSiblings;
  /** Puts «최근 본 화면» left of the path: beside a path always, unavailable until there is another screen to go back to, and at level 0 only once there is one. Not where no screen is recorded, such as a board pane. Called for each screen the person saw in this place, `page` with the page pairs it had. */
  recentScreens?: (screen: RecentScreenRow) => DrillRecentScreen;
  /** Options for the path bar’s own write, computed on activation from the destination path. */
  stepOptions?: (trail: readonly DrillTrailStep[]) => DrillNavigationOptions | undefined;
  /** One line beside the path bar, hidden at level 0. A string is ellipsized and its full text goes into `title`; a ReactNode keeps its own title. */
  summary?: ReactNode;
};
export type DrillLayoutProps = DrillPathProps & {
  /** A step value the query recognized as absent. Ignored while `useDrill().invalid` is set. */
  notFound?: { key: string; value: string };
  children?: ReactNode;
  /** Fill the parent's height: the wrapper becomes a `flex min-h-0 flex-1 flex-col` column and the body region takes the rest (`min-h-0 flex-1`). Off = unchanged output. */
  fill?: boolean;
};

// Looked up inside the pane (ADR-0049), page or side screen that owns `source`, else the document: a sibling pane, main or the side screen must not take the focus.
function focusDrillDestination(source: HTMLElement | null) {
  const scope = drillScopeOf(source);
  // A side screen with neither a step nor a page title, a path bar of its own at level 0, takes the focus itself.
  const target = drillDestinationOf(scope ?? document) ?? scope?.closest<HTMLElement>('[data-side-screen]');
  if (target) target.focus({ preventScroll: true });
  else if (scope) focusPageFallback(source);
}

const focusRing = 'focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-focus-ring';

function SiblingMenu({ label, value, valueLabel, items, onSwitch, scopeRef, triggerRef, contentRef }: {
  label: string; value: string; valueLabel?: string; items: readonly DrillSibling[]; onSwitch: (value: string) => void;
  /** The path bar, which stays mounted when this trigger does not; it keeps the lookup inside the owning pane (#497 D1). */
  scopeRef: { readonly current: HTMLElement | null };
  triggerRef?: (node: HTMLElement | null) => (() => void) | void;
  contentRef?: Ref<HTMLDivElement>;
}) {
  const m = useMessages(COMPONENTS_MESSAGES);
  const switched = useRef(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const setTrigger = useCallback((node: HTMLButtonElement | null) => {
    trigger.current = node;
    const cleanup = triggerRef?.(node);
    return () => {
      cleanup?.();
      trigger.current = null;
    };
  }, [triggerRef]);
  const stepLabel = valueLabel !== undefined ? `${label}: ${valueLabel}` : label;
  return <DropdownMenu>
    <DropdownMenuTrigger asChild>
      <button ref={setTrigger} type="button" aria-label={m('drillChangeStep', { label: stepLabel })}
        className="inline-flex size-6 items-center justify-center rounded-sm text-text-secondary hover:bg-surface-sunken hover:text-text-primary">
        <ChevronDown className="size-3.5" aria-hidden />
      </button>
    </DropdownMenuTrigger>
    <DropdownMenuContent ref={contentRef} onCloseAutoFocus={event => { if (switched.current) { event.preventDefault(); switched.current = false; focusDrillDestination(trigger.current ?? scopeRef.current); } }} align="start" className="w-56">
      <DropdownMenuRadioGroup value={value} onValueChange={next => { switched.current = next !== value; onSwitch(next); }}>
        {items.map(item => <DropdownMenuRadioItem key={item.value} value={item.value} className={focusRing}>
          <span className="t-mono">{item.value === value ? valueLabel ?? value : item.value}</span>
          {item.hint !== undefined && <span className="ml-2 text-text-secondary tabular">{item.hint}</span>}
        </DropdownMenuRadioItem>)}
      </DropdownMenuRadioGroup>
    </DropdownMenuContent>
  </DropdownMenu>;
}

function DrillStep({ name, step, stepValueText, current, options, onSelectStep, onSwitchSibling, scopeRef, watchControl, watchPortal }: {
  name: string;
  step: DrillTrailStep;
  stepValueText: string;
  current: boolean;
  options?: readonly DrillSibling[];
  onSelectStep: () => void;
  onSwitchSibling: (value: string) => void;
  scopeRef: { readonly current: HTMLElement | null };
  watchControl?: (node: HTMLElement | null) => (() => void) | void;
  watchPortal?: (getTrigger: () => HTMLElement | null) => (node: HTMLElement | null) => (() => void) | void;
}) {
  const chipRef = useRef<HTMLButtonElement>(null);
  const siblingTriggerRef = useRef<HTMLElement | null>(null);
  const menuContentRef = useRef<HTMLDivElement>(null);
  const setChip = useCallback((node: HTMLButtonElement | null) => {
    chipRef.current = node;
    const cleanup = watchControl?.(node);
    return () => {
      cleanup?.();
      chipRef.current = null;
    };
  }, [watchControl]);
  // When sibling options empty out while the trigger or open menu holds focus, stay on this step's chip (#3684).
  const watchSiblingTrigger = useDetachFocusFallback(
    () => {
      if (chipRef.current?.isConnected) chipRef.current.focus({ preventScroll: true });
      else focusDrillDestination(scopeRef.current);
    },
    () => [menuContentRef.current],
  );
  const setSiblingTrigger = useCallback((node: HTMLElement | null) => {
    siblingTriggerRef.current = node;
    watchSiblingTrigger(node);
    const cleanup = watchControl?.(node);
    return () => {
      cleanup?.();
      watchSiblingTrigger(null);
      siblingTriggerRef.current = null;
    };
  }, [watchSiblingTrigger, watchControl]);
  const setMenuContent = useCallback((node: HTMLDivElement | null) => {
    menuContentRef.current = node;
    const cleanup = watchPortal?.(() => siblingTriggerRef.current)(node);
    return () => {
      cleanup?.();
      menuContentRef.current = null;
    };
  }, [watchPortal]);
  return <span className="inline-flex items-center">
    <button ref={setChip} type="button" aria-current={current ? 'step' : undefined} onClick={onSelectStep}
      className={cn('rounded-md px-2 py-1', step.basis && 'break-keep', current ? 'bg-accent-primary-soft font-medium text-text-primary' : 'text-text-secondary hover:bg-surface-sunken')}>
      {name}: {stepValueText}
    </button>
    {options && options.length > 0 && <SiblingMenu label={name} value={step.value} valueLabel={step.valueLabel} items={options} onSwitch={onSwitchSibling} scopeRef={scopeRef} triggerRef={setSiblingTrigger} contentRef={setMenuContent} />}
  </span>;
}

type RecentScreensProps = { describe: NonNullable<DrillPathProps['recentScreens']>; stepValue: (step: DrillTrailStep) => string };

/**
 * `available`: whether there is a screen to go back to. Without one the button keeps its place and its focus, says why, and opens nothing.
 * `besidePath`: the button is taller than a step of the path, so it hands the difference back and the row keeps the height of the path.
 */
function RecentScreensMenu({ available, besidePath, ...props }: RecentScreensProps & { available: boolean; besidePath: boolean }) {
  const m = useMessages(COMPONENTS_MESSAGES);
  const trigger = useRef<HTMLButtonElement>(null);
  /** The opening of the list that is still open. A pick held by the question about unsaved input is written after it closed, and the page moves the focus then. */
  const opening = useRef<{ moved: boolean } | null>(null);
  const [open, setOpen] = useState(false);
  // The record emptied under the open list: it closes, and does not open again by itself.
  if (open && !available) setOpen(false);
  const reasonId = useId();
  const reason = available ? undefined : m('drillRecentNone');
  return <DropdownMenu open={open && available} onOpenChange={next => {
    if (next && !available) return;
    if (next) opening.current = { moved: false };
    setOpen(next);
  }}>
    {reason && <span id={reasonId} className="sr-only">{reason}</span>}
    <DropdownMenuTrigger asChild>
      <Button ref={trigger} type="button" size="toolbar" variant="ghost" className={cn('shrink-0 aria-disabled:cursor-not-allowed aria-disabled:opacity-50', besidePath && '-my-1')}
        aria-disabled={reason ? true : undefined} aria-describedby={reason && reasonId} title={reason}>{m('drillRecent')}<ChevronDown className="size-3.5" aria-hidden /></Button>
    </DropdownMenuTrigger>
    <DropdownMenuContent aria-label={m('drillRecent')} align="start" className="min-w-44 max-h-(--radix-dropdown-menu-content-available-height) max-w-sm overflow-y-auto"
      onCloseAutoFocus={event => {
        const closed = opening.current;
        opening.current = null;
        if (closed?.moved) { event.preventDefault(); focusDrillDestination(trigger.current); }
      }}>
      <RecentScreenItems {...props} opening={opening} />
    </DropdownMenuContent>
  </DropdownMenu>;
}

/** Mounted with the open list, so what may be opened is judged as the person looks at it. */
function RecentScreenItems({ describe, stepValue, opening }: RecentScreensProps & { opening: RefObject<{ moved: boolean } | null> }) {
  const recent = useRecentScreens();
  const m = useMessages(COMPONENTS_MESSAGES);
  const { t, lang } = useI18n();
  const rows = recent.screens.map(screen => {
    const { period = formatPeriod(screen.global.from, screen.global.to, lang), ...words } = describe(screen);
    return { ...words, screen, period };
  });
  const currentRow = rows.find(({ screen }) => screen.current);
  return rows.map(({ screen, view, selection, period: ownPeriod, target }) => {
    const period = ownPeriod === currentRow?.period ? undefined : ownPeriod;
    const reason = target === 'missing' ? m('drillRecentMissing') : screen.older ? m('drillRecentOlder') : screen.basisRejected ? m('drillRecentBasis') : target === 'checking' ? m('drillRecentChecking') : null;
    return <DropdownMenuItem key={screen.id} aria-current={screen.current ? 'page' : undefined} aria-disabled={reason ? true : undefined}
      onSelect={event => {
        const picked = opening.current;
        if (reason) event.preventDefault();
        else recent.open(screen.id, { onWritten: () => { if (picked) picked.moved = true; } });
      }}>
      <span className="flex min-w-0 flex-col gap-0.5 whitespace-normal break-words">
        <span>{[screen.trail.map(stepValue).join(' › ') || t('all'), view].filter(Boolean).join(' › ')}
          {screen.current && <>{' '}<span className="ml-2 t-caption text-text-secondary">{m('drillRecentCurrent')}</span></>}</span>
        {(selection || period) && <span className="t-caption text-text-secondary">{selection}{selection && period && ' · '}
          {period && <span className="inline-block max-w-full">{period}</span>}</span>}
        {reason && <span className="t-caption text-text-secondary">{reason}</span>}
      </span>
    </DropdownMenuItem>;
  });
}

/**
 * Path bar for the current menu's drill (06 §12.7, ADR-0025). Nothing at depth 0 without `recentScreens`.
 * Five or more chips (depth 4+) collapse to All, a middle-step menu, and the last two chips.
 */
export function DrillPath(props: DrillPathProps): import("react").JSX.Element | null {
  return <DrillPathRow {...props} />;
}

type DrillPathRowProps = DrillPathProps & { edgeSlot?: Pick<ReturnType<typeof useWorkspaceEdgeSlotHost>, 'hasChips' | 'setHost'> };

/** Only a menu that gives the option reads the record. */
function DrillPathRow(props: DrillPathRowProps) {
  return props.recentScreens ? <RecentPathRow {...props} /> : <PathRow {...props} />;
}

function RecentPathRow(props: DrillPathRowProps) {
  return <PathRow {...props} hasRecent={useHasRecentScreens()} keepsRecent={useKeepsRecentScreens()} />;
}

function PathRow(props: DrillPathRowProps & { hasRecent?: boolean; keepsRecent?: boolean }) {
  const { siblings, summary, edgeSlot, stepOptions, recentScreens, hasRecent = false, keepsRecent = false } = props;
  const drill = useDrill();
  const { route } = usePlatform();
  const { t, tx, lang } = useI18n();
  const m = useMessages(COMPONENTS_MESSAGES);
  const wentUp = useRef(false);
  const nav = useRef<HTMLElement>(null);
  const middleTriggerRef = useRef<HTMLButtonElement>(null);
  const middleContentRef = useRef<HTMLDivElement>(null);
  const lostChip = useRef<{ active: HTMLElement; watched: HTMLElement; trigger: HTMLElement | null; portal: HTMLElement | null; scope: HTMLElement | null } | null>(null);
  const watchControl = useCallback((node: HTMLElement | null) => {
    if (!node) return;
    if (lostChip.current?.watched === node) lostChip.current = null;
    return () => {
      const active = document.activeElement;
      if (!lostChip.current && active instanceof HTMLElement && node.contains(active)) {
        lostChip.current = { active, watched: node, trigger: node, portal: null, scope: drillScopeOf(nav.current) };
      }
    };
  }, []);
  const watchPortal = useCallback((getTrigger: () => HTMLElement | null) => (node: HTMLElement | null) => {
    if (!node) return;
    if (lostChip.current?.watched === node) lostChip.current = null;
    return () => {
      const active = document.activeElement;
      if (!lostChip.current && active instanceof HTMLElement && node.contains(active)) {
        lostChip.current = { active, watched: node, trigger: getTrigger(), portal: node, scope: drillScopeOf(nav.current) };
      }
    };
  }, []);
  const watchMiddleTrigger = useCallback((node: HTMLButtonElement | null) => {
    middleTriggerRef.current = node;
    const cleanup = watchControl(node);
    return () => {
      cleanup?.();
      middleTriggerRef.current = null;
    };
  }, [watchControl]);
  const watchMiddleContent = useCallback((node: HTMLDivElement | null) => {
    middleContentRef.current = node;
    const cleanup = watchPortal(() => middleTriggerRef.current)(node);
    return () => {
      cleanup?.();
      middleContentRef.current = null;
    };
  }, [watchPortal]);
  const watchMiddleItem = useCallback((node: HTMLElement | null) => {
    if (!node) return;
    if (lostChip.current?.watched === node) lostChip.current = null;
    return () => {
      const active = document.activeElement;
      if (!lostChip.current && active instanceof HTMLElement && node.contains(active)) {
        lostChip.current = { active, watched: node, trigger: middleTriggerRef.current, portal: middleContentRef.current, scope: drillScopeOf(nav.current) };
      }
    };
  }, []);
  useLayoutEffect(() => {
    const lost = lostChip.current;
    lostChip.current = null;
    if (!lost || lost.active.isConnected || document.activeElement !== document.body) return;
    if (lost.portal && lost.trigger?.isConnected && !lost.portal.isConnected) return;
    const source = nav.current?.isConnected ? nav.current : lost.scope;
    if (source?.isConnected) focusDrillDestination(source);
  });
  const hasPath = drill.depth > 0;
  const hasSummary = hasPath && !(summary === undefined || summary === null || summary === false);
  const hasChips = edgeSlot?.hasChips === true;
  const hasRow = hasPath || hasRecent;
  const wrapSummary = hasRow && 'summary' in props;
  if (!edgeSlot && !hasRow) return null;

  const collapsed = drill.trail.length >= 4;
  const hidden = collapsed ? drill.trail.slice(0, drill.trail.length - 2) : [];
  const visible = collapsed ? drill.trail.slice(drill.trail.length - 2) : drill.trail;

  const stepValue = (step: DrillTrailStep) => {
    const value = step.valueLabel ?? step.value;
    const basis = route?.menu.drill?.levels.find(level => level.key === step.key)?.bases?.find(basis => basis.id === step.basis);
    if (!basis) return value;
    return `${value} · ${typeof basis.label === 'function' ? basis.label(lang) : basis.label}`;
  };

  const goTo = (depth: number) => drill.goTo(depth, stepOptions?.(drill.trail.slice(0, depth)));

  const chipFor = (index: number) => {
    const step = drill.trail[index];
    if (!step) return null;
    const name = tx(step.label);
    const options = siblings?.[step.key];
    const current = index === drill.depth - 1;
    return <DrillStep key={step.key} name={name} step={step} stepValueText={stepValue(step)} current={current} options={options}
      onSelectStep={() => goTo(index + 1)} onSwitchSibling={value => {
        const options = stepOptions?.([...drill.trail.slice(0, index), { ...step, value, valueLabel: undefined }]);
        drill.enter(step.key, value, options);
      }} scopeRef={nav} watchControl={watchControl} watchPortal={watchPortal} />;
  };

  const path = <nav ref={nav} hidden={!hasPath} aria-label={m('drillPathNav')}
    className={cn(hasPath ? 'flex' : 'hidden', 'flex-wrap items-center gap-1 text-xs', (hasSummary || hasChips) && 'min-w-0')}>
    <button type="button" onClick={() => goTo(0)} className="rounded-md px-2 py-1 text-text-secondary hover:bg-surface-sunken">{t('all')}</button>
    {hidden.length > 0 && <>
      <ChevronRight className="size-3 text-text-muted" aria-hidden />
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button ref={watchMiddleTrigger} type="button" aria-label={m('drillMiddleSteps')} className="rounded-md px-2 py-1 text-text-secondary hover:bg-surface-sunken">…</button>
        </DropdownMenuTrigger>
        <DropdownMenuContent ref={watchMiddleContent} onCloseAutoFocus={event => { if (wentUp.current) { event.preventDefault(); wentUp.current = false; focusDrillDestination(nav.current); } }} align="start" className="w-56">
          {hidden.map((step, index) => <DropdownMenuItem key={step.key} ref={watchMiddleItem} className={cn(focusRing, step.basis && 'break-keep')} onSelect={() => { wentUp.current = true; goTo(index + 1); }}>
            {tx(step.label)}: {stepValue(step)}
          </DropdownMenuItem>)}
        </DropdownMenuContent>
      </DropdownMenu>
    </>}
    {visible.map(step => {
      const index = drill.trail.indexOf(step);
      return <span key={step.key} className="inline-flex items-center">
        <ChevronRight className="size-3 text-text-muted" aria-hidden />
        {chipFor(index)}
      </span>;
    })}
  </nav>;
  // The option, not the record, decides the wrapper: a record that empties must not remount the path.
  const navigation = recentScreens ? <div className="flex min-w-0 items-center gap-1">
    {(hasRecent || (hasPath && keepsRecent)) && <RecentScreensMenu available={hasRecent} besidePath={hasPath} describe={recentScreens} stepValue={stepValue} />}
    {path}
  </div> : path;
  const summaryLine = hasSummary && <div title={typeof summary === 'string' ? summary : undefined}
    className={cn('min-w-0 flex-1 truncate text-xs text-text-secondary', !hasChips && 'basis-48')}>{summary}</div>;
  if (edgeSlot) return <div hidden={!hasRow && !hasChips}
    className={cn('min-w-0', wrapSummary && 'flex flex-wrap items-center gap-x-3 gap-y-1', !wrapSummary && hasChips && 'flex items-center gap-2')}>
    {navigation}
    <div hidden={!hasSummary && !hasChips} data-drill-path-end={hasChips ? '' : undefined}
      className={cn(!hasChips && (hasSummary ? 'contents' : 'hidden'),
        hasChips && 'flex min-w-24 flex-1 items-center', hasChips && (hasSummary ? 'basis-48 gap-3' : 'basis-0 justify-end'))}>
      {summaryLine}
      {/* The slot claims an allocation independent of label width, with space for at least one icon chip between the two scroll buttons. */}
      <div ref={edgeSlot.setHost} hidden={!hasChips} data-workspace-edge-slot
        className={cn('min-w-24 flex-1 basis-0', !hasChips && 'hidden')} />
    </div>
  </div>;
  // The wrapper follows the presence of the prop, not its value: a summary that arrives after the query must not remount the nav (focus would drop to body).
  if (!wrapSummary) return navigation;
  return <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
    {navigation}
    {summaryLine}
  </div>;
}

/**
 * Path bar, then the current step's body. A format error or a missing value replaces the body and substitutes nothing.
 * The Registry throws if a drill level key is missing from the menu's `contextResetKeys`.
 */
export function DrillLayout(props: DrillLayoutProps) {
  const { siblings, notFound, children, fill, stepOptions, recentScreens } = props;
  // Preserve the summary layout even while the consumer is waiting for data.
  const pathProps: DrillPathProps = 'summary' in props ? { siblings, summary: props.summary } : { siblings };
  const slot = useWorkspaceEdgeSlotHost();
  const path = <DrillPathRow {...pathProps} stepOptions={stepOptions} recentScreens={recentScreens} edgeSlot={slot} />;
  const drill = useDrill();
  const { invalid } = drill;
  const { lang } = useI18n();
  const m = useMessages(COMPONENTS_MESSAGES);
  const missingStep = notFound && drill.levels.find(step => step.key === notFound.key && step.value === notFound.value);
  const body = invalid
    ? <StateMessage tone="danger" icon={<AlertTriangle className="size-4" aria-hidden />}
      title={invalidValueSentence(lang, 'drillGap', invalid.label, invalid.valueLabel ?? invalid.value)}
      body={m('drillNothingSubstituted')}
      action={<Button size="sm" variant="secondary" onClick={() => drill.goTo(drill.depth)}>{m('drillClearInvalidStep')}</Button>} />
    : notFound
      ? <StateMessage tone="warning" icon={<AlertTriangle className="size-4" aria-hidden />}
        title={m('drillNoValueInContext', { value: missingStep?.valueLabel ?? notFound.value })}
        body={m('drillNothingSubstituted')} />
      : children;
  const notice = drill.rejectedBasis && <div className="break-keep"><StateMessage tone="warning" compact
    icon={<AlertTriangle className="size-4" aria-hidden />}
    title={m(drill.rejectedBasis.addressKept ? 'drillBasisRefused' : 'drillBasisRejected')} /></div>;
  if (fill) return <WorkspaceEdgeSlotContext value={slot.context}><div className="flex min-h-0 flex-1 flex-col gap-2">
    {path}
    {notice}
    <div className="flex min-h-0 flex-1 flex-col">{body}</div>
  </div></WorkspaceEdgeSlotContext>;
  return <WorkspaceEdgeSlotContext value={slot.context}><div className="space-y-4">
    {path}
    {notice}
    {body}
  </div></WorkspaceEdgeSlotContext>;
}

/** Shared origin, display trail and navigation behavior for return controls (06 §22). Internal to this package. */
export function useReturnNavigation({ announceReverted = true }: { announceReverted?: boolean } = {}): { origin: ReturnOrigin; displayTrail: string; onNavigate: () => void } {
  const { pageNavigation, toast } = useHostPlatformSelector(({ pageNavigation, toast }) => ({ pageNavigation, toast }), 'shallow');
  const { tx, t } = useI18n();
  const origin = useHostPlatformSelector(platform => platform.returnOrigin(), (a, b) => JSON.stringify(a) === JSON.stringify(b));
  const showTrail = !origin.accepted || origin.recorded;
  const displayTrail = showTrail ? origin.trail.map(step => step.valueLabel ?? step.value).join(' › ') : '';
  const onNavigate = () => {
    requestReturnFocus(pageNavigation, origin.href);
    if (announceReverted && origin.revertedContext.length) toast(t('returnContextReverted', { items: origin.revertedContext.map(key => tx(RETURN_CONTEXT_LABELS[key])).join(', ') }));
  };
  return { origin, displayTrail, onNavigate };
}

export const ReturnRowShown = createContext(false);

/** Return control (06 §22). The accessible name is the visible label, trail values included. */
export function ReturnLink() {
  const { tx, t } = useI18n();
  const { origin, displayTrail, onNavigate } = useReturnNavigation();
  const rowShown = useContext(ReturnRowShown);
  const label = origin.accepted && !origin.recorded ? t('returnLinkPrevious') : `← ${tx(origin.menuLabel)}`;
  const text = displayTrail ? `${label} (${displayTrail})` : label;
  if (rowShown) return <></>;
  return <Button asChild variant="secondary" size="sm"><PlatformLink via="return" href={origin.href} onNavigate={onNavigate}>{text}</PlatformLink></Button>;
}
