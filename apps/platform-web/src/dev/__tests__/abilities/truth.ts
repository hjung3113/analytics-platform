/** The expected values of the three subjects, worked out from raw rows. See `Truth` in `subject.ts`. */
import { emptyGlobal } from '@ap/contracts';
import { EQUIPMENT } from '@ap/mock-server';
import { generateSyntheticDataset } from '@ap/server-conformance/datasets';
import { MOCK_ENDPOINTS } from '../../mock-assembly';
import type { Facts, Mark, Row, State, Truth } from './subject';

const group = <T>(rows: readonly T[], key: (row: T) => string): [string, T[]][] =>
  [...new Set(rows.map(key))].sort().map(name => [name, rows.filter(row => key(row) === name)]);
const sum = (values: readonly number[]) => values.reduce((total, value) => total + value, 0);
const mean = (values: readonly number[]) => sum(values) / values.length;
/** Two decimals as a screen writes them. A file rounds the binary number instead, so 104.395 is 104.40 on the screen and 104.39 in the file. */
const onScreen = new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2, useGrouping: false }).format;
const inFile = (value: number) => value.toFixed(2);
const dayOf = (at: string) => at.slice(0, 10);
const within = (at: string, days: State['days']) => !days || (dayOf(at) >= days[0] && dayOf(at) <= days[1]);
const readAddress = (at: string) => {
  const keys = new URLSearchParams(at);
  const from = keys.get('from') ?? '';
  const to = keys.get('to') ?? '';
  return { keys, from, to, inPeriod: (time: string) => time >= from && time < to };
};

// interval-steps: the current row of a run is its highest revision, and some elapsed times arrive in milliseconds.
const { runs: revisions } = generateSyntheticDataset('interval-steps', 'abilities').tables;
const RUNS = group(revisions, run => run.runId).map(([id, all]) => {
  const run = all.reduce((latest, next) => next.revision > latest.revision ? next : latest);
  return { id, subject: run.subjectKey, at: run.startAt.slice(0, 19), quantity: run.quantity, seconds: run.elapsed === null ? null : run.elapsedUnit === 'ms' ? run.elapsed / 1000 : run.elapsed };
});
type RunFact = typeof RUNS[number];
function intervalRuns(at: string, { mark, days, without }: State) {
  const { keys, inPeriod } = readAddress(at);
  const subject = keys.get('subject');
  return RUNS.filter(run => inPeriod(run.at) && within(run.at, days) && run.id !== without && (!subject || run.subject === subject) && (!mark || run.subject === mark));
}
const runCells = (run: RunFact): Row => [run.id, run.subject, run.at, run.quantity, run.seconds];
const ratioRow = (name: string, runs: readonly RunFact[]): Row => {
  const units = sum(runs.map(run => run.quantity));
  return [name, units, Math.round(sum(runs.map(run => run.seconds ?? 0)) / units * 100) / 100];
};
const ended = (runs: readonly RunFact[]) => runs.filter(run => run.seconds !== null);
export const intervalTruth: Truth = {
  facts: (at, state = {}) => {
    const { keys } = readAddress(at);
    // The chart and the ratio table do not read the picked subject. The chart does not read the picked days either.
    const drawn = intervalRuns(at, { without: state.without });
    const step = keys.get('subjectBasis') === 'day' ? (run: RunFact) => dayOf(run.at) : keys.has('subject') ? (run: RunFact) => run.id : (run: RunFact) => run.subject;
    return {
      tables: {
        runs: intervalRuns(at, state).map(runCells),
        'per-unit': group(ended(intervalRuns(at, { ...state, mark: undefined })), run => run.subject).map(([name, runs]) => ratioRow(name, runs)),
      },
      marks: group(drawn, step).map(([name, runs]): Mark => ['value', name, sum(runs.map(run => run.quantity))]),
    };
  },
  chartRows: at => intervalTruth.facts(at).marks.map(([, name, value]) => [name, value]),
  sources: (at, mark) => intervalRuns(at, { mark }).map(runCells),
  file: at => ({ head: ['실행', '대상', '시작', '수량', '걸린 시간'], rows: intervalRuns(at, {}).map(runCells) }),
  averageOfAverages: (at, days) => group(ended(intervalRuns(at, { days })), run => run.subject).map(([name, runs]) => {
    const daily = group(runs, run => dayOf(run.at)).map(([, day]) => Number(ratioRow(name, day)[2]));
    return [name, sum(runs.map(run => run.quantity)), Math.round(mean(daily) * 100) / 100];
  }),
};

