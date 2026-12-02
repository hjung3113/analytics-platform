/** Deterministic synthetic CFG fixture seeded from Context-resolved equipment IDs. */
import { defineMockEndpoint, getScenario, MockRequestError, type AnyMockEndpoint, type Equipment } from '@ap/mock-server';
import { filterRows, isEquipmentId, validateFilters } from '@ap/contracts';
import {
  configurationTreeEndpoint, configurationTreeNavigationEndpoint, configurationDetailEndpoint,
  configurationExportEndpoint, configurationHistoryEndpoint, configurationLendingEndpoint,
  configurationPivotEndpoint, COLUMN_LIMIT, FILTER_OUTSIDE_CONTEXT, historyPeriod,
  MAX_EQUIPMENT, MIN_EQUIPMENT, REF_OUTSIDE_CONTEXT, ROW_COUNT, TREE_WINDOW, EXPORT_LIMIT,
  STATUS, isRowId, parseValueFilterId, validEquipment, validLevels, filterSpecs,
  type CompareParams, type ConfigHistory, type ConfigRow, type ConfigValue, type HistoryParams,
  type PivotParams, type PivotResult, type StatusCounts, type TreeNavigation, type TreeNavigationParams,
  type ConfigurationLending, type TreePage, type TreeParams, type TreeRow,
} from '../endpoints';
import { configurationLending, linkedMotionForItem } from './lending';

const SEED = 2434;
const FNV_OFFSET = 2166136261;
const FNV_PRIME = 16777619;
const ITEMS_PER_CATEGORY = 1000;
const CATEGORIES_PER_MODULE = 15;
const ANOMALY_PERIOD = 1000;
const MODULES = ['PM1', 'PM2', 'PM3', 'TM', 'LL-A', 'LL-B'];
const CATEGORIES = ['Gas Line', 'Heater', 'Vacuum', 'Cooling', 'Transfer', 'Purge', 'Sensor', 'Pressure', 'Valve', 'Flow', 'Interlock', 'Timing', 'Power', 'Chamber', 'Utility'];
const idOf = (index: number) => `cfg-${String(index).padStart(6, '0')}`;
const seeded = (index: number) => {
  const mixed = Math.imul(index + SEED, 1664525) + 1013904223;
  return (mixed ^ (mixed >>> 16)) >>> 0;
};
function hashEquipmentId(id: string): number {
  let h = FNV_OFFSET;
  for (let i = 0; i < id.length; i++) {
    h ^= id.charCodeAt(i);
    h = Math.imul(h, FNV_PRIME);
  }
  return h >>> 0;
}
function hashPair(index: number, id: string): number {
  const mixed = Math.imul(seeded(index) ^ hashEquipmentId(id), 2654435761);
  return (mixed ^ (mixed >>> 15)) >>> 0;
}
// Text cohort. A unit with `hash(id) % 3 === 2` never deviates on a text parameter, so the hide-same control has something to
// hide once the population holds such a unit next to the reference. Guarantee and limits: a population of 2–3 units has an
// unchanged peer column over a text-item filter (e.g. Valve Mode, reference mode) exactly when a peer is in the cohort — about
// one ID in three (mock `PHOTO0103`, `PHOTO0106`, `PHOTO0111`, `PHOTO0116` are). Without a cohort peer every peer deviates on
// some rows and nothing is hidden. The reference is excluded from `sameColumns` by design.
const isStableTextEquipment = (id: string) => hashEquipmentId(id) % 3 === 2;

export function resolvedEquipmentIds(equipment: readonly Equipment[]): string[] {
  return [...new Set(equipment.map(row => row.equipmentId))].sort();
}

