/** The expected values of the three subjects, worked out from raw rows. See `Truth` in `subject.ts`. */
import { EQUIPMENT } from '@ap/mock-server';
import { generateSyntheticDataset } from '@ap/server-conformance/datasets';
import type { Said, Saying } from './screen';
import type { Counts, Drawn, Facts, Mark, Row, State, Truth } from './subject';

const group = <T>(rows: readonly T[], key: (row: T) => string): [string, T[]][] =>
  [...new Set(rows.map(key))].sort().map(name => [name, rows.filter(row => key(row) === name)]);
const sum = (values: readonly number[]) => values.reduce((total, value) => total + value, 0);
const mean = (values: readonly number[]) => sum(values) / values.length;
/** Two decimals as a screen writes them. An exported file rounds by the same rule: 104.395 is 104.40 in both (#4570). */
const onScreen = new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2, useGrouping: false }).format;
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
const RUN_HEAD = ['실행', '대상', '시작', '수량', '걸린 시간'];
/** A chart with what its picture has to say. A unit stands once: on the value axis that measures it, or on the unit line of a picture without one. */
const saying = <T extends Drawn | Counts>(says: Said, fact: T): Saying<T> => ({ ...fact, says });
/** What a sample's chart as a table says. */
const asRows = ({ marks }: Drawn, value: string) => ({ head: ['구간', value], rows: marks.map(([, name, number]): Row => [name, number]) });
/** A sample's charts with the marks of `panel` from the largest value down. Equal ones keep the order of their names. */
const largestFirst = (charts: Facts['charts'], panel: string): Facts['charts'] => Object.fromEntries(Object.entries(charts)
  .map(([id, drawn]) => [id, id === panel ? { ...drawn, marks: [...drawn.marks].sort(([, , a], [, , b]) => (b ?? 0) - (a ?? 0)) } : drawn]));