// shared-resource: a link may name an event that does not exist, and an event may have no link.
const { events, links } = generateSyntheticDataset('shared-resource', 'abilities').tables;
const USES = events.map(event => ({ id: event.eventId, resource: event.resourceKey, at: event.startAt.slice(0, 19), objects: links.filter(link => link.eventId === event.eventId).map(link => link.objectKey) }));
function resourceUses(at: string, { mark, days, without }: State) {
  const { keys, inPeriod } = readAddress(at);
  const resource = keys.get('resource');
  return USES.filter(use => inPeriod(use.at) && within(use.at, days) && (!without || use.objects.some(object => object !== without))
    && (!resource || use.resource === resource) && (!mark || use.resource === mark));
}
const useCells = (use: typeof USES[number]): Row => [use.id, use.resource, use.at, use.objects.length];
export const resourceTruth: Truth = {
  facts: (at, state = {}) => {
    const { keys } = readAddress(at);
    const drawn = resourceUses(at, { without: state.without });
    const counted = keys.get('resourceBasis') === 'day' ? group(drawn, use => dayOf(use.at)) : group(drawn, use => use.resource);
    return {
      tables: { events: resourceUses(at, state).map(useCells) },
      marks: keys.has('resource') && !keys.has('resourceBasis') ? drawn.map((use): Mark => ['value', use.id, use.objects.length]) : counted.map(([name, uses]): Mark => ['value', name, uses.length]),
    };
  },
  chartRows: at => resourceTruth.facts(at).marks.map(([, name, value]) => [name, value]),
  sources: (at, mark) => resourceUses(at, { mark }).map(useCells),
  file: at => ({ head: ['사용', '자원', '시작', '물건 수'], rows: resourceUses(at, {}).map(useCells) }),
};

// HW Time: every average on its screens is a mean of single runs, so the raw rows are the runs its mock server hands out.
// Its table of Module totals has gaps the runs do not show, so that one is read from the server's own rows.
const ETCH = EQUIPMENT.filter(item => item.site === 'MEM' && item.room === 'ETCH');
const TYPES = {
  PM: { modules: ['PM1', 'PM2', 'PM3', 'PM4'], motions: ['Chuck', 'Dechuck', 'Pump', 'Vent', 'Transfer'] },
  TR: { modules: ['TR1', 'TR2'], motions: ['Pick', 'Place', 'Rotate', 'Extend'] },
  LK: { modules: ['LK1', 'LK2'], motions: ['Pump', 'Vent', 'DoorOpen', 'DoorClose'] },
};
const { modules: MODULES, motions: MOTIONS } = TYPES.PM;
type HwRun = { equipmentId: string; at: string; seconds: number; motions: Record<string, { value: number | null }> };
function askServer(id: string, at: string, params: object): unknown {
  const endpoint = MOCK_ENDPOINTS.find(({ spec }) => spec.id === id);
  if (!endpoint) throw new Error(`no mock endpoint ${id}`);
  const { from, to } = readAddress(at);
  return endpoint.handle({ equipment: ETCH, context: { ...emptyGlobal, scopeId: 'MEM', roomNames: ['ETCH'], from, to }, params: { moduleType: Object.entries(TYPES).find(([, { modules }]) => modules.includes((params as { drillModule?: string }).drillModule ?? ''))?.[0] ?? 'PM', ...params }, actor: 'engineer' } as never);
}
const answers = new Map<string, readonly HwRun[]>();
/** Every run of a Module. Each run holds the seconds of all its Motions; `seconds` is the one of `motion`. */
function hwRuns(at: string, module: string, motion = 'Pump'): readonly HwRun[] {
  const { from, to } = readAddress(at);
  const key = [from, to, module, motion].join();
  const known = answers.get(key) ?? (askServer('hwTime.runs', at, { drillModule: module, drillMotion: motion }) as { points: HwRun[] }).points;
  answers.set(key, known);
  return known;
}
const secondsOf = (runs: readonly HwRun[], motion: string) => runs.every(run => typeof run.motions[motion]?.value === 'number') ? mean(runs.map(run => run.motions[motion]?.value ?? 0)) : null;
const moduleSeconds = (runs: readonly HwRun[], motions = MOTIONS) => sum(motions.map(motion => secondsOf(runs, motion) ?? 0));
const place = (at: string) => {
  const { keys } = readAddress(at);
  return { type: keys.get('moduleType'), motion: keys.get('drillMotion'), module: keys.get('drillModule'), byDay: keys.get('motionBasis') === 'day' };
};
/** Equipment, run count, average and its distance from the average of the whole period, longest average first. */
function equipmentRows(at: string, { mark, days }: State, average = (runs: readonly HwRun[]) => mean(runs.map(run => run.seconds))): Row[] {
  const { module, motion } = place(at);
  return group(hwRuns(at, module ?? '', motion ?? ''), run => run.equipmentId).filter(([id]) => !mark || id === mark).map(([id, runs]) => {
    const picked = runs.filter(run => within(run.at, days));
    return { id, count: picked.length, seconds: average(picked), whole: mean(runs.map(run => run.seconds)) };
  }).sort((a, b) => b.seconds - a.seconds).map(({ id, count, seconds, whole }) => [id, count, onScreen(seconds), (seconds - whole).toFixed(3)]);
}
function hwMarks(at: string, without?: string): Mark[] {
  const { type, motion, module, byDay } = place(at);
  // Without a type: each type as the average of its Modules.
  if (!type) return Object.entries(TYPES).flatMap(([name, { modules, motions }]) => ETCH.map(({ equipmentId }): Mark =>
    [name, equipmentId, mean(modules.map(id => moduleSeconds(hwRuns(at, id, motions[0]).filter(run => run.equipmentId === equipmentId), motions)))]));
  if (motion && module) return group(hwRuns(at, module, motion), run => run.equipmentId)
    .flatMap(([id, runs]) => group(runs, run => dayOf(run.at)).map(([day, daily]): Mark => [id, day.slice(5), mean(daily.map(run => run.seconds))]));
  if (motion && byDay) return group(MODULES.flatMap(name => hwRuns(at, name, motion)), run => `${run.equipmentId} · ${dayOf(run.at)}`)
    .map(([cell, runs]) => ['', cell, mean(runs.map(run => run.seconds))]);
  const shown = MODULES.filter(name => name !== without);
  return (motion ? [motion] : MOTIONS).flatMap(name => ETCH.flatMap(({ equipmentId }) => shown.map((id): Mark =>
    [name, `${equipmentId} · ${id}`, secondsOf(hwRuns(at, id).filter(run => run.equipmentId === equipmentId), name)])));
}
const TOTALS = [...MODULES.map(module => `${module} (초)`), '합계 (초)'];
type TotalRow = { equipmentId: string; values: Record<string, number | null>; total: number | null };
const totalRows = (at: string, write: (value: number) => string, only?: string): Row[] => (askServer('hwTime.exportRows', at, { ids: null, sorting: [] }) as TotalRow[]).filter(row => !only || row.equipmentId === only)
  .map(row => [row.equipmentId, ...[...MODULES.map(module => row.values[module] ?? null), row.total].map(value => value === null ? '미측정' : write(value))]);
