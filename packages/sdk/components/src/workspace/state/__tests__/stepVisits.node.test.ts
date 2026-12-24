// #4493: a workspace whose steps have other panels keeps one arrangement. These are the rules a person relies on, over generated steps and edits.
import { describe, expect, it } from 'vitest';
import { FULL } from '../../../dock/engine/shares';
import type { FreeNode } from '../../../dock/engine/tree';
import { applyCommand } from '../commands';
import type { Command, Ctx, WorkspaceState } from '../types';
import { agreesWithLayout } from '../wholeLayout';
import { alike, box, column, draw, group, layoutOf, panelsOf, play, randomFrom, randomTree, reload, row, shuffled, stage, tabPairs, visit, without, type Turn } from './steps.inputs';

// At 1717 a row of a panel nobody placed would keep the height it has on the screen of another step.
const turns = [...Array.from({ length: 400 }, (_, index) => play(index + 1)), play(1717)].flat();
/** The first few turns that break a rule; none is the pass. */
const broken = (rule: (turn: Turn) => string | false | undefined) => turns.flatMap(turn => {
  const fault = rule(turn);
  return fault ? [`${turn.name}: ${fault}`] : [];
});
const none = (faults: string[]) => expect(faults.slice(0, 5), `${faults.length} of ${turns.length}: ${faults.slice(0, 3).join('\n')}`).toEqual([]);
/** A row gets its height the first time a person sizes one, so until then it has none to keep. */
const unmeasured = ({ layout, wholeLayout }: WorkspaceState) => [layout, wholeLayout].some(each => each?.mode === 'stack' && each.rows.some(({ px }) => px === undefined));
const rearranges = (command: Command | undefined) => !command || command.type === 'preset' || command.type === 'reset' || command.type === 'mode';
const isFree = (state: WorkspaceState, id: string) => (state.panels?.[id]?.place.at ?? 'free') === 'free';

