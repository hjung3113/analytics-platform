import { describe, expect, it } from 'vitest';
import type { AnalysisSelection, PanelInstanceInput } from '@ap/contracts';
import { apply, panelSlots, settle, type PanelEvent, type PanelNow, type PanelSlotRules, type PanelState } from '../model';
import { project, readsPage, settingsOf, type ConnectionChoice, type PanelConnection, type SettingsFacts } from '../projection';
import { CASES, DAY, follow, FOREIGN, hold, instance, LIVE, PAGE, REGISTERED, RULES, STORE, type Menu, type SettingsCase } from './settingsTable';

const FACTS: SettingsFacts = { uses: panel => REGISTERED[panel]?.reads ?? {}, read: ({ key, shape }) => LIVE[key]?.shape === shape ? LIVE[key]! : null };
const settings = (rules: PanelSlotRules, state: PanelState, now: PanelNow, slot: string) => settingsOf(rules, state, now, slot, FACTS);
const at = ({ pins, ...more }: NonNullable<SettingsCase['now']> = {}): PanelNow => ({ owner: 'u1:1:MEM', depth: 3, query: 'q1', uses: Object.fromEntries(Object.entries(REGISTERED).map(([id, { reads = {} }]) => [id, reads])), page: { ...PAGE, ...(pins && { pins }) }, ...more });
const act = (rules: PanelSlotRules, state: PanelState | null, now: PanelNow, event: PanelEvent): PanelState => {
  const result = apply(rules, state, now, event);
  if ('refused' in result) throw new Error(`${event.kind} refused: ${result.refused}`);
  return settle(rules, result.state, now);
};
const reached = ({ menu, graph, add = [] }: SettingsCase, now: PanelNow) => add.reduce((state, panel) => act(RULES[menu], state, now, { kind: 'add', panel }),
  act(RULES[menu], null, now, { kind: 'open', outcome: graph ? { version: 1, instances: [...graph] } : null, viewId: 'A' }));

const valueOf = (value: AnalysisSelection) => value.shape === 'set' ? value.values.join() : `${value.from}–${value.to}`;
const CHOICES = ['filter', 'highlight', 'ignore', 'follow', 'hold'] as const satisfies readonly ConnectionChoice[];
/** A row as `settingsTable.ts` writes it. Every choice stores the same key and source, so they are read once. */
function line({ key, publisher, use, mode, held, to }: PanelConnection, stored: string | undefined): string {
  const inputs = Object.values(to).filter(input => input !== null), from = [...new Set([...inputs.map(input => input.from), ...(stored ? [stored] : [])])];
  expect([...new Set(inputs.map(input => input.key))]).toEqual(inputs.length ? [key] : []);
  const text = (input: PanelInstanceInput) => `${input.mode === 'hold' ? 'H' : 'F'}${input.use ? `/${input.use}` : ''}${input.mode === 'hold' ? `:${valueOf(input.value)}` : ''}`;
  return [`${from.join()} < ${publisher ?? '–'}`, `${use} ${mode}${held ? ` ${valueOf(held)}` : ''}`,
    CHOICES.flatMap(choice => { const input = to[choice]; return input === undefined ? [] : [`${choice}=${input ? text(input) : '–'}`]; }).join(' ')].join(' | ');
}

