import { useMemo } from 'react';
import type { Pair } from '@ap/contracts';
import { invalidValueSentence, useI18n, usePlatform } from '@ap/kernel';
import { type HwTimeModuleType, type HwTimePanelParams } from '../endpoints';
import { HW_TIME_LABELS as HW_TIME_MESSAGES } from '../manifestLabels';
import { checkedMotionsByModule, modulesForMotion, NO_TYPES, typeCheck, type CheckedAxes } from './hierarchy';
import { useStableCallback } from './useStableCallback';

/**
 * Filter page keys, shared by all linked HW Time panels (#2328, #2329) and written by the hierarchy checks (#2416).
 * Names, repetition and hiding follow the page condition layer grammar (#2336 §2.3, advisor decision 8), so a later move to a layer
 * declaration keeps URLs and saved views unchanged (#2341: no `pageConditions` for now, see backlog):
 * `module` / `motion` hold the **selected** values, one pair per value; an absent key means every value; `~none` alone means an
 * explicit empty selection.
 */
export const HW_TIME_FILTER_KEYS = { moduleType: 'moduleType', module: 'module', motion: 'motion', split: 'split' } as const;
export const HW_TIME_FILTER_REPEATED_KEYS = [HW_TIME_FILTER_KEYS.module, HW_TIME_FILTER_KEYS.motion] as const;
/** Long check lists stay out of the address bar from the start (#2336 decision 5); share links and saved views still carry them. */
export const HW_TIME_FILTER_HIDDEN_KEYS = HW_TIME_FILTER_REPEATED_KEYS;
/** The reserved empty-selection token of the layer grammar (#2336 §2.3). A real value never starts with `~`. */
export const HW_TIME_FILTER_NONE = '~none';
/** The Recipe/PPID split is reserved (owner 2026-11-16): only `none` exists until the server serves per-Recipe/PPID statistics. */
export const HW_TIME_SPLITS = ['none'] as const;
export type HwTimeSplit = typeof HW_TIME_SPLITS[number];

/** `<typeId>/<motion>`: a Motion name repeats across types (`PM/Pump`, `LK/Pump`), so the value is unique in the category (#2336 §2.2). */
export const motionKey = (typeId: string, motion: string) => `${typeId}/${motion}`;
export type FilterExclusion = CheckedAxes & { typeId: string };

export function excludedChecks(typeId: string, required: CheckedAxes, checked: CheckedAxes): FilterExclusion | undefined {
  const modules = required.modules.filter(id => !checked.modules.includes(id)).sort();
  const motions = required.motions.filter(id => !checked.motions.includes(id)).sort();
  if (modules.length || motions.length) return { typeId, modules, motions };
}

/** Nothing of the type is on: it has no checked Module or no checked Motion. */
const nothingChecked = ({ modules, motions }: CheckedAxes) => modules.length === 0 || motions.length === 0;

/** How a panel hidden by checks comes back: what its notice says and what its button turns on. */
export type RecoveryPlan = {
  /** The checks it turns on. A Module ID is one check for every type; a Motion belongs to its type. The names follow from it, so equal ids say the same. */
  id: string;
  /** The checkbox of every type is off: the notice names nothing and the button does what the hierarchy head does. */
  all: boolean;
  names: readonly string[];
  restores: readonly FilterExclusion[];
};

/**
 * The one source of the sentence, the action, the shared line and «does a bar come back», in hierarchy order.
 * A type whose checkbox is off is named itself and gets all its Motions back, as from that checkbox.
 */