describe('generated steps and edits', () => {
  it('P1 a visit to another step and back changes nothing', () => {
    none(broken(({ before, visited, back }) => {
      if (JSON.stringify(back.panels) !== JSON.stringify(before.panels)) return `put away ${JSON.stringify(before.panels)} became ${JSON.stringify(back.panels)}`;
      return !alike(back.layout, before.layout, { sizes: !unmeasured(before) }) && `${draw(before.layout)} -> ${draw(visited.layout)} -> ${draw(back.layout)}`;
    }));
  });

  it('P2 an edit changes, at another step, only the place of the edited panel', () => {
    none(broken(({ command, before, after, visited, seen, placed }) => {
      if (rearranges(command) || after === before) return undefined;
      const [then, now] = [panelsOf(visited.layout), panelsOf(seen.layout)];
      const edited = command && 'panelId' in command && command.type !== 'activate' ? [command.panelId] : [];
      const free = new Set([...edited, ...then.filter(id => !placed.has(id) || !now.includes(id)), ...now.filter(id => !then.includes(id))]);
      return !alike(without(visited.layout, free), without(seen.layout, free), { sizes: false }) && `${draw(before.layout)} => ${draw(after.layout)}, there ${draw(visited.layout)} => ${draw(seen.layout)}`;
    }));
  });

  it('P3 two panels share a tab group only where a person or a preset put them together', () => {
    none(broken(({ command, before, after, there, steps, visited, seen, placed, pairs }) => {
      if (rearranges(command) || after === before) return undefined;
      const [far, near, preset] = [visited.layout, after.layout, { mode: 'fit' as const, root: there.preset }].map(layout => new Set(tabPairs(layout))) as [Set<string>, Set<string>, Set<string>];
      const known = new Set([...pairs, ...steps.flatMap(step => tabPairs({ mode: 'fit', root: step.preset }))]);
      const together = (set: ReadonlySet<string>, left: string, right: string) => set.has(left < right ? `${left}+${right}` : `${right}+${left}`);
      const edited = command && 'panelId' in command ? command.panelId : undefined;
      const peers = edited === undefined ? [] : [...new Set(panelsOf(near.size ? after.layout : before.layout))].filter(id => id !== edited && together(near, edited, id));
      const strange = tabPairs(seen.layout).filter(pair => {
        if (known.has(pair) || far.has(pair)) return false;
        const ends = pair.split('+');
        // A panel nobody placed stands with a neighbour: the one the first command took it in beside, the one its preset names, or the main result.
        const joins = (id: string, other: string) => !placed.has(id) && panelsOf(seen.layout).some(peer => peer !== id
          && (together(near, id, peer) || together(known, id, peer) || peer === there.ctx.spec.primaryId) && (peer === other || !placed.has(other) || together(far, peer, other) || together(known, peer, other)));
        if (joins(ends[0]!, ends[1]!) || joins(ends[1]!, ends[0]!)) return false;
        // The edited panel is with all of the group it joined, and with the panels nobody placed that the preset groups with one of that group.
        return !ends.some((id, at) => {
          const other = ends[1 - at]!;
          return id === edited && peers.some(peer => together(far, peer, other) || together(known, peer, other))
            || edited !== undefined && peers.includes(id) && !placed.has(other) && together(preset, edited, other);
        });
      });
      return strange.length > 0 && `${strange.join()}: ${draw(after.layout)}, there ${draw(visited.layout)} => ${draw(seen.layout)}`;
    }));
  });

  it('P4 shows each declared panel that is not put away, and the main result, once', () => {
    none(broken(({ here, there, after, seen, back, before }) => {
      for (const [state, { ctx: { spec } }] of [[after, here], [seen, there], [back, here]] as const) {
        const of = state === back ? before : after;
        const due = spec.panelIds.filter(id => id === spec.primaryId || isFree(of, id)).sort();
        if (panelsOf(state.layout).sort().join() !== due.join()) return `${due.join()} are due, ${draw(state.layout)}`;
      }
      return undefined;
    }));
  });

  it('P5 the whole layout shows what the screen shows, whichever step reads it, and only another set of panels stores it', () => {
    none(broken(turn => {
      const { here, there } = turn;
      for (const [state, step, other] of [[turn.before, here, there], [turn.visited, there, here], [turn.after, here, there], [turn.seen, there, here]] as const) {
        const { wholeLayout: whole, layout } = state;
        if (stage(state, step.ctx) !== state) return 'a second stage changed the state';
        if (!whole) continue;
        const [shown, held] = [new Set(panelsOf(layout)), panelsOf(whole)];
        if (held.length === shown.size && held.every(id => shown.has(id))) return 'the same panels are stored twice';
        if (![step, other].every(({ ctx }) => agreesWithLayout(whole, state, ctx.spec))) return `${draw(whole)} is not ${draw(layout)}`;
      }
      return undefined;
    }));
  });

  it('P8 a panel a person placed returns as one that is away does, when the steps in between no longer declare it', () => {
    let checked = 0;
    none(broken(({ here, there, before, command }) => {
      const id = panelsOf(before.layout).find(panelId => panelId !== here.ctx.spec.primaryId && panelId !== there.ctx.spec.primaryId && before.memory?.marked?.includes(panelId));
      if (id === undefined || command?.type === 'preset' || command?.type === 'reset' || (command && 'panelId' in command && command.panelId === id)) return undefined;
      checked++;
      /** `step` without the panel, which is away there or of which the step knows nothing. */
      const lacking = ({ ctx }: typeof here, away: boolean): Ctx => ({ ...ctx, spec: { ...ctx.spec, panelIds: ctx.spec.panelIds.filter(other => other !== id),
        awayIds: new Set([...ctx.spec.awayIds ?? [], id].filter(other => away || other !== id)) } });
      const [dropped, away] = [false, true].map(known => {
        const visited = visit(before, lacking(there, known));
        const edited = command ? applyCommand(visited, command, lacking(there, known)) : visited;
        return visit(visit(edited, lacking(here, known)), here.ctx);
      }) as [WorkspaceState, WorkspaceState];
      return !alike(dropped.layout, away.layout) && `${id} of ${draw(before.layout)} -> ${draw(dropped.layout)}, away ${draw(away.layout)}`;
    }));
    expect(checked).toBeGreaterThan(400);
  });

  it('P6 opens the same with and without a reload', () => {
    none(broken(({ live, back }) => !alike(live.layout, back.layout, { sizes: !unmeasured(live) && !unmeasured(back) }) && `${draw(live.layout)} <> ${draw(back.layout)}`));
  });
});

it('P7 a row that only the minimum of another step made taller keeps its own height', () => {
  for (let seed = 1; seed <= 300; seed++) {
    const random = randomFrom(seed);
    const ids = ['p', ...Array.from({ length: 4 + random(4) }, (_, index) => `x${index}`)];
    const away = ids.slice(1).filter(() => random(3) === 0);
    if (!away.length) continue;
    const here = context([], 'p', ids);
    const there: Ctx = { ...here, spec: { ...here.spec, panelIds: ids.filter(id => !away.includes(id)), awayIds: new Set(away), rowMinimum: () => 500 } };
    const start = stage(state(layoutOf('stack', randomTree(shuffled(ids, random), random, 'column'))), here);
    const visited = visit(start, there);
    expect(visited.layout.mode === 'stack' && visited.layout.rows.every(({ px = 0 }) => px >= 500), `seed ${seed}`).toBe(true);
    // An edit there that leaves the rows alone must not store what the screen measured either.
    const panelId = panelsOf(visited.layout)[random(panelsOf(visited.layout).length)]!;
    const edited = applyCommand(visited, { type: 'activate', panelId }, there);
    for (const end of [visited, edited]) expect(alike(visit(end, here).layout, start.layout), `seed ${seed} ${draw(start.layout)} -> ${draw(visit(end, here).layout)}`).toBe(true);
  }
});