export const hwTruth: Truth = {
  facts: (at, state = {}) => ({ tables: place(at).module ? { 'motion-equipment': equipmentRows(at, state) } : {} as Facts['tables'], marks: hwMarks(at, state.without) }),
  chartRows: at => [...equipmentRows(at, {})].sort(([a], [b]) => String(a) < String(b) ? -1 : 1).map(([id, , seconds]) => [id ?? '', seconds ?? '']),
  sources: (at, mark) => ['H1', 'H2', 'H3', 'H4'].map(item => [mark, item, equipmentRows(at, { mark })[0]?.[2] ?? '']),
  file: at => ({ head: ['EquipmentID', ...TOTALS], rows: totalRows(at, inFile) }),
  averageOfAverages: (at, days) => equipmentRows(at, { days }, runs => mean(group(runs, run => dayOf(run.at)).map(([, daily]) => mean(daily.map(run => run.seconds))))),
  peers: (at, mark) => {
    const { module, motion } = place(at);
    const seconds = (mine: boolean) => hwRuns(at, module ?? '', motion ?? '').filter(run => (run.equipmentId === mark) === mine).map(run => run.seconds).sort((a, b) => a - b);
    return { picked: seconds(true), others: seconds(false) };
  },
  panelRows: (at, only) => totalRows(at, onScreen, only),
  detail: (at, row) => MODULES.map((module, index) => `${module}${String(totalRows(at, onScreen, row)[0]?.[index + 1])}`),
  made: (at, kind) => group(hwRuns(at, place(at).module ?? ''), run => run.equipmentId).flatMap(([id, runs]): Mark[] => kind === 'bar'
    ? [['moduleSeconds', id, moduleSeconds(runs)]]
    : group(runs, run => dayOf(run.at)).map(([day, daily]) => [id, day, moduleSeconds(daily)])),
  ordered: at => {
    const total = (equipmentId: string, module?: string) => sum((module ? [module] : MODULES).map(name => moduleSeconds(hwRuns(at, name).filter(run => run.equipmentId === equipmentId))));
    const rank = new Map(ETCH.flatMap(({ equipmentId }) => MODULES.map(module => ({ equipmentId, module })))
      .sort((a, b) => total(b.equipmentId) - total(a.equipmentId) || total(b.equipmentId, b.module) - total(a.equipmentId, a.module))
      .map(({ equipmentId, module }, index) => [`${equipmentId} · ${module}`, index]));
    return MOTIONS.flatMap(motion => hwMarks(at).filter(([series]) => series === motion).sort(([, a], [, b]) => (rank.get(a) ?? 0) - (rank.get(b) ?? 0)));
  },
};