/**
 * The one population cap of every Configuration endpoint (comparison, detail, export, navigation, history and lending).
 * Refusal order on comparison endpoints:
 * 0. Shape validation (`validate`): malformed `ref`, filters, levels, window, focus or history params fail before resolution.
 * 1. Resolved membership (`checkResolvedParams`): an out-of-set `ref` or value filter is an `error` whatever the population,
 *    so the client reports the key through invalid-key recovery instead of silently comparing against another unit.
 * 2. Population: more than `MAX_EQUIPMENT` is `too_large` (`fixed_equipment_limit: count/limit`); fewer than `MIN_EQUIPMENT`
 *    gets each comparison/lending endpoint's `empty` reply (on `history`, a valid 2–20 ID request cannot be a subset of <2 units,
 *    so the membership check returns `error`).
 * 3. Only then is a comparison computed: no endpoint answers a population outside 2–20 with value data.
 */
function populationGate(ids: readonly string[]): void {
  if (ids.length > MAX_EQUIPMENT) throw new MockRequestError(`fixed_equipment_limit: ${ids.length}/${MAX_EQUIPMENT}`, 'too_large');
}

const ANOMALY_WINDOW = 32;
const EQUAL_SLOTS = new Set([1, 4]);
const MISSING_SLOTS = new Set([5, 10, 20, 24, 25, 29]);
const VIOLATION_SLOTS = new Set([2, 8, 15, 18, 26]);
const RARE_GLOBAL_VIOLATION_PERIOD = 20;
const PARAMETERS = [
  { name: 'Pressure Setpoint', file: 'config.cfg', base: 120, delta: 5, min: 100, max: 130 },
  { name: 'Valve Mode', file: 'control.cfg', base: 'AUTO', alternate: 'MANUAL' },
  { name: 'Temp Limit', file: 'thermal.cfg', base: 85, delta: 5, min: 70, max: 88 },
  { name: 'Flow Rate', file: 'config.cfg', base: 250, delta: -3, min: 240, max: 260 },
  { name: 'RF State', file: 'recipe.cfg', base: 'ON', alternate: 'OFF' },
  { name: 'Vacuum Threshold', file: 'chamber.cfg', base: 3.1, delta: 0.2, min: 2, max: 4 },
  { name: 'PM Pressure Limit', file: 'limit.cfg', base: 5, delta: 0.2, min: 4, max: 6 },
  { name: 'Valve Position', file: 'chamber.cfg', base: 'OPEN', alternate: 'HOLD' },
  { name: 'Rotation Speed', file: 'motor.cfg', base: 200, delta: 40, min: 180, max: 220 },
  { name: 'Temperature Offset', file: 'temp.cfg', base: 0, delta: 0.5, min: -1, max: 1 },
  { name: 'Valve Response', file: 'timer.cfg', base: 7, delta: 1, min: 5, max: 10 },
  { name: 'Throttle Control', file: 'control.cfg', base: 'AUTO', alternate: 'MANUAL' },
];
// Keep the missing-reference example numeric; the Valve Mode cohort has stable reference/peer equipment.
const parameterFor = (index: number) => PARAMETERS[index % ANOMALY_PERIOD === 25 ? 0 : (index % ITEMS_PER_CATEGORY) % PARAMETERS.length];
const isAnomaly = (index: number) => index % ANOMALY_PERIOD < ANOMALY_WINDOW && !EQUAL_SLOTS.has(index % ANOMALY_PERIOD);
const rounded = (value: number) => Number(value.toFixed(1));
function numericSetup(index: number) {
  const parameter = parameterFor(index);
  if (typeof parameter.base !== 'number') return null;
  const shift = (Math.floor(index / PARAMETERS.length) % 3) * Math.abs(parameter.delta!);
  const base = index % ANOMALY_PERIOD === 24 ? 0 : rounded(parameter.base + shift);
  return { base, delta: parameter.delta!, spec: { min: index % ANOMALY_PERIOD === 24 ? 0 : rounded(parameter.min! + shift), max: rounded(parameter.max! + shift) } };
}