const everyPanel = ['p', 'a', 'b', 'c', 'd'];
function context(away: readonly string[] = [], primaryId = 'p', ids: readonly string[] = everyPanel): Ctx {
  return { viewport: null, spec: { panelIds: ids.filter(id => !away.includes(id)), awayIds: new Set(away), primaryId, initialPreset: 'base', presets: [{ id: 'base', layout: group(primaryId) }] } };
}
const state = (layout: ReturnType<typeof layoutOf>, marked: string[] = []): WorkspaceState => ({ version: 2, preset: 'base', layout, ...(marked.length ? { memory: { marked } } : {}) });

describe('a page whose last step adds a row of answers', () => {
  const answers = ['breakdown', 'spread', 'units'];
  const full: FreeNode = column([60, 40], row([20, 25, 23, 32], group('tree', 'past'), group('breakdown', 'now'), group('spread'), group('units')), group('trend'));
  const panelSplits = { past: { before: 'now', share: 34 * FULL / 100 } };
  const last: Ctx = { viewport: null, spec: { panelIds: ['tree', 'past', 'now', ...answers, 'trend'], awayIds: new Set(), primaryId: 'breakdown', initialPreset: 'base',
    presets: [{ id: 'base', layout: full }], sharedRows: [{ id: 'answers', panels: answers }, { id: 'trend', panels: ['trend'] }], panelSplits } };
  const earlier: Ctx = { viewport: null, spec: { panelIds: ['tree', 'past', 'now'], awayIds: new Set([...answers, 'trend']), primaryId: 'now', initialPreset: 'base',
    presets: [{ id: 'base', layout: row([20, 27, 53], group('tree'), group('past'), group('now')) }], panelSplits } };
  const start = () => applyCommand(state(layoutOf('fit', full)), { type: 'preset', id: 'base' }, last);
  const widen: Command = { type: 'engineEdit', edit: { kind: 'resizeBoundary', path: { row: 0, path: [0] }, index: 1, delta: 40_000, minimums: [1, 1] } };
  const join: Command = { type: 'move', panelId: 'spread', target: { panelId: 'units', position: 'center' } };
  const trip = (at: Command[], meanwhile: Command[]) => {
    const left = at.reduce((current, command) => applyCommand(current, command, last), start());
    const edited = meanwhile.reduce((current, command) => applyCommand(current, command, earlier), visit(left, earlier));
    return { left, back: visit(edited, last) };
  };

  it.each<[string, Command[]]>([
    ['hidden', [join, { type: 'hide', panelId: 'now' }]],
    ['floated', [widen, { type: 'float', panelId: 'now', box }]],
  ])('keeps the answers as they were when the main result of the earlier step is %s at the last', (_, commands) => {
    const { left, back } = trip(commands, []);
    expect(draw(back.layout)).toBe(draw(left.layout));
  });

  it.each<[string, Command]>([['hidden', { type: 'hide', panelId: 'past' }], ['floated', { type: 'float', panelId: 'past', box }]])('keeps the widths of the last step when a panel is %s at the earlier one', (_, command) => {
    const { left, back } = trip([widen], [command]);
    expect(draw(back.layout)).toBe(draw(without(left.layout, new Set(['past']))));
  });

  it('keeps two answers in one group when a panel is hidden at the earlier step', () => {
    const { back } = trip([join], [{ type: 'hide', panelId: 'past' }]);
    expect(draw(back.layout, { digits: 0 })).toMatch(/^column\[60 row\[\d+ \(tree\) \| \d+ \(breakdown now\) \| \d+ \(units spread\)\] \| 40 \(trend\)\]$/u);
  });
});

describe.each([['the same main result', false], ['another main result, hidden or floated here', true]] as const)('with %s', (_, other) => {
  it.each([190, 451, 468, 469])('arrangement %i returns as it was after a visit', seed => {
    const random = randomFrom(seed);
    const ids = ['p', ...Array.from({ length: 3 + random(5) }, (__, index) => `x${index}`)];
    const order = shuffled(ids, random);
    let away = ids.slice(1).filter(() => random(2) === 0);
    const marked = ids.filter(() => random(4) === 0);
    const here = context([], 'p', ids);
    let start = stage(state(layoutOf(random(2) ? 'fit' : 'stack', randomTree(order, random, 'column')), marked), here);
    const hide = ids[1 + random(ids.length - 1)]!;
    if (random(2)) start = applyCommand(start, { type: 'hide', panelId: hide }, here);
    const main = other ? ids[1 + random(ids.length - 1)]! : 'p';
    if (other) {
      start = applyCommand(start, random(2) ? { type: 'hide', panelId: main } : { type: 'float', panelId: main, box }, here);
      away = away.filter(id => id !== main);
    }
    const there = context(away, main, ids);
    if (other) there.spec.presets = [{ id: 'base', layout: randomTree(ids.filter(id => !away.includes(id)), random, 'row') }];
    expect(draw(visit(visit(start, there), here).layout)).toBe(draw(start.layout));
  });
});