export function recoveryPlan(exclusions: readonly FilterExclusion[], { types, selectionFor }: Pick<HwTimeFilter, 'types' | 'selectionFor'>): RecoveryPlan {
  const isOff = (type: HwTimeModuleType) => typeCheck(type, selectionFor(type.id)) === false;
  const all = types.length > 0 && types.every(isOff);
  const restores = types.flatMap(type => {
    if (all) return [{ typeId: type.id, modules: type.modules, motions: type.motions }];
    const own = exclusions.filter(({ typeId }) => typeId === type.id);
    if (own.length === 0) return [];
    return [{ typeId: type.id, modules: type.modules.filter(id => own.some(({ modules }) => modules.includes(id))),
      motions: isOff(type) ? type.motions : type.motions.filter(id => own.some(({ motions }) => motions.includes(id))) }];
  });
  const modules = new Set(restores.flatMap(restore => restore.modules));
  const motions = new Set(restores.flatMap(({ typeId, motions }) => motions.map(id => motionKey(typeId, id))));
  // From the checks alone, not from the panel that misses them: the same button never comes with two sentences.
  const names = all ? [] : [...new Set(types.flatMap(type => {
    const ownModules = type.modules.filter(id => modules.has(id));
    const ownMotions = type.motions.filter(id => motions.has(motionKey(type.id, id)));
    return ownMotions.length > 0 && isOff(type) ? [type.id, ...ownModules] : [...ownModules, ...ownMotions];
  }))];
  return { id: JSON.stringify([[...modules].sort(), [...motions].sort()]), all, names, restores };
}

export type HwTimeFilter = {
  /** Legacy single-type table projection; charts use selectionFor so step 1 includes every type. */
  moduleType?: HwTimeModuleType;
  types: readonly HwTimeModuleType[];
  selectionFor: (typeId: string) => CheckedAxes & { motionsByModule: ReadonlyMap<string, readonly string[]> };
  /** One atomic write for a hierarchy branch; keeps other types and unusable values. */
  setTypeChecked: (typeId: string, checks: { modules?: readonly string[]; motions?: readonly string[] }) => void;
  /** Add back only the named display exclusions, in one URL write. */
  restoreExcluded: (exclusions: readonly FilterExclusion[]) => void;
  /** Every check back on, in one URL write. */
  checkAll: () => void;
  /** The checks `restoreExcluded` would leave, without writing them. */
  selectionAfterRestoring: (exclusions: readonly FilterExclusion[]) => HwTimeFilter['selectionFor'];
  /** Checked Modules and Motions of the active type, in catalog order. */
  modules: readonly string[];
  motions: readonly string[];
  /** Nothing to show for the active type (no Module or no Motion checked): the panels show `선택한 항목 없음`, never a widened result. */
  empty: boolean;
  split: HwTimeSplit;
  /** Well-formed values that are in no catalog list: kept in the URL (the server judges them) and listed as `이 화면에서 쓸 수 없는 값`. */
  unusable: readonly string[];
  /** One sentence per malformed filter key (06 §6: rejected, never repaired); `null` when all are well-formed. While set, send no query. */
  invalid: string[] | null;
  /** Clears exactly the malformed keys in one `setPage`. */
  recover: () => void;
};

type Parsed = { all: boolean; selected: readonly string[]; malformed: string | null };
/** Layer grammar (#2336 §2.3): absent = all; `~none` alone = empty; `~none` mixed with values, another `~` token or an empty value is malformed. */
function parseSelection(raw: readonly string[]): Parsed {
  if (raw.length === 0) return { all: true, selected: [], malformed: null };
  if (raw.length === 1 && raw[0] === HW_TIME_FILTER_NONE) return { all: false, selected: [], malformed: null };
  const malformed = raw.find(value => value === '' || value.startsWith('~'))
    ?? (new Set(raw).size !== raw.length ? raw.find((value, index) => raw.indexOf(value) !== index) : undefined);
  return { all: false, selected: raw, malformed: malformed ?? null };
}

type EquipmentDaysDisplay =
  | { kind: 'available' }
  | { kind: 'unavailable' }
  | { kind: 'filtered'; exclusions: readonly FilterExclusion[] };

/** The endpoint reads the full applicable branch or one drilled Module, so partial display checks also block the read. */
export function equipmentDaysDisplay({ moduleType, drillModule, drillMotion }: HwTimePanelParams, filter: HwTimeFilter): EquipmentDaysDisplay {
  const population = moduleType ? filter.types.filter(type => type.id === moduleType) : filter.types;
  if (filter.invalid || population.length === 0) return { kind: 'unavailable' };
  const exclusions = population.flatMap(type => {
    const moduleIds = drillMotion ? modulesForMotion(type, drillMotion) : type.modules;
    const required = {
      modules: drillModule ? moduleIds.filter(id => id === drillModule) : moduleIds,
      motions: drillMotion ? type.motions.filter(id => id === drillMotion) : type.motions,
    };
    return excludedChecks(type.id, required, filter.selectionFor(type.id)) ?? [];
  });
  return exclusions.length ? { kind: 'filtered', exclusions } : { kind: 'available' };
}