function deviatesFor(index: number, eq: string, slot: number, isNumeric: boolean, rareDeviation: boolean): boolean {
  if (slot === 0) return hashEquipmentId(eq) % 3 === 0;
  if (!isNumeric) return !isStableTextEquipment(eq) && hashPair(index, eq) % 4 === 0;
  return hashPair(index, eq) % (rareDeviation ? 6 : 5) === 0;
}

function missingFor(index: number, eq: string, slot: number): boolean {
  if (slot === 25) return hashEquipmentId(eq) % 3 === 2;
  if (slot === 24) return hashEquipmentId(eq) % 3 === 0;
  return hashPair(index, eq) % 5 === 0;
}

function identity(index: number) {
  const groupIndex = Math.floor(index / ITEMS_PER_CATEGORY);
  const module = MODULES[Math.floor(groupIndex / CATEGORIES_PER_MODULE)];
  const categoryIndex = groupIndex % CATEGORIES_PER_MODULE;
  const category = `${CATEGORIES[categoryIndex]} ${String(categoryIndex + 1).padStart(2, '0')}`;
  const ordinal = index % ITEMS_PER_CATEGORY;
  const parameter = parameterFor(index);
  const item = ordinal === 29 ? 'Pressure Setpoint / Auxiliary Chamber Stabilization Sequence / Extended Hold Threshold' : parameter.name;
  const filename = parameter.file;
  const id = idOf(index);
  // Later fixture ordinals repeat the same item/file in a category; the full key still identifies one leaf.
  const instance = ordinal < PARAMETERS.length || ordinal === 29 ? '' : ` · ${id}`;
  return { id, module, category, item, filename, group: `${module} › ${category}`, key: `${module} / ${category} / ${item} / ${filename}${instance}` };
}

function referenceFor(params: CompareParams, equipment: readonly string[]): string {
  return params.ref ?? equipment[0];
}

function valuesFor(index: number, params: CompareParams, equipment: readonly string[]): Record<string, ConfigValue> {
  const slot = index % ANOMALY_PERIOD;
  const parameter = parameterFor(index);
  const numeric = numericSetup(index);
  const anomaly = isAnomaly(index);
  const violation = anomaly && VIOLATION_SLOTS.has(slot) && numeric !== null;
  const globalViolation = slot === 15 && Math.floor(index / ITEMS_PER_CATEGORY) % RARE_GLOBAL_VIOLATION_PERIOD === 0;
  const crossesSpec = numeric !== null && (numeric.base + numeric.delta < numeric.spec.min || numeric.base + numeric.delta > numeric.spec.max);
  const values = Object.fromEntries(equipment.map(eq => {
    const deviates = anomaly && !MISSING_SLOTS.has(slot) && deviatesFor(index, eq, slot, numeric !== null, violation || crossesSpec);
    const missing = anomaly && MISSING_SLOTS.has(slot) && missingFor(index, eq, slot);
    let value: number | string | null = numeric?.base ?? parameter.base;
    if (globalViolation && numeric) value = rounded(numeric.spec.max + Math.abs(numeric.delta));
    else if (deviates) {
      if (!numeric) value = parameter.alternate!;
      else if (violation) value = rounded(numeric.spec.max + Math.abs(numeric.delta));
      else value = rounded(numeric.base + numeric.delta);
    }
    if (missing) value = null;
    return [eq, { value, state: 'equal' as ConfigValue['state'] }];
  }));
  const reference = values[referenceFor(params, equipment)]?.value;
  // All-vs-all marks every participating nonmissing value in a split, with no value called correct.
  const distinct = new Set(Object.values(values).flatMap(cell => cell.value === null ? [] : [cell.value]));
  for (const cell of Object.values(values)) {
    if (cell.value === null) cell.state = 'missing';
    else if (numeric && typeof cell.value === 'number' && (cell.value < numeric.spec.min || cell.value > numeric.spec.max)) cell.state = 'violation';
    else if (params.mode === 'reference' && reference == null) cell.state = 'not-comparable';
    else if (params.mode === 'reference' ? cell.value !== reference : distinct.size > 1) cell.state = 'diff';
  }
  return values;
}

