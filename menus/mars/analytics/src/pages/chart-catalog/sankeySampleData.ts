import type { SankeyPath, SankeySpec, SankeyVisit } from '@ap/components';
import type { ANALYTICS_SANKEY } from './sankeyMessages';

/** Synthetic data with invented neutral names; no equipment data. */
export type SankeySampleId = 'visit' | 'hub' | 'rework' | 'time' | 'layers' | 'cycle';
type Name = keyof typeof ANALYTICS_SANKEY;
type Item = { id: Name; color?: SankeySpec['items'][number]['color'] };
type Input = Pick<SankeySpec, 'maxSteps'> & ({ paths: SankeyPath[] } | { totals: { from: string; to: string; value: number }[] });
export type SankeySample = { title: Name; unit: Name; items: Item[]; input: Input; parts?: boolean };

/** What every unit passes is the calmest mark; the items that differ take the series colours in order. A sixth joins the remainder colour, as an overflow group of a scatter does. */
/* eslint-disable shadcn/no-raw-colors -- theme token names for the chart spec, not classes */
const NEUTRAL = 'accent-neutral';
const SIXTH = 'chart-remainder';
/* eslint-enable shadcn/no-raw-colors */

const path = (value: number, ...steps: Name[]): SankeyPath => ({ value, steps });
const move = (from: Name, to: Name, value: number) => ({ from, to, value });

/** Slots each invented module has, in the order units fill them. `hall` has more than the chart names. */
const SLOTS: Partial<Record<Name, number>> = { garam: 4, nari: 4, daon: 3, hall: 11 };
const ROUTES: [number, ...Name[]][] = [
  [186, 'load', 'hall', 'garam', 'hall', 'daon', 'unload'], [142, 'load', 'hall', 'nari', 'hall', 'daon', 'unload'],
  [58, 'load', 'hall', 'garam', 'hall', 'nari', 'hall', 'daon', 'unload'], [47, 'load', 'garam', 'hall', 'daon', 'unload'],
  [31, 'load', 'hall', 'nari', 'hall', 'garam', 'hall', 'daon', 'unload'], [22, 'load', 'hall', 'garam', 'hall', 'garam', 'hall', 'daon', 'unload'],
  [14, 'load', 'hall', 'nari', 'hall', 'hold'],
];
/** Deals the units of each route to slots with a fixed pattern: earlier slots get more, and one unit in 29 has no slot recorded. */
function dealt(): SankeyPath[] {
  const paths = new Map<string, SankeyPath>();
  ROUTES.forEach(([units, ...route], r) => {
    for (let unit = 0; unit < units; unit += 1) {
      const steps = route.map((item, at): SankeyVisit => {
        const slots = SLOTS[item];
        const turn = unit * 7 + r * 3 + at * 5;
        if (!slots || turn % 29 === 0) return item;
        return { item, part: String(Math.floor((turn % 97 / 97) ** 1.4 * slots) + 1) };
      });
      const key = JSON.stringify(steps);
      paths.set(key, { steps, value: (paths.get(key)?.value ?? 0) + 1 });
    }
  });
  return [...paths.values()];
}

