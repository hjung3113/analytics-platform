import { useMemo } from 'react';
import type { Pair } from '@ap/contracts';
import { invalidValueSentence, useI18n, usePlatform } from '@ap/kernel';
import { type HwTimeModuleType, type HwTimePanelParams } from '../endpoints';
import { HW_TIME_MESSAGES } from '../messages';
import { checkedMotionsByModule, modulesForMotion, NO_TYPES, type CheckedAxes } from './hierarchy';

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
export type HwTimeFilter = {
  /** Legacy single-type table projection; charts use selectionFor so step 1 includes every type. */
  moduleType?: HwTimeModuleType;
  types: readonly HwTimeModuleType[];
  selectionFor: (typeId: string) => CheckedAxes & { motionsByModule: ReadonlyMap<string, readonly string[]> };
  /** One atomic write for a hierarchy branch; keeps other types and unusable values. */
  setTypeChecked: (typeId: string, checks: { modules?: readonly string[]; motions?: readonly string[] }) => void;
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
  const malformed = raw.find(value => value === '' || value.startsWith('~')) ?? (new Set(raw).size !== raw.length ? raw.find((v, i) => raw.indexOf(v) !== i)! : null);
  return { all: false, selected: raw, malformed: malformed ?? null };
}

/** The endpoint can read all Modules of a type or the one explicitly drilled Module. */
export function equipmentDaysAvailable({ moduleType, drillModule, drillMotion }: HwTimePanelParams, page: readonly Pair[], types?: readonly HwTimeModuleType[]): boolean {
  const modules = parseSelection(page.filter(([key]) => key === HW_TIME_FILTER_KEYS.module).map(([, value]) => value));
  const motions = parseSelection(page.filter(([key]) => key === HW_TIME_FILTER_KEYS.motion).map(([, value]) => value));
  if (modules.malformed !== null || motions.malformed !== null) return false;
  // A nonempty explicit Module list may cover the whole Motion branch. Only the reply can resolve that membership.
  if (!types) return (modules.all || modules.selected.length > 0) &&
    (motions.all || !moduleType || !drillMotion || motions.selected.includes(motionKey(moduleType, drillMotion)));
  const population = moduleType ? types.filter(type => type.id === moduleType) : types;
  return population.length > 0 && population.every(type => {
    const moduleIds = drillMotion ? modulesForMotion(type, drillMotion) : type.modules;
    return moduleIds.filter(id => !drillModule || id === drillModule).every(id => modules.all || modules.selected.includes(id)) &&
      type.motions.filter(id => !drillMotion || id === drillMotion).every(id => motions.all || motions.selected.includes(motionKey(type.id, id)));
  });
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
  const { pageParam, pageParams, setPage } = usePlatform();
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

function projectFilter(types: readonly HwTimeModuleType[], rawType: string | null, parsed: { module: Parsed; motion: Parsed }, setPage: ReturnType<typeof usePlatform>['setPage']): Omit<HwTimeFilter, 'invalid' | 'recover'> {
  const moduleIds = [...new Set(types.flatMap(type => type.modules))];
  const motionKeys = types.flatMap(type => type.motions.map(motion => motionKey(type.id, motion)));
  const moduleType = rawType ? types.find(type => type.id === rawType) : types[0];
  const moduleSet = new Set(parsed.module.all ? moduleIds : parsed.module.selected);
  const motionSet = new Set(parsed.motion.all ? motionKeys : parsed.motion.selected);
  const selections = new Map(types.map(type => {
    const checks = { modules: type.modules.filter(id => moduleSet.has(id)),
      motions: type.motions.filter(motion => motionSet.has(motionKey(type.id, motion))) };
    return [type.id, { ...checks, motionsByModule: checkedMotionsByModule(type, checks) }] as const;
  }));
  const selectionFor = (typeId: string) => selections.get(typeId) ?? NO_CHECKS;
  const { modules, motions } = selectionFor(moduleType?.id ?? '');
  const unusable = [...parsed.module.selected.filter(v => !moduleIds.includes(v)), ...parsed.motion.selected.filter(v => !motionKeys.includes(v))];

  return {
    moduleType, types, modules, motions, selectionFor,
    empty: types.length > 0 && (rawType && moduleType ? [moduleType] : types).every(type => {
      const checks = selectionFor(type.id);
      return checks.modules.length === 0 || checks.motions.length === 0;
    }), split: 'none', unusable,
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
