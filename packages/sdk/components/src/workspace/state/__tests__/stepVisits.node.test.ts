// #4493: a workspace whose steps have other panels keeps one arrangement. These are the rules a person relies on, over generated steps and edits.
import { describe, expect, it } from 'vitest';
import type { Target } from '../../../dock/engine/edit';
import { FULL } from '../../../dock/engine/shares';
import { locatePanel, panelOrder, type FreeNode, type Layout } from '../../../dock/engine/tree';
import { applyCommand } from '../commands';
import type { Command, Ctx, WorkspaceState } from '../types';
import { alike, box, column, difference, draw, frontOf, group, layoutOf, leads, neighbours, nodesOf, opensSplit, panelsOf, placementKinds, placementsOf, play, randomFrom, randomTree, reload, row,rowsOf, shuffled, stage, tabPairs, unlike, visit, wholeOf, without, type Lead, type Turn } from './steps.inputs';

// 504: the first height of a new row, where the whole gives the screen more rows than the dock did. 1717: a row nobody placed keeps no height from another step. 3174: a raised height is not stored. 3645: a track grows from next to nothing.
// 4112: a first height is kept. 4171: a height only the whole has. 5464: weights so coarse that half of one is rounded. 7865: tabs of a mode left long ago. 7898: a main result beside another
// unplaced panel. 9917: a height for one row of a column.
const turns = [...Array.from({ length: 400 }, (_, index) => index + 1), 504, 1717, 3174, 3645, 4112, 4171, 5464, 7865, 7898, 9917].flatMap(play);
/** The first few turns that break a rule; none is the pass. */
const broken = (rule: (turn: Turn) => string | false | undefined) => turns.flatMap(turn => {
  const fault = rule(turn);
  return fault ? [`${turn.name}: ${fault}`] : [];
});
const none = (faults: string[]) => expect(faults.slice(0, 5), `${faults.length} of ${turns.length}: ${faults.slice(0, 3).join('\n')}`).toEqual([]);
const isFree = (state: WorkspaceState, id: string) => (state.panels?.[id]?.place.at ?? 'free') === 'free';
const mainOf = ({ ctx }: Turn['here']) => ctx.spec.primaryId;
const show = ({ layout, wholeLayout }: WorkspaceState) => `${draw(layout, { fronts: true })}${wholeLayout ? ` of ${draw(wholeLayout, { fronts: true })}` : ''}`;
/** Whether a row is taller on screen than the height it keeps. */
const raised = (whole: Layout, layout: Layout) => whole.mode === 'stack' && layout.mode === 'stack' && whole.rows.some(({ px }, at) => px !== undefined && px < layout.rows[at]!.px!);
/** What differs on screen between two states of one step, except a tab that leads by itself in both. */
function differs(left: WorkspaceState, right: WorkspaceState, main: string, also: Lead = () => false) {
  const [mine, theirs] = [leads(wholeOf(left), main), leads(wholeOf(right), main)];
  const what = difference(left.layout, right.layout, { lead: front => also(front) || (mine(front.left, front.panels) && theirs(front.right, front.panels)) });
  return what && `${what}: ${show(left)} <> ${show(right)}`;
}

