import { ConditionPresetSelector } from './ConditionPresetSelector';
import { TargetPicker, type TargetPickerRequest } from './TargetPicker';
import { useCustomGroupOptions } from './customGroupOptions';
import { createPortal } from 'react-dom';
import { isValidElement, useCallback, useContext, useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from 'react';
import { ChevronDown, ChevronUp, MoreHorizontal, Pin, PinOff } from 'lucide-react';
import { CUSTOM_GROUP_AXIS, formatPeriod, periodDates, periodFromDates, type GlobalContext, type IdSet } from '@ap/contracts';
import { useConditionPreset, queryMissingSentence, useI18n, useMessages } from '@ap/kernel';
import { TARGET_CONTEXT_KEYS as TARGET_KEYS, useAfterPress, useHostPlatformSelector, useReadHostPlatform, useScreenIdentity, useScreenPlace, type HostPlatform } from '@ap/kernel/host';
import { useRegisterContextEditorFocus, useCollapsePreference, AccessRequestEntry, WorkspaceQueryBarRow, formatQuerySummary, presetOutsideAxes, scopeRequestTarget, useScopeAccessRequest, querySummaryItems, summaryPreset, useCompactPageDensity, useQueryBarExtension, useReportQueryBarStatus } from '@ap/components';
import { AnalysisSelectionChipZone, PlatformPageHeadInLine } from '@ap/components';
import { Alert, AlertDescription, Button, cn, DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger, FocusTooltip, Popover, PopoverContent, PopoverTrigger, Tooltip, TooltipContent, TooltipProvider, TooltipTrigger, useMovableHost, isFocusUnclaimed } from '@ap/ui';
import { PeriodFields, type PeriodDates } from './PeriodFields';
import { CONDITION_MESSAGES } from './text';
import { ShareControl, ShareControlSession, ShareIssuingIcon } from './ShareControl';
import { QueryHistoryControl } from './QueryHistoryControl';
import { SavedViewControl } from '../saved-view/SavedViewControl';
import { QueryBarTools, type QueryBarTool } from './queryBarTools';
import { CarriedPeriodMark, useCarriedPeriodChip } from './carriedPeriod';
import { CONDITION_CHIP } from './contextChip';
import { scopeSelectorEvents } from './scopeSelectorEvents';

export type QueryBarProps = {
  label?: { visible: string; region: string };
  /** Reserved for query history; selecting history must only restore the draft. */
  historySlot?: ReactNode;
  /** The Saved View selector (06 §21); sits beside history in the tool row, so no extra fixed row exists. */
  viewSlot?: ReactNode;
};

type WorkspaceEditorSurface = 'popover' | 'retained' | 'pinned';

function isQueryApplying({ route, global, queryDraft, queryPolicy }: HostPlatform) {
  const scopeChosen = !route?.menu.requiresScope || global.scopeId !== null;
  return scopeChosen && (queryDraft.applying || queryPolicy.autoApplyingDefault === true);
}

/** The chosen Scope is being checked: nothing is asked of the user, and the check ends by itself. */
function isScopeChecking({ route, scope }: Pick<HostPlatform, 'route' | 'scope'>) {
  return route?.menu.requiresScope === true && scope.status === 'validating' && scope.scopeId !== null;
}

/** Remount transient editor state on logical screen/session switches; Kernel owns retained drafts. */
export function QueryBar(props: QueryBarProps) {
  const m = useMessages(CONDITION_MESSAGES);
  const pending = useHostPlatformSelector(isQueryApplying);
  const applyingText = m('queryApplying');
  const screenKey = useScreenIdentity();
  const [saidFor, setSaidFor] = useState(screenKey);
  const [announced, setAnnounced] = useState('');
  if (saidFor !== screenKey) {
    setSaidFor(screenKey);
    setAnnounced('');
  }
  useEffect(() => {
    setAnnounced(pending ? applyingText : '');
  }, [pending, applyingText, screenKey]);
  return <>
    <ShareControlSession><WorkspaceQueryBarRow render={(workspace, pinText) => <QueryBarSession key={screenKey} {...props} workspace={workspace} pinText={pinText} />} /></ShareControlSession>
    {/* Persistent polite region: mounts empty before pending status arrives, stays mounted across remounts, and portals outside the root so modal hideOthers does not hide sibling test probes directly. */}
    {typeof document !== 'undefined' && createPortal(<div aria-live="polite" aria-atomic="false" className="sr-only">{announced}</div>, document.body)}
  </>;
}
/**
 * The view slot keeps one React position while the bar folds: the action group is drawn in the header row when folded and under the
 * editor when open, and a node that moves between two React parents would remount (and lose a selected, edited view). The slot is
 * portalled into one host element that the visible action group adopts, so folding moves the DOM node but never the component.
 * Key each provider so registering or removing the compact workspace line also preserves the slot across layouts.
 */
function useStableSlot(slot: ReactNode, restoreFocus: boolean) {
  const [enabled] = useState(() => slot != null);
  const { host, adopt } = useMovableHost({ enabled, tag: 'span', className: 'inline-flex', restoreFocus });
  return { adopt, portal: host && slot ? createPortal(slot, host) : null, present: host !== null };
}

function QueryBarSession({ label, historySlot, viewSlot, workspace, pinText }: QueryBarProps & { workspace: boolean; pinText: { pin: string; unpin: string } }) {
  const builtInView = isValidElement(viewSlot) && viewSlot.type === SavedViewControl;
  const builtInHistory = isValidElement(historySlot) && historySlot.type === QueryHistoryControl;
  const { route, global, scope, screenMode, equipmentAxes, session, queryPolicy, metricInit, queryHistoryStore, defaultRangeTo } = useHostPlatformSelector(({ route, global, scope, screenMode, equipmentAxes, session, queryPolicy, metricInit, queryHistoryStore, defaultRangeTo }) => ({ route, global, scope, screenMode, equipmentAxes, session, queryPolicy, metricInit, queryHistoryStore, defaultRangeTo }), 'shallow');
  const isApplying = useHostPlatformSelector(isQueryApplying);
  const readPlatform = useReadHostPlatform();
  const shareArrival = useHostPlatformSelector(platform => platform.arrivalNotice?.kind === 'share');
  const headInLine = useContext(PlatformPageHeadInLine);
  const carriedChip = useCarriedPeriodChip();
  const plainStickyTop = headInLine ? 'top-0' : undefined;
  const shareStickyTop = shareArrival ? 'top-[var(--page-query-sticky-top,50px)]' : plainStickyTop;
  const query = useHostPlatformSelector(platform => platform.queryDraft);
  const { draft, dirty, missing, canApply, applying, setDraftGlobal, apply, revert, reset } = query;
  const extension = useQueryBarExtension();
  const compact = useCompactPageDensity();
  const inset = compact ? 'px-4' : 'px-3';
  const { lang, t } = useI18n();
  const m = useMessages(CONDITION_MESSAGES);
  const id = useId();
  const disclosure = useRef<HTMLButtonElement>(null);
  const lostDisclosure = useRef<HTMLButtonElement | null>(null);
  const setDisclosure = useCallback((node: HTMLButtonElement | null) => {
    if (node) {
      if (lostDisclosure.current === node) lostDisclosure.current = null;
      disclosure.current = node;
      return;
    }
    const previous = disclosure.current;
    disclosure.current = null;
    if (previous && document.activeElement === previous) lostDisclosure.current = previous;
  }, []);
  useLayoutEffect(() => {
    const lost = lostDisclosure.current;
    lostDisclosure.current = null;
    if (!lost || lost.isConnected || !isFocusUnclaimed()) return;
    disclosure.current?.focus({ preventScroll: true });
  });
  const [foldedLane, setFoldedLane] = useState<HTMLDivElement | null>(null);
  const [summaryProbe, setSummaryProbe] = useState<HTMLSpanElement | null>(null);
  const editor = useRef<HTMLDivElement>(null);
  const inlineEditor = useRef<HTMLElement>(null);
  const overflow = useRef<HTMLButtonElement>(null);
  const nextTool = useRef<QueryBarTool | null>(null);
  const [tool, setTool] = useState<QueryBarTool | null>(null);
  const [viewAvailable, setViewAvailable] = useState(false);
  const closeTool = useCallback(() => setTool(null), []);
  const focusOnOpen = useRef<'first' | 'period' | null>(null);
  const openedByRequest = useRef(false);
  const focusedApply = useRef<HTMLButtonElement | null>(null);
  const [targetRequest, setTargetRequest] = useState<TargetPickerRequest>();
  const clearTargetRequest = useCallback(() => setTargetRequest(undefined), []);
  const board = useScreenPlace() === 'pane';
  const preference = `platform:query-bar-collapsed:${route?.menu.id}`;
  // `null` = no stored choice yet. Without one, an arrival whose URL already carries an applied query starts collapsed (#1892);
  // a bar that cannot run yet (required conditions missing) starts expanded. A stored choice always wins.
  const collapsePreference = useCollapsePreference(preference, '', { defaultCollapsed: board ? true : null, persist: !board });
  const [workspaceSurface, setWorkspaceSurface] = useState<WorkspaceEditorSurface>('popover');
  const pinned = workspaceSurface === 'pinned';
  const inline = workspaceSurface !== 'popover';
  const [touched, setTouched] = useState(false);
  const [previousWorkspace, setPreviousWorkspace] = useState(workspace);
  const { host: editorHost, adopt: adoptEditor } = useMovableHost({ enabled: !board, className: 'contents' });
  // Keep the live region mounted when Apply folds the editor or the editor moves between surfaces.
  const { host: diagnosticsHost, adopt: adoptDiagnostics } = useMovableHost({ enabled: true, className: 'contents' });
  const [ownedEvents] = useState(() => new WeakSet<Event>());
  const focusPin = useRef(false);
  const collapsed = useRef(false); // Close autofocus runs after the surface unmounts.
  const activeBar = useRef(false);
  useLayoutEffect(() => {
    activeBar.current = true;
    return () => { activeBar.current = false; };
  }, []);
  const shouldReturnCloseFocus = () => {
    if (!activeBar.current || !collapsed.current) return false;
    const active = document.activeElement;
    return isFocusUnclaimed() || active === document.documentElement || !active?.isConnected;
  };
  const [pagePinTarget, setPagePinTarget] = useState<HTMLDivElement | null>(null);
  const [popoverSurface, setPopoverSurface] = useState<HTMLDivElement | null>(null);
  const queryOpener = useRef<HTMLButtonElement | null>(null);
  const interactedOutside = useRef(false);
  const pinTrigger = useRef<HTMLButtonElement>(null);
  const actionsRow = useRef<HTMLDivElement>(null);
  // Whose choice the fold is: the person's acts at once, the bar's own waits for a press to end.
  const [chosen, setChosen] = useState(false);
  const setChoice = (open: boolean) => { setChosen(true); collapsePreference.choose(!open); };
  const decide = (open: boolean) => { setChosen(false); collapsePreference.choose(!open); };
  const [seenApply, setSeenApply] = useState(query.appliedRevision);
  if (query.appliedRevision !== seenApply) {
    setSeenApply(query.appliedRevision);
    if (query.appliedRevision !== undefined && !(workspace && pinned)) decide(false);
  }
  const choice = collapsePreference.choice === null ? null : !collapsePreference.choice;
  // Until the decision is taken an address with an applied period is drawn collapsed already, so the common deep link has no open-then-fold flash.
  const wanted = choice ?? !(global.from !== null && global.to !== null);
  const settledFold = useAfterPress(wanted, choice === null || isApplying);
  const expanded = chosen ? wanted : settledFold;
  // Opening the folded bar's menu seals the fold, as an edit seals it open: the bar does not unfold by itself under the menu or the tool it opens.
  const sealFold = (menuOpen: boolean) => { if (menuOpen && !expanded) setChoice(false); };
  if (workspace !== previousWorkspace) {
    setPreviousWorkspace(workspace);
    // Keep an editor in use inline without adding a layer above its child overlays or folding its tools.
    if (workspace && expanded && touched && !inline) setWorkspaceSurface('retained');
  }
  if (!expanded && touched) setTouched(false);
  if (!expanded && inline) setWorkspaceSurface('popover');
  const recordInteraction = (event: { nativeEvent: Event }) => {
    ownedEvents.add(event.nativeEvent);
    if (!touched) setTouched(true);
  };
  // The pinned workspace still uses the context line's overflow as the tools' opener.
  const overflowTools = !expanded || (workspace && pinned);
  const stableView = useStableSlot(viewSlot, !overflowTools);
  const stableHistory = useStableSlot(historySlot, !overflowTools);
  const showFoldedActions = !expanded || workspace;
  // Keep the overflow menu and its trigger mounted when the bar switches between plain and workspace rows.
  const { host: foldedActionsHost, adopt: adoptFoldedActions } = useMovableHost({ enabled: showFoldedActions, tag: 'div', className: 'contents' });
  if (!overflowTools && tool !== null) setTool(null);
  const tools = { folded: overflowTools, active: tool, close: closeTool, anchorRef: overflow, reportViewAvailable: setViewAvailable };
  // Scope and metric validation settle after mount, so the arrival decision is taken once they have; an edit seals it as expanded.
  // A Scope that is absent or failed is a finished state that cannot run a query: it settles the decision as expanded, it does not wait.
  const scopeStatus = scope.status;
  const scopeSettled = scopeStatus === 'valid' || scopeStatus === 'forbidden' || scopeStatus === 'unknown_scope' || scopeStatus === 'error' || (scopeStatus === 'none' && global.scopeId === null);
  const pendingDefault = queryPolicy.autoApplyingDefault === true;
  const settled = !pendingDefault && metricInit.phase === 'skip' && (queryPolicy.ready || scopeSettled);
  if (choice === null && !pendingDefault && (dirty.length > 0 || settled)) {
    const applied = settled && queryPolicy.ready && global.from !== null && global.to !== null && canApply && missing.length === 0 && dirty.length === 0 && !applying && !queryPolicy.idle;
    decide(!applied);
  }
  const [editError, setEditError] = useState<string | null>(null);
  const conditionPreset = useConditionPreset();
  const accessRequest = useScopeAccessRequest();
  // Place (d) (ADR-0154 decision 6): a request entry under the room field while the validated Scope is only partially granted.
  const roomScope = scope.status === 'valid' && scope.validatedFor === session && scope.scopeId !== null ? session.scopes.find(option => option.id === scope.scopeId) : undefined;
  const roomRequest = (roomNames: IdSet, name: string) => accessRequest && roomScope && roomScope.grantedRooms < roomScope.totalRooms
    ? <AccessRequestEntry slot={accessRequest} size="field" label={t('accessRequestField', { name })} target={scopeRequestTarget(roomScope.id, roomNames, scope.grantedRooms)} />
    : null;
  const focusEditor = useCallback((to: 'first' | 'period') => {
    const selector = to === 'period' ? 'input[type="date"]:enabled' : 'button:enabled:not([data-query-editor-pin]), input:enabled';
    const field = editor.current?.querySelector<HTMLElement>(selector);
    const action = to === 'first' && workspace ? actionsRow.current?.querySelector<HTMLElement>(selector) : null;
    const target = field ?? action ?? (workspace ? pinTrigger.current : null);
    target?.focus({ preventScroll: true });
  }, [workspace]);
  useLayoutEffect(() => {
    collapsed.current = !expanded;
    if (workspace && expanded) {
      if (pinned && focusPin.current && !editor.current?.contains(document.activeElement)) pinTrigger.current?.focus({ preventScroll: true });
      focusPin.current = false;
      if (inline) {
        focusOnOpen.current = null;
      } else if (popoverSurface?.isConnected && popoverSurface.contains(editorHost)) {
        // The host may already have restored focus, in which case Radix skips mount autofocus.
        const target = focusOnOpen.current;
        focusOnOpen.current = null;
        const active = document.activeElement;
        if (target && (active === pinTrigger.current || !popoverSurface.contains(active))) focusEditor(target);
      }
      return;
    }
    if (expanded && focusOnOpen.current) focusEditor(focusOnOpen.current);
    focusOnOpen.current = null;
  }, [editorHost, expanded, focusEditor, inline, pinned, popoverSurface, workspace]);
  useLayoutEffect(() => {
    const previous = focusedApply.current;
    if (!expanded && previous) {
      if (isFocusUnclaimed() || document.activeElement === previous) disclosure.current?.focus();
      focusedApply.current = null;
    }
  }, [expanded, seenApply]);
  const focusQueryHandle = () => {
    const target = queryOpener.current?.isConnected ? queryOpener.current : disclosure.current;
    target?.focus({ preventScroll: true });
  };
  const toggle = (open: boolean) => {
    focusOnOpen.current = open ? 'first' : null;
    openedByRequest.current = open;
    setChoice(open);
    if (!board) collapsePreference.toggle(!open);
    if (!open) {
      if (!workspace && !board) disclosure.current?.focus();
      else if (inline) focusQueryHandle();
    }
  };
  const closeInlineOnEscape = (event: KeyboardEvent<HTMLElement>, surface = event.currentTarget) => {
    // Escape from portalled overlays follows their own layer.
    if (event.key !== 'Escape' || event.defaultPrevented || !(event.target instanceof Node) || !surface.contains(event.target)) return;
    event.preventDefault();
    if (workspace) event.stopPropagation();
    toggle(false);
  };
  const write = (patch: Partial<GlobalContext>) => {
    try {
      // Explicitly removing the last membership owner must clear its basis in the same draft write.
      const next = { ...draft.global, ...patch };
      const removesOwner = 'condition' in patch || 'prcGroups' in patch;
      setDraftGlobal(removesOwner && next.condition === null && next.prcGroups === null ? { ...patch, membershipBasis: null } : patch);
      setEditError(null);
    }
    catch { setEditError(m('queryInvalidEdit')); }
  };
  const g = draft.global;
  const [invalidDates, setInvalidDates] = useState<{ source: string; dates: PeriodDates } | null>(null);
  const source = useHostPlatformSelector(({ url }) => invalidDates ? JSON.stringify([url, g.from, g.to]) : null);
  if (invalidDates && invalidDates.source !== source) setInvalidDates(null);
  const dates = invalidDates?.source === source ? invalidDates.dates : periodDates(g);
  const editPeriod = (next: PeriodDates) => {
    const period = periodFromDates(next);
    setInvalidDates(period ? null : { source: JSON.stringify([readPlatform().url, g.from, g.to]), dates: next });
    if (period) write(period);
  };
  // GlobalContextBar mounts the bar only for a route whose query mode is `apply`.
  if (route === null) throw new Error('QueryBar is drawn only on a menu route');
  const cap = route.menu.context;
  // A chosen custom group the query will refuse (ADR-0164): resolved here, where it outlives the folding editor, and said with the other reasons before Apply.
  const groups = useCustomGroupOptions({ scopeId: g.scopeId, selectedGroupIds: g.condition?.[CUSTOM_GROUP_AXIS] ?? NO_GROUPS, canEditCondition: cap.condition === 'apply' });
  const applyingReason = isApplying ? m('queryApplying') : null;
  const reasons = missing.map(item => ({ key: item.key, reason: item.key === 'customGroupMembershipBasis' ? m('customGroupCurrentOnly') : queryMissingSentence(lang, item.label) }));
  const checkingScope = isScopeChecking({ route, scope });
  if (route.menu.requiresScope && (scope.status !== 'valid' || scope.validatedFor !== session)) reasons.push({ key: 'scope', reason: m(checkingScope ? 'queryScopeChecking' : 'queryScopeRequired') });
  const periodInputInvalid = invalidDates?.source === source;
  if (periodInputInvalid) reasons.push({ key: 'period-input', reason: m('queryInvalidPeriodInput') });
  if (editError) reasons.push({ key: 'edit', reason: editError });
  for (const issue of extension?.issues ?? []) reasons.push({ key: issue.key, reason: `${issue.label}: ${issue.reason}` });
  for (const group of groups.blocked) reasons.push({ key: `customGroup:${group.id}`, reason: m('customGroupBlockedNote', { id: group.id, reason: group.reason }) });
  if (!canApply && !reasons.length && !applyingReason) reasons.push({ key: 'validation', reason: m('queryValidationError') });
  const hasIssues = Boolean(applyingReason) || reasons.length > 0;
  const reasonId = `${id}-reasons`;
  // A running Scope check asks nothing of the user and ends by itself, so a folded bar takes no row for it: the row would push the page down and back on every opening.
  const quiet = !expanded && checkingScope && !applyingReason && reasons.every(item => item.key === 'scope');
  const summaryOptions = { lang, axes: equipmentAxes, context: cap, pageSummary: extension?.pageSummary };
  // The seeded default period is not a change (#913) but is not applied either: until Apply the summary still reads as the draft.
  // The period is one change however many of its ends moved (`오늘` moves both, `최근 7일` only `from`).
  const changes = new Set(dirty.map(key => key === 'from' || key === 'to' ? 'time' : key)).size;
  const notApplied = global.from === null && g.from !== null;
  const editing = dirty.length > 0 || notApplied;
  const querySpec = route.menu.query;
  const targetRequired = querySpec?.mode === 'apply'
    && querySpec.required?.anyContext?.some(key => TARGET_KEYS.some(target => target === key));
  const conditionEditorKeys = pendingDefault ? [] : [
    ...TARGET_KEYS.filter(key => cap[key] === 'apply'),
    ...(targetRequired ? ['required.anyContext'] : []),
    ...(cap.time === 'apply' && (g.from === null || g.to === null) ? ['time'] : []),
  ];
  const periodAwaitingApply = (global.from === null || global.to === null) && g.from !== null && g.to !== null;
  const targetAwaitingApply = !!targetRequired && !missing.some(item => item.key === 'required.anyContext');
  useReportQueryBarStatus({
    folded: !expanded, editing, reasonKeys: workspace && !expanded ? [] : reasons.map(r => r.key), conditionEditorKeys, periodAwaitingApply, targetAwaitingApply,
  });
  // The page-condition layer's «조회 조건에서 바꾸기»: open the editor when folded, else move focus into it.
  const requestEditor = (request?: TargetPickerRequest) => {
    if (!expanded) openedByRequest.current = true;
    if (workspace && !expanded) {
      focusOnOpen.current = 'first';
      queryOpener.current = request?.opener instanceof HTMLButtonElement ? request.opener : null;
      interactedOutside.current = false;
    }
    if (!request) {
      if (expanded) focusEditor('first');
      else toggle(true);
      return;
    }
    if (request.key !== 'time') {
      setTargetRequest(request);
      if (!expanded) setChoice(true);
      return;
    }
    if (expanded) focusEditor('period');
    else { focusOnOpen.current = 'period'; setChoice(true); }
  };
  useRegisterContextEditorFocus(requestEditor);
  // Page conditions are described by the extension. The raw address also carries drill, focus and layout state.
  const summary = formatQuerySummary(g, { ...summaryOptions, preset: summaryPreset(conditionPreset, 'draft') });
  const applied = formatQuerySummary(global, { ...summaryOptions, pageSummary: extension?.appliedPageSummary, preset: summaryPreset(conditionPreset, 'applied') });
  const foldedSummary = editing ? summary : applied;
  const invalid = (key: string) => missing.some(item => item.key === key);
  const reasonNodes = reasons.map(r => (!workspace || expanded) && conditionEditorKeys.includes(r.key)
    ? <Button key={r.key} type="button" variant="outline" size="toolbar" onClick={event => requestEditor({ key: r.key, opener: event.currentTarget })}>{r.reason}</Button>
    : <p key={r.key}>{r.reason}</p>);
  // The plain bar draws the reasons above its buttons. What they say is always current; only the height they take waits for a press to end.
  // A reason that needs more room than that is announced and linked at once, and drawn in full after the press.
  const reasonsRow = useRef<HTMLDivElement>(null);
  const [reasonsHeight, setReasonsHeight] = useState(0);
  const reasonsDrawn = JSON.stringify([reasons, applyingReason, quiet, conditionEditorKeys]);
  useLayoutEffect(() => {
    const content = reasonsRow.current?.firstElementChild;
    if (content) setReasonsHeight(content.getBoundingClientRect().height);
  }, [reasonsDrawn, diagnosticsHost, expanded, workspace]);
  const reservedHeight = useAfterPress(reasonsHeight, !board && !workspace && (!settled || isApplying));
  const diagnostics = diagnosticsHost && createPortal(
    <Alert id={reasonId} role={undefined} className={!hasIssues ? 'contents' : quiet ? 'sr-only' : undefined}>
      <AlertDescription>
        <div className="flex flex-wrap items-center gap-1 break-keep">
          <div role="status" className="flex flex-wrap items-center gap-1 empty:absolute">{reasonNodes}</div>
          {applyingReason && <p>{applyingReason}</p>}
        </div>
      </AlertDescription>
    </Alert>, diagnosticsHost);
  const revertDraft = () => { revert(); setInvalidDates(null); setEditError(null); };
  const resetDraft = () => { reset(); setInvalidDates(null); setEditError(null); };
  const draftStatus = changes > 0 ? <span className="text-xs text-text-secondary">{m('queryUnappliedChanges', { count: changes })}</span>
    : notApplied && <span className="text-xs text-text-secondary">{m('queryNotApplied')}</span>;
  const applyingNow = applying || isApplying;
  const applyBlockedByHint = extension?.applyHint !== undefined;
  const applyDisabled = pendingDefault || (!applyBlockedByHint && (reasons.length > 0 || (!canApply && !applying)));
  const applyAriaDisabled = applyBlockedByHint || (!applyDisabled && applyingNow);
  const applyAction = <>
    <TooltipProvider delayDuration={200}><Tooltip><TooltipTrigger asChild>
      <span className={applyBlockedByHint ? 'inline-flex cursor-not-allowed opacity-50' : 'inline-flex'}>
        <Button type="button" size="toolbar" disabled={applyDisabled} aria-disabled={applyAriaDisabled ? true : undefined}
          // eslint-disable-next-line shadcn/no-restyle -- keeps the variant's own resting fill while busy: the button must stay a pointer target so a second press keeps focus (#4819)
          className={!applyBlockedByHint && applyAriaDisabled ? 'aria-disabled:opacity-50 aria-disabled:hover:bg-accent-primary' : undefined}
          aria-describedby={!applyBlockedByHint ? reasonId : `${reasonId} ${reasonId}-apply-hint`} onClick={event => {
            if (applyBlockedByHint || applyingNow) return;
            focusedApply.current = document.activeElement === event.currentTarget ? event.currentTarget : null;
            apply();
          }}>{t('apply')}</Button>
      </span>
    </TooltipTrigger>{applyBlockedByHint && <TooltipContent>{extension.applyHint}</TooltipContent>}</Tooltip></TooltipProvider>
    {applyBlockedByHint && <span id={`${reasonId}-apply-hint`} className="sr-only">{extension.applyHint}</span>}
  </>;
  const switcher = cap.condition === 'apply' ? conditionPreset : null;
  const hasTargets = TARGET_KEYS.some(key => cap[key] === 'apply');
  const hasFields = cap.time === 'apply' || hasTargets || !!switcher;
  const draftPreset = summaryPreset(switcher, 'draft');
  const activePreset = switcher?.presets.find(item => item.id === switcher.activeId);
  const outside = draftPreset ? presetOutsideAxes(g, draftPreset) : [];
  const presetName = activePreset ? activePreset.label[lang] : '';
  const carried = querySummaryItems(g, summaryOptions).filter(item => item.key !== 'membershipBasis' && (['lot', 'ppid', 'recipe', 'metric'].includes(item.contextKey) || cap[item.contextKey] !== 'apply' || (item.key.startsWith('condition:') && outside.includes(item.key.slice('condition:'.length)))));
  const pinLabel = pinText[pinned ? 'unpin' : 'pin'];
  const editorPin = workspace && <FocusTooltip label={pinLabel} onEscapeKeyDown={event => {
    // Pressing Escape on the pin itself still closes the editor.
    const surface = inlineEditor.current ?? pinTrigger.current?.closest('[role="dialog"]');
    if (event.defaultPrevented || !(event.target instanceof Node) || !surface?.contains(event.target)) return;
    event.preventDefault();
    toggle(false);
  }}>
    <Button ref={pinTrigger} data-query-editor-pin type="button" variant="ghost" size="icon-sm" className="ml-auto shrink-0" aria-label={pinLabel} onClick={event => {
      // The movable host restores its focused control after adoption. Move off the pin before unpinning.
      if (pinned) {
        if (document.activeElement === event.currentTarget) focusEditor('first');
        focusOnOpen.current = 'first';
        openedByRequest.current = true;
      }
      focusPin.current = !pinned;
      setWorkspaceSurface(pinned ? 'popover' : 'pinned');
    }}>
      {pinned ? <PinOff className="size-4" aria-hidden /> : <Pin className="size-4" aria-hidden />}
    </Button>
  </FocusTooltip>;
  const actions = <div ref={actionsRow} role="group" aria-label={m('queryActionsLabel')} className={board ? 'flex shrink-0 items-center gap-2' : 'flex flex-wrap items-center gap-2'}>
    {draftStatus}
    <Button type="button" variant="ghost" size="toolbar" disabled={pendingDefault} onClick={revertDraft}>{m('queryRevertDraft')}</Button>
    <Button type="button" variant="ghost" size="toolbar" disabled={pendingDefault} onClick={resetDraft}>{t('resetContext')}</Button>
    {stableHistory.present && <span ref={stableHistory.adopt} className="contents" />}
    {stableView.present && <span ref={stableView.adopt} className="contents" />}
    {applyAction}
    {!hasFields && carried.length === 0 && editorPin}
  </div>;
  // On a one-line page they sit in the page's `⋯`, by name.
  const actionsInMenu = headInLine && !editing;
  const foldedActions = <div role="group" aria-label={m('queryActionsLabel')} className="flex shrink-0 items-center gap-2">
    {(!workspace || !expanded) && draftStatus}
    {(!workspace || !expanded && builtInHistory) && stableHistory.present && <span ref={stableHistory.adopt} className={workspace ? 'hidden' : 'contents'} />}
    {(!workspace || !expanded && builtInView) && stableView.present && <span ref={stableView.adopt} className={workspace ? 'hidden' : 'contents'} />}
    {editing && (!workspace || !expanded) && applyAction}
    <ShareControl overflowRef={overflow} align="end" renderOverflow={({ label: shareLabel, description: shareDescription, busy, issuing, copy, addressItem }) => <DropdownMenu modal={false} onOpenChange={sealFold}>
      <TooltipProvider delayDuration={200}><Tooltip><TooltipTrigger asChild>
        <DropdownMenuTrigger asChild><Button ref={overflow} type="button" variant="ghost" size={actionsInMenu ? 'toolbar' : 'icon-sm'} aria-label={m('queryActionsLabel')} title={m('queryActionsLabel')} aria-busy={issuing || undefined}><ShareIssuingIcon><MoreHorizontal className="size-4" aria-hidden /></ShareIssuingIcon>{actionsInMenu && m('queryActionsLabel')}</Button></DropdownMenuTrigger>
      </TooltipTrigger><TooltipContent>{m('queryActionsLabel')}</TooltipContent></Tooltip></TooltipProvider>
      <DropdownMenuContent align="end" onCloseAutoFocus={event => {
        if (nextTool.current === null) return;
        event.preventDefault();
        setTool(nextTool.current);
        nextTool.current = null;
      }}>
        <DropdownMenuItem disabled={pendingDefault} onSelect={revertDraft}>{m('queryRevertDraft')}</DropdownMenuItem>
        <DropdownMenuItem disabled={pendingDefault} onSelect={resetDraft}>{t('resetContext')}</DropdownMenuItem>
        {overflowTools && builtInHistory && queryHistoryStore && <DropdownMenuItem disabled={pendingDefault} onSelect={() => { nextTool.current = 'history'; }}>{m('historyButton')}</DropdownMenuItem>}
        {overflowTools && builtInView && viewAvailable && <DropdownMenuItem disabled={pendingDefault} onSelect={() => { nextTool.current = 'view'; }}>{m('queryViewSelect')}</DropdownMenuItem>}
        <DropdownMenuItem disabled={busy} aria-description={shareDescription} onSelect={copy}>{shareLabel}</DropdownMenuItem>
        {addressItem}
      </DropdownMenuContent>
    </DropdownMenu>} />
  </div>;
  const foldedActionsSlot = showFoldedActions ? <div ref={adoptFoldedActions} className="contents" /> : null;
  const foldedActionsPortal = foldedActionsHost && showFoldedActions ? createPortal(foldedActions, foldedActionsHost, 'folded-actions') : null;
  const remove = (key: string) => {
    const fields: Record<string, Partial<GlobalContext>> = { time: { from: null, to: null }, roomNames: { roomNames: null }, line: { lineNames: null }, prcGroup: { prcGroups: null }, selection: { selection: null }, lot: { lotIds: null }, ppid: { ppid: null }, recipe: { recipeIds: null }, metric: { metricId: null, metricVersion: null } };
    if (key.startsWith('condition:')) {
      const next = { ...g.condition }; delete next[key.slice('condition:'.length)];
      write({ condition: Object.keys(next).length ? next : null });
    } else write(fields[key]);
  };
  const content = <div ref={editor} id={workspace ? undefined : `${id}-editor`} className={cn('grid min-w-0 gap-3', (!workspace || hasFields || carried.length > 0) && 'pb-2', !workspace && inset)}
    onKeyDown={!workspace ? closeInlineOnEscape : undefined}>
    {hasFields && <div role="group" aria-label={m('queryPeriodAndScope')} className={cn('min-w-0', workspace && 'grid grid-cols-[minmax(0,1fr)_auto] items-start gap-2')}>
      <div className="flex min-w-0 flex-wrap items-start gap-3">
        {cap.time === 'apply' && <div role="group" aria-label={t('period')} className="flex min-w-0 max-w-full flex-wrap items-center gap-1 text-xs text-text-secondary">
          <span>{t('period')}</span>
          <span className="sr-only">{formatPeriod(g.from, g.to, lang)}</span>
          <PeriodFields dates={dates} onChange={editPeriod} disabled={pendingDefault} invalid={invalid('time') || periodInputInvalid} reasonId={reasonId} />
        </div>}
        {hasTargets && <div className="grid min-w-0 gap-1">
          <TargetPicker compact openRequest={targetRequest} onRequestHandled={clearTargetRequest} disabled={pendingDefault} global={g} cap={cap} onChange={write} presetAxes={activePreset?.axes} invalid={TARGET_KEYS.some(invalid) || (targetRequired && invalid('required.anyContext')) || groups.blocked.length > 0} reasonId={reasonId} groups={groups} />
          {cap.roomNames === 'apply' && roomRequest(g.roomNames, t('roomNames'))}
        </div>}
        {switcher && <ConditionPresetSelector preset={switcher} global={g} disabled={pendingDefault} />}
      </div>
      {editorPin}
    </div>}
    {carried.length > 0 && <div role="group" aria-label={m('queryCarriedConditions')} className="flex flex-wrap gap-2 text-xs">
      {carried.map(item => <span key={item.key} className="inline-flex max-w-full flex-wrap items-center gap-1 rounded-md border border-border-subtle p-2 [overflow-wrap:anywhere]">
        {item.label} {item.value} · {item.key.startsWith('condition:') && outside.includes(item.key.slice('condition:'.length)) ? m('queryNotAppliedInPreset', { name: presetName }) : item.capability === 'unsupported' ? t('notUsed') : item.capability === 'reference' ? t('referenceOnly') : t('applied')}
        <Button type="button" variant="ghost" size="toolbar" disabled={pendingDefault} aria-label={`${t('clear')} ${item.label}`} onClick={() => remove(item.key)}>×</Button>
      </span>)}
      {!hasFields && editorPin}
    </div>}
    {board && <><p className="text-xs [overflow-wrap:anywhere]">{m('queryEditingConditions')} · {summary}</p><p className="text-xs [overflow-wrap:anywhere]">{m('queryAppliedConditions')} · {applied}</p>{actions}<div ref={adoptDiagnostics} className="contents" /><Button type="button" variant="ghost" size="toolbar" onClick={() => toggle(false)}>{t('close')}</Button></>}
  </div>;
  const editorPortal = editorHost && expanded ? createPortal(content, editorHost, 'editor') : null;
  const toolPortals = <>
    <QueryBarTools.Provider key="history" value={builtInHistory ? tools : null}>{stableHistory.portal}</QueryBarTools.Provider>
    <QueryBarTools.Provider key="view" value={builtInView ? tools : null}>{stableView.portal}</QueryBarTools.Provider>
  </>;
  // The editor and tool hosts move separately in the DOM. Their portals share one React capture boundary.
  const editorPortals = board ? <>{toolPortals}{diagnostics}</> : <div key="editor-portals" className="contents"
    onFocusCapture={expanded ? recordInteraction : undefined} onPointerDownCapture={expanded ? recordInteraction : undefined}
    onKeyDown={event => { if (inlineEditor.current) closeInlineOnEscape(event, inlineEditor.current); }}>
    {editorPortal}
    {toolPortals}
    {diagnostics}
  </div>;
  const trigger = <Button ref={setDisclosure} type="button" variant="secondary" size="toolbar" aria-label={expanded ? m('queryCollapseConditions') : m('queryExpandConditions')} aria-expanded={expanded} aria-controls={`${id}-editor`} onClick={board ? undefined : () => toggle(!expanded)}>{expanded ? <ChevronUp aria-hidden className="size-4" /> : <ChevronDown aria-hidden className="size-4" />}{label?.visible ?? m('queryConditionsTitle')}</Button>;
  if (workspace) {
    const appliedPreset = summaryPreset(conditionPreset, 'applied');
    const preset = appliedPreset?.presets.find(item => item.id === appliedPreset.id);
    const outsideApplied = new Set(appliedPreset ? presetOutsideAxes(global, appliedPreset).map(axis => `condition:${axis}`) : []);
    const currentYear = defaultRangeTo?.slice(0, 4);
    const queryChips = querySummaryItems(global, { lang, axes: equipmentAxes, context: cap, currentYear })
      .filter(item => !outsideApplied.has(item.key))
      .map(carriedChip)
      .map(item => {
        const shortValue = item.onClear ? undefined : item.shortValue;
        const suffix = item.capability === 'unsupported' ? ` · ${t('notUsed')}` : item.capability === 'reference' ? ` · ${t('referenceOnly')}` : '';
        if (suffix) return { ...item, value: `${item.value}${suffix}`, shortValue: shortValue !== undefined ? `${shortValue}${suffix}` : undefined };
        return shortValue === item.shortValue ? item : { ...item, shortValue };
      });
    const chips = preset && appliedPreset
      ? [...queryChips, { key: appliedPreset.key, label: m('queryConditionSet'), value: preset.label[lang] }]
      : queryChips;
    const region = label?.region ?? m('queryConditionsTitle');
    const editorId = `${id}-editor`;
    const popoverOpen = expanded && !inline;
    const toggleFrom = (opener: HTMLButtonElement) => {
      queryOpener.current = opener;
      interactedOutside.current = false;
      toggle(!expanded);
    };
    const editorBody = <>
      <div ref={adoptEditor} className="contents" />
      <div ref={adoptDiagnostics} className="contents" />
      {actions}
    </>;
    return <>
      <section role="region" aria-label={region} data-query-bar data-query-bar-collapsed data-canvas-band
        className={cn('sticky z-20 min-w-0 bg-surface-band', shareStickyTop ?? 'top-12.5')}>
        <Popover modal={false} open={popoverOpen} onOpenChange={open => { if (!open) toggle(false); }}>
          <WorkspaceQueryBarRow line={{
            query: chips, queryOpen: expanded, queryEditorId: editorId, chip: CONDITION_CHIP,
            onQueryChip: event => toggleFrom(event.currentTarget),
            queryHandle: <PopoverTrigger asChild>
              <Button ref={setDisclosure} type="button" variant="secondary" size="toolbar" className="shrink-0"
                aria-label={expanded ? m('queryCollapseConditions') : m('queryExpandConditions')} aria-expanded={expanded} aria-controls={editorId}
                title={expanded ? m('queryCollapseConditions') : m('queryExpandConditions')}
                onClick={event => { event.preventDefault(); toggleFrom(event.currentTarget); }}>
                {expanded ? <ChevronUp className="size-4" aria-hidden /> : <ChevronDown className="size-4" aria-hidden />}
                {!headInLine && (label?.visible ?? m('queryConditionsTitle'))}
              </Button>
            </PopoverTrigger>,
            actions: foldedActionsSlot, actionsNeeded: editing,
            pinnedTarget: pagePinTarget,
            selection: <AnalysisSelectionChipZone workspace fallbackFocus={disclosure} />,
          }} />
          <PopoverContent ref={setPopoverSurface} id={editorId} align="start" aria-label={region}
            className="max-h-[var(--radix-popover-content-available-height)] w-[min(64rem,var(--radix-popover-content-available-width))] overflow-y-auto"
            onOpenAutoFocus={event => event.preventDefault()}
            onInteractOutside={event => {
              if (event.defaultPrevented) return;
              // Radix reports the original pointer event at click time. Portalled children still pass through capture.
              const original = event.detail.originalEvent;
              const target = event.target;
              if (ownedEvents.has(original) || scopeSelectorEvents.has(original)
                || (target instanceof Node && (queryOpener.current?.contains(target) || disclosure.current?.contains(target)))) {
                event.preventDefault();
                return;
              }
              interactedOutside.current = true;
              if (original.type === 'focusin' && !touched && !openedByRequest.current) {
                // Tabbing past an untouched automatic open dismisses it for this visit.
                event.preventDefault();
                setChoice(false);
              }
            }}
            onCloseAutoFocus={event => {
              event.preventDefault();
              if (shouldReturnCloseFocus() && !interactedOutside.current) focusQueryHandle();
            }}>
            {popoverOpen && editorBody}
          </PopoverContent>
        </Popover>
      </section>
      <div ref={setPagePinTarget} className="empty:hidden" />
      {!expanded && <div ref={adoptDiagnostics} className={applyingReason ? `${inset} pb-2` : 'sr-only'} />}
      {inline && expanded && <section ref={inlineEditor} role="region" aria-label={region} id={editorId}
        data-context-editor-pinned={pinned ? '' : undefined} data-context-editor-retained={pinned ? undefined : ''}
        className={`border-b border-border-chrome bg-surface-band py-2 ${inset}`} onKeyDown={closeInlineOnEscape}>{editorBody}</section>}
      {editorPortals}
      {foldedActionsPortal}
    </>;
  }
  const foldedText = `${editing ? m('queryEditing') : m('queryAppliedConditions')} · ${foldedSummary}`;
  const sticky = !board && !expanded;
  // A bar without chips has no period chip to mark, so the range the screen was opened with stands beside the summary.
  const carriedPeriod = board ? undefined : querySummaryItems(global, summaryOptions).map(carriedChip).find(item => item.onClear);
  return <><section role="region" aria-label={label?.region ?? m('queryConditionsTitle')} data-query-bar data-canvas-band data-query-bar-collapsed={sticky ? '' : undefined} className={cn('min-w-0 border-b border-border-chrome bg-surface-band', sticky && ['sticky z-20', shareStickyTop ?? 'top-[50px]'])}>
    <div className={board ? `flex h-12 min-w-0 items-center gap-2 overflow-x-auto ${inset}` : `flex min-h-12 min-w-0 items-center gap-2 ${expanded ? 'flex-wrap' : ''} ${inset}`}>
      {board ? <Popover open={expanded} onOpenChange={toggle}><PopoverTrigger asChild>{trigger}</PopoverTrigger><PopoverContent align="start" side="bottom" className="max-h-[var(--radix-popover-content-available-height)] w-[min(64rem,var(--radix-popover-content-available-width))] overflow-y-auto" onOpenAutoFocus={event => { event.preventDefault(); focusEditor(focusOnOpen.current ?? 'first'); }} onCloseAutoFocus={event => { event.preventDefault(); if (shouldReturnCloseFocus()) disclosure.current?.focus(); }}>{content}</PopoverContent></Popover> : trigger}
      {carriedPeriod && <CarriedPeriodMark item={carriedPeriod} onCleared={() => disclosure.current?.focus({ preventScroll: true })} />}
      {!expanded && <div ref={setFoldedLane} className="relative flex min-w-0 flex-1 items-center">
        {board
          ? <Button type="button" variant="ghost" size="toolbar" className="min-w-0 shrink justify-start" aria-label={m('queryViewFullConditions')} onClick={() => toggle(true)}><span className="truncate">{foldedText}</span></Button>
          : <details className="min-w-0 shrink text-xs"><summary className="cursor-pointer list-none truncate [&::-webkit-details-marker]:hidden">{foldedText}</summary><p className="whitespace-normal [overflow-wrap:anywhere]">{m('queryEditingConditions')} · {summary}</p><p className="whitespace-normal [overflow-wrap:anywhere]">{m('queryAppliedConditions')} · {applied}</p></details>}
        <div aria-hidden className="invisible absolute inset-x-0 top-0 h-0 overflow-hidden">
          <span ref={setSummaryProbe} className="inline-block whitespace-nowrap"><span data-summary={foldedText} className={`before:content-[attr(data-summary)] ${board ? 'px-2 text-sm font-medium' : 'text-xs'}`} /></span>
        </div>
        <AnalysisSelectionChipZone fit={{ container: foldedLane, summary: summaryProbe }} fallbackFocus={disclosure} />
      </div>}
      {!expanded && foldedActionsSlot}
      {expanded && <ShareControl compact={false} align="start" />}
    </div>
    {!board && !expanded && <WorkspaceQueryBarRow />}
    {!board && expanded && <div ref={adoptEditor} className="contents" />}
    {(!board || !expanded) && <div ref={reasonsRow} data-query-reasons
      {...(reservedHeight !== reasonsHeight && { className: 'h-[var(--query-reasons-height)] overflow-hidden', style: { '--query-reasons-height': `${reservedHeight}px` } as CSSProperties })}>
      <div ref={adoptDiagnostics} className={hasIssues && !quiet ? `${inset} pb-2` : undefined} />
    </div>}
    {!board && expanded && <div className={`${inset} pb-3`}>{actions}</div>}
  </section>
    {editorPortals}
    {foldedActionsPortal}
  </>;
}

const NO_GROUPS: readonly string[] = [];
