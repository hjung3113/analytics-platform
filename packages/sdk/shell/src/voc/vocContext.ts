import { emptyGlobal, formatMetricVersion, formatWallClock, withoutReturnTo, type ContextKey, type EquipmentAxisDescriptor, type GlobalContext, type MenuMeta, type NavView, type Pair } from '@ap/contracts';
import { CONTEXT_LABELS, labelledCondition, RETURN_CONTEXT_LABELS, summarizePageConditions, type Lang, type VocComposeContext, type VocComposeContextItem } from '@ap/kernel';
import { drillHistorySummary, type HostPlatform } from '@ap/kernel/host';
import { buildShareLink } from '../context/shareLink';

/** What the freeze reads from the host: the main screen's route, Context and page pairs at the moment the drawer opens; `axes` and `asOf` (the localized membership-as-of text) read the Condition like the board header. */
export type VocFreezeInput = Pick<HostPlatform, 'route' | 'platformScreen' | 'global' | 'page' | 'absoluteUrl' | 'registry'> & { lang: Lang; axes: readonly EquipmentAxisDescriptor[]; asOf: string;
  /** Set when the drawer opens from a screen's error view (#606): the client error id and the failed menu (`menuId` null when no menu matched). */
  error?: { traceId: string; menuId: string | null; menuLabel: string | null };
};

const TEXT = {
  ko: { trace: '추적 번호', errorMenu: '메뉴', screen: '화면', board: '분석 보드', view: '보기', screenConditions: '화면 조건', screenConditionsValue: (n: number) => `${n}개 · 주소에 포함`, none: '없음', more: (n: number) => `외 ${n}개` },
  en: { trace: 'Trace ID', errorMenu: 'Menu', screen: 'Screen', board: 'Analysis board', view: 'View', screenConditions: 'Screen conditions', screenConditionsValue: (n: number) => `${n} · in the address`, none: 'None', more: (n: number) => `+${n} more` },
} as const;
const MAX_VALUES = 5;

function values(ids: readonly string[], text: (typeof TEXT)[Lang]): string {
  if (ids.length === 0) return text.none;
  const shown = ids.slice(0, MAX_VALUES).join(', ');
  return ids.length > MAX_VALUES ? `${shown} ${text.more(ids.length - MAX_VALUES)}` : shown;
}
/** Naive wall-clock text with minutes, from the stored `YYYY-MM-DDTHH:mm:ss`. */
const clock = (value: string) => formatWallClock(value, 'minute');

function matchNavView(
  views: readonly NavView[] | undefined,
  page: readonly Pair[],
): NavView | null {
  if (!views?.length) return null;
  let best: NavView | null = null;
  for (const view of views) {
    const entries = Object.entries(view.page);
    if (entries.length === 0) continue;
    const matches = entries.every(([k, v]) => {
      const pairs = page.filter(([pk]) => pk === k);
      return pairs.length === 1 && pairs[0]?.[1] === v;
    });
    if (!matches) continue;
    if (best === null || entries.length > Object.keys(best.page).length) best = view;
  }
  return best;
}

function formatNamedPageKey(
  menu: Pick<MenuMeta, 'pageConditions' | 'drill' | 'conditionPreset' | 'conditionPresets'>,
  key: string,
  pairs: readonly Pair[],
  lang: Lang,
): { label: string; value: string } | null {
  if (menu.pageConditions) {
    const item = summarizePageConditions({ menu, lang }, pairs).summary.find(entry => entry.key === key);
    if (item) return { label: item.label, value: item.value };
  }
  if (menu.drill) {
    const step = drillHistorySummary(menu.drill, pairs, lang).find(entry => entry.key === key);
    if (step) return { label: step.label, value: step.value };
    const basisOwner = menu.drill.levels.find(level => level.basisKey === key);
    if (basisOwner) {
      const labels: string[] = [];
      for (const [, raw] of pairs) {
        const basisLabel = basisOwner.bases?.find(basis => basis.id === raw)?.label;
        if (basisLabel === undefined) return null;
        try { labels.push(typeof basisLabel === 'function' ? basisLabel(lang) : basisLabel); } catch { return null; }
      }
      return { label: basisOwner.label[lang], value: labels.join(', ') };
    }
  }
  if (menu.conditionPreset?.key === key && menu.conditionPresets) {
    const labels: string[] = [];
    for (const [, raw] of pairs) {
      const preset = menu.conditionPresets.find(entry => entry.id === raw);
      if (!preset) return null;
      labels.push(preset.label[lang]);
    }
    return { label: CONTEXT_LABELS.condition[lang], value: labels.join(', ') };
  }
  return null;
}

type SetField = 'roomNames' | 'lineNames' | 'prcGroups' | 'selection' | 'lotIds' | 'recipeIds';

/**
 * Freezes the Context the VOC drawer attaches (ADR-0070 decision 5, 06 §8) as removable chips, minus the `removed` chip ids.
 * `href` is rebuilt from the raw frozen Context and page pairs of the kept chips only, never from display values or the live URL;
 * `extras` are not attached. Removing the `menu` chip drops `href`; `spaceId`/`menuId` always describe the frozen screen (defaults only, never attached).
 */