function flags(index: number, params: CompareParams, equipment: readonly string[]) {
  // 97% take this path: no per-equipment object is allocated while scanning the result set.
  if (!isAnomaly(index)) return { diff: false, violation: false, missing: false, notComparable: false };
  const cells = valuesFor(index, params, equipment);
  const values = Object.values(cells);
  const present = values.flatMap(cell => cell.value === null ? [] : [cell.value]);
  const reference = cells[referenceFor(params, equipment)]?.value;
  const differs = params.mode === 'reference' ? reference != null && present.some(value => value !== reference) : new Set(present).size > 1;
  return {
    diff: differs,
    violation: values.some(cell => cell.state === 'violation'),
    missing: values.some(cell => cell.state === 'missing'),
    notComparable: values.some(cell => cell.state === 'not-comparable'),
  };
}

export function makeRow(index: number, params: CompareParams, equipment: readonly string[]): ConfigRow {
  const spec = numericSetup(index)?.spec;
  return { ...identity(index), linkedMotion: linkedMotionForItem(idOf(index)), ...flags(index, params, equipment), coreKnown: index % 10 >= 4, values: valuesFor(index, params, equipment), source: 'CFG', collectedAt: '2026-11-17T00:00:00Z', spec };
}

/** Shared interior transitions give the synthetic majority identical trajectories. The final value is the matrix snapshot. */
function history({ itemId, equipment }: HistoryParams, period: NonNullable<ReturnType<typeof historyPeriod>>): ConfigHistory {
  const index = Number(itemId.slice('cfg-'.length));
  const numeric = numericSetup(index);
  const parameter = parameterFor(index);
  const values = valuesFor(index, { mode: 'all', ref: equipment[0], asOf: 'latest', status: 'all', q: '' }, equipment);
  const duration = period.end - period.start;
  const seconds = 1000;
  const changes = [0, 1 / 4, 3 / 4].map(fraction => period.start + Math.floor(duration * fraction / seconds) * seconds);
  const earlier = numeric ? rounded(numeric.base - numeric.delta) : parameter.alternate!;
  const baseline = numeric?.base ?? parameter.base;

  return { item: identity(index).item, valueType: numeric ? 'number' : 'string', series: equipment.map(eq => {
    const points = new Map([
      [changes[0], earlier],
      [changes[1], baseline],
      [changes[2], values[eq].value],
    ]);
    return { equipment: eq, points: [...points].filter(([, value], position, entries) => position === 0 || value !== entries[position - 1][1])
      .map(([at, value]) => ({ at: new Date(at).toISOString(), value })) };
  }) };
}

const needsReview = (row: ReturnType<typeof flags>) => row.diff || row.violation || row.missing || row.notComparable;
function matchesStatus(row: ReturnType<typeof flags>, status: CompareParams['status']) {
  switch (status) {
    case 'all': return true;
    case 'review': return needsReview(row);
    case 'diff': return row.diff;
    case 'violation': return row.violation;
    case 'missing': return row.missing || row.notComparable;
  }
}

function filterValue(index: number, id: string, params: CompareParams, equipment: readonly string[]) {
  if (!id.startsWith('value.')) return identity(index)[id as keyof ReturnType<typeof identity>];
  const [, eq, kind] = id.split('.');
  const value = valuesFor(index, params, equipment)[eq]?.value;
  if (typeof value === kind) return value;
  // Field id uses `text`, while JavaScript calls this primitive `string`.
  return kind === 'text' && typeof value === 'string' ? value : null;
}