/** How often P2 found something to compare, so that its exceptions cannot empty it. */
const compared = { shares: 0, heights: 0, fronts: 0 };
/** What a command changed at another step besides the place of the panel it names and the tracks beside that panel or the resized border. */
function changedElsewhere({ command, before, after, visited, seen, placed, there }: Turn): string | undefined {
  if (after === before || !command || command.type === 'preset' || command.type === 'reset' || command.type === 'mode') return undefined;
  const [then, now] = [panelsOf(visited.layout), panelsOf(seen.layout)];
  const free = new Set([...'panelId' in command && command.type !== 'activate' ? [command.panelId] : [],
    ...then.filter(id => !placed.has(id) || !now.includes(id)), ...now.filter(id => !then.includes(id))]);
  const [old, next] = [without(visited.layout, free), without(seen.layout, free)];
  if (!old || !next) return undefined;
  if (!alike(old, next, { sizes: false, lead: () => true })) return 'groups';

  const [chosen, choice] = [wholeOf(before), wholeOf(seen)];
  for (const id of panelsOf(next)) {
    const [left, right] = [frontOf(visited.layout, id)!, frontOf(seen.layout, id)!];
    compared.fronts++;
    // The person clicked it, or opened, moved or took away the front panel itself.
    if (left === right || free.has(left) || free.has(right) || (command.type === 'activate' && command.panelId === right)) continue;
    const [was, is] = [frontOf(chosen, id)!, frontOf(choice, id)!];
    if ((was !== is && !free.has(was) && !free.has(is) && !(command.type === 'activate' && command.panelId === is)) || !leads(choice, mainOf(there))(right, locatePanel(seen.layout, id)!.group.panels)) return `front of ${id}`;
  }

  const states = [before, visited, after, seen];
  const edit = command.type === 'engineEdit' && command.edit.kind === 'resizeBoundary' ? command.edit : undefined;
  const resized = command.type === 'resizeRow' ? [nodesOf(before.layout)[command.index]!].map(panelOrder)
    : edit ? nodesOf(before.layout).flatMap(node => node.type === 'branch' ? node.children.slice(edit.index, edit.index + 2).map(panelOrder) : [])
      // A panel that is the last track already gets the height of a new one.
      : command.type === 'moveBelow' && rowsOf(before.layout) === rowsOf(after.layout) ? [[command.panelId]] : [];
  // A resized panel that the other step lacks lends its new size to the panels beside it there, and one nobody placed is taken in beside others.
  const lending = [...free, ...resized.flat().filter(id => !panelsOf(next).includes(id)), ...panelsOf(before.layout).filter(id => !placed.has(id))];
  const beside = new Set(lending.flatMap(id => states.flatMap(({ layout, wholeLayout, memory }) => [...memory?.receivers?.[id] ?? [],
    ...[layout, wholeLayout].flatMap(each => each ? neighbours(each, id, other => !panelsOf(next).includes(other)) : [])])));
  // A panel that is not where the border was moved follows the nearest one that is.
  const loose = (ids: string[]) => ids.some(id => beside.has(id) || (resized.length > 0 && !panelsOf(after.layout).includes(id)));
  const apart = (ids: string[]) => ids.some(id => resized.some(side => side.includes(id))) && !resized.some(side => ids.every(id => side.includes(id)));
  const share = (left: FreeNode, right: FreeNode): string | undefined => {
    if (left.type === 'group' || right.type === 'group') return undefined;
    const tracks = left.children.map(panelOrder);
    for (const [one, mine] of tracks.entries()) for (const [other, theirs] of tracks.entries()) {
      if (other <= one || loose(mine) || loose(theirs) || apart([...mine, ...theirs])) continue;
      compared.shares++;
      const ratio = (sizes: number[]) => sizes[one]! / (sizes[one]! + sizes[other]!);
      if (Math.abs(ratio(left.sizes) - ratio(right.sizes)) > 1e-3) return `share of ${mine.join()} to ${theirs.join()}`;
    }
    return left.children.map((child, at) => share(child, right.children[at]!)).find(Boolean);
  };
  const wrong = nodesOf(old).map((node, at) => share(node, nodesOf(next)[at]!)).find(Boolean);
  if (wrong || old.mode === 'fit' || next.mode === 'fit') return wrong;
  const rowmates = ({ layout }: WorkspaceState, id: string) => panelOrder(nodesOf(layout)[locatePanel(layout, id)!.row]!);
  return old.rows.map(({ node, px }, at) => {
    const [ids, height] = [panelOrder(node), next.rows[at]!.px];
    if (px === undefined || height === undefined || loose(ids) || ids.some(id => resized.some(side => side.includes(id)) || [visited, seen].some(state => rowmates(state, id).some(other => free.has(other))))) return undefined;
    compared.heights++;
    return Math.abs(px - height) > 1 ? `height of ${ids.join()}` : undefined;
  }).find(Boolean);
}

const placements = turns.slice(0, 1200).flatMap(placementsOf);
/** The splits, the groups and their tab order. */
const sameStructure = (left: Layout | null, right: Layout | null) => alike(left, right, { sizes: false, lead: () => true });