/** A made chart over a sample: one bar per part, or one line per part with every day, 0 where the part has nothing. */
const madeOf = <T extends { at: string }>(kind: 'bar' | 'line', rows: readonly T[], part: (row: T) => string, value: (rows: readonly T[]) => number, measure: string): Drawn => saying({ y: 'ea' }, {
  type: kind, marks: group(rows, part).flatMap(([name, own]): Mark[] => kind === 'bar' ? [[measure, name, value(own)]]
    : group(rows, row => dayOf(row.at)).map(([day]) => [name, day, value(own.filter(row => dayOf(row.at) === day))])),
});
const ended = (runs: readonly RunFact[]) => runs.filter(run => run.seconds !== null);
export const intervalTruth: Truth = {
  facts: (at, state = {}) => {
    const { keys } = readAddress(at);
    // The chart and the ratio table do not read the picked subject. The chart does not read the picked days either.
    const drawn = intervalRuns(at, { without: state.without });
    const line = (by: (run: RunFact) => string): Drawn => saying({ y: 'ea' }, { type: 'line', marks: group(drawn, by).map(([name, runs]): Mark => ['수량', name, sum(runs.map(run => run.quantity))]) });
    const step = keys.get('subjectBasis') === 'day' ? (run: RunFact) => dayOf(run.at) : keys.has('subject') ? (run: RunFact) => run.id : (run: RunFact) => run.subject;
    return {
      tables: {
        runs: { head: RUN_HEAD, rows: intervalRuns(at, state).map(runCells), paged: true },
        'per-unit': { head: ['대상', '끝난 수량', '개당 시간'], rows: group(ended(intervalRuns(at, { ...state, mark: undefined })), run => run.subject).map(([name, runs]) => ratioRow(name, runs)), paged: true },
      },
      charts: { 'by-subject': line(step), 'by-day': line(run => dayOf(run.at)) },
    };
  },
  chartRows: at => asRows(intervalTruth.facts(at).charts['by-subject'] as Drawn, '수량 (ea)'),
  sources: (at, mark) => intervalTruth.sheet(at, mark),
  sheet: (at, mark) => ({ head: RUN_HEAD, rows: intervalRuns(at, { mark }).map(runCells), paged: true }),
  file: at => intervalTruth.sheet(at),
  made: (at, kind) => madeOf(kind, intervalRuns(at, {}), run => run.subject, runs => sum(runs.map(run => run.quantity)), '수량'),
  ordered: at => largestFirst(intervalTruth.facts(at).charts, 'by-subject'),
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
const USE_HEAD = ['사용', '자원', '시작', '물건 수'];
export const resourceTruth: Truth = {
  facts: (at, state = {}) => {
    const { keys } = readAddress(at);
    const drawn = resourceUses(at, { without: state.without });
    const counted = (by: (use: typeof USES[number]) => string) => group(drawn, by).map(([name, uses]): Mark => ['사용 건수', name, uses.length]);
    const days = counted(use => dayOf(use.at));
    const parts = () => keys.has('resource') ? drawn.map((use): Mark => ['물건 수', use.id, use.objects.length]) : counted(use => use.resource);
    return {
      tables: { events: { head: USE_HEAD, rows: resourceUses(at, state).map(useCells), paged: true } },
      charts: { 'by-resource': saying({ y: 'ea' }, { type: 'line', marks: keys.get('resourceBasis') === 'day' ? days : parts() }), 'by-day': saying({ y: 'ea' }, { type: 'line', marks: days }) },
    };
  },
  chartRows: at => asRows(resourceTruth.facts(at).charts['by-resource'] as Drawn, '사용 건수 (ea)'),
  sources: (at, mark) => resourceTruth.sheet(at, mark),
  sheet: (at, mark) => ({ head: USE_HEAD, rows: resourceUses(at, { mark }).map(useCells), paged: true }),
  file: at => resourceTruth.sheet(at),
  made: (at, kind) => madeOf(kind, resourceUses(at, {}), use => use.resource, uses => uses.length, '사용 건수'),
  ordered: at => largestFirst(resourceTruth.facts(at).charts, 'by-resource'),
};

// HW Time: every average on its screens is a mean of single runs. The runs come from the published rule of the synthetic data, worked out
// here again.
const MEM = EQUIPMENT.filter(item => item.site === 'MEM');
const ETCH = MEM.flatMap(({ equipmentId, room }, index) => room === 'ETCH' ? [{ id: equipmentId, n: index + 1 }] : []);
const TYPES = {
  PM: { modules: ['PM1', 'PM2', 'PM3', 'PM4'], motions: ['Chuck', 'Dechuck', 'Pump', 'Vent', 'Transfer'] },
  TR: { modules: ['TR1', 'TR2'], motions: ['Pick', 'Place', 'Rotate', 'Extend'] },
  LK: { modules: ['LK1', 'LK2'], motions: ['Pump', 'Vent', 'DoorOpen', 'DoorClose'] },
};
function seededUnit(seed: number): number {
  let hash = Math.imul(seed ^ (seed >>> 16), 0x85ebca6b);
  hash = Math.imul(hash ^ (hash >>> 13), 0xc2b2ae35);
  return ((hash ^ (hash >>> 16)) >>> 0) / 0x100000000;
}
function lkCycleSeconds(n: number, place: number, m: number, phase: number): number {
  const lower = 2.4 + m * 0.35;
  const upper = lower + 1.6;
  const jitter = ((n * 7 + place * 11 + m * 3 + phase * 5) % 17) / 100;
  if (phase === RUNS_EACH - 1 && n % 12 === 0) return upper + 2 + jitter;
  const tailCounts = [3, 2, 1, 1, 2, 1, 1, 1];
  const tailEq = m === 0 ? [3, 10, 16] : [10, 16, 22];
  if (tailEq.slice(0, tailCounts[(place * 4 + m) % 8] ?? 0).includes(n)) return upper + 0.25 + jitter;
  if (n === 6) return phase < 2 ? lower + 0.1 + jitter : lower - 0.25 - jitter;
  if (phase === 0 && n % 2 === 0) return upper + 0.5 + jitter;
  if (phase === 1 && n % 2 === 0) return lower - 0.5 - jitter;
  const seed = ((n * 2 + place) * 4 + m) * RUNS_EACH + phase;
  let spread = 0;
  for (let i = 0; i < 6; i++) spread += seededUnit(seed * 6 + i);
  const eqOffset = ((n - 1) % 5 - 2) * 0.07;
  const modOffset = (place - 0.5) * 0.06;
  const centre = n === 5 || n === 18 ? 0.88 : 0.48;
  const pos = centre + eqOffset + modOffset + (spread - 3) * 0.24;
  return lower + (upper - lower) * Math.max(0.04, Math.min(0.96, pos));
}
type Type = keyof typeof TYPES;
const { modules: MODULES, motions: MOTIONS } = TYPES.PM;
/** Reviewed by hand: PM4 has no Vent, and these PM3 totals hold a part that was not measured. */
const UNMEASURED = ['ETCH0125', 'ETCH0128', 'ETCH0136', 'ETCH0137', 'ETCH0142'];
const motionsOf = (type: Type, module: string) => TYPES[type].motions.filter(motion => module !== 'PM4' || motion !== 'Vent');
const RUNS_EACH = 24;
const CYCLE_INTERVAL_MS = 7 * 3_600_000;
const CYCLE_ANCHOR_MS = Date.parse('2026-09-19T12:30:00Z');
type HwRun = { id: string; at: string; seconds: Readonly<Record<string, number>> };
const known = new Map<string, readonly HwRun[]>();
/** Every run of a Module, each with the seconds of all its Motions. */
function hwRuns(at: string, module: string): readonly HwRun[] {
  const { from, to } = readAddress(at);
  const key = [from, to, module].join();
  const runs = known.get(key) ?? observedRuns(from, to, module);
  known.set(key, runs);
  return runs;
}
function observedRuns(from: string, to: string, module: string): HwRun[] {
  const type: Type = module.startsWith('PM') ? 'PM' : module.startsWith('TR') ? 'TR' : 'LK';
  const place = TYPES[type].modules.indexOf(module);
  const [start, end] = [Date.parse(`${from}Z`), Date.parse(`${to}Z`)];
  const first = Math.ceil((start - CYCLE_ANCHOR_MS) / CYCLE_INTERVAL_MS);
  const stop = Math.ceil((end - CYCLE_ANCHOR_MS) / CYCLE_INTERVAL_MS);
  const indices = Array.from({ length: Math.max(0, stop - first) }, (_, i) => first + i);
  return ETCH.flatMap(({ id, n }) => indices.map(index => {
    const phase = ((index % RUNS_EACH) + RUNS_EACH) % RUNS_EACH;
    return {
      id, at: new Date(CYCLE_ANCHOR_MS + index * CYCLE_INTERVAL_MS).toISOString().slice(0, 19),
      seconds: Object.fromEntries(motionsOf(type, module).map(motion => {
        const m = TYPES[type].motions.indexOf(motion);
        return [motion, type === 'LK' ? lkCycleSeconds(n, place, m, phase) : 2 + place * 0.7 + m * 0.5 + n * 0.08 + ((n * 7 + place * 11 + m * 3 + phase * 5) % 17) / 100];
      })),
    };
  }));
}
const average = (runs: readonly HwRun[], motion: string) => mean(runs.map(run => run.seconds[motion] ?? NaN));
const dayAverage = (runs: readonly HwRun[], motion: string) => sum(group(runs, run => dayOf(run.at)).map(([, daily]) => sum(daily.map(run => run.seconds[motion] ?? NaN)))) / runs.length;
const moduleSeconds = (runs: readonly HwRun[]) => sum(Object.keys(runs[0]?.seconds ?? {}).map(motion => average(runs, motion)));
const place = (at: string) => {
  const { keys } = readAddress(at);
  return { type: keys.get('moduleType'), motion: keys.get('drillMotion') ?? '', module: keys.get('drillModule') ?? '', byDay: keys.get('motionBasis') === 'day' };
};
/** Equipment, run count, average and its distance from the average of the whole period, longest average first. */
function equipmentRows(at: string, { mark, days }: State, secondsOf = dayAverage) {
  const { module, motion } = place(at);
  return group(hwRuns(at, module), run => run.id).filter(([id]) => !mark || id === mark).map(([id, runs]) => {
    const picked = runs.filter(run => within(run.at, days));
    return { id, count: picked.length, seconds: secondsOf(picked, motion), whole: dayAverage(runs, motion) };
  }).sort((a, b) => b.seconds - a.seconds);
}
type EquipmentRow = ReturnType<typeof equipmentRows>[number];
const equipmentCells = ({ id, count, seconds, whole }: EquipmentRow): Row => [id, count, onScreen(seconds), (seconds - whole).toFixed(3)];
/** The main chart of an address: its panel and what it draws. */
function mainChart(at: string, without?: string): [panel: string, chart: Drawn] {
  const { type, motion, module, byDay } = place(at);
  const own = (name: string, id: string) => hwRuns(at, name).filter(run => run.id === id);
  // Without a type: each type as the average of its Modules.
  if (!type) return ['current', saying({ x: '초' }, { type: 'bar', marks: Object.entries(TYPES).flatMap(([name, { modules }]) => ETCH.map(({ id }): Mark => [name, id, mean(modules.map(item => moduleSeconds(own(item, id))))])) })];
  if (motion && module) return ['default-trend', saying({ y: '초' }, { type: 'line', marks: group(hwRuns(at, module), run => run.id)
    .flatMap(([id, runs]) => group(runs, run => dayOf(run.at)).map(([day, daily]): Mark => [id, day.slice(5), average(daily, motion)])) })];
  // A heat map of days: the engine draws its cells as a scatter. It has no value axis, so its unit line says the unit.
  if (motion && byDay) return ['current', saying({ line: '단위: 초' }, { type: 'scatter', marks: group(MODULES.flatMap(name => hwRuns(at, name)), run => `${run.id} · ${dayOf(run.at)}`).map(([cell, runs]): Mark => ['', cell, average(runs, motion)]) })];
  return ['current', saying({ x: '초' }, { type: 'bar', marks: (motion ? [motion] : MOTIONS).flatMap(name => ETCH.flatMap(({ id }) => MODULES.filter(item => item !== without).map((item): Mark =>
    [motion ? `(${name})` : name, `${id} · ${item}`, motionsOf('PM', item).includes(name) ? average(own(item, id), name) : null]))) })];
}
/** The totals of one equipment: each Module holds four parts with the same averages. */
function totals(at: string, id: string) {
  const parts = MODULES.map(module => module === 'PM3' && UNMEASURED.includes(id) ? null
    : sum(['H1', 'H2', 'H3', 'H4'].flatMap(() => motionsOf('PM', module).map(motion => average(hwRuns(at, module).filter(run => run.id === id), motion)))));
  return [...parts, parts.includes(null) ? null : sum(parts.map(part => part ?? 0))];
}
const TOTAL_HEAD = [...MODULES.map(module => `${module} (초)`), '합계 (초)'];
const totalRows = (at: string, only?: string): Row[] => ETCH.filter(({ id }) => !only || id === only)
  .map(({ id }) => [id, ...totals(at, id).map(value => value === null ? '미측정' : onScreen(value))]);
const UNJUDGED = 'Recipe 미구분 — 판정 불가';
export const hwTruth: Truth = {
  facts: (at, state = {}): Facts => {
    const { module, motion } = place(at);
    const rows = module ? equipmentRows(at, state) : [];
    const [panel, chart] = mainChart(at, state.without);
    if (!module) return { tables: {}, charts: { [panel]: chart } };
    return {
      tables: { 'motion-equipment': { head: ['설비', '건수', '평균 (초)', '전체 대비 (초)'], rows: rows.map(equipmentCells) } },
      // The averages as bars are behind the step chart when a mark is picked there, and in front when days are.
      charts: { [panel]: chart, ...(state.days && { 'motion-breakdown': saying({ x: '초' }, { type: 'bar', marks: rows.map(({ id, seconds }): Mark => ['(평균)', id, seconds]) }) }) },
      counts: { 'motion-distribution': saying({ x: '회차별 (초)', y: '개수' }, { name: '개수', values: hwRuns(at, module).filter(run => within(run.at, state.days) && (!state.mark || run.id === state.mark)).map(run => run.seconds[motion] ?? NaN) }) },
    };
  },
  chartRows: at => ({ head: ['구간', `${place(at).motion} (초)`, '합계 (초)'], rows: ETCH.map(({ id }) => { const [row] = equipmentRows(at, { mark: id }, average); const seconds = onScreen(row?.seconds ?? NaN); return [id, seconds, seconds]; }) }),
  sources: (at, mark) => ({ head: ['EquipmentID', '하위 항목', `${place(at).motion} (초)`, '합계 (초)'], paged: true,
    rows: ['H1', 'H2', 'H3', 'H4'].flatMap(item => equipmentRows(at, { mark }, average).map(({ seconds }): Row => [mark, item, onScreen(seconds), onScreen(seconds)])) }),
  sheet: (at, mark) => ({ head: ['EquipmentID', ...TOTAL_HEAD], rows: totalRows(at, mark), paged: true }),
  file: at => ({ head: ['EquipmentID', ...TOTAL_HEAD.slice(0, -1), '판정', '합계 (초)'], rows: totalRows(at).map(row => [...row.slice(0, -1), UNJUDGED, row.at(-1) ?? null]) }),
  averageOfAverages: (at, days) => equipmentRows(at, { days }, (runs, motion) => mean(group(runs, run => dayOf(run.at)).map(([, daily]) => average(daily, motion)))).map(equipmentCells),
  peers: (at, mark) => {
    const { module, motion } = place(at);
    const runs = hwRuns(at, module);
    const own = average(runs.filter(run => run.id === mark), motion);
    // Each axis names what it measures. The equipment across has no unit.
    return saying({ x: '설비', y: '실행 시간 (초)' }, { type: 'scatter', lines: [[`선택값 ${onScreen(own)} 초`, 'y', own]], marks: [...runs.filter(run => run.id === mark), ...runs.filter(run => run.id !== mark)]
      .map((run): Mark => [run.id === mark ? '선택 설비의 실행' : '다른 설비의 실행', run.id, Number((run.seconds[motion] ?? NaN).toFixed(6))]) });
  },
  detail: (at, id) => {
    const parts = totals(at, id);
    const whole = parts.pop() ?? NaN;
    const days = group(hwRuns(at, 'PM1'), run => dayOf(run.at)).map(([day]) => day);
    const seed = (ETCH.find(item => item.id === id)?.n ?? NaN) * 4;
    // The published rule of the days: each of the four parts of the equipment varies on its own, and the last day is the total.
    const onDay = (left: number) => left === 0 ? whole : sum([0, 1, 2, 3].map(part => whole / 4 * (1 + (((seed + part) * 37 + (7 - left) * 53) % 301 - 150) / 1000)));
    return { lists: MODULES.map((module, index) => `${module}${onScreen(parts[index] ?? NaN)} 초`), charts: [
      saying({ x: '초' }, { type: 'bar', marks: MODULES.map((module, index): Mark => [`(${module})`, id, parts[index] ?? null]) }),
      saying({ y: '초' }, { type: 'line', marks: days.map((day, index): Mark => [id, day, onDay(days.length - 1 - index)]) }),
    ] };
  },
  made: (at, kind) => saying({ y: '초' }, { type: kind, marks: group(hwRuns(at, place(at).module), run => run.id).flatMap(([id, runs]): Mark[] => kind === 'bar'
    ? [['Module 평균 동작시간', id, moduleSeconds(runs)]]
    : group(runs, run => dayOf(run.at)).map(([day, daily]): Mark => [id, day, moduleSeconds(daily)])) }),
  ordered: at => {
    const total = (id: string, module?: string) => sum((module ? [module] : MODULES).map(name => moduleSeconds(hwRuns(at, name).filter(run => run.id === id))));
    const rank = new Map(ETCH.flatMap(({ id }) => MODULES.map(module => ({ id, module })))
      .sort((a, b) => total(b.id) - total(a.id) || total(b.id, b.module) - total(a.id, a.module)).map(({ id, module }, index) => [`${id} · ${module}`, index]));
    const [panel, chart] = mainChart(at);
    return { [panel]: { ...chart, marks: MOTIONS.flatMap(motion => chart.marks.filter(([series]) => series === motion).sort(([, a], [, b]) => (rank.get(a) ?? 0) - (rank.get(b) ?? 0))) } };
  },
};