/** Count and filter before windowing; never infer equipment visibility from the loaded 80 rows. */
function scan(params: PivotParams, equipment: readonly string[], { includeColumnSummary = true } = {}) {
  const indices: number[] = [];
  const differences = new Set<number>();
  const affected = new Set<string>();
  const counts: StatusCounts = { all: 0, review: 0, diff: 0, violation: 0, missing: 0 };
  const search = params.q.trim().toLowerCase();
  const specs = filterSpecs(equipment);
  const ref = referenceFor(params, equipment);
  // Mock-only search token for repeatable boundary measurements. Other filters still apply.
  const fixture = /^synthetic-item-count:(\d{1,3})$/.exec(search);
  const end = fixture ? Math.min(Number(fixture[1]), ROW_COUNT) : ROW_COUNT;
  for (let index = 0; index < end; index++) {
    if (params.coreOnly && index % 10 < 4) continue;
    if (!fixture && search && !Object.values(identity(index)).join(' ').toLowerCase().includes(search)) continue;
    if (params.filters?.length && filterRows([index], params.filters, (row, id) => filterValue(row, id, params, equipment), { specs }).length === 0) continue;
    const f = flags(index, params, equipment);
    counts.all++;
    if (needsReview(f)) counts.review++;
    if (f.diff) counts.diff++;
    if (f.violation) counts.violation++;
    if (f.missing || f.notComparable) counts.missing++;
    if (!matchesStatus(f, params.status)) continue;
    indices.push(index);
    if (f.diff) differences.add(index);
    if (!includeColumnSummary || !needsReview(f)) continue;
    const values = valuesFor(index, params, equipment);
    const distribution = new Map<number | string, number>();
    for (const { value } of Object.values(values)) if (value !== null) distribution.set(value, (distribution.get(value) ?? 0) + 1);
    const ranked = [...distribution].sort((a, b) => b[1] - a[1]);
    const tied = ranked.length > 1 && ranked[0][1] === ranked[1][1];
    const baseline = params.mode === 'reference' ? values[ref]?.value : ranked[0]?.[0];
    for (const eq of equipment) {
      const cell = values[eq];
      if (cell.state === 'violation' || cell.state === 'missing' || cell.state === 'not-comparable' || (f.diff && (tied || cell.value !== baseline))) affected.add(eq);
    }
  }
  const sameColumns = indices.length === 0 ? [] : equipment.filter(eq => !affected.has(eq) && !(params.mode === 'reference' && eq === ref));
  return { indices, counts, differences, sameColumns };
}

type Branch = { id: string; label: string; axis: string; parentId?: string; level: number; count: number; differences: number; children: Map<string, Branch>; leaves: number[] };
const groupId = (path: [string, string][]) => `group:${encodeURIComponent(JSON.stringify(path))}`;
function treePlan(params: TreeParams, equipment: readonly string[], scanned = scan(params, equipment)) {
  const roots = new Map<string, Branch>();
  for (const index of scanned.indices) {
    const row = identity(index);
    const path: [string, string][] = [];
    let children = roots;
    let parent: Branch | undefined;
    for (const [level, axis] of params.levels.entries()) {
      const label = row[axis as keyof typeof row];
      path.push([axis, label]);
      let branch = children.get(label);
      if (!branch) {
        branch = { id: groupId(path), label, axis, parentId: parent?.id, level, count: 0, differences: 0, children: new Map(), leaves: [] };
        children.set(label, branch);
      }
      branch.count++; branch.differences += Number(scanned.differences.has(index));
      parent = branch; children = branch.children;
    }
    parent!.leaves.push(index);
  }
  // The empty expansion list requests the default on the first window only. A separate explicit sentinel preserves collapse-all.
  const expanded = new Set(params.expanded.filter(id => id !== 'collapsed'));
  if (params.expanded.length === 0) {
    let branches = [...roots.values()].slice(0, 1);
    while (branches.length) {
      for (const branch of branches) expanded.add(branch.id);
      branches = branches.flatMap(branch => [...branch.children.values()].slice(0, 2));
    }
  }
  const visible: (TreeRow | number)[] = [];
  const ordered: number[] = [];
  const ancestors = new Map<number, string[]>();
  const walk = (branches: Map<string, Branch>, path: string[], shown: boolean) => {
    for (const branch of branches.values()) {
      const open = expanded.has(branch.id);
      if (shown) visible.push({ id: branch.id, label: branch.label, axis: branch.axis, parentId: branch.parentId, kind: 'group', level: branch.level, count: branch.count, differences: branch.differences, hasChildren: true, expanded: open });
      const next = [...path, branch.id];
      walk(branch.children, next, shown && open);
      for (const index of branch.leaves) {
        ordered.push(index); ancestors.set(index, next);
        if (shown && open) visible.push(index);
      }
    }
  };
  walk(roots, [], true);
  return { ...scanned, visible, ordered, ancestors, expanded: [...expanded] };
}