describe('a command that gives a panel a place, at a step that lacks others', () => {
  it.each(placementKinds)('%s: gives the full step what the same command gives there, and nothing where nothing moved on screen', kind => {
    const own = placements.filter(placement => placement.kind === kind);
    const faults = own.flatMap(({ name, before, after, still, all, opened, expected }) => sameStructure(opened, expected) ? []
      : [`${name}${still ? ', which moves nothing' : ''}: ${show(before)} => ${draw(after.layout)}; ${draw(all)} => ${draw(opened)}, not ${draw(expected)}`]);
    expect(faults.slice(0, 5), `${faults.length} of ${own.length}: ${faults.slice(0, 3).join('\n')}`).toEqual([]);
    expect(own.filter(({ still }) => !still).length).toBeGreaterThan(100);
    expect(own.filter(({ visitors }) => visitors.length).length).toBeGreaterThan(10);
  });

  it('a group dragged by its handle arrives with its absent tabs and with the tab that is in front of it in the whole', () => {
    const own = placements.filter(({ whole }) => whole);
    const faults = own.flatMap(({ name, before, after, expected }) => alike(wholeOf(after), expected, { sizes: false }) ? []
      : [`${name}: ${show(before)} => ${show(after)}, not ${draw(expected, { fronts: true })}`]);
    expect(faults.slice(0, 5), `${faults.length} of ${own.length}: ${faults.slice(0, 3).join('\n')}`).toEqual([]);
    const moved = own.filter(({ still, absent }) => !still && absent > 0);
    expect(moved.length).toBeGreaterThan(50);
    expect(moved.filter(({ name }) => /"panels":\["\w+"\]/u.test(name)).length).toBeGreaterThan(20);
  });

  it('takes in the panels nobody placed where they stand, and moves no other', () => {
    none(placements.flatMap(({ name, before, all, visitors }) => visitors.length && (unlike(all, before.layout) === 'groups' || !sameStructure(without(all, new Set(visitors)), wholeOf(before)))
      ? [`${name}: ${show(before)} is ${draw(all)}`] : []));
  });

  it('takes them in beside a split a person made, and not inside it', () => {
    const [p, a, hidden, visitor] = ['p', 'a', 'hidden', 'visitor'].map(id => group(id)) as [FreeNode, FreeNode, FreeNode, FreeNode];
    const [whole, seen, right, wrong] = [row([1, 1], p, column([1, 1], a, hidden)), row([1, 1, 1], p, a, visitor), row([1, 1, 1], p, column([1, 1], a, hidden), visitor),
      row([1, 1], p, column([1, 1], row([1, 1], a, visitor), hidden))].map(root => layoutOf('fit', root)) as [Layout, Layout, Layout, Layout];
    expect([right, wrong].map(all => opensSplit(whole, seen, all, ['visitor']))).toEqual([undefined, 'visitor']);
    none(placements.flatMap(({ name, before, all, visitors }) => {
      const inside = visitors.length ? opensSplit(wholeOf(before), before.layout, all, visitors) : undefined;
      return inside ? [`${name}, ${inside}: ${show(before)} is ${draw(all)}`] : [];
    }));
  });
});