/** Writes a selection back: every catalog value and nothing else = absent key; nothing = `~none`; otherwise catalog order, then kept unusable values. */
function encodeSelection(catalog: readonly string[], selected: ReadonlySet<string>): string[] | null {
  const known = catalog.filter(value => selected.has(value));
  const kept = [...selected].filter(value => !catalog.includes(value));
  if (kept.length === 0 && known.length === catalog.length) return null;
  if (known.length === 0 && kept.length === 0) return [HW_TIME_FILTER_NONE];
  return [...known, ...kept];
}

/**
 * The filter state of the HW Time screen, read from page keys. Checks apply at once as a view projection over the data already
 * received (no refetch, #2336 decision 6), each written with `replace`. The SDK's `usePageKeyRules` reads only the first value of a key,
 * so the repeated keys are checked here.
 */
export function useHwTimeFilterKeys() {
  const { pageParam, pageParams, setPage: currentSetPage } = usePlatform();
  // A projected filter may be memoized across renders (#3641), so its writer must always reach the current `setPage`.
  const setPage = useStableCallback(currentSetPage);
  const { lang } = useI18n();
  const rawType = pageParam(HW_TIME_FILTER_KEYS.moduleType);
  const rawSplit = pageParam(HW_TIME_FILTER_KEYS.split);
  const rawModule = pageParams(HW_TIME_FILTER_KEYS.module);
  const rawMotion = pageParams(HW_TIME_FILTER_KEYS.motion);

  const parsed = useMemo(() => ({ module: parseSelection(rawModule), motion: parseSelection(rawMotion) }), [rawModule, rawMotion]);
  const bad = useMemo(() => {
    const out: { key: string; raw: string; label: { ko: string; en: string } }[] = [];
    if (rawSplit !== null && !(HW_TIME_SPLITS as readonly string[]).includes(rawSplit)) out.push({ key: HW_TIME_FILTER_KEYS.split, raw: rawSplit, label: HW_TIME_MESSAGES.filterSplit });
    if (parsed.module.malformed !== null) out.push({ key: HW_TIME_FILTER_KEYS.module, raw: parsed.module.malformed, label: HW_TIME_MESSAGES.filterModule });
    if (parsed.motion.malformed !== null) out.push({ key: HW_TIME_FILTER_KEYS.motion, raw: parsed.motion.malformed, label: HW_TIME_MESSAGES.filterMotion });
    return out;
  }, [rawSplit, parsed]);

  const invalid = bad.length > 0 ? bad.map(b => invalidValueSentence(lang, 'value', b.label, b.raw)) : null;
  const recover = () => setPage(Object.fromEntries(bad.map(b => [b.key, null])));
  return { invalid, recover,
    project: (types: readonly HwTimeModuleType[] = NO_TYPES): HwTimeFilter => ({
      ...projectFilter(types, rawType, parsed, setPage), invalid, recover,
    }),
  };
}

export function useHwTimeFilter(types: readonly HwTimeModuleType[]): HwTimeFilter {
  return useHwTimeFilterKeys().project(types);
}

const NO_CHECKS = { modules: [], motions: [], motionsByModule: new Map<string, readonly string[]>() };

function projectChecks(types: readonly HwTimeModuleType[], parsed: { module: Parsed; motion: Parsed }) {
  const moduleIds = [...new Set(types.flatMap(type => type.modules))];
  const motionKeys = types.flatMap(type => type.motions.map(motion => motionKey(type.id, motion)));
  const moduleSet = new Set(parsed.module.all ? moduleIds : parsed.module.selected);
  const motionSet = new Set(parsed.motion.all ? motionKeys : parsed.motion.selected);
  const selections = new Map(types.map(type => {
    const checks = { modules: type.modules.filter(id => moduleSet.has(id)),
      motions: type.motions.filter(motion => motionSet.has(motionKey(type.id, motion))) };
    return [type.id, { ...checks, motionsByModule: checkedMotionsByModule(type, checks) }] as const;
  }));
  return { moduleIds, motionKeys, moduleSet, motionSet, selectionFor: (typeId: string) => selections.get(typeId) ?? NO_CHECKS };
}