function checkResolvedParams(params: PivotParams, equipment: readonly string[]) {
  if (params.ref !== undefined && !equipment.includes(params.ref)) {
    throw new MockRequestError(REF_OUTSIDE_CONTEXT);
  }
  if (params.filters?.length && !validateFilters(params.filters, filterSpecs(equipment)).ok) {
    throw new MockRequestError(FILTER_OUTSIDE_CONTEXT);
  }

}
/** Entry of every comparison read: keys first, then the population; the caller keeps its own fewer-than-two reply. */
function comparisonIds(params: PivotParams, equipment: readonly Equipment[]): string[] {
  const ids = resolvedEquipmentIds(equipment);
  checkResolvedParams(params, ids);
  populationGate(ids);
  return ids;
}

function pivot(params: PivotParams, equipment: readonly string[]): PivotResult {
  if (equipment.length < MIN_EQUIPMENT) return { over: false, count: 0, equipment: [...equipment], rows: [], columns: [] };
  const scanned = scan(params, equipment, { includeColumnSummary: false });
  const count = scanned.indices.length;
  if (count > COLUMN_LIMIT) return { over: true, count };
  if (count === 0) return { over: false, count, equipment: [...equipment], rows: [], columns: [] };
  const { ordered } = treePlan({ ...params, expanded: ['collapsed'], offset: 0, limit: TREE_WINDOW }, equipment, scanned);
  const items = ordered.map(index => makeRow(index, params, equipment));
  const ref = referenceFor(params, equipment);
  const orderedEquipment = params.mode === 'reference' ? [ref, ...equipment.filter(id => id !== ref)] : [...equipment];
  return {
    over: false, count, equipment: [...equipment],
    columns: items.map(({ values: _values, ...column }) => column),
    rows: orderedEquipment.map(id => ({ id, values: Object.fromEntries(items.map(item => [item.id, item.values[id]])) })),
  };
}

export function compareTree(params: TreeParams, equipment: readonly string[]): TreePage {
  if (equipment.length < MIN_EQUIPMENT) {
    return {
      nodes: [], offset: 0, totalVisible: 0, totalItems: 0, equipment: [...equipment],
      counts: { all: 0, review: 0, diff: 0, violation: 0, missing: 0 },
      sameColumns: [], expanded: ['collapsed'], firstItem: null,
    };
  }
  const plan = treePlan(params, equipment);
  const offset = Math.min(params.offset, Math.max(0, plan.visible.length - 1));
  return {
    nodes: plan.visible.slice(offset, offset + params.limit).map(entry => {
      if (typeof entry !== 'number') return entry;
      const item = makeRow(entry, params, equipment);
      return { id: item.id, label: item.item, parentId: plan.ancestors.get(entry)?.at(-1), kind: 'leaf', level: params.levels.length, count: 1, differences: Number(item.diff), hasChildren: false, expanded: false, item };
    }),
    equipment: [...equipment],
    offset, totalVisible: plan.visible.length, totalItems: plan.indices.length, counts: plan.counts, sameColumns: plan.sameColumns,
    expanded: plan.expanded.length ? plan.expanded : ['collapsed'], firstItem: plan.ordered.length ? idOf(plan.ordered[0]) : null,
  };
}