export function freezeVocContext(input: VocFreezeInput, removed: ReadonlySet<string> = new Set()): VocComposeContext {
  const text = TEXT[input.lang];
  const { route, global, registry } = input;
  // The error chips are attached (unlike `spaceId`/`menuId`) and each is removed on its own; the trace chip also drops `traceId`.
  const error = input.error;
  const errorMenuId = route === null || removed.has('error-menu') ? null : error?.menuId ?? null;
  const errorItems: VocComposeContextItem[] = error === undefined ? [] : [
    ...removed.has('trace') ? [] : [{ id: 'trace', label: text.trace, value: error.traceId }],
    ...errorMenuId === null || error.menuLabel === null ? [] : [{ id: 'error-menu', label: text.errorMenu, value: error.menuLabel }],
  ];
  const errorIds = {
    traceId: error === undefined || removed.has('trace') ? null : error.traceId,
    errorMenuId,
  };
  if (input.platformScreen === 'board' || route === null) {
    const showBoardChip = input.platformScreen === 'board' && !removed.has('menu');
    const items = showBoardChip ? [{ id: 'menu', label: text.screen, value: text.board }, ...errorItems] : errorItems;
    return { items, href: null, spaceId: null, menuId: null, carried: {}, ...errorIds };
  }
  // `returnTo` is navigation state (the way back), not screen Context: it is neither a chip nor part of the attached address (#760).
  const page = withoutReturnTo(input.page);
  const basis = global.membershipBasis === 'asOf' ? ` · ${input.asOf}` : '';
  const space = registry.spaceOf(route.menu);
  const menuLabel = route.menu.label[input.lang];
  const items: VocComposeContextItem[] = removed.has('menu') ? [] : [{ id: 'menu', label: text.screen, value: space === null ? menuLabel : `${space.label[input.lang]} · ${menuLabel}` }];

  const keptPage: Pair[] = [];
  const matchedView = matchNavView(route.menu.navViews, page);
  const viewKeys = new Set(matchedView ? Object.keys(matchedView.page) : []);
  let viewEmitted = false;
  const otherKeys: string[] = [];
  const otherPairs: Pair[] = [];
  const pageKeys = [...new Set(page.map(([key]) => key))];
  for (const key of pageKeys) {
    const pairs = page.filter(([pairKey]) => pairKey === key);
    if (matchedView && viewKeys.has(key)) {
      if (!removed.has('nav-view')) {
        keptPage.push(...pairs);
        if (!viewEmitted) {
          viewEmitted = true;
          items.push({ id: 'nav-view', label: text.view, value: matchedView.label[input.lang] });
        }
      }
      continue;
    }
    const named = formatNamedPageKey(route.menu, key, pairs, input.lang);
    if (named !== null) {
      const id = `page:${key}`;
      if (!removed.has(id)) {
        keptPage.push(...pairs);
        items.push({ id, ...named });
      }
      continue;
    }
    otherKeys.push(key);
    otherPairs.push(...pairs);
  }
  if (otherKeys.length > 0 && !removed.has('page-conditions')) {
    keptPage.push(...otherPairs);
    items.push({ id: 'page-conditions', label: text.screenConditions, value: text.screenConditionsValue(otherKeys.length) });
  }

  const kept: GlobalContext = { ...emptyGlobal };
  const keep = <K extends keyof GlobalContext>(id: string, fields: readonly K[], item: () => VocComposeContextItem | null) => {
    if (removed.has(id)) return;
    const chip = item();
    if (chip === null) return;
    items.push(chip);
    for (const field of fields) kept[field] = global[field];
  };
  const idSet = (field: SetField, label: ContextKey, extra: readonly 'membershipBasis'[] = []) => keep(`global:${field}`, [field, ...extra], () => {
    const ids = global[field];
    return ids === null ? null : { id: `global:${field}`, label: CONTEXT_LABELS[label][input.lang], value: values(ids, text) + (field === 'prcGroups' ? basis : '') };
  });

  keep('period', ['from', 'to'], () => global.from === null || global.to === null ? null : { id: 'period', label: CONTEXT_LABELS.time[input.lang], value: `${clock(global.from)} – ${clock(global.to)}` });
  idSet('roomNames', 'roomNames');
  idSet('lineNames', 'line');
  // The membership basis belongs to the Condition, or to the PRC groups when there is no Condition.
  idSet('prcGroups', 'prcGroup', global.condition === null ? ['membershipBasis'] : []);
  keep('global:condition', ['condition', 'membershipBasis'], () => global.condition === null ? null : { id: 'global:condition', label: CONTEXT_LABELS.condition[input.lang], value: labelledCondition(global.condition, input.axes, input.lang) + basis });
  idSet('selection', 'selection');
  idSet('lotIds', 'lot');
  keep('global:ppid', ['ppid'], () => global.ppid === null ? null : { id: 'global:ppid', label: CONTEXT_LABELS.ppid[input.lang], value: global.ppid });
  idSet('recipeIds', 'recipe');
  keep('global:metricId', ['metricId', 'metricVersion'], () => global.metricId === null ? null : { id: 'global:metricId', label: CONTEXT_LABELS.metric[input.lang], value: global.metricVersion === null ? global.metricId : `${global.metricId} ${formatMetricVersion(global.metricVersion)}` });
  keep('global:scopeId', ['scopeId'], () => global.scopeId === null ? null : { id: 'global:scopeId', label: RETURN_CONTEXT_LABELS.scope[input.lang], value: global.scopeId });

  items.push(...errorItems);
  // The same serializer as the share control; a repro link has no length bound of its own.
  const shared = removed.has('menu') ? null : buildShareLink({ kind: 'conditions', route, global: kept, page: keptPage, absoluteUrl: input.absoluteUrl, maxLength: Number.POSITIVE_INFINITY });
  const href = shared?.ok ? shared.href : null;
  // The raw page pairs, not the kept list: a removed chip does not change which values the frozen screen carried.
  const carried: Record<string, string> = {};
  for (const key of input.registry.carrySetOf(route.menu)?.pageKeys ?? []) {
    const pair = page.find(([pairKey]) => pairKey === key);
    if (pair) carried[key] = pair[1];
  }
  return { items, href, spaceId: space?.id ?? null, menuId: route.menu.id, carried, ...errorIds };
}