describe('the rows of the settings (#4493)', () => {
  it.each([...CASES, ...FOREIGN].map(entry => [entry.menu, entry.name, entry] as const))('%s: %s', (menu, _name, entry) => {
    const now = at(entry.now), found = settings(RULES[menu], reached(entry, now), now, entry.slot);
    expect((found?.connections ?? []).map(row => line(row, found?.panel.inputs.find(({ key }) => key === row.key)?.from))).toEqual(entry.rows);
  });

  it('a fixed role is the panel its slot draws, and a panel the user has is that panel', () => {
    const now = at({ depth: 4 }), state = act(RULES.drill, null, now, { kind: 'add', panel: 'table' });
    const sourceOf = (slot: string) => settings(RULES.drill, state, now, slot)?.panel.source;
    expect(sourceOf('current')).toEqual({ kind: 'declared', panel: 'bars' });
    expect(sourceOf('chart')).toEqual({ kind: 'declared', panel: 'trend' });
    expect(sourceOf('table')).toEqual({ kind: 'declared', panel: 'table' });
    // Once the user's chart publishes, the slot of the fixed role is no panel the model keeps.
    expect(settings(RULES.drill, act(RULES.drill, state, now, { kind: 'add', panel: 'bars' }), now, 'current')).toBeNull();
  });

  it('nothing to read: no hold is offered, and one that is there stays', () => {
    const now = at(), none: SettingsFacts = { ...FACTS, read: () => null };
    const state = act(RULES.drill, null, now, { kind: 'add', panel: 'table' });
    expect(settingsOf(RULES.drill, state, now, 'table', none)!.connections[0]!.to).not.toHaveProperty('hold');
    const held = act(RULES.drill, state, now, { kind: 'hold', slot: 'table', held: { store: LIVE.store! } });
    expect(settingsOf(RULES.drill, held, now, 'table', none)!.connections[0]!.to.hold).toMatchObject({ mode: 'hold', value: LIVE.store });
  });
});

it('a menu that only declares: a body reads its own key from the page, and a made chart or another key by its name', () => {
  const chart = { ...instance('chart-1'), source: { kind: 'chart' as const, config: { version: 1 as const, kind: 'line' as const, x: { field: 'date', type: 'time' as const }, measures: [{ field: 'quantity' }] } } };
  const [shown] = project(RULES.drill, act(RULES.drill, null, at(), { kind: 'add', panel: 'table' }), at()).open;
  const reads = [follow('bars.store', 'highlight'), hold('bars-2.store'), follow('chart-1.store'), { ...follow('bars.store'), key: 'day' }];
  expect(readsPage([{ ...shown!, reads }, { ...shown!, instance: chart }])[0]!.reads).toEqual([{ ...reads[0], from: '.store' }, { ...reads[1], from: '.store' }, reads[2], reads[3]]);
});

/** The graph with `choice` of a row made, as the drawer makes it. */
const chosen = (rules: PanelSlotRules, state: PanelState, now: PanelNow, slot: string, key: string, choice: ConnectionChoice): PanelEvent => {
  const { panel, connections } = settings(rules, state, now, slot)!, next = connections.find(row => row.key === key)!.to[choice];
  if (next === undefined) throw new Error(`${choice} is not offered`);
  const index = panel.inputs.findIndex(input => input.key === key);
  const inputs = index < 0 ? [...panel.inputs, ...(next ? [next] : [])] : panel.inputs.flatMap((input, place) => place !== index ? [input] : next ? [next] : []);
  return { kind: 'edit', instance: { ...panel, inputs }, connections: true };
};

it('a filter that would close a circle is refused as one, and a highlight on the same row is not', () => {
  const rules = panelSlots({ source: { panel: 'bars', reserved: 'held-source' }, keep: { query: 'all' }, panels: {
    bars: { role: true }, dates: { inputs: { store: { ...STORE, from: 'plan' } } }, plan: { inputs: { day: { ...DAY, from: 'dates' } } },
  } });
  const now = at(), state = act(rules, null, now, { kind: 'open', viewId: 'A', outcome: { version: 1, instances: [
    instance('dates', 'dates', [follow('plan.store')], [{ key: 'day', ...DAY }]), instance('plan', 'plan', [], [{ key: 'store', ...STORE }]),
  ] } });
  const result = (choice: ConnectionChoice) => apply(rules, state, now, chosen(rules, state, now, 'plan', 'day', choice));
  expect(result('filter')).toEqual({ refused: 'cycle' });
  expect(result('highlight')).toHaveProperty('state');
});