export function navigateTree(params: TreeNavigationParams, equipment: readonly string[]): TreeNavigation {
  if (equipment.length < MIN_EQUIPMENT) return null;
  const plan = treePlan(params, equipment);
  const differences = plan.ordered.filter(index => plan.differences.has(index));
  const anchor = params.focus === null ? -1 : plan.ordered.indexOf(Number(params.focus.slice(4)));
  const candidates = params.direction === 'next' ? differences : [...differences].reverse();
  const target = candidates.find(index => params.focus === null || (params.direction === 'next' ? plan.ordered.indexOf(index) > anchor : plan.ordered.indexOf(index) < anchor));
  if (target === undefined) return null;
  const expanded = [...new Set([...plan.expanded, ...plan.ancestors.get(target)!])];
  const destination = treePlan({ ...params, expanded }, equipment);
  const position = destination.visible.indexOf(target);
  return { focus: idOf(target), linkedMotion: linkedMotionForItem(idOf(target)), expanded, offset: Math.floor(position / params.limit) * params.limit, ordinal: differences.indexOf(target) + 1, total: differences.length };
}

function validExpansion(id: unknown, levels: string[]) {
  if (id === 'collapsed') return true;
  if (typeof id !== 'string' || !id.startsWith('group:')) return false;
  try {
    const path: unknown = JSON.parse(decodeURIComponent(id.slice('group:'.length)));
    return Array.isArray(path) && path.length > 0 && path.length <= levels.length && path.every((part, index) => Array.isArray(part) && part.length === 2 && part[0] === levels[index] && typeof part[1] === 'string' && part[1].length <= 200);
  } catch { return false; } // Malformed ids are rejected, never substituted with a default expansion.
}
function filterShapeEquipment(filters: readonly unknown[]): string[] | null {
  const ids = new Set<string>();
  for (const filter of filters) {
    if (!filter || typeof filter !== 'object' || typeof (filter as { id?: unknown }).id !== 'string') return null;
    const id = (filter as { id: string }).id;
    if (!id.startsWith('value.')) continue;
    const field = parseValueFilterId(id);
    if (!field || !isEquipmentId(field.equipment)) return null;
    ids.add(field.equipment);
  }
  return [...ids];
}
function validateComparison({ params }: { params: PivotParams }) {
  if (!['all', 'reference'].includes(params.mode) || (params.ref !== undefined && !isEquipmentId(params.ref)) || !STATUS.includes(params.status) || typeof params.q !== 'string' || params.asOf !== 'latest') return 'Invalid comparison parameters';
  if (params.coreOnly !== undefined && typeof params.coreOnly !== 'boolean') return 'Invalid CORE condition';
  if (!Array.isArray(params.levels) || !validLevels(params.levels)) return 'Invalid levels';
  if (params.filters !== undefined) {
    if (!Array.isArray(params.filters)) return 'Invalid filters';
    const ids = filterShapeEquipment(params.filters);
    if (ids === null || !validateFilters(params.filters, filterSpecs(ids)).ok) return 'Invalid filters';
  }
  return null;
}
export function validateTree(input: { params: TreeParams }) {
  const invalid = validateComparison(input);
  if (invalid) return invalid;
  const { params } = input;
  if (!Array.isArray(params.expanded) || params.expanded.length > ROW_COUNT || params.expanded.some(id => !validExpansion(id, params.levels))) return 'Invalid expansion';
  if (!Number.isInteger(params.offset) || params.offset < 0 || !Number.isInteger(params.limit) || params.limit < 1 || params.limit > TREE_WINDOW) return 'Invalid window';
  return null;
}
const syntheticSource = { source: 'synthetic.configuration' };
const validHistoryParams = (params: HistoryParams) => typeof params?.itemId === 'string' && isRowId(params.itemId)
  && Array.isArray(params.equipment) && validEquipment(params.equipment);