describe('generated steps and edits', () => {
  it('P1 a visit to another step and back changes nothing', () => {
    none(broken(({ here, there, before, after, back }) => {
      if (JSON.stringify(back.panels) !== JSON.stringify(before.panels)) return `put away ${JSON.stringify(before.panels)} became ${JSON.stringify(back.panels)}`;
      const whole = difference(wholeOf(before), wholeOf(back));
      // `difference` passes over a row without a height. A step opens before its viewport is measured, so a height that is lost there shows here.
      // Without a command, and beside a panel nobody placed, the heights are only measured.
      const opened = visit(visit(after, { ...there.ctx, viewport: null }), { ...here.ctx, viewport: null });
      const [had, has] = [after, opened].map(({ layout }) => layout.mode === 'stack' ? layout.rows.map(({ px }) => px !== undefined) : []);
      if (after !== before && panelsOf(after.layout).every(id => panelsOf(wholeOf(after)).includes(id)) && had!.some((height, at) => height && !has![at])) return `a height is lost: ${show(after)} <> ${show(opened)}`;
      return differs(before, back, mainOf(here)) ?? (whole && `the arrangement, ${whole}: ${show(before)} <> ${show(back)}`);
    }));
  });

  it('P2 an edit changes, at another step, only what the person changed: groups, shares, heights and front tabs', () => {
    none(broken(turn => {
      const wrong = changedElsewhere(turn);
      return wrong && `${wrong}: ${show(turn.before)} => ${show(turn.after)}, there ${show(turn.visited)} => ${show(turn.seen)}`;
    }));
    expect(compared.shares).toBeGreaterThan(200);
    expect(compared.heights).toBeGreaterThan(200);
    expect(compared.fronts).toBeGreaterThan(2000);
  });

  // Here P2 is stricter than the dock: the space a panel frees or takes changes the share or the height of one that is not beside it, also when the
  // same command runs with no panel absent. Each is named with its turn, so that P2 itself allows nothing more.
  it.each([[3743, 7], [4356, 3], [5287, 5], [6840, 3], [6840, 6], [12020, 1], [12164, 6]])('P2 seed %i turn %i changes what the dock changes without absent panels', (seed, at) => {
    const turn = play(seed)[at]!;
    const { command, before, here, there, seen } = turn;
    const ctx = { ...here.ctx, spec: { ...here.ctx.spec, panelIds: panelsOf(wholeOf(before)), awayIds: new Set<string>() } };
    const { panels: _panels, wholeLayout: _wholeLayout, ...open } = before;
    const alone = visit(applyCommand({ ...open, layout: wholeOf(before) }, command!, ctx), there.ctx);
    expect(changedElsewhere(turn)).toBeTruthy();
    expect(difference(seen.layout, alone.layout), `${show(seen)} <> ${show(alone)}`).toBeUndefined();
  });

  it('P2 a drag leaves the previously answered whole-row height alone when its tab is away', () => {
    const turn = play(10296)[4]!;
    const { command, before, here, there, visited, seen } = turn;
    const ctx = { ...here.ctx, spec: { ...here.ctx.spec, panelIds: panelsOf(wholeOf(before)), awayIds: new Set<string>() } };
    const { panels: _panels, wholeLayout: _wholeLayout, ...open } = before;
    const alone = visit(applyCommand({ ...open, layout: wholeOf(before) }, command!, ctx), there.ctx);
    expect(changedElsewhere(turn)).toBeUndefined();
    expect([visited.layout, seen.layout, wholeOf(before), wholeOf(seen)].map(layout =>
      layout.mode === 'stack' ? layout.rows[0]?.px : undefined)).toEqual([300, 300, 300, 300]);
    expect(difference(seen.layout, alone.layout), `${show(seen)} <> ${show(alone)}`).toBeUndefined();
  });

  it.each([{ type: 'preset', id: 'base' }, { type: 'reset' }] satisfies Command[])('P2 $type leaves nothing of the arrangement before it, at any step', command => {
    none(broken(({ after, here, there }) => {
      const { sharedRows: _sharedRows, preferredSeen: _preferredSeen, ...old } = after;
      const blank: WorkspaceState = { version: 2, preset: 'base', layout: layoutOf(after.layout.mode, group(mainOf(here))), ...(after.panels ? { panels: after.panels } : {}) };
      const [arranged, fresh] = [old, blank].map(state => applyCommand(state, command, here.ctx)) as [WorkspaceState, WorkspaceState];
      const wrong = difference(arranged.layout, fresh.layout) ?? difference(visit(arranged, there.ctx).layout, visit(fresh, there.ctx).layout);
      return wrong && `${wrong}: ${show(arranged)} <> ${show(fresh)}`;
    }));
  });

  it.each([['what a person arranged', false], ['panels nobody placed', true]])('P2 a switch of the height mode, and back at another step, moves nothing: %s', (_, preset) => {
    none(broken(({ here, there, before, after }) => {
      if (after === before) return undefined;
      const start = preset ? applyCommand(after, { type: 'preset', id: 'base' }, here.ctx) : after;
      const { mode } = start.layout;
      const switched = applyCommand(start, { type: 'mode', mode: mode === 'fit' ? 'stack' : 'fit' }, here.ctx);
      const arrived = visit(switched, there.ctx);
      const back = applyCommand(arrived, { type: 'mode', mode }, there.ctx);
      for (const [from, to] of [[start, switched], [arrived, back]] as const) {
        if (rowsOf(from.layout) !== rowsOf(to.layout)) return `groups: ${show(from)} => ${show(to)}`;
        const front = panelsOf(from.layout).find(id => frontOf(from.layout, id) !== frontOf(to.layout, id));
        if (front) return `front of ${front}: ${show(from)} => ${show(to)}`;
      }
      return differs(start, applyCommand(switched, { type: 'mode', mode }, here.ctx), mainOf(here)) ?? differs(visit(start, there.ctx), back, mainOf(there));
    }));
  });

  it('P3 two panels share a tab group only where the preset of this step, a person or an existing group has them together', () => {
    none(broken(({ command, before, after, here, there, visited, seen, placed, joined, joinedAfter }) => {
      const strange = (step: Turn['here'], { layout }: WorkspaceState, known: ReadonlySet<string>, arranged: ReadonlySet<string>) => {
        const declared = tabPairs({ mode: 'fit', root: step.preset });
        const together = tabPairs(layout);
        const joins = (id: string, pairs: string[]) => pairs.filter(pair => pair.split('+').includes(id));
        // One nobody placed opens in the group of a panel that the preset of this step has with it, and so beside the others there. When the preset
        // names none that is on screen, the contract opens it in the group of the main result. One that declares another row is not followed.
        const follows = (id: string, other: string) => panelsOf(layout).includes(other) && (step.ctx.spec.sharedRows ?? []).every(({ panels }) => !panels.includes(other) || panels.includes(id));
        const opened = (id: string) => !arranged.has(id) && (joins(id, declared).some(pair => together.includes(pair))
          || (joins(id, together).some(pair => pair.split('+').includes(mainOf(step))) && !joins(id, declared).some(pair => pair.split('+').every(each => each === id || follows(id, each)))));
        return together.filter(pair => !known.has(pair) && !pair.split('+').some(opened));
      };
      const anew = command?.type === 'preset' || command?.type === 'reset';
      const wrong = [...strange(here, before, joined, placed),
        ...command?.type === 'mode' ? tabPairs(after.layout).filter(pair => !tabPairs(before.layout).includes(pair)) : [],
        ...strange(there, seen, joinedAfter, after === before ? placed : new Set([...anew ? [] : placed, ...panelsOf(after.layout)]))];
      return wrong.length > 0 && `${wrong.join()}: ${show(before)} => ${show(after)}, there ${show(visited)} => ${show(seen)}`;
    }));
  });

  it('P9 a panel hidden or floated and opened again, also after a native drop, changes nothing for the others at any step', () => {
    let trips = 0;
    none(broken(({ here, there, before, after, name }) => {
      if (after === before) return undefined;
      const random = randomFrom([...name].reduce((sum, letter) => (sum * 31 + letter.charCodeAt(0)) % 1_000_003, 7));
      const pick = <T>(items: readonly T[]) => items[random(items.length)];
      const [panel, target, position] = [pick(panelsOf(after.layout))!, pick(panelsOf(after.layout))!, pick(['left', 'right', 'top', 'bottom', 'center'] as const)!];
      const dropped = panel === target ? after : applyCommand(after, { type: 'engineEdit', edit: { kind: 'drop', panels: [panel], whole: false, target: { panelId: target, position } } }, here.ctx);
      for (const start of new Set([after, dropped])) {
        const panelId = pick(panelsOf(start.layout).filter(id => id !== mainOf(here)));
        if (panelId === undefined) continue;
        const opened: Lead = ({ left, right }) => left === panelId || right === panelId;
        for (const [away, open] of [[{ type: 'hide', panelId }, { type: 'show', panelId }], [{ type: 'float', panelId, box }, { type: 'dock', panelId }]] satisfies [Command, Command][]) {
          trips++;
          const gone = applyCommand(start, away, here.ctx);
          const again = applyCommand(gone, open, here.ctx);
          const front = panelsOf(gone.layout).find(id => ![start, again].some(({ layout }) => frontOf(layout, id) === panelId) && frontOf(start.layout, id) !== frontOf(again.layout, id));
          const wrong = front ? `front of ${front}: ${show(start)} <> ${show(again)}`
            : differs(start, again, mainOf(here), opened) ?? differs(visit(start, there.ctx), visit(again, there.ctx), mainOf(there), opened);
          if (wrong) return `${away.type} ${panelId}, ${wrong}`;
        }
      }
      return undefined;
    }));
    expect(trips).toBeGreaterThan(3000);
  });

  it('P10 a panel deleted at one step is gone from the arrangement, and nothing else changes at any step', () => {
    let deleted = 0;
    none(broken(({ here, there, before, after }) => {
      const panelId = panelsOf(after.layout).find(id => id !== mainOf(here) && id !== mainOf(there));
      if (after === before || panelId === undefined) return undefined;
      deleted++;
      const gone = applyCommand(after, { type: 'delete', panelId }, here.ctx);
      const seen = visit(gone, there.ctx);
      const wrong = [wholeOf(gone), gone.layout, seen.layout].some(layout => panelsOf(layout).includes(panelId)) ? 'the panel is still there'
        : unlike(wholeOf(gone), gone.layout) ?? unlike(wholeOf(seen), seen.layout) ?? differs(gone, visit(gone, here.ctx), mainOf(here));
      return wrong && `${panelId}, ${wrong}: ${show(after)} => ${show(gone)}, there ${show(seen)}`;
    }));
    expect(deleted).toBeGreaterThan(1000);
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

  it('P5 the whole layout shows what the screen shows, and is stored only when it says more than the screen', () => {
    none(broken(turn => {
      const { here, there } = turn;
      for (const [state, step] of [[turn.before, here], [turn.visited, there], [turn.after, here], [turn.seen, there]] as const) {
        const { wholeLayout: whole, layout } = state;
        if (stage(state, step.ctx) !== state) return 'a second stage changed the state';
        if (!whole) continue;
        const [shown, held] = [panelsOf(layout), panelsOf(whole)];
        if (held.length === shown.length && held.every(id => shown.includes(id) && frontOf(layout, id) === frontOf(whole, id)) && !raised(whole, layout)) return 'the same layout is stored twice';
        const wrong = unlike(whole, layout);
        if (wrong) return `${wrong}: ${draw(whole)} is not ${draw(layout)}`;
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

  it('P6 opens the same with and without a reload, which keeps the places of the panels that are away', () => {
    none(broken(({ here, there, live, back, before, after }) => {
      for (const [state, { ctx }] of [[stage(before, there.ctx), there], [after, here]] as const) {
        const again = reload(state, ctx);
        const wrong = difference(wholeOf(state), wholeOf(again));
        if (wrong) return `the arrangement, ${wrong}: ${show(state)} <> ${show(again)}`;
      }
      return differs(live, back, mainOf(here));
    }));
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
    for (const end of [visited, edited]) expect(alike(visit(end, here).layout, start.layout, { lead: () => true }),`seed ${seed} ${draw(start.layout)} -> ${draw(visit(end, here).layout)}`).toBe(true);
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

  const splitOff = { panelId: 'units', position: 'right' } as const;
  const awayAndBack: [Command, Command][] = [
    [{ type: 'hide', panelId: 'spread' }, { type: 'show', panelId: 'spread' }],
    [{ type: 'float', panelId: 'spread', box }, { type: 'dock', panelId: 'spread' }],
  ];
  it.each([
    ['the menu', { type: 'move', panelId: 'spread', target: splitOff }],
    ['a native drop', { type: 'engineEdit', edit: { kind: 'drop', panels: ['spread'], whole: false, target: splitOff } }],
  ].flatMap(([how, split]) => awayAndBack.map(([away, open]) => [away.type, how, split, away, open] as [string, string, Command, Command, Command])))(
    'keeps every width when an answer is %s and opened again after a split by %s', (_, __, split, away, open) => {
      const placed = applyCommand(start(), split, last);
      const back = applyCommand(applyCommand(placed, away, last), open, last);
      expect(draw(back.layout)).toBe(draw(placed.layout));
      expect(draw(visit(back, last).layout)).toBe(draw(placed.layout));
    });

  const beside = (panelId: string, target: string, position: 'center' | 'left' | 'right' | 'bottom'): Command => ({ type: 'move', panelId, target: { panelId: target, position } });
  /** «now» beside «trend» with «spread» below it: the earlier step shows a part of that row only. */
  const partOfRow: Command[] = [{ type: 'mode', mode: 'stack' }, beside('now', 'trend', 'center'), beside('now', 'trend', 'right'), beside('spread', 'now', 'center'), beside('spread', 'now', 'bottom')];
  /** «tree» at the right of «trend», below a row of answers the earlier step lacks. */
  const belowAnswers: Command[] = [{ type: 'mode', mode: 'stack' }, beside('tree', 'trend', 'right'), { type: 'moveBelow', panelId: 'past' }, { type: 'moveBelow', panelId: 'now' }];
  const ownRow = ['(tree) // (now) // (past)', 'row[(tree) | (breakdown) | (units)] // row[(trend) | column[(now) | (spread)]] // (past)'] as const;
  it.each<[string, Command[], Command[], string, string]>([
    ['a new last row', partOfRow, [{ type: 'moveBelow', panelId: 'past' }], ...ownRow],
    ['below a panel that is a row by itself', partOfRow, [beside('past', 'now', 'center'), beside('past', 'now', 'bottom')], ...ownRow],
    ['the left edge', belowAnswers, [{ type: 'engineEdit', edit: { kind: 'drop', panels: ['now'], whole: true, target: { root: 'left' } } }],
      'row[(now) | (tree)] // (past)', 'row[(breakdown) | (spread) | (units)] // row[(now) | (trend) | (tree)] // (past)'],
  ])('a panel placed at %s of the earlier step has the same place at the last, also after a reload', (_, at, meanwhile, screen, whole) => {
    const { back } = trip(at, meanwhile);
    expect(draw(back.layout, { sizes: false })).toBe(whole);
    expect(draw(visit(back, earlier).layout, { sizes: false })).toBe(screen);
    expect(draw(reload(reload(JSON.parse(JSON.stringify(back)) as WorkspaceState, earlier), last).layout, { sizes: false })).toBe(whole);
  });

  it('keeps the tab chosen at the last step in front when a border is moved at the earlier one', () => {
    const together: Command[] = ['now', 'spread'].map(panelId => ({ type: 'move', panelId, target: { panelId: 'tree', position: 'center' } }));
    const { left, back } = trip([{ type: 'move', panelId: 'past', target: { panelId: 'tree', position: 'right' } }, ...together], [{ type: 'engineEdit', edit: { kind: 'resizeBoundary', path: { row: 0, path: [] }, index: 0, delta: 40_000, minimums: [1, 1] } }]);
    expect(frontOf(left.layout, 'tree')).toBe('spread');
    expect(frontOf(visit(left, earlier).layout, 'tree')).toBe('now');
    expect(draw(back.layout, { sizes: false, fronts: true })).toBe(draw(left.layout, { sizes: false, fronts: true }));
  });

  it('keeps every group when the first height mode returns at a step whose answers arrived after the switch', () => {
    const { sharedRows: _sharedRows, ...spec } = last.spec;
    const answering: Ctx = { ...last, spec };
    const switched = applyCommand(applyCommand(start(), { type: 'preset', id: 'base' }, earlier), { type: 'mode', mode: 'stack' }, earlier);
    const seen = visit(switched, answering);
    expect(rowsOf(applyCommand(seen, { type: 'mode', mode: 'fit' }, answering).layout)).toBe(rowsOf(seen.layout));
  });

  it('keeps two answers in one group when a panel is hidden at the earlier step', () => {
    const { back } = trip([join], [{ type: 'hide', panelId: 'past' }]);
    expect(draw(back.layout, { digits: 0 })).toMatch(/^column\[60 row\[\d+ \(tree\) \| \d+ \(breakdown now\) \| \d+ \(units spread\)\] \| 40 \(trend\)\]$/u);
  });
});

it('keeps the places of the other panels at a reload after a panel nobody placed moved from beside one of them to a shared row', () => {
  const step = (panelIds: string[], beside: string, sharedRows: { id: string; panels: string[] }[]): Ctx => ({ viewport: null, spec: {
    ...context(everyPanel.filter(id => !panelIds.includes(id))).spec, presets: [{ id: 'base', layout: row([50, 50], group('p'), group(beside)) }], sharedRows } });
  const start = state({ mode: 'fit', root: column([50, 50], group('a'), group('b')) }, ['a', 'b']);
  const beside = visit(start, step(['p', 'a'], 'a', []));
  expect(beside.memory?.receivers).toEqual({ p: ['a'] });
  expect(draw(wholeOf(visit(beside, step(['p', 'a', 'b'], 'c', [{ id: 'own', panels: ['p'] }]))))).toBe(draw(start.layout));
});

it.each<[string, Command]>([['hidden', { type: 'hide', panelId: 'b' }], ['floated', { type: 'float', panelId: 'b', box }]])('keeps the first heights the other rows got when a panel was %s', (_, command) => {
  // A step opens before its viewport is measured, so nothing gives the rows a height again.
  const step = (away: string[], viewport: Ctx['viewport'] = null): Ctx => ({ viewport, spec: { ...context([...away, 'c', 'd']).spec, rowPreferred: () => 300 } });
  const start = applyCommand(state({ mode: 'stack', rows: ['p', 'a', 'b'].map(id => ({ node: group(id) })) }), command, step([], { visible: 900, fitBaseline: 740, oneRow: 400 }));
  expect(start.layout.mode === 'stack' && start.layout.rows.map(({ px }) => typeof px)).toEqual(['number', 'number']);
  expect(visit(visit(start, step(['a'])), step([])).layout).toEqual(start.layout);
});

it('takes only the dropped tab out of its group, not the absent one beside it', () => {
  const start = stage(state({ mode: 'fit', root: row([30, 30, 40], group('p'), group('a', 'b'), group('c')) }), context(['b', 'd']));
  const dropped = applyCommand(start, { type: 'engineEdit', edit: { kind: 'drop', panels: ['a'], whole: false, target: { panelId: 'c', position: 'center' } } }, context(['b', 'd']));
  expect(tabPairs(dropped.layout)).toEqual(['a+c']);
  expect(tabPairs(wholeOf(dropped))).toEqual(['a+c']);
  expect(panelsOf(wholeOf(dropped))).toContain('b');
});

describe('a tab group dragged by its handle at a step that lacks some of its tabs', () => {
  const [full, fewer] = [context(), context(['b'])];
  const drop = (panels: string[], whole: boolean, target: Target): Command => ({ type: 'engineEdit', edit: { kind: 'drop', panels, whole, target } });
  const text = (layout: Layout) => draw(layout, { sizes: false, fronts: true });
  const start = (root: FreeNode, front: string, mode: Layout['mode'] = 'fit') => applyCommand(stage(state(layoutOf(mode, root)), full), { type: 'activate', panelId: front }, full);

  describe.each(['fit', 'stack'] as const)('%s', mode => {
    it.each<[string, string[], string]>([['several', ['p', 'a'], 'p'], ['one', ['a'], 'c']])('that shows %s of them moves with all, as at the full step', (_, visible, rest) => {
      const tabs = visible.length > 1 ? ['p', 'b', 'a'] : ['b', 'a'];
      const others = visible.length > 1 ? [group('c'), group('d')] : [group('p', 'c'), group('d')];
      const arranged = start(row([40, 30, 30], group(...tabs), ...others), 'b', mode);
      for (const target of [{ panelId: 'd', position: 'center' }, { panelId: 'd', position: 'right' }, { root: 'right' }] as const) {
        const moved = applyCommand(visit(arranged, fewer), drop(visible, true, target), fewer);
        const expected = applyCommand(arranged, drop(tabs, true, target), full);
        expect(frontOf(expected.layout, 'b')).toBe('b');
        for (const back of [stage(moved, full), visit(reload(moved, fewer), full)]) expect(text(back.layout)).toBe(text(expected.layout));
        // One tab dragged by itself leaves the others where they are.
        const alone = applyCommand(visit(arranged, fewer), drop(['a'], false, target), fewer);
        expect(text(visit(alone, full).layout)).toBe(text(applyCommand(arranged, drop(['a'], false, target), full).layout));
        expect(tabPairs(visit(alone, full).layout)).not.toContain('a+b');
      }
      expect(panelsOf(arranged.layout)).toContain(rest);
    });
  });

  it('keeps its own front tab also when the main result of the step stands in front of it', () => {
    // Nobody placed `d`, the main result of this step, which is declared in the group of `c` and comes to the front there by itself.
    const arranged = start(row([50, 50], group('p', 'a'), group('c', 'b')), 'c');
    const leading = context(['b'], 'd');
    leading.spec.presets = [{ id: 'base', layout: row([50, 50], group('p', 'a'), group('c', 'd')) }];
    const visited = visit(arranged, leading);
    expect(text(visited.layout)).toBe('row[(p* a) | (c d*)]');
    const moved = applyCommand(visited, drop(['c', 'd'], true, { panelId: 'a', position: 'left' }), leading);
    expect(text(moved.layout)).toBe('row[(c d*) | (p* a)]');
    expect(frontOf(wholeOf(moved), 'c')).toBe('c');
  });

  it('lends the space of all its tabs where it stands now', () => {
    // `b` took its space from `p` and has a tab mate now; the group then goes beside `d`, and `a` leaves it.
    const taken = applyCommand(start(row([50, 25, 25], group('p', 'a', 'b'), group('c'), group('d')), 'p'), { type: 'move', panelId: 'b', target: { panelId: 'p', position: 'right' } }, full);
    const arranged = applyCommand(taken, { type: 'move', panelId: 'a', target: { panelId: 'b', position: 'center' } }, full);
    const run = (ctx: Ctx, tabs: string[]) => [drop(tabs, true, { panelId: 'd', position: 'right' }), drop(['a'], false, { panelId: 'c', position: 'center' })]
      .reduce((current, command) => applyCommand(current, command, ctx), visit(arranged, ctx));
    const [here, there] = [run(fewer, ['a']), run(full, ['b', 'a'])];
    expect(here.memory?.receivers?.b).toEqual(there.memory?.receivers?.b);
    expect(here.memory?.receivers?.b).toEqual(['d']);
  });

  it('is the panel alone when it is a floating frame, which stands in no group', () => {
    const floated = applyCommand(start(row([50, 50], group('p', 'a', 'b'), group('c', 'd')), 'p'), { type: 'float', panelId: 'a', box }, full);
    for (const ctx of [full, fewer]) {
      const moved = applyCommand(visit(floated, ctx), drop(['a'], true, { panelId: 'c', position: 'center' }), ctx);
      expect(text(visit(moved, full).layout)).toBe('row[(p* b) | (c d a*)]');
    }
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