describe('random gestures and choices', () => {
  /** mulberry32: the same seed gives the same steps. */
  const random = (seed: number) => () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let mixed = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  };
  const LIMITS = ['instances', 'inputs', 'cycle'];
  const SEEDS = 15, STEPS = 20;

  it.each(Object.keys(RULES) as Menu[])('%s: every choice offered can be made, is then shown, and leaves the panels readable', menu => {
    const rules: PanelSlotRules = RULES[menu];
    const used = new Set<string>();
    const readable = (state: PanelState, now: PanelNow) => project(rules, state, now).open.filter(({ problem }) => problem === null).map(({ slot }) => slot);
    for (let seed = 1; seed <= SEEDS; seed += 1) {
      const next = random(seed), pick = <T,>(list: readonly T[]): T => list[Math.floor(next() * list.length)]!;
      const log: string[] = [];
      let now = at(), state = settle(rules, null, now);
      for (let step = 0; step < STEPS; step += 1) {
        const open = project(rules, state, now).open.filter(({ problem }) => problem !== 'overflow');
        const offers: { slot: string; row: PanelConnection; choice: ConnectionChoice; event: PanelEvent }[] = [];
        for (const { slot } of open) {
          for (const row of settings(rules, state, now, slot)?.connections ?? []) {
            const where = `seed ${seed}, ${slot} ${row.key} after ${log.join(' > ')}`;
            expect(Object.values(row.to).filter(input => input?.from.startsWith('.')), where).toEqual([]);
            for (const choice of CHOICES) if (row.to[choice] !== undefined) {
              const event = chosen(rules, state, now, slot, row.key, choice), result = apply(rules, state, now, event);
              if ('refused' in result) { expect(LIMITS, `${choice}: ${where}`).toContain(result.refused); continue; }
              const after = settle(rules, result.state, now), shown = settings(rules, after, now, slot)?.connections.find(({ key }) => key === row.key);
              expect(readable(after, now), `${choice}: ${where}`).toEqual(expect.arrayContaining(readable(state, now)));
              const gone = row.to[choice] === null && shown === undefined;
              if (!gone) expect(choice === 'follow' || choice === 'hold' ? shown?.mode : shown?.use, `${choice}: ${where}`).toBe(choice);
              used.add(choice);
              offers.push({ slot, row, choice, event });
            }
          }
        }
        const slot = open.length ? pick(open).slot : 'none', panel = pick(rules.panels), name = pick(['add', 'add', 'hold new', 'hold', 'follow', 'close', 'drill', 'away', 'choose', 'choose', 'choose']);
        const held = Object.fromEntries(Object.keys(panel.inputs).map(key => [key, LIVE[key]!]));
        const made = name === 'choose' && offers.length ? pick(offers) : null;
        const event: PanelEvent | null = made ? made.event : name === 'add' ? { kind: 'add', panel: panel.key } : name === 'hold new' ? { kind: 'add', panel: panel.key, mode: 'hold', held }
          : name === 'follow' || name === 'close' ? { kind: name, slot } : name === 'hold' ? { kind: 'hold', slot, held } : null;
        log.push(made ? `${made.choice} ${made.row.key} in ${made.slot}` : `${name} ${event && 'panel' in event ? panel.key : slot}`);
        if (name === 'drill') now = { ...now, depth: pick([3, 4]) };
        if (name === 'away') { const { away, ...rest } = now; now = away ? rest : { ...rest, away: [pick(rules.panels).key] }; }
        const result = event && apply(rules, state, now, event);
        state = settle(rules, result && 'state' in result ? result.state : state, now);
        // The name of the page value is the reader's alone: no gesture brings it into a graph.
        expect(project(rules, state, now).graph?.instances.flatMap(({ inputs }) => inputs.filter(({ from }) => from.startsWith('.'))) ?? [], log.join(' > ')).toEqual([]);
      }
    }
    expect([...used].sort()).toEqual([...CHOICES].sort());
  });
});
