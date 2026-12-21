import { useId, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { formatWallClock, isAnswered, type Text } from '@ap/contracts';
import { formatText, HeldAnalysisSelections, LentPanel, PlatformLink, useI18n, useLentPanel, useMenuQuery, useMessages, usePlatform, useQueryContext, type HeldAnalysisSelection, type LentPanelOptions, type LinkResolution } from '@ap/kernel';
import { conditional, LoadingBlock, PANEL_RECIPE_ITEM, PanelRecipeBack, PanelRecipeFrame, PanelWorkspace, preset, StateMessage, tabs, focusPageFallback, panelRecipe, useLinkedCopies, useWorkspacePanelRemove, workspace, type LinkedCopyAddress } from '@ap/components';
import { manifests } from '../index';
import { configurationLendingEndpoint, historyPeriod, HW_TREND_CLOSED, HW_TREND_ITEM_KEY, TREND_ITEM_KEY, type CompareParams, type LinkedMotion } from '../endpoints';
import { TriangleAlert, X } from 'lucide-react';
import { Button, StatusBadge } from '@ap/ui';
import { HW_TIME_TREND, hwTimeTrendBinding } from '../lentTrendMapping';
import { MESSAGES } from '../messages';
import { configurationPanels } from '../panels';
import { TrendPanel } from './TrendPanel';
import { TargetStateView } from './TargetStateView';
import type { TargetSource, TargetState } from './target-state';

const { matrix, trend } = configurationPanels;
const HW_TIME_PANEL_ID = 'hw-time-trend';
const HW_TIME_COMPARISON_ID = 'hw-time-trend-comparison';
const TIME = { key: 'time', dimension: 'wall-clock' } as const;
const COMPARISON_OPTIONS = { holdTime: TIME, disablePageOutputs: true } satisfies LentPanelOptions;
const BASE_LAYOUT = preset('comparison', MESSAGES.title, tabs('matrix'));
const TREND_HEIGHT = 420;
const TREND_ROW = { row: 'trends' };
const COMPARISON_ROW = { row: 'hw-time-comparison' };
const TREND_ADDRESS: LinkedCopyAddress<string> = {
  localKey: TREND_ITEM_KEY,
  overrideKey: HW_TREND_ITEM_KEY,
  decode: raw => raw === HW_TREND_CLOSED ? { kind: 'off' } : raw !== null ? { kind: 'target', value: raw } : { kind: 'inherit' },
  encode: value => value.kind === 'off' ? HW_TREND_CLOSED : value.kind === 'target' ? value.value : null,
};

export function ClosePanelButton({ label, onClose }: { label: string; onClose: () => void }) {
  const { tx } = useI18n();
  const { remove, blocked } = useWorkspacePanelRemove();
  const reasonId = useId();
  const disabled = blocked !== null;
  return <>
    <Button variant="ghost" size="icon-sm" aria-label={label} disabled={disabled} aria-describedby={disabled ? reasonId : undefined} onClick={() => remove(onClose)}><X className="size-4" aria-hidden /></Button>
    {blocked !== null && <span id={reasonId} className="text-xs text-text-muted">{tx(blocked)}</span>}
  </>;
}

function DeferredClosePanelButton({ label, onClose }: { label: string; onClose: (purge: (onRemove: () => void) => void) => void }) {
  const { tx } = useI18n();
  const { remove, blocked } = useWorkspacePanelRemove();
  const reasonId = useId();
  const disabled = blocked !== null;
  return <>
    <Button variant="ghost" size="icon-sm" aria-label={label} disabled={disabled} aria-describedby={disabled ? reasonId : undefined} onClick={() => onClose(remove)}><X className="size-4" aria-hidden /></Button>
    {blocked !== null && <span id={reasonId} className="text-xs text-text-muted">{tx(blocked)}</span>}
  </>;
}

function HwTimeComparison({ values, time, badge, waiting, reason, state, retryTarget, follow, close }: {
  values: LinkedMotion | undefined;
  time?: HeldAnalysisSelection;
  badge?: Text;
  waiting: boolean;
  reason: string | null;
  state: TargetState;
  retryTarget: (source: TargetSource) => void;
  follow?: () => void;
  close: (purge?: (onRemove: () => void) => void) => void;
}) {
  const { tx } = useI18n();
  const m = useMessages(MESSAGES);
  return <div className="flex h-full min-h-0 min-w-0 flex-col break-keep">
    <div className="flex shrink-0 flex-wrap items-center justify-end gap-2 border-b border-border-subtle px-4 py-2">
      {badge && <StatusBadge tone="neutral" className="mr-auto min-w-0 whitespace-normal break-keep">{tx(badge)}</StatusBadge>}
      {follow && <Button variant="secondary" size="sm" onClick={follow}>{m('hwTimeFollowAgain')}</Button>}
      <DeferredClosePanelButton label={m('closeHwTimeComparison')} onClose={close} />
    </div>
    <div className="min-h-0 flex-1">
      {reason ? <StateMessage compact tone="warning" icon={<TriangleAlert aria-hidden />} title={reason} />
        : waiting || state.kind === 'pending' ? <LoadingBlock />
        : state.kind === 'ok' ? <HeldAnalysisSelections held={time ? { [COMPARISON_OPTIONS.holdTime.key]: time } : {}}>
          <ComparisonLentPanel key={state.identity} values={values} />
        </HeldAnalysisSelections>
        : <div className="p-3"><TargetStateView state={state} m={m} retry={retryTarget} /></div>}
    </div>
  </div>;
}

function ComparisonLentPanel({ values }: { values: LinkedMotion | undefined }) {
  const { tx } = useI18n();
  const verdict = useLentPanel(HW_TIME_TREND, values, COMPARISON_OPTIONS);
  if (!verdict.allowed) return <StateMessage compact tone="warning" icon={<TriangleAlert aria-hidden />} title={tx(verdict.reason.text)} />;
  return <LentPanel source={HW_TIME_TREND} values={values} {...COMPARISON_OPTIONS} />;
}

export function OpenHwTimeLink({ link }: { link: LinkResolution }) {
  const m = useMessages(MESSAGES);
  if (link.kind === 'none') return null;
  if (!link.allowed) return <Button size="sm" variant="secondary" disabled title={m('hwTimeLinkDenied')} aria-description={m('hwTimeLinkDenied')}>{m('openHwTime')}</Button>;
  return <Button size="sm" variant="secondary" asChild><PlatformLink href={link.href}>{m('openHwTime')}</PlatformLink></Button>;
}

export type TrendActions = {
  openTrend: (id: string, linkedMotion?: LinkedMotion | null) => void;
  followSelection: (id: string, linkedMotion?: LinkedMotion | null) => void;
  reason: string | null;
  matrixRoot: RefObject<HTMLDivElement | null>;
};

function RecipeBack({ id, close, fallback }: { id: string; close: () => void; fallback: ReactNode }) {
  const { registry, page } = usePlatform();
  const menu = manifests[0];
  const context = useQueryContext();
  const panel = registry.panels(menu.id).find(panel => panel.id === id);
  if (!panel) return fallback;
  const isTrend = id === trend.id;
  const recipe = panelRecipe({ panel, menu, context: { ...context, ...Object.fromEntries(page), time: context.from && context.to },
    host: { add: false, pin: false, hide: isTrend, layout: true, maximize: true, range: isTrend },
    labels: {
      keys: { ...MESSAGES, [TREND_ITEM_KEY]: MESSAGES.trendItem, mode: MESSAGES.compareMode, ref: MESSAGES.referenceEquipment, core: MESSAGES.coreOnly, q: MESSAGES.search, levels: MESSAGES.levelOrder, hideSameCols: MESSAGES.hideSame },
      grains: { configItemEquipment: MESSAGES.configGrain, configItemEquipmentChange: MESSAGES.historyGrain },
      actions: { drill: MESSAGES.openTrend },
    },
  });
  return <PanelRecipeBack recipe={recipe} onClose={close} />;
}

function useLending(mappingItem: string | null, state: TargetState) {
  const { registry } = usePlatform();
  const { tx } = useI18n();
  const m = useMessages(MESSAGES);
  const identity = state.kind === 'ok' ? state.identity : null;
  const [gate, setGate] = useState({ identity, switching: false });
  if (gate.identity !== identity) {
    setGate({ identity, switching: gate.identity !== null && identity !== null });
  }
  // Close for one commit on a unit-set change so reopening discards the old cached/in-flight answer
  // (packages/sdk/kernel/src/query/query.ts:153–154, 183, 198–201).
  useLayoutEffect(() => {
    if (gate.switching) setGate({ identity, switching: false });
  }, [identity, gate.switching]);
  const enabled = mappingItem !== null && registry.has('hw-time') && state.kind === 'ok' && !gate.switching;
  const lending = useMenuQuery(configurationLendingEndpoint, { itemId: mappingItem ?? '' }, { enabled, keepPrevious: true });
  const mapping = enabled && !lending.showingPrevious ? lending.response : null;
  const values = hwTimeTrendBinding(mapping?.outcome === 'ok' ? mapping.data : null);
  const verdict = useLentPanel(HW_TIME_TREND, values);
  const mappingFailed = mapping !== null && !isAnswered(mapping.outcome);
  const mappingReason = mappingFailed ? m(mapping.outcome === 'forbidden' ? 'hwTimeMappingDenied' : 'hwTimeMappingFailed') : null;
  let reason = mappingReason;
  if ((values || mappingFailed) && verdict.reason?.kind === 'permission') {
    reason = tx(verdict.reason.text);
  } else if (!mappingReason && values && verdict.reason && verdict.reason.kind !== 'not-registered') {
    reason = tx(verdict.reason.text);
  }
  const comparisonReason = state.kind === 'ok'
    ? mappingReason ?? (mappingItem === null || (mapping && !values) ? m('hwTimeComparisonNeedsMotion') : null)
    : null;
  const waiting = enabled && mapping === null;
  const denied = mappingItem !== null && !waiting && !gate.switching && (
    mappingFailed
    || (mapping !== null && !values)
    || verdict.reason?.kind === 'permission'
    || (state.kind === 'ok' && !registry.has('hw-time'))
    || (mapping !== null && !verdict.allowed)
  );
  return { values, verdict, reason, comparisonReason, waiting, denied };
}

export function ConfigurationWorkspace({ itemId, params, state, retryTarget, children }: {
  itemId: string | null;
  params: CompareParams;
  state: TargetState;
  retryTarget: (source: TargetSource) => void;
  children: (actions: TrendActions) => ReactNode;
}) {
  const { resolveLink, session, revision, global } = usePlatform();
  const context = useQueryContext();
  const m = useMessages(MESSAGES);
  const workspaceRoot = useRef<HTMLDivElement>(null);
  const matrixRoot = useRef<HTMLDivElement>(null);
  const [explained, setExplained] = useState<string | null>(null);

  function useConfigurationLending(mappingItem: string | null) {
    return useLending(mappingItem, state);
  }

  const linked = useLinkedCopies({
    publisher: matrix.id,
    local: trend.id,
    original: HW_TIME_PANEL_ID,
    copy: HW_TIME_COMPARISON_ID,
    source: HW_TIME_TREND,
    time: TIME,
    originalTitle: MESSAGES.hwTimeTrend,
    address: TREND_ADDRESS,
    owner: JSON.stringify([session.user.id, revision, global.scopeId]),
    focusReturn: () => {
      const root = matrixRoot.current;
      const selected = root?.querySelector<HTMLElement>('[role="gridcell"][aria-selected="true"]');
      if (selected && !selected.closest('[hidden], [inert], [aria-hidden="true"]')
        && (typeof selected.checkVisibility !== 'function' || selected.checkVisibility({ visibilityProperty: true }))) {
        selected.focus();
      } else {
        focusPageFallback(root ?? workspaceRoot.current);
      }
    },
    onLocalClose: () => setExplained(current => current === trend.id ? null : current),
  }, {
    localItem: itemId,
    addPeriod: historyPeriod(context),
    useFacts: useConfigurationLending,
    isReady: ({ values, verdict }) => verdict.allowed && values !== undefined,
    isDenied: ({ denied }) => denied,
  });

  const { originalItem, comparison } = linked;
  const { values, verdict, reason, comparisonReason, waiting } = linked.facts;

  function originalContent() {
    if (originalItem === null) return null;
    switch (state.kind) {
      case 'pending':
      case 'refused':
        return null;
      case 'too_few':
      case 'too_large':
        return <div data-configuration-lent-hwtime className="flex h-full min-h-0 min-w-0 flex-col break-keep">
          <div className="flex shrink-0 justify-end border-b border-border-subtle px-4 py-2">
            <DeferredClosePanelButton label={m('closeHwTime')} onClose={linked.closeOriginal} />
          </div>
          <div className="min-h-0 flex-1 overflow-auto p-3"><TargetStateView state={state} m={m} retry={retryTarget} /></div>
        </div>;
      case 'ok': {
        if (!verdict.allowed || !values) return null;
        const link = resolveLink('hw-time', {
          global: { from: context.from, to: context.to },
          page: { moduleType: values.moduleType, drillModule: values.module, drillMotion: values.motion },
        });
        return <div data-configuration-lent-hwtime className="h-full min-h-0 min-w-0 break-keep">
          <LentPanel key={state.identity} source={HW_TIME_TREND} values={values} actions={<>
            <OpenHwTimeLink link={link} />
            <DeferredClosePanelButton label={m('closeHwTime')} onClose={linked.closeOriginal} />
          </>} />
        </div>;
      }
    }
  }
  function recipeFace(id: string, front: ReactNode) {
    return <PanelRecipeFrame open={explained === id} onClose={() => setExplained(null)}
      back={close => <RecipeBack id={id} close={close} fallback={front} />}>{front}</PanelRecipeFrame>;
  }
  const recipeMenu = (id: string) => () => [{ id: 'recipe', label: PANEL_RECIPE_ITEM, onSelect: () => setExplained(id) }];

  const original = originalContent();
  const time = comparison?.mode === 'hold' ? comparison.time : undefined;
  const range = time?.selection;
  let badge: Text | undefined;
  if (range?.shape === 'range' && historyPeriod(range)) {
    const period = { from: formatWallClock(range.from), to: formatWallClock(range.to) };
    badge = { ko: formatText(MESSAGES.hwTimeHeldPeriod, 'ko', period), en: formatText(MESSAGES.hwTimeHeldPeriod, 'en', period) };
  }
  const slotReason = comparison?.mode === 'unreadable' ? m('hwTimeHeldUnreadable') : comparisonReason;

  const props = workspace({
    key: 'configuration-analysis',
    label: MESSAGES.conditions,
    primary: 'matrix',
    mode: 'stack',
    compact: { below: 0 },
    layout: BASE_LAYOUT,
    reveal: linked.revealRequest,
    addition: linked.addition,
    roles: {
      matrix: {
        title: matrix.title,
        menuItems: recipeMenu(matrix.id),
        render: () => recipeFace(matrix.id, children({
          openTrend: (id, linkedMotion) => linked.openLocal(id, Boolean(linkedMotion)),
          followSelection: (id, linkedMotion) => linked.followSelection(id, Boolean(linkedMotion), verdict.reason?.kind !== 'not-registered'),
          reason,
          matrixRoot,
        })),
      },
      trend: conditional({
        title: trend.title,
        placement: TREND_ROW,
        height: TREND_HEIGHT,
        menuItems: recipeMenu(trend.id),
        render: () => itemId !== null ? recipeFace(trend.id, <TrendPanel key={itemId} itemId={itemId} params={params} state={state} retryTarget={retryTarget} close={linked.closeLocal} />) : null,
      }, itemId !== null),
      [HW_TIME_PANEL_ID]: conditional({
        title: MESSAGES.hwTimeTrend,
        placement: TREND_ROW,
        height: TREND_HEIGHT,
        selectionSourceId: HW_TIME_TREND,
        render: () => original,
      }, original !== null),
      [HW_TIME_COMPARISON_ID]: conditional({
        title: MESSAGES.hwTimeComparison,
        placement: COMPARISON_ROW,
        height: TREND_HEIGHT,
        ...(badge ? { badge: { description: badge } } : {}),
        onRemoveRequest: linked.closeComparison,
        render: () => <HwTimeComparison
          values={values}
          time={time}
          badge={badge}
          waiting={waiting}
          reason={slotReason}
          state={state}
          retryTarget={retryTarget}
          follow={comparison?.mode === 'follow' ? undefined : linked.follow}
          close={linked.closeComparison}
        />,
      }, comparison !== null),
    },
  });

  return <div ref={workspaceRoot} className="contents"><PanelWorkspace {...props} /></div>;
}