export const configurationMock: readonly AnyMockEndpoint[] = [
  defineMockEndpoint(configurationLendingEndpoint, { ...syntheticSource,
    validate: ({ params }) => typeof params?.itemId === 'string' && isRowId(params.itemId) ? null : 'Invalid lending request',
    handle: ({ params, equipment }) => {
      const ids = resolvedEquipmentIds(equipment);
      populationGate(ids);
      if (ids.length < MIN_EQUIPMENT) return null as unknown as ConfigurationLending;
      return configurationLending(params);
    },
    isEmpty: data => data === null,
  }),
  defineMockEndpoint(configurationHistoryEndpoint, { ...syntheticSource,
    validate: ({ params, context }) => validHistoryParams(params) && historyPeriod(context) ? null : 'Invalid history request',
    handle: ({ params, context, equipment }) => {
      const period = historyPeriod(context);
      if (!period) throw new MockRequestError('Invalid history period');
      const resolved = resolvedEquipmentIds(equipment);
      populationGate(resolved);
      if (resolved.length === 0 && getScenario() === 'empty') {
        const index = Number(params.itemId.slice('cfg-'.length));
        return { item: identity(index).item, valueType: numericSetup(index) ? 'number' : 'string', series: [] };
      }
      const allowed = new Set(resolved);
      if (params.equipment.some(id => !allowed.has(id))) {
        throw new MockRequestError('Equipment must be within the applied context');
      }
      return history(params, period);
    },
    isEmpty: data => data.series.length === 0,
    provisional: ({ data }) => data.series.some(series => series.points.some(point => point.value === null)),
  }),
  defineMockEndpoint(configurationPivotEndpoint, { ...syntheticSource, validate: validateComparison, handle: ({ params, equipment }) => pivot(params, comparisonIds(params, equipment)),
    isEmpty: data => data.count === 0, provisional: ({ data }) => !data.over && data.columns.some(item => item.missing || item.notComparable) }),
  defineMockEndpoint(configurationTreeEndpoint, { ...syntheticSource, validate: validateTree, handle: ({ params, equipment }) => compareTree(params, comparisonIds(params, equipment)),
    isEmpty: data => data.totalItems === 0, provisional: ({ data }) => data.counts.missing > 0 }),
  defineMockEndpoint(configurationTreeNavigationEndpoint, { ...syntheticSource, validate: input => validateTree(input) ?? (['next', 'previous'].includes(input.params.direction) && (input.params.focus === null || typeof input.params.focus === 'string' && isRowId(input.params.focus)) ? null : 'Invalid navigation'),
    handle: ({ params, equipment }) => navigateTree(params, comparisonIds(params, equipment)), isEmpty: data => data === null }),
  defineMockEndpoint(configurationDetailEndpoint, { ...syntheticSource, validate: input => validateTree(input) ?? (typeof input.params.focus === 'string' && isRowId(input.params.focus) ? null : 'Invalid focus'),
    handle: ({ params, equipment }) => {
      const ids = comparisonIds(params, equipment);
      if (ids.length < MIN_EQUIPMENT) return null as unknown as ConfigRow;
      const index = Number(params.focus.slice(4));
      if (!scan(params, ids).indices.includes(index)) throw new MockRequestError('Item is outside the filtered result');
      return makeRow(index, params, ids);
    },
    isEmpty: data => !data,
    provisional: ({ data }) => data.missing }),
  defineMockEndpoint(configurationExportEndpoint, { ...syntheticSource, validate: validateTree, handle: ({ params, equipment }) => {
    const ids = comparisonIds(params, equipment);
    if (ids.length < MIN_EQUIPMENT) return [];
    const { ordered } = treePlan(params, ids);
    // One extra row lets the mock server apply the declared maxRows without building every row.
    return ordered.slice(0, EXPORT_LIMIT + 1).map(index => makeRow(index, params, ids));
  }, isEmpty: data => data.length === 0 }),
];