/** The checked sets with the exclusions back on. Module ids are one set across types, so an id two types share comes back in both. */
function withRestored(types: readonly HwTimeModuleType[], { moduleSet, motionSet }: Pick<ReturnType<typeof projectChecks>, 'moduleSet' | 'motionSet'>, exclusions: readonly FilterExclusion[]) {
  const modules = new Set(moduleSet);
  const motions = new Set(motionSet);
  for (const exclusion of exclusions) {
    const type = types.find(item => item.id === exclusion.typeId);
    if (!type) continue;
    for (const id of exclusion.modules) if (type.modules.includes(id)) modules.add(id);
    for (const id of exclusion.motions) if (type.motions.includes(id)) motions.add(motionKey(type.id, id));
  }
  return { modules, motions };
}

/** The checks of any page, on screen or not. */
export const checksOfPage = (types: readonly HwTimeModuleType[], page: readonly Pair[]): HwTimeFilter['selectionFor'] => {
  const parsed = (key: string) => parseSelection(page.filter(([k]) => k === key).map(([, value]) => value));
  return projectChecks(types, { module: parsed(HW_TIME_FILTER_KEYS.module), motion: parsed(HW_TIME_FILTER_KEYS.motion) }).selectionFor;
};

function projectFilter(types: readonly HwTimeModuleType[], rawType: string | null, parsed: { module: Parsed; motion: Parsed }, setPage: ReturnType<typeof usePlatform>['setPage']): Omit<HwTimeFilter, 'invalid' | 'recover'> {
  const { moduleIds, motionKeys, moduleSet, motionSet, selectionFor } = projectChecks(types, parsed);
  const moduleType = rawType ? types.find(type => type.id === rawType) : types[0];
  const { modules, motions } = selectionFor(moduleType?.id ?? '');
  const unusable = [...parsed.module.selected.filter(v => !moduleIds.includes(v)), ...parsed.motion.selected.filter(v => !motionKeys.includes(v))];

  return {
    moduleType, types, modules, motions, selectionFor,
    empty: types.length > 0 && (rawType && moduleType ? [moduleType] : types).every(type => nothingChecked(selectionFor(type.id))), split: 'none', unusable,
    restoreExcluded: exclusions => {
      const { modules, motions } = withRestored(types, { moduleSet, motionSet }, exclusions);
      const change: Record<string, string[] | null> = {};
      if (modules.size !== moduleSet.size) change.module = encodeSelection(moduleIds, modules);
      if (motions.size !== motionSet.size) change.motion = encodeSelection(motionKeys, motions);
      if (Object.keys(change).length) setPage(change, { replace: true });
    },
    checkAll: () => setPage({ module: null, motion: null }, { replace: true }),
    selectionAfterRestoring: exclusions => {
      const { modules, motions } = withRestored(types, { moduleSet, motionSet }, exclusions);
      const selected = (values: ReadonlySet<string>): Parsed => ({ all: false, selected: [...values], malformed: null });
      return projectChecks(types, { module: selected(modules), motion: selected(motions) }).selectionFor;
    },
    setTypeChecked: (typeId, checks) => {
      const type = types.find(type => type.id === typeId);
      if (!type) return;
      const change: Record<string, string[] | null> = {};
      if (checks.modules) {
        const next = new Set([...moduleSet].filter(id => !type.modules.includes(id)));
        for (const id of checks.modules) if (type.modules.includes(id)) next.add(id);
        change.module = encodeSelection(moduleIds, next);
      }
      if (checks.motions) {
        const next = new Set([...motionSet].filter(id => !type.motions.some(motion => motionKey(typeId, motion) === id)));
        for (const motion of checks.motions) if (type.motions.includes(motion)) next.add(motionKey(typeId, motion));
        change.motion = encodeSelection(motionKeys, next);
      }
      setPage(change, { replace: true });
    },
  };
}