export const SANKEY_SAMPLES: Record<SankeySampleId, SankeySample> = {
  /** Which modules units visit, in order, each visit naming its slot. */
  visit: {
    title: 'visitTitle', unit: 'units', parts: true, input: { paths: dealt(), maxSteps: 8 },
    items: [
      { id: 'load', color: NEUTRAL }, { id: 'hall', color: NEUTRAL }, { id: 'garam', color: 'chart-series-1' }, { id: 'nari', color: 'chart-series-2' },
      { id: 'daon', color: 'chart-series-3' }, { id: 'unload', color: NEUTRAL }, { id: 'hold', color: 'chart-series-4' },
    ],
  },
  /** Units cross one shared item between almost every step, 7 to 12 steps long. */
  hub: {
    title: 'hubTitle', unit: 'cases',
    items: [
      { id: 'hall', color: NEUTRAL }, { id: 'garam', color: 'chart-series-1' }, { id: 'nuri', color: 'chart-series-2' }, { id: 'daon', color: 'chart-series-3' },
      { id: 'raon', color: 'chart-series-4' }, { id: 'maru', color: 'chart-series-5' }, { id: 'bada', color: SIXTH },
    ],
    input: { paths: [
      path(42, 'garam', 'hall', 'nuri', 'hall', 'daon', 'hall', 'raon', 'hall', 'maru'),
      path(31, 'nuri', 'hall', 'daon', 'hall', 'garam', 'hall', 'maru', 'hall', 'raon', 'hall', 'bada'),
      path(24, 'garam', 'hall', 'daon', 'hall', 'nuri', 'hall', 'raon'),
      path(19, 'daon', 'hall', 'raon', 'hall', 'garam', 'hall', 'nuri', 'hall', 'maru', 'hall', 'daon'),
      path(17, 'garam', 'hall', 'nuri', 'hall', 'garam', 'hall', 'daon', 'hall'),
      path(14, 'raon', 'hall', 'maru', 'hall', 'nuri', 'hall', 'garam', 'hall', 'daon'),
      path(12, 'nuri', 'hall', 'garam', 'daon', 'hall', 'raon', 'hall', 'maru'),
      path(11, 'daon', 'hall', 'garam', 'hall', 'maru', 'hall', 'bada', 'hall'),
      path(9, 'maru', 'hall', 'raon', 'hall', 'daon', 'hall', 'nuri'),
      path(8, 'garam', 'hall', 'bada', 'hall', 'raon', 'hall', 'daon', 'hall', 'nuri', 'hall'),
      path(4, 'bada', 'hall', 'garam', 'hall', 'nuri', 'hall', 'maru', 'hall'),
    ] },
  },
  /** Two returns to earlier items and units that drop out. */
  rework: {
    title: 'reworkTitle', unit: 'cases',
    items: [
      { id: 'receive', color: 'chart-series-1' }, { id: 'make', color: 'chart-series-2' }, { id: 'inspect', color: 'chart-series-3' },
      { id: 'repair', color: 'chart-series-4' }, { id: 'ship', color: 'chart-series-5' }, { id: 'scrap', color: SIXTH },
    ],
    input: { paths: [
      path(610, 'receive', 'make', 'inspect', 'ship'), path(180, 'receive', 'make', 'inspect', 'make', 'inspect', 'ship'),
      path(95, 'receive', 'make', 'inspect', 'repair', 'inspect', 'ship'), path(48, 'receive', 'make', 'inspect', 'scrap'),
      path(32, 'receive', 'make', 'inspect', 'make', 'inspect', 'repair', 'inspect', 'ship'), path(35, 'receive', 'make'),
    ] },
  },
  /** One total split level by level, with several small amounts at the end. */
  time: {
    title: 'timeTitle', unit: 'hours',
    items: [
      { id: 'total', color: NEUTRAL }, { id: 'run', color: 'chart-series-1' }, { id: 'wait', color: 'chart-series-2' }, { id: 'loss', color: 'chart-series-3' },
      { id: 'work', color: 'chart-series-1' }, { id: 'carry', color: 'chart-series-1' },
      { id: 'waitMaterial', color: 'chart-series-2' }, { id: 'waitPerson', color: 'chart-series-2' }, { id: 'waitPart', color: 'chart-series-2' },
      { id: 'fault', color: 'chart-series-3' }, { id: 'setup', color: 'chart-series-3' }, { id: 'link', color: 'chart-series-3' },
      { id: 'consumable', color: 'chart-series-3' }, { id: 'clean', color: 'chart-series-3' }, { id: 'recheck', color: 'chart-series-3' },
    ],
    input: { paths: [
      path(420, 'total', 'run', 'work'), path(140, 'total', 'run', 'carry'),
      path(110, 'total', 'wait', 'waitMaterial'), path(70, 'total', 'wait', 'waitPerson'), path(45, 'total', 'wait', 'waitPart'),
      path(100, 'total', 'loss', 'fault'), path(65, 'total', 'loss', 'setup'),
      path(18, 'total', 'loss', 'link'), path(14, 'total', 'loss', 'consumable'), path(10, 'total', 'loss', 'clean'), path(8, 'total', 'loss', 'recheck'),
    ] },
  },
  /** From-to totals whose order is lost but has no cycle. */
  layers: {
    title: 'layersTitle', unit: 'cases', items: [{ id: 'receive' }, { id: 'garam' }, { id: 'nari' }, { id: 'inspect' }, { id: 'ship' }],
    input: { totals: [move('receive', 'garam', 320), move('receive', 'nari', 180), move('garam', 'nari', 60), move('garam', 'inspect', 250), move('nari', 'inspect', 235), move('inspect', 'ship', 460)] },
  },
  /** From-to totals with returns, one of them to the same item. */
  cycle: {
    title: 'cycleTitle', unit: 'cases', items: [{ id: 'hall', color: NEUTRAL }, { id: 'garam', color: 'chart-series-1' }, { id: 'nari', color: 'chart-series-2' }, { id: 'daon', color: 'chart-series-3' }],
    input: { totals: [move('hall', 'garam', 240), move('hall', 'nari', 190), move('hall', 'daon', 130), move('garam', 'hall', 225), move('nari', 'hall', 170), move('nari', 'nari', 45), move('daon', 'hall', 120), move('garam', 'daon', 20)] },
  },
};
export const SANKEY_SAMPLE_IDS = Object.keys(SANKEY_SAMPLES) as SankeySampleId[];
