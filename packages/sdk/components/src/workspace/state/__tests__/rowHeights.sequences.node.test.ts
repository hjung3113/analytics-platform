// The sequences that shaped the model of row heights (#3660), each with the numbers it stores and the numbers it draws.
// `rowHeights.laws` holds for any order of events; these are the orders in which a height was once lost, cut or drawn too high.
import { describe, expect, it } from 'vitest';
import { LIMIT } from '../../../dock/engine/rowLimit';
import { MAX_STORED_ROW_PX, layoutWithRowPx } from '../rows';
import { wholeOf } from '../wholeLayout';
import { expectedWaitingPx } from './rowHeightLimits';
import { sameStored } from '../sameState';
import { applyWorkspaceCommands, openScope, reconcileWorkspaceDeclaration, settleWaitingRows } from '../scope';
import { serializePreference } from '../storage';
import type { Command, Ctx, WorkspaceSpec } from '../types';
import { ctxOf, declare, dispatch, drawnHeights, enter, group, observe, open, rowsIn, specOf, split, type Area, type Declared, type PanelId, type Session } from './rowHeightSession';

type Step =
  | { area: Area }
  /** `area` comes with the declaration in one render. */
  | { declare: Partial<Omit<Declared, 'steps'>>; area?: Area }
  | { act: Command[] }
  | { open: 'A' | 'B'; declare?: Partial<Omit<Declared, 'steps'>>; area?: Area };
type Rows = { stored: [string, number | undefined][]; drawn: (number | undefined)[] };
type Start = Partial<Omit<Declared, 'steps'>> & { record?: object; area: Area };

const record = (rows: [node: ReturnType<typeof split>, px: number | undefined][], rest: object = {}) =>
  ({ version: 2, preset: 'base', layout: { mode: 'stack', rows: rows.map(([node, px]) => ({ node, px })) }, ...rest });
const upper = group('main', 'tab');
const memory = (height: number) => ({ sharedRows: { details: { height } } });
/** `detail` was hidden from a shared row of 500. */
const hiddenDetail = record([[upper, 400]], { ...memory(500), preferredSeen: { detail: 500 }, panels: { detail: { place: { at: 'hidden' } } } });
const detailAt500 = record([[upper, 400], [group('detail'), 500]], { ...memory(500), preferredSeen: { detail: 500 } });
const withDetail = { shown: { detail: true }, prefs: { detail: 500 } };
const withPeer = { shown: { detail: true, peer: true }, prefs: { detail: 500, peer: 900 } };
const withThird = { ...withPeer, shown: { ...withPeer.shown, third: true } };

/** Every row by its first panel, after the last step. A row is drawn at the height of the last area, or of `visible`. */
function run(steps: boolean, { record: stored, area: first, ...declared }: Start, events: Step[], visible?: number): Rows & Pick<Session, 'state' | 'edited'> {
  let d: Declared = { steps, shown: {}, prefs: {}, minimum: 200, revision: 0, ...declared };
  let area = first;
  const text = stored && JSON.stringify(stored);
  let s = open('A', text ? { A: text, B: text } : {}, d, area);
  for (const event of events) {
    const before = d;
    if ('declare' in event) d = { ...d, ...event.declare };
    if ('area' in event && event.area !== undefined) area = event.area;
    if ('open' in event) s = enter(s, event.open, before, d, area);
    else if ('act' in event) s = dispatch(s, event.act, d, area);
    else if ('declare' in event) s = declare(s, before, d, area);
    else s = observe(s, d, area);
  }
  return { state: s.state, edited: s.edited, stored: rowsIn(s.state.layout).map(({ panels, px }) => [panels[0] ?? '', px]), drawn: drawnHeights(s, d, visible ?? area ?? 900) };
}
const area = (value: Area): Step => ({ area: value });
const act = (...commands: Command[]): Step => ({ act: commands });
const hide = (panelId: PanelId): Command => ({ type: 'hide', panelId });
const show = (panelId: PanelId): Command => ({ type: 'show', panelId });
const rows = (result: Rows): Rows => ({ stored: result.stored, drawn: result.drawn });

describe('#3647: declarations restore only the shared row whose members change', () => {
  const pair = split('row', [1, 1], group('detail'), group('peer'));

  it.each(['saved tab group', 'center drop'] as const)('C1: a declared tab replacement keeps 400 after a %s', (setup) => {
    const before: Declared = { steps: false, shown: { detail: true, peer: true }, prefs: {}, minimum: 200, revision: 0 };
    const start = ctxOf(before, 900);
    const spec = { ...start.spec, primaryId: 'detail' };
    const ctx = { ...start, spec };
    const lower: [ReturnType<typeof split>, number] = setup === 'center drop' ? [pair, 840] : [group('detail', 'peer'), 400];
    const opened = openScope(ctx, record([[upper, 480], lower], memory(840)));
    const prior = setup === 'center drop' ? applyWorkspaceCommands(opened.state, [
      { type: 'engineEdit', edit: { kind: 'drop', panels: ['peer'], whole: false, target: { panelId: 'detail', position: 'center' } } },
      { type: 'resizeRow', index: 1, px: 400 },
    ], ctx) : opened.state;
    expect(rowsIn(prior.layout).map(({ panels, px }) => [panels, px])).toEqual([[['main', 'tab'], 480], [['detail', 'peer'], 400]]);
    const next = ctxOf({ ...before, shown: { detail: true, extra: true } }, 900);
    const { state } = reconcileWorkspaceDeclaration({ state: prior, opened },
      { followsDefault: false, seen: prior.layout, rowMinimum: spec.rowMinimum, rowPlacement: spec },
      { ...next, spec: { ...next.spec, primaryId: 'detail' } });
    expect(rowsIn(state.layout).map(({ panels, px }) => [panels, px])).toEqual([[['main', 'tab'], 480], [['detail', 'extra'], 400]]);
  });

  it('C5: reopening without a manually split ordinary track keeps 400', () => {
    const before: Declared = { steps: false, shown: { detail: true }, prefs: {}, minimum: 200, revision: 0 };
    const prior = run(false, { shown: before.shown, area: 900, record: record([[upper, 480], [group('detail'), 840]], memory(840)) }, [
      act({ type: 'split', panelId: 'tab', target: { panelId: 'detail', position: 'right' } }),
      act({ type: 'resizeRow', index: 1, px: 400 }),
    ]).state;
    expect(rowsIn(prior.layout).map(({ panels, px }) => [panels, px])).toEqual([[['main'], 480], [['detail', 'tab'], 400]]);
    expect(prior.sharedRows?.details?.height).toBe(840);
    expect(prior.memory?.marked).toContain('tab');
    const next = ctxOf({ ...before, shown: { detail: true, extra: true } }, 900);
    const spec = { ...next.spec, panelIds: next.spec.panelIds.filter(id => id !== 'tab') };
    const { state } = openScope({ ...next, spec }, JSON.parse(serializePreference(prior)));
    expect(rowsIn(state.layout).map(({ panels, px }) => [panels, px])).toEqual([[['main', 'extra'], 480], [['detail'], 400]]);
  });

  it.each([
    { evidence: 'without membership evidence', widths: undefined, height: 400 },
    { evidence: 'with remembered shared widths', widths: { detail: 450_000, peer: 550_000 }, height: 840 },
  ])('reopens a row missing a track $evidence', ({ widths, height }) => {
    const result = run(false, { shown: { detail: true }, area: 900,
      record: record([[upper, 480], [pair, 400]], { sharedRows: { details: { height: 840, widths } } }) }, []);
    expect(rows(result)).toEqual({ stored: [['main', 480], ['detail', height]], drawn: [480, height] });
  });

  it('C2: a resident ordinary tab does not mask a separate shared track leaving', () => {
    const result = run(false, { shown: { detail: true, peer: true }, area: 900,
      record: record([[upper, 480], [pair, 840]], memory(840)) }, [
      act({ type: 'engineEdit', edit: { kind: 'drop', panels: ['tab'], whole: false, target: { panelId: 'detail', position: 'center' } } }),
      act({ type: 'resizeRow', index: 1, px: 400 }),
      { declare: { shown: { detail: true } } },
    ]);
    expect(rows(result)).toEqual({ stored: [['main', 480], ['detail', 840]], drawn: [480, 840] });
  });

  it('keeps 200 on opening when a separate peer row disappears (seed 3548)', () => {
    const result = run(false, { shown: { detail: true }, area: null,
      record: record([[upper, 200], [group('detail'), 200], [group('peer'), undefined]], memory(201)),
    }, [area(300)]);
    expect(rows(result)).toEqual({ stored: [['main', 200], ['detail', 200]], drawn: [200, 200] });
  });

  it('restores 840 when a shared member leaves and an ordinary tab arrives', () => {
    const result = run(false, { shown: { detail: true, peer: true }, record: record([[upper, 480], [pair, 400]], memory(840)), area: 900 },
      [{ declare: { shown: { detail: true, extra: true } } }]);
    expect(rows(result)).toEqual({ stored: [['main', 480], ['detail', 840]], drawn: [480, 840] });
  });

  it('restores the shared height when the ordinary tab joins that same row', () => {
    const base: Declared = { steps: false, shown: { detail: true, peer: true }, prefs: {}, minimum: 200, revision: 0 };
    const start = ctxOf(base, 900);
    const spec = { ...start.spec, primaryId: 'detail' };
    const opening = openScope({ ...start, spec }, record([[upper, 480], [pair, 400]], memory(840)));
    const next = ctxOf({ ...base, shown: { detail: true, extra: true } }, 900);
    const { state } = reconcileWorkspaceDeclaration({ state: opening.state, opened: opening },
      { followsDefault: false, seen: opening.state.layout, rowMinimum: spec.rowMinimum, rowPlacement: spec },
      { ...next, spec: { ...next.spec, primaryId: 'detail' } });
    expect(rowsIn(state.layout).map(({ panels, px }) => [panels, px])).toEqual([
      [['main', 'tab'], 480], [['detail', 'extra'], 840],
    ]);
  });

  it('keeps the shared row at 400 when a panel leaves another row', () => {
    const result = run(false, { shown: { detail: true, peer: true, low: true }, record: record([[upper, 480], [pair, 400], [group('low'), 360]], memory(840)), area: 900 },
      [{ declare: { shown: { detail: true, peer: true } } }]);
    expect(rows(result)).toEqual({ stored: [['main', 480], ['detail', 400]], drawn: [480, 400] });
  });

  it('keeps 400 when a tab with a split hint leaves the shared row', () => {
    const base: Declared = { steps: false, shown: { detail: true, extra: true }, prefs: {}, minimum: 200, revision: 0 };
    const start = ctxOf(base, 900);
    const spec = { ...start.spec, panelSplits: { extra: { before: 'detail', share: 500_000 } } };
    const opening = openScope({ ...start, spec }, record([[upper, 480], [group('detail', 'extra'), 400]], memory(840)));
    const next = ctxOf({ ...base, shown: { detail: true } }, 900);
    const { state } = reconcileWorkspaceDeclaration({ state: opening.state, opened: opening },
      { followsDefault: false, seen: opening.state.layout, rowMinimum: spec.rowMinimum, rowPlacement: spec }, next);
    expect(rowsIn(state.layout).map(({ panels, px }) => [panels, px])).toEqual([
      [['main', 'tab'], 480], [['detail'], 400],
    ]);
  });

  it('restores 840 when a declared split and an ordinary tab arrive together', () => {
    const base: Declared = { steps: false, shown: { detail: true }, prefs: {}, minimum: 200, revision: 0 };
    const opening = openScope(ctxOf(base, 900), record([[upper, 480], [group('detail'), 400]], memory(840)));
    const ctx = ctxOf({ ...base, shown: { detail: true, peer: true, extra: true } }, 900);
    const spec = { ...ctx.spec, sharedRows: [{ id: 'details', panels: ['detail'] }], panelSplits: { peer: { before: 'detail', share: 500_000 } } };
    const { state } = reconcileWorkspaceDeclaration({ state: opening.state, opened: opening },
      { followsDefault: false, seen: opening.state.layout, rowMinimum: specOf(base).rowMinimum }, { ...ctx, spec });
    expect(rowsIn(state.layout).map(({ panels, px }) => [panels, px])).toEqual([
      [['main', 'tab', 'extra'], 480], [['peer', 'detail'], 840],
    ]);
  });
});

describe('a drag survives in the whole layout with steps', () => {
  const detailAndExtra = split('row', [1, 1], split('column', [1, 1], group('detail'), group('extra')), group('peer'));

  it('C23: a drag to the current minimum updates the whole row', () => {
    const start: Start = { shown: { detail: true, extra: true }, minimum: 400, area: 900,
      record: record([[upper, 480], [group('detail'), 400], [group('extra'), 250]], {
        wholeLayout: record([[upper, 480], [detailAndExtra, 500]]).layout,
      }) };
    const result = run(true, start, [
      { declare: { minimum: 300 } }, act({ type: 'resizeRow', index: 1, px: 300 }),
      { declare: { shown: { peer: true, extra: true }, minimum: 200 } },
      { declare: { shown: { detail: true, extra: true } } },
    ]);
    expect(rows(result)).toEqual({ stored: [['main', 480], ['detail', 300], ['extra', 250]], drawn: [480, 300, 250] });
  });

  it('C26: splitting another row keeps the drag after a temporary minimum falls', () => {
    const start: Start = { shown: { detail: true }, area: 900, record: record([[upper, 480], [group('detail'), 500]], {
      wholeLayout: record([[upper, 480], [group('detail'), 500], [group('peer'), 360]]).layout,
    }) };
    const result = run(true, start, [
      act({ type: 'resizeRow', index: 1, px: 300 }),
      { declare: { minimum: 700 } }, { declare: { minimum: 200 } },
      act({ type: 'split', panelId: 'tab', target: { panelId: 'main', position: 'right' } }),
      { declare: { shown: { peer: true } } }, { declare: { shown: { detail: true } } },
    ]);
    expect(rows(result)).toEqual({ stored: [['main', 480], ['detail', 300]], drawn: [480, 300] });
  });

  it('C27: admitting a new below row on hide keeps the prior drag', () => {
    const start: Start = { shown: { extra: true }, area: 353, record: record([[upper, 200], [detailAndExtra, 250]]) };
    const events: Step[] = [
      act({ type: 'engineEdit', edit: { kind: 'drop', panels: ['main', 'tab'], whole: true, target: { panelId: 'extra', position: 'center' } } }),
      { declare: { shown: { detail: true, extra: true }, revision: 1 } },
      act({ type: 'resizeRow', index: 0, px: 202 }),
      { declare: { shown: { detail: true, extra: true, low: true }, revision: 2 } },
    ];
    expect(run(true, start, events).stored[0]).toEqual(['detail', 202]);
    const result = run(true, start, [...events, act(hide('low'))]);
    expect(rowsIn(result.state.layout).find(({ panels }) => panels.includes('detail'))?.px).toBe(202);
    expect(result.drawn[0]).toBe(202);
  });
});

describe.each([['without steps', false], ['with steps', true]] as const)('sequences of row heights, %s', (_, steps) => {
  const check = (start: Start, events: Step[], expected: Rows) => { expect(rows(run(steps, start, events))).toEqual(expected); };

  it('K: a preference declared while narrow is stored whole and drawn up to the first area', () => {
    check({ ...withDetail, record: detailAt500, area: null }, [{ declare: withPeer }, area(600)], { stored: [['main', 400], ['detail', 900]], drawn: [400, 600] });
  });
  it('P: a reset while narrow is drawn up to the first area, also after a tab click', () => {
    const start = { shown: { detail: true, low: true }, prefs: { detail: 900 }, record: detailAt500, area: null };
    const expected: Rows = { stored: [['main', 360], ['detail', 900], ['low', 360]], drawn: [360, 600, 360] };
    check(start, [act({ type: 'reset' }), area(600)], expected);
    check(start, [act({ type: 'reset' }), area(600), act({ type: 'activate', panelId: 'tab' })], expected);
  });
  it('R: a new default layout is drawn up to the area it came at', () => {
    check({ shown: { detail: true, low: true }, prefs: { detail: 900 }, area: 600 }, [{ declare: { revision: 1 } }], { stored: [['main', 360], ['detail', 900], ['low', 360]], drawn: [360, 600, 360] });
  });
  it('D: Fit takes the sizes that were seen', () => {
    const { state } = run(steps, { ...withDetail, record: detailAt500, area: 600 }, [{ declare: withPeer }, act({ type: 'mode', mode: 'fit' })]);
    const { layout } = state;
    expect(layout.mode === 'fit' && layout.root.type === 'branch' && layout.root.sizes.map(size => size / 1000)).toEqual([0.4, 0.6]);
  });
  it('E: a divided row shares out its height and its limit', () => {
    const column = split('row', [1, 1], split('column', [1, 1], group('detail'), group('extra')), group('peer'));
    check({ shown: { detail: true, extra: true, peer: true }, prefs: { detail: 900 }, record: record([[upper, 400], [column, 500]]), area: 600 }, [act(hide('peer'))],
      { stored: [['main', 400], ['detail', 450], ['extra', 450]], drawn: [400, 300, 300] });
  });
  it('G: a dragged height stays through a smaller area and a hide', () => {
    check({ shown: { detail: true }, record: record([[upper, 400], [group('detail'), 500]]), area: 900 },
      [act({ type: 'resizeRow', index: 1, px: 850 }), area(600), act(hide('detail')), act(show('detail'))], { stored: [['main', 400], ['detail', 850]], drawn: [400, 850] });
  });
  // The remembered height keeps the lower row from following the screen, so that the upper one gets its share of the fit height as a number.
  it('B: the share of a preset is stored whole', () => {
    const start = { shown: { detail: true }, record: detailAt500, area: 500 };
    const stored: Rows['stored'] = [['main', 645], ['detail', 500]];
    check(start, [act({ type: 'preset', id: 'base' })], { stored, drawn: [500, 500] });
    check(start, [act({ type: 'preset', id: 'base' }), { open: 'A', area: 900 }], { stored, drawn: [645, 500] });
  });
  it('B2: a preset share survives reopen, while a Fit-to-Stack weight that is not in a preset falls back to 360 on reopen', () => {
    const start = { shown: { detail: true }, record: detailAt500, area: 500 };
    check(start, [area(null), act({ type: 'preset', id: 'base' }), { open: 'A', area: 900 }], { stored: [['main', 645], ['detail', 500]], drawn: [645, 500] });
    const inFit = { version: 2, preset: 'base', layout: { mode: 'fit', root: split('column', [2, 3], upper, group('extra')) } };
    check({ shown: { extra: true }, record: inFit, area: null }, [act({ type: 'mode', mode: 'stack' }), { open: 'A', area: 900 }], { stored: [['main', 360], ['extra', 360]], drawn: [360, 360] });
  });
  // The standing row keeps its height when the other row of the declaration supplied the remembered height.
  it('M: a member arriving in one of two rows of a shared declaration', () => {
    const pair = split('row', [1, 1], group('detail'), group('peer'));
    check({ shown: { detail: true, peer: true }, record: record([[upper, 400], [pair, 840]], memory(840)), area: 900 },
      [act({ type: 'moveBelow', panelId: 'peer' }), act({ type: 'resizeRow', index: 2, px: 300 }), { declare: { shown: { detail: true, peer: true, third: true } } }],
      { stored: [['main', 400], ['detail', 840], ['peer', 300]], drawn: [400, 840, 300] });
  });
  it('A: a row without a preference gets the default height on any screen', () => {
    const events: Step[] = [{ declare: { shown: { low: true } } }];
    check({ record: record([[upper, 400]]), area: 300 }, events, { stored: [['main', 400], ['low', 360]], drawn: [300, 300] });
    check({ record: record([[upper, 400]]), area: 300 }, [...events, act({ type: 'activate', panelId: 'tab' }), { open: 'A', area: 900 }], { stored: [['main', 400], ['low', 360]], drawn: [400, 360] });
  });
  it('F4: a drag of another row and a later member keep the declared height', () => {
    const pending: Step[] = [act(hide('detail')), area(null), { declare: withPeer }, area(600), act({ type: 'resizeRow', index: 0, px: 450 })];
    const expected: Rows = { stored: [['main', 450], ['peer', 900]], drawn: [450, 600] };
    const start = { ...withDetail, record: detailAt500, area: 600 };
    check(start, pending, expected);
    check(start, [...pending, { declare: withThird }], expected);
    expect(run(steps, start, pending).state.sharedRows).toEqual({ details: { height: 900 } });
  });
  it.each<[string, Step[]]>([
    ['v1: declared while narrow, then widened', [area(null), { declare: withPeer }, area(900)]],
    ['v2: widened and declared in one render', [area(null), { declare: withPeer, area: 900 }]],
    ['v3: another scope with the member while narrow, then widened', [area(null), { open: 'B', declare: withPeer }, area(900)]],
    ['v3b: widened, another scope and the member in one render', [area(null), { open: 'B', declare: withPeer, area: 900 }]],
  ])('F5 %s', (_name, events) => {
    check({ ...withDetail, record: hiddenDetail, area: 600 }, events, { stored: [['main', 400], ['peer', 900]], drawn: [400, 900] });
  });
  it.each<[string, Command]>([
    ['the menu', { type: 'move', panelId: 'peer', target: { panelId: 'main', position: 'center' } }],
    ['a drop', { type: 'engineEdit', edit: { kind: 'drop', panels: ['peer'], whole: false, target: { panelId: 'main', position: 'center' } } }],
    ['a new structure', { type: 'engineEdit', edit: { kind: 'structure', root: group('main', 'tab', 'peer') } }],
  ])('F6: a row that takes a member by %s keeps its own height', (_name, command) => {
    const result = run(steps, { ...withDetail, record: detailAt500, area: 600 }, [act(hide('detail')), area(null), { declare: withPeer }, area(600), act(command)]);
    expect(rows(result)).toEqual({ stored: [['main', 400]], drawn: [400] });
    expect(result.state.sharedRows).toEqual({ details: { height: 900 } });
  });
  it('N1: a later declaration does not lower a raised row', () => {
    check({ ...withDetail, record: detailAt500, area: 900 }, [{ declare: { ...withPeer, prefs: { detail: 500, peer: 600 } } }, { declare: { ...withThird, prefs: { detail: 500, peer: 600 } } }],
      { stored: [['main', 400], ['detail', 600]], drawn: [400, 600] });
  });
  it('N3: an area that grows with the declaration limits the new height', () => {
    check({ ...withDetail, record: hiddenDetail, area: 600 }, [{ declare: withPeer, area: 900 }], { stored: [['main', 400], ['peer', 900]], drawn: [400, 900] });
  });
  it('N4: a height declared on a small area is stored whole and drawn whole after the next opening', () => {
    const small: Step[] = [area(400), { declare: withPeer }];
    const start = { ...withDetail, record: hiddenDetail, area: 600 };
    check(start, small, { stored: [['main', 400], ['peer', 900]], drawn: [400, 400] });
    check(start, [...small, area(900)], { stored: [['main', 400], ['peer', 900]], drawn: [400, 400] });
    check(start, [...small, act({ type: 'activate', panelId: 'tab' }), { open: 'A', area: 900 }], { stored: [['main', 400], ['peer', 900]], drawn: [400, 900] });
  });

  it('a raise on a small area draws the row no lower than before', () => {
    check({ record: record([[upper, 400], [group('low'), 500]]), shown: { low: true }, area: 900 }, [area(300), { declare: { prefs: { main: 800 } } }],
      { stored: [['main', 800], ['low', 500]], drawn: [400, 500] });
  });
  it.each<Command>([{ type: 'reset' }, { type: 'preset', id: 'base' }])('a $type that finds the same heights limits them by the area of now', command => {
    const start = { prefs: { main: 900 }, area: 300 };
    const stored: Rows['stored'] = [['main', 900]];
    check(start, [area(600)], { stored, drawn: [300] });
    check(start, [area(600), act(command)], { stored, drawn: [600] });
    check(start, [area(600), act(command), area(400), act(command)], { stored, drawn: [400] });
  });
  // Rare orders that `rowHeights.laws` found.
  it('a hide of rows without heights is not undone past the answer that gave them one', () => {
    check({ shown: { peer: true }, area: 300 }, [act(hide('peer')), { declare: { prefs: { main: 900 } } }, area(600), act(show('peer'))],
      { stored: [['main', 900], ['peer', 360]], drawn: [300, 360] });
  });
  it('a preference that a minimum hides on screen ends the undo record that is lower', () => {
    const { state } = run(false, { shown: { detail: true, peer: true }, prefs: { main: 300 }, area: 300 },
      [act(hide('peer')), { declare: { prefs: { main: 300, detail: 480 }, minimum: 700 } }]);
    expect([state.preferredSeen, state.hiddenLayout]).toEqual([{ main: 300, detail: 480 }, undefined]);
  });
  it('a Stack layout that comes back takes its limit from the area, not from a minimum of then', () => {
    check({ shown: { detail: true, third: true }, prefs: { main: 300 }, minimum: 700, area: 300 },
      [act({ type: 'mode', mode: 'fit' }), { declare: { prefs: { main: 300, third: 900 } } }, act({ type: 'mode', mode: 'stack' }), { declare: { minimum: 200 } }],
      { stored: [['main', 300], ['detail', 900]], drawn: [300, 300] });
  });
  it('a member that takes the place of another draws the row under the same limit', () => {
    const dropThird = act({ type: 'engineEdit', edit: { kind: 'drop', panels: ['third'], whole: false, target: { below: 0 } } });
    const { drawn } = run(steps, { shown: { detail: true, peer: true, third: true }, minimum: 700, area: 300 },
      [{ declare: { shown: { detail: true, third: true } } }, dropThird, { declare: { shown: { peer: true, third: true } } }]);
    expect(drawn[2]).toBe(300);
  });
  it('a raise counts from what the screen drew, also when the whole layout got the height later on a higher screen', () => {
    check({ record: record([[upper, 200], [group('detail'), 200]]), area: 300 },
      [{ declare: { prefs: { peer: 480 } } }, { declare: { shown: { peer: true } } }, area(900),
        { declare: { shown: { detail: true, peer: true }, prefs: { peer: 480, detail: 300 } } }, area(300), { declare: { prefs: { peer: 480, detail: 900 } } }],
      { stored: [['main', 200], ['detail', 900]], drawn: [200, 300] });
  });
  it('an opening stores the same heights in the whole layout before a measurement as after one', () => {
    const swapped = act({ type: 'engineEdit', edit: { kind: 'structure', root: split('column', [1, 1], group('third'), group('main', 'tab')) } });
    const opened = (at: Area) => run(steps, { shown: { third: true }, record: record([[upper, 250], [split('row', [1, 1], group('detail'), group('peer')), 200]], memory(250)), area: 300 },
      [swapped, { open: 'A', declare: { shown: { third: true, peer: true }, prefs: { peer: 300 } }, area: at }]).state;
    expect(rowsIn(opened(null).wholeLayout)).toEqual(rowsIn(opened(300).wholeLayout));
  });
});

describe.each([['without steps', false], ['with steps', true]] as const)('a dragged height has no limit, %s', (_, steps) => {
  const start: Start = { shown: { detail: true, low: true }, record: record([[upper, 200], [group('detail'), 900], [group('low'), 250]], memory(900)), area: 300 };
  const drag = (px: number) => act({ type: 'resizeRow', index: 1, px });
  const stored: Rows['stored'] = [['main', 200], ['detail', 900], ['low', 250]];
  it.each<[string, Step[]]>([
    ['at once', []],
    ['on a smaller area', [area(300)]],
    ['after a hide and a show', [area(300), act(hide('detail')), act(show('detail'))]],
    ['after a hide and a show of its neighbour', [area(300), act(hide('low')), act(show('low'))]],
  ])('a drag up to the height the row wished for ends its limit, %s', (_name, events) => {
    const before = run(steps, start, [area(900)]);
    expect(rows(before)).toEqual({ stored, drawn: [200, 300, 250] });
    const dragged = run(steps, start, [area(900), drag(900)]);
    expect(rows(dragged)).toEqual({ stored, drawn: [200, 900, 250] });
    expect(sameStored(before.state, dragged.state)).toBe(true);
    expect(rows(run(steps, start, [area(900), drag(900), ...events]))).toEqual({ stored, drawn: [200, 900, 250] });
  });
  // The whole layout keeps the dragged height. Without steps the row is a new one of the remembered height, given at 300.
  it('a dragged row whose panel left and came back', () => {
    const away: Step[] = [area(900), drag(900), area(300), { declare: { shown: { low: true } } }, { declare: { shown: { detail: true, low: true } } }];
    const back = run(steps, start, away);
    const found = back.stored.findIndex(([id]) => id === 'detail');
    expect([back.stored[found], back.drawn[found]]).toEqual([['detail', 900], steps ? 900 : 300]);
  });
  it('a drag to the height the row is drawn at changes nothing', () => {
    const [before, after] = [[area(900)], [area(900), drag(300)]].map(events => run(steps, start, events).state);
    expect(after).toStrictEqual(before);
  });
});

describe.each([['without steps', false], ['with steps', true]] as const)('a preference declared in Fit, %s', (_, steps) => {
  const toFit = act({ type: 'mode', mode: 'fit' });
  const toStack = act({ type: 'mode', mode: 'stack' });
  const inFit = { version: 2, preset: 'base', layout: { mode: 'fit', root: split('column', [1, 1], upper, group('detail')) }, ...memory(500), preferredSeen: { detail: 500 } };
  const higher: Step = { declare: { prefs: { detail: 900 } } };
  it.each<[string, object, Step[]]>([
    ['first entered', inFit, [higher, toStack]],
    ['entered again', detailAt500, [toFit, higher, toStack]],
    ['entered while the area is unknown', inFit, [area(null), higher, toStack, area(600)]],
  ])('raises the row and the memory when Stack is %s', (_name, stored, events) => {
    const result = run(steps, { ...withDetail, record: stored, area: 600 }, events);
    expect([result.stored[1], result.drawn[1]]).toEqual([['detail', 900], 600]);
    expect(result.state).toMatchObject({ sharedRows: { details: { height: 900 } }, preferredSeen: { detail: 900 } });
  });
  it('leaves the remembered height alone when it was answered before', () => {
    const result = run(steps, { ...withDetail, record: inFit, area: 600 }, [toStack]);
    expect([result.stored[1], result.state.sharedRows]).toEqual([['detail', 500], { details: { height: 500 } }]);
  });
  it('is not answered for a hidden panel before a row holds it', () => {
    const start = { ...withDetail, record: detailAt500, area: 600 };
    const events = [act(hide('detail')), toFit, higher, toStack];
    expect(run(steps, start, events).state).toMatchObject({ sharedRows: { details: { height: 500 } }, preferredSeen: { detail: 500 } });
    const shown = run(steps, start, [...events, act(show('detail'))]);
    expect([shown.stored[1], shown.drawn[1]]).toEqual([['detail', 900], 600]);
    expect(shown.state).toMatchObject({ sharedRows: { details: { height: 900 } }, preferredSeen: { detail: 900 } });
    expect(shown.state.wholeLayout).toBeUndefined();
  });
});

describe.each([['without steps', false], ['with steps', true]] as const)('limits through what the laws do not generate, %s', (_, steps) => {
  it('a row lower than the minimums of its parts is divided into rows of those minimums', () => {
    const column = split('row', [1, 1], split('column', [1, 1], group('detail'), group('extra')), group('peer'));
    const start: Start = { shown: { detail: true, extra: true, peer: true }, record: record([[upper, 200], [column, 900]]), area: 300 };
    expect(run(steps, start, []).drawn).toEqual([200, 300]);
    expect(rows(run(steps, start, [act(hide('peer'))]))).toEqual({ stored: [['main', 200], ['detail', 450], ['extra', 450]], drawn: [200, 200, 200] });
  });
  // Only the remembered height is written here: nobody declares a preference.
  it.each<[string, Step[]]>([
    ['before the first area', [area(null), { declare: { shown: { detail: true } } }, { declare: { shown: { detail: true, peer: true } } }, area(600)]],
    ['across the first area', [area(null), { declare: { shown: { detail: true } } }, area(600), { declare: { shown: { detail: true, peer: true } } }]],
    ['after the first area', [{ declare: { shown: { detail: true } } }, { declare: { shown: { detail: true, peer: true } } }]],
  ])('a member that leaves and returns %s: the row takes the remembered height', (_name, events) => {
    const pair = split('row', [1, 1], group('detail'), group('peer'));
    const start: Start = { shown: { detail: true, peer: true }, record: record([[upper, 400], [pair, 500]], memory(840)), area: 600 };
    // With steps the whole layout holds the height of the row, so the memory is not asked.
    const [px, drawn] = steps ? [500, 500] : [840, 600];
    const comesBack = events.filter(event => 'declare' in event).at(-1);
    const left = events.filter(event => event !== comesBack);
    for (const sequence of [left, events]) expect(rows(run(steps, start, sequence))).toEqual({ stored: [['main', 400], ['detail', px]], drawn: [400, drawn] });
  });
  const box = { x: 8, y: 8, width: 320, height: 200 };
  it.each<[string, Command, Command]>([
    ['collapsed and docked', { type: 'collapse', panelId: 'peer', edge: 'left' }, { type: 'dock', panelId: 'peer' }],
    ['floated and docked', { type: 'float', panelId: 'peer', box }, { type: 'dock', panelId: 'peer' }],
    ['collapsed and pinned', { type: 'collapse', panelId: 'peer', edge: 'left' }, { type: 'pinOpen', panelId: 'peer' }],
  ])('a row keeps its limit while one of its own panels is %s', (_name, away, back) => {
    const pair = split('row', [1, 1], group('detail'), group('peer'));
    const start: Start = { shown: { detail: true, peer: true }, record: record([[upper, 200], [pair, 900]]), area: 300 };
    const kept: Rows = { stored: [['main', 200], ['detail', 900]], drawn: [200, 300] };
    expect(rows(run(steps, start, [area(900), act(away)]))).toEqual(kept);
    expect(rows(run(steps, start, [area(900), act(away), act(back)]))).toEqual(kept);
  });
  // The whole layout keeps the row with its limit. Without steps nothing keeps it: `show` makes a new row of the remembered height, given at 600.
  // The other two put the panel beside its neighbour as a tab, whose row keeps its own height.
  it.each<[string, Command, Command]>([
    ['collapsed and shown', { type: 'collapse', panelId: 'detail', edge: 'left' }, { type: 'show', panelId: 'detail' }],
    ['collapsed and pinned', { type: 'collapse', panelId: 'detail', edge: 'left' }, { type: 'pinOpen', panelId: 'detail' }],
    ['floated and shown', { type: 'float', panelId: 'detail', box }, { type: 'show', panelId: 'detail' }],
    ['floated and docked', { type: 'float', panelId: 'detail', box }, { type: 'dock', panelId: 'detail' }],
  ])('a limited row whose panel is %s', (_name, away, back) => {
    const start: Start = { shown: { detail: true, low: true }, record: record([[upper, 200], [group('detail'), 900], [group('low'), 250]], memory(900)), area: 300 };
    const result = run(steps, start, [area(600), act(away), act(back)]);
    const found = rowsIn(result.state.layout).findIndex(({ panels }) => panels.includes('detail'));
    expect([rowsIn(result.state.layout)[found], result.drawn[found]]).toEqual(steps ? [{ panels: ['detail'], px: 900, apart: true }, 300]
      : back.type === 'show' ? [{ panels: ['detail'], px: 900, apart: true }, 600] : [{ panels: ['low', 'detail'], px: 250, apart: false }, 250]);
  });
  it('the arrangement a mode was entered with keeps no limit, which nothing would ever resolve', () => {
    const start: Start = { ...withDetail, record: detailAt500, area: null };
    const { otherMode } = run(steps, start, [act({ type: 'mode', mode: 'fit' }), act({ type: 'mode', mode: 'stack' })]).state;
    expect(rowsIn(otherMode?.entered).map(({ px }) => px)).toEqual([400, 500]);
    expect(otherMode?.entered.mode === 'stack' && otherMode.entered.rows.map(row => row[LIMIT])).toEqual([undefined, undefined]);
  });
});

describe('parts of one row of the whole layout share its limit (with steps)', () => {
  const column = split('row', [1, 1], split('column', [1, 1], group('detail'), group('extra')), group('peer'));
  const start: Start = { shown: { detail: true, extra: true, peer: true }, record: record([[upper, 400], [column, 900]]), area: 600 };
  const without = (...ids: PanelId[]): Step => ({ declare: { shown: { detail: true, extra: true, peer: true, ...Object.fromEntries(ids.map(id => [id, false])) } } });

  it('a part gets higher when its sibling leaves, up to what both were drawn at', () => {
    expect(rows(run(true, start, [without('peer')]))).toEqual({ stored: [['main', 400], ['detail', 450], ['extra', 450]], drawn: [400, 300, 300] });
    expect(rows(run(true, start, [without('peer'), without('peer', 'extra')]))).toEqual({ stored: [['main', 400], ['detail', 900]], drawn: [400, 600] });
    expect(rows(run(true, start, [without('peer'), without('peer', 'extra'), without('peer')]))).toEqual({ stored: [['main', 400], ['detail', 450], ['extra', 450]], drawn: [400, 300, 300] });
  });
  it('a row that comes back whole is drawn as high as its parts were together, a dragged one among them', () => {
    const dragged = act({ type: 'resizeRow', index: 1, px: 350 });
    expect(rows(run(true, start, [without('peer'), dragged]))).toEqual({ stored: [['main', 400], ['detail', 350], ['extra', 450]], drawn: [400, 350, 300] });
    expect(rows(run(true, start, [without('peer'), dragged, without()]))).toEqual({ stored: [['main', 400], ['detail', 800]], drawn: [400, 650] });
  });
  it('a raise on screen also replaces the limit in the whole layout', () => {
    const two: Start = { shown: { detail: true, extra: true }, record: record([[upper, 200], [group('detail'), 480], [group('extra'), 250]]), area: 300 };
    const raised: Step[] = [{ declare: { shown: { detail: true } } }, area(900), { declare: { prefs: { detail: 800 } } }];
    const expected: Rows = { stored: [['main', 200], ['detail', 800]], drawn: [200, 800] };
    expect(rows(run(true, two, raised))).toEqual(expected);
    expect(rowsIn(run(true, two, raised).state.wholeLayout).map(({ px }) => px)).toEqual([200, 800, 250]);
    expect(rows(run(true, two, [...raised, { declare: { shown: {} } }, { declare: { shown: { detail: true } } }]))).toEqual(expected);
    expect(rows(run(true, two, [...raised, { declare: { shown: { extra: true } } }, { declare: { shown: { detail: true } } }]))).toEqual(expected);
  });
  it('parts whose limits wait are drawn as high together as each of them would be', () => {
    const drag = (index: number, px: number) => act({ type: 'resizeRow', index, px });
    const raised: Step[] = [without('peer'), drag(1, 500), drag(2, 300), area(null), { declare: { prefs: { detail: 900, extra: 900 } } }];
    expect(rows(run(true, start, [...raised, area(400)]))).toEqual({ stored: [['main', 400], ['detail', 900], ['extra', 900]], drawn: [400, 500, 400] });
    const whole: Rows = { stored: [['main', 400], ['detail', 1800]], drawn: [400, 900] };
    expect(rows(run(true, start, [...raised, without(), area(400)]))).toEqual(whole);
    expect(rows(run(true, start, [...raised, without(), act(hide('peer')), act(show('peer')), area(400)]))).toEqual(whole);
    expect(rows(run(true, start, [...raised, without(), area(400), act(hide('peer')), act(show('peer'))]))).toEqual(whole);
  });
  it('a part whose limit waits counts with no more than its height', () => {
    const raised: Step[] = [without('peer'), act({ type: 'resizeRow', index: 1, px: 300 }), act({ type: 'resizeRow', index: 2, px: 300 }), area(null),
      { declare: { prefs: { detail: 480, extra: 900 } } }];
    expect(rows(run(true, start, [...raised, area(600)]))).toEqual({ stored: [['main', 400], ['detail', 480], ['extra', 900]], drawn: [400, 480, 600] });
    expect(rows(run(true, start, [...raised, without(), area(600)]))).toEqual({ stored: [['main', 400], ['detail', 1380]], drawn: [400, 1080] });
  });
});

/** Found when `rowHeights.laws` began to accept one height for every row: the numbers of these are written out from the model. */
describe('one source for every height', () => {
  const pair = split('row', [1, 1], group('detail'), group('peer'));
  const column = (height: number) => record([[upper, 201], [split('row', [1, 1], split('column', [1, 1], group('detail'), group('extra')), group('peer')), height]]);
  const detailAndExtra = { detail: true, extra: true };
  const moveIn = (panelId: PanelId, target: PanelId, position: 'center' | 'right'): Step => act({ type: 'move', panelId, target: { panelId: target, position } });

  it('with steps, a panel dropped to a row of its own is given its height at that moment', () => {
    const drop = act({ type: 'engineEdit', edit: { kind: 'drop', panels: ['peer'], whole: false, target: { below: 0 } } });
    const start = { shown: { peer: true }, prefs: { peer: 900 }, record: record([[upper, 250], [pair, 900]]), area: 301 };
    expect(run(true, start, [area(303), drop], 900).drawn[0]).toBe(303);
  });
  it('with steps, a panel taken into a row counts in the limit of that row with what it is drawn at', () => {
    const start = { shown: { detail: true, third: true, low: true, extra: true }, prefs: { third: 900 }, record: column(200), area: 301 };
    const { state } = run(true, start, [act({ type: 'resizeRow', index: 0, px: 249 }), { declare: { shown: { detail: true, third: true, extra: true } } }]);
    const joined = state.layout.mode === 'stack' ? state.layout.rows.find(({ node }) => JSON.stringify(node).includes('detail')) : undefined;
    // 900, 200 and 360, drawn at 301, 200 and 301. When the last leaves, the first has 9/11 of 1460 and of 802.
    expect([joined?.px, joined?.[LIMIT]]).toEqual([1195, 656]);
  });
  // Its limit is that of the opening, 301: a hide gives no number, and the minimums of the parts are no part of the row.
  it('with steps, the row a column stood for keeps its limit when a part is hidden', () => {
    expect(run(true, { shown: detailAndExtra, record: column(302), area: 301 }, [act(hide('detail'))], 900).drawn[1]).toBe(301);
  });
  it('with steps, a raise of one part of a column counts the others as they are drawn', () => {
    const start = { shown: detailAndExtra, record: column(402), area: 301 };
    const { state } = run(true, start, [{ declare: { prefs: { detail: 303 } } }, { declare: { shown: { ...detailAndExtra, peer: true } } }]);
    expect(state.layout.mode === 'stack' && state.layout.rows.map(row => [row.px, row[LIMIT]])[1]).toEqual([504, 502]);
  });
  it('without steps, a part of a divided row that takes the remembered height is not drawn lower', () => {
    const shared = record([[upper, 201], [split('row', [1, 1], split('column', [1, 1], group('detail'), group('extra')), group('peer')), 850]], memory(900));
    const drawn = run(false, { shown: { ...detailAndExtra, peer: true }, record: shared, area: 901 }, [area(303), { declare: { shown: detailAndExtra } }], 303);
    expect(drawn.stored).toEqual([['main', 201], ['detail', 900], ['extra', 425]]);
    expect(drawn.drawn[1]).toBe(425);
  });
  it('with steps, the whole layout gets the limit the screen ended with', () => {
    const start = { shown: { detail: true, peer: true }, minimum: 700, record: record([[upper, 201], [group('detail'), 250]]), area: 301 };
    const events: Step[] = [{ declare: { prefs: { peer: 900 } } }, { declare: { minimum: 200 } }, { declare: { shown: { peer: true } } }, moveIn('peer', 'main', 'center'), { declare: { shown: { peer: true, detail: true } } }];
    expect(run(true, start, events, 900).drawn[1]).toBe(700);
  });
  it.each([['without steps', false], ['with steps', true]] as const)('a limit that waits is divided to the pixel when the area is known, %s', (_, steps) => {
    const uneven = split('row', [1, 1], split('column', [1, 2], group('detail'), group('extra')), group('peer'));
    const start = { shown: { ...detailAndExtra, peer: true }, record: record([[upper, 201], [uneven, 1501]]), area: null };
    expect(run(steps, start, [act({ type: 'delete', panelId: 'peer' }), { declare: { shown: detailAndExtra } }, area(1000)], 5000)).toMatchObject({ drawn: [201, 333, 667] });
  });
  it('with steps, a second raise of a part counts from what the screen drew, not from the whole row', () => {
    const start = { shown: { low: true }, record: column(202), area: 301 };
    const events: Step[] = [{ declare: { shown: { ...detailAndExtra, low: true }, prefs: { detail: 303 } } }, { declare: { prefs: { detail: 900 } } }];
    expect(run(true, start, events, 900).drawn[1]).toBe(301);
  });
  it('with steps, a declared preference limits the whole row to what its parts were drawn at together', () => {
    const start = { shown: { detail: true }, record: column(500), area: 1000 };
    const events: Step[] = [act({ type: 'resizeRow', index: 1, px: 600 }), area(300), { declare: { shown: detailAndExtra, prefs: { detail: 700 } } }];
    // `detail` was drawn at 600 before `extra` came to take half of it.
    expect(rows(run(true, start, events, 5000))).toEqual({ stored: [['main', 201], ['detail', 700], ['extra', 300]], drawn: [201, 600, 300] });
    expect(rows(run(true, start, [...events, { declare: { shown: { detail: true } } }], 5000))).toEqual({ stored: [['main', 201], ['detail', 1000]], drawn: [201, 900] });
  });
  it.each<[PanelId, PanelId]>([['third', 'peer'], ['peer', 'third']])('with steps, a deletion of %s while it is away leaves the row the limit of its parts together', (gone, back) => {
    const three = split('row', [1, 1, 1], split('column', [1, 1], group('detail'), group('extra')), group('peer'), group('third'));
    const start = { shown: { ...detailAndExtra, peer: true, third: true }, record: record([[upper, 201], [three, 902]]), area: 300 };
    const events: Step[] = [{ declare: { shown: detailAndExtra } }, act({ type: 'delete', panelId: gone })];
    // The two parts are drawn at the minimum of 200 each, so the row that they become again is drawn at 400.
    expect(run(true, start, events, 5000).drawn).toEqual([201, 200, 200]);
    expect(rows(run(true, start, [...events, { declare: { shown: { ...detailAndExtra, [back]: true } } }], 5000))).toEqual({ stored: [['main', 201], ['detail', 902]], drawn: [201, 400] });
  });
  it('with steps, an edit of another row lets no part of a shared limit grow', () => {
    const start = { shown: { ...detailAndExtra, peer: true }, record: column(900), area: 600 };
    const divided: Step[] = [{ declare: { shown: detailAndExtra } }, area(900)];
    expect(run(true, start, divided).drawn).toEqual([201, 300, 300]);
    expect(run(true, start, [...divided, act({ type: 'activate', panelId: 'tab' })]).drawn).toEqual([201, 300, 300]);
  });
  it.each<[string, Step[]]>([
    ['with the arrival of another panel', [{ declare: { shown: { third: true, detail: true }, prefs: { third: 900 } } }]],
    ['before it', [{ declare: { prefs: { third: 900 } } }, { declare: { shown: { third: true, detail: true } } }]],
  ])('a preference of a hidden panel is not lost when its undo record ends, declared %s', (_, events) => {
    const start = { shown: { third: true }, record: record([[upper, 400], [group('third'), 500]], memory(500)), area: 1000 };
    const hidden = run(false, start, [act(hide('third')), ...events]);
    expect(hidden.state.preferredSeen).toBeUndefined();
    expect(run(false, start, [act(hide('third')), ...events, act(show('third'))]).stored).toEqual([['main', 400], ['detail', 900]]);
  });
  it.each([['without steps', false], ['with steps', true]] as const)('two rows that share a height remember the higher answer, %s', (_, steps) => {
    const start = { shown: { peer: true, third: true }, record: record([[upper, 201], [split('row', [1, 1], group('peer'), group('third')), 500]], memory(500)), area: 300 };
    const { state } = run(steps, start, [act({ type: 'moveBelow', panelId: 'third' }), act({ type: 'resizeRow', index: 1, px: 499 }), act({ type: 'resizeRow', index: 2, px: 360 }), { declare: { prefs: { peer: 481, third: 480 } } }]);
    expect(state.preferredSeen).toEqual({ peer: 481, third: 480 });
    expect(state.sharedRows?.details?.height).toBe(481);
  });
  it('with steps, a row without a height in the whole layout gets the one it has on screen, not a lower preference', () => {
    const reorder = act({ type: 'engineEdit', edit: { kind: 'structure', root: split('column', [1, 1], group('third'), group('main', 'tab')) } });
    const start = { shown: { third: true }, record: record([[upper, 201], [pair, 250]]), area: 301 };
    const shown = { third: true, peer: true };
    const events: Step[] = [reorder, { declare: { shown } }, { declare: { prefs: { peer: 303 } } }, { declare: { shown: { ...shown, low: true } } }, { declare: { revision: 4 } }];
    expect(run(true, start, events).stored).toEqual([['third', 360], ['peer', 360], ['main', 201], ['low', 360]]);
  });
  it('with steps, rows left by a deletion keep their heights when a panel nobody placed leaves', () => {
    const above = act({ type: 'move', panelId: 'main', target: { panelId: 'peer', position: 'top' } });
    const start = { shown: { detail: true, peer: true }, minimum: 700, area: 301 };
    const events: Step[] = [above, { declare: { shown: { peer: true, low: true } } }, act({ type: 'delete', panelId: 'detail' }), { declare: { shown: { peer: true } } }];
    expect(run(true, start, events).stored).toEqual([['tab', 300], ['main', 350], ['peer', 350]]);
  });
  it.each([['without steps', false], ['with steps', true]] as const)('a panel that is moved into a row leaves its height and limit, %s', (_, steps) => {
    const start = { shown: { detail: true, low: true }, record: record([[upper, 201], [group('detail'), 900], [group('low'), 250]]), area: 300 };
    expect(rows(run(steps, start, [area(600), moveIn('low', 'detail', 'right')], 5000))).toEqual({ stored: [['main', 201], ['detail', 900]], drawn: [201, 300] });
  });
});

/** The drawing of the rows, without their names, after each of `sequences`. */
const drawnAfter = (steps: boolean, start: Start, ...sequences: Step[][]) => sequences.map(events => run(steps, start, events).drawn);

describe.each([['without steps', false], ['with steps', true]] as const)('a raise counts from what the person saw, %s', (_, steps) => {
  it('not from a minimum that comes with it', () => {
    const start: Start = { shown: { detail: true }, record: record([[upper, 201], [group('detail'), 800]]), area: 300 };
    const both: Step[] = [area(400), { declare: { minimum: 700, prefs: { detail: 900 } } }];
    expect(drawnAfter(steps, start, [area(400)], both, [...both, { declare: { minimum: 200 } }])).toEqual([[201, 300], [201, 700], [201, 400]]);
  });
  it('not from the minimum of a panel that comes into the row with its preference', () => {
    const start: Start = { shown: { peer: true }, minimum: 700, record: record([[upper, 201], [group('peer'), 800]], memory(800)), area: 300 };
    const comes: Step = { declare: { shown: { peer: true, detail: true }, prefs: { detail: 900 } } };
    expect(drawnAfter(steps, start, [comes], [comes, { declare: { shown: { peer: true } } }])).toEqual([[201, 700], [201, 300]]);
  });
  it('not from the minimum of a panel that is shown in the row with its preference', () => {
    const pair = split('row', [1, 1], group('peer'), group('detail'));
    const start: Start = { shown: { peer: true, detail: true }, record: record([[upper, 201], [pair, 800]]), area: 300 };
    const shown: Step[] = [act(hide('detail')), { declare: { minimum: 700, prefs: { detail: 900 } } }, act(show('detail'))];
    expect(drawnAfter(steps, start, shown, [...shown, act(hide('detail'))])).toEqual([[201, 700], [201, 300]]);
  });
  it('but from a minimum that held before', () => {
    const start: Start = { shown: { detail: true }, minimum: 700, record: record([[upper, 201], [group('detail'), 800]]), area: 300 };
    expect(drawnAfter(steps, start, [{ declare: { minimum: 200, prefs: { detail: 900 } } }])).toEqual([[201, 700]]);
  });
});

/** How many different objects `value` is made of: what a state keeps in memory, limits too. */
function objectsIn(value: unknown, seen = new Set<object>()): number {
  if (typeof value !== 'object' || value === null || seen.has(value)) return seen.size;
  seen.add(value);
  Reflect.ownKeys(value).forEach(key => { objectsIn(Reflect.get(value, key), seen); });
  return seen.size;
}

describe('an unchanged projection keeps the limit of the whole layout (with steps)', () => {
  const uneven = split('row', [1, 1], split('column', [1, 2], group('detail'), group('extra')), group('peer'));
  const shown = { detail: true, extra: true, peer: true };
  const rounds = (count: number): Step[] => Array.from({ length: count }, () => [act(hide('peer')), act(show('peer'))]).flat();
  it('thirty rounds of hide and show before the first area keep one waiting limit', () => {
    const start: Start = { shown, record: record([[upper, 201], [uneven, 1501]]), area: null };
    const [once, often] = [rounds(1), rounds(30)].map(events => run(true, start, events).state);
    expect(objectsIn(often)).toBe(objectsIn(once));
    expect(drawnAfter(true, start, [...rounds(30), area(1000)], [...rounds(30), act(hide('peer')), area(1000)])).toEqual([[201, 1000], [201, 333, 667]]);
  });
  it.each<[string, Command]>([
    ['a tab click', { type: 'activate', panelId: 'tab' }],
    ['a drag of another row', { type: 'resizeRow', index: 0, px: 250 }],
  ])('%s does not work out the limit of a column again, whose parts a minimum draws higher', (_name, command) => {
    const start: Start = { shown, record: record([[upper, 202], [uneven, 900]]), area: 300 };
    const limitOf = (events: Step[]) => {
      const { wholeLayout } = run(true, start, events).state;
      return wholeLayout?.mode === 'stack' ? wholeLayout.rows[1]?.[LIMIT] : undefined;
    };
    const divided: Step = { declare: { shown: { ...shown, peer: false } } };
    expect([limitOf([divided]), limitOf([divided, act(command)])]).toEqual([300, 300]);
  });
  it('a panel nobody placed that is moved away from below an odd column leaves its limit', () => {
    const odd: Start = { shown: { detail: true, extra: true, low: true }, area: 301,
      record: record([[upper, 250], [split('row', [1, 1], split('column', [1, 1], group('detail'), group('extra')), group('peer')), 963]]) };
    const away: Step[] = [act({ type: 'move', panelId: 'low', target: { panelId: 'main', position: 'center' } }), { declare: { shown: { detail: true, extra: true, low: true, peer: true } } }];
    expect(rows(run(true, odd, away))).toEqual({ stored: [['main', 250], ['detail', 963]], drawn: [250, 301] });
  });
});

/**
 * `rowHeights.laws` takes the rows, their weights and their stored heights from the engine, so a fault in these can go through it unseen. Here they are
 * written out. The weights of a divided row are in E and «a part gets higher when its sibling leaves», the rounding of its limit in «divided to the pixel».
 */
describe('what the expectation reads from the engine', () => {
  const pair = split('row', [1, 1], group('peer'), group('third'));
  it('with steps, a row of the whole layout that takes in a panel nobody placed is as high as its parts, which keep their heights', () => {
    const column = split('row', [1, 1], split('column', [1, 1], group('detail'), group('extra')), group('peer'));
    const start: Start = { shown: { detail: true, extra: true }, record: record([[upper, 201], [column, 800]]), area: 300 };
    const low = { detail: true, extra: true, low: true };
    const events: Step[] = [{ declare: { shown: low } }, act({ type: 'activate', panelId: 'tab' })];
    const taken = run(true, start, events);
    expect(rowsIn(taken.state.wholeLayout).map(({ panels, px }) => [panels, px])).toEqual([[['main', 'tab'], 201], [['detail', 'extra', 'low', 'peer'], 1160]]);
    expect(rows(run(true, start, [...events, { declare: { shown: { ...low, peer: true } } }], 5000)))
      .toEqual({ stored: [['main', 201], ['detail', 1160]], drawn: [201, 900] });
    expect(rows(run(true, start, [...events, { declare: { shown: { ...low, peer: true } } }, { declare: { shown: low } }], 5000)))
      .toEqual({ stored: [['main', 201], ['detail', 400], ['extra', 400], ['low', 360]], drawn: [201, 310, 311, 279] });
  });
  it('with steps, a panel moved below out of a row whose other panel is away gets a new row', () => {
    const start: Start = { shown: { peer: true, low: true }, prefs: { peer: 900 }, record: record([[upper, 201], [pair, 900], [group('low'), 250]]), area: 301 };
    const below = act({ type: 'moveBelow', panelId: 'peer' });
    expect(rows(run(true, start, [area(303), below], 900))).toEqual({ stored: [['main', 201], ['low', 250], ['peer', 900]], drawn: [201, 250, 303] });
  });
  it('without steps, a panel that comes back to the row it was given has the height and limit of then', () => {
    const start: Start = { shown: { peer: true, third: true }, prefs: { peer: 900 }, record: record([[upper, 201], [pair, 900]], { ...memory(900), preferredSeen: { peer: 900 } }), area: 300 };
    const leaves: Step[] = [act({ type: 'moveBelow', panelId: 'peer' }), { declare: { shown: { third: true } } }, area(600), { declare: { shown: { third: true, peer: true } } }];
    expect(rows(run(false, start, leaves, 5000))).toEqual({ stored: [['main', 201], ['third', 900], ['peer', 900]], drawn: [201, 300, 300] });
  });
  it.each([['without steps', false], ['with steps', true]] as const)('a new row without a preference has 360, %s', (_, steps) => {
    const start: Start = { record: record([[upper, 201]]), area: 600 };
    expect(rows(run(steps, start, [{ declare: { shown: { low: true } } }]))).toEqual({ stored: [['main', 201], ['low', 360]], drawn: [201, 360] });
  });
});

/** Law 5: a height that the person's own action sets or restores comes before a preference declared earlier. */
describe.each([['without steps', false], ['with steps', true]] as const)('an action of the person comes before an earlier preference, %s', (_, steps) => {
  const start: Start = { shown: { detail: true }, prefs: { detail: 440 }, record: record([[upper, 201], [group('detail'), 440]], { preferredSeen: { detail: 440 } }), area: 900 };
  const later = (d: Start['shown'], prefs: Start['prefs']): Step[] => [{ declare: { shown: { ...d, extra: true }, prefs } }, ...(steps ? [{ declare: { shown: { extra: true }, prefs } }, { declare: { shown: { ...d, extra: true }, prefs } }] : [])];
  // With steps a hide leaves no record to undo: the row comes from the whole layout, and the show answers the preference.
  it(`a show that ${steps ? 'finds the row in the whole layout answers 468' : 'undoes a hide brings 440 back, and 468 counts as answered'}`, () => {
    const shown: Step[] = [act(hide('detail')), { declare: { prefs: { detail: 468 } } }, act(show('detail'))];
    for (const events of [shown, [...shown, ...later({ detail: true }, { detail: 468 })]]) {
      const result = run(steps, start, events);
      expect([result.stored[1], result.state.preferredSeen]).toEqual([['detail', steps ? 468 : 440], { detail: 468 }]);
    }
  });
  it('a drag freezes the row beside it at the 296 it was drawn at, and 900 counts as answered', () => {
    const opening: Start = { shown: { low: true }, prefs: { low: 900 }, oneRow: 600, area: 900 };
    expect(run(steps, opening, []).drawn).toEqual([296, 296]);
    const dragged: Step[] = [act({ type: 'resizeRow', index: 0, px: 290 })];
    for (const events of [dragged, [...dragged, ...later({ low: true }, { low: 900 })]]) {
      const result = run(steps, opening, events);
      expect([result.stored.find(([id]) => id === 'low'), result.state.preferredSeen]).toEqual([['low', 296], { low: 900 }]);
    }
  });
});

describe('limits that are divided, joined and carried again', () => {
  const three = split('row', [1, 1], split('column', [1, 2, 4], group('detail'), group('extra'), group('low')), group('peer'));
  const parts = { detail: true, extra: true, low: true };
  const all = { ...parts, peer: true };
  const start: Start = { shown: all, record: record([[upper, 201], [three, 1701]]), area: 1200 };
  const without = (...ids: PanelId[]): Step => ({ declare: { shown: { ...all, ...Object.fromEntries(ids.map(id => [id, false])) } } });
  it('three unequal parts share one limit, and the row has it again when it is whole', () => {
    const divided = { stored: [['main', 201], ['detail', 243], ['extra', 486], ['low', 972]], drawn: [201, 200, 343, 686] };
    expect(rows(run(true, start, [without('peer')], 5000))).toEqual(divided);
    expect(rows(run(true, start, [without('peer'), without(), without('peer')], 5000))).toEqual(divided);
    expect(rows(run(true, start, [without('peer'), without()], 5000))).toEqual({ stored: [['main', 201], ['detail', 1701]], drawn: [201, 1200] });
  });
  it('a part with a limit and one that waits for its limit are joined as they are drawn', () => {
    const raise: Step[] = [without('peer'), { declare: { prefs: { detail: 1300 } } }, area(null), { declare: { prefs: { detail: 1300, extra: 900 } } }];
    expect(rows(run(true, start, [...raise, area(500)], 5000))).toEqual({ stored: [['main', 201], ['detail', 1300], ['extra', 900], ['low', 972]], drawn: [201, 1200, 500, 686] });
    expect(rows(run(true, start, [...raise, without(), area(500)], 5000))).toEqual({ stored: [['main', 201], ['detail', 3172]], drawn: [201, 2386] });
  });
  it('a second hide and show draws the row as the first did', () => {
    const round = [act(hide('peer')), act(show('peer'))];
    expect(rows(run(true, start, [...round, area(1500), ...round], 5000))).toEqual({ stored: [['main', 201], ['detail', 1701]], drawn: [201, 1200] });
  });
  it.each([['without steps', false], ['with steps', true]] as const)('a panel that is moved into a row of the same height takes the limit of that row, %s', (_, steps) => {
    const same: Start = { shown: { detail: true, low: true, extra: true }, record: record([[upper, 201], [group('detail'), 900], [group('low', 'extra'), 900]]), area: 300 };
    const dragged: Step[] = [area(900), act({ type: 'resizeRow', index: 2, px: 900 })];
    const moved = (panelId: PanelId, target: PanelId) => act({ type: 'move', panelId, target: { panelId: target, position: 'center' } });
    expect(run(steps, same, [...dragged, moved('extra', 'detail')], 5000).drawn).toEqual([201, 300, 900]);
    expect(run(steps, same, [...dragged, moved('detail', 'low')], 5000).drawn).toEqual([201, 900]);
  });
});

describe.each([['without steps', false], ['with steps', true]] as const)('a reset or preset while the area is unknown, %s', (_, steps) => {
  const anew: Command[] = [{ type: 'reset' }, { type: 'preset', id: 'base' }];
  // `main` has its preference, and `third` a quarter of the fit height.
  const untouched: Start = { shown: { third: true }, prefs: { main: 302 }, area: 301 };
  const proportions: Rows['stored'] = [['main', 302], ['third', 215]];
  it.each(anew)('a $type that leaves the rows the heights they have is no edit, so a later default arrangement arrives', command => {
    const later: Step[] = [{ open: 'A', declare: { shown: { third: true, low: true } } }, { declare: { shown: { third: true, low: true, detail: true }, revision: 1 } }, area(301)];
    const measured = run(steps, untouched, [act(command), ...later]);
    expect(measured.stored.map(([id]) => id)).toEqual(['main', 'detail', 'low']);
    const narrow = run(steps, untouched, [area(null), act(command)]);
    expect(narrow).toMatchObject({ edited: false, stored: proportions });
    expect(rows(run(steps, untouched, [area(null), act(command), ...later]))).toEqual(rows(measured));
  });
  it.each(anew)('a $type gives those rows their limit from the next area', command => {
    expect(run(steps, { ...untouched, prefs: { main: 900 } }, [area(null), act(command), area(600)], 5000)).toMatchObject({ edited: false, stored: [['main', 900], ['third', 215]], drawn: [600, 215] });
  });
  const lower = group('third');
  const seen = { preferredSeen: { main: 302 } };
  // With steps, the same rows can stand for another arrangement at another step, so the reset is stored (#4748).
  it('a stored arrangement at the heights of a reset keeps them', () => {
    expect(run(steps, { ...untouched, record: record([[upper, 302], [lower, 215]], seen) }, [area(null), act({ type: 'reset' })])).toMatchObject({ edited: steps, stored: proportions });
  });
  it.each<[string, object]>([
    ['a dragged height', record([[upper, 302], [lower, 280]], seen)],
    ['a hidden panel', record([[upper, 302]], { ...seen, panels: { third: { place: { at: 'hidden' } } } })],
    ['a floating panel', record([[upper, 302]], { ...seen, panels: { third: { place: { at: 'float', box: { x: 0, y: 0, width: 300, height: 300 } } } } })],
    ['another structure', record([[lower, 215], [upper, 302]], seen)],
    ['another front tab', record([[{ ...upper, active: 'tab' }, 302], [lower, 215]], seen)],
    ['the kept layout of the other mode', record([[upper, 302], [lower, 215]], { ...seen, otherMode: { preset: 'base', layout: { mode: 'fit', root: split('column', [1, 1], upper, lower) },
      entered: { mode: 'stack', rows: [{ node: upper }, { node: lower }] } } })],
  ])('a reset that takes back %s is an edit', (_name, stored) => {
    expect(run(steps, { ...untouched, record: stored }, [area(null)]).edited).toBe(false);
    const reset = run(steps, { ...untouched, record: stored }, [area(null), act({ type: 'reset' })]);
    expect(reset.edited).toBe(true);
    // The height that needs the area goes on waiting.
    expect(reset.stored).toEqual([['main', 302], ['third', undefined]]);
  });
  it('a reset before any area was seen changes nothing', () => {
    expect(run(steps, { ...untouched, area: null }, [act({ type: 'reset' })])).toMatchObject({ edited: false, stored: [['main', 302], ['third', undefined]] });
  });
});

describe('a limit of the whole layout after an event that arranges it anew (with steps)', () => {
  const column = split('row', [1, 1], split('column', [1, 1], group('detail'), group('extra')), group('peer'));
  const start: Start = { shown: { detail: true, extra: true }, record: record([[upper, 201], [column, 902]]), area: 300 };
  const whole = (events: Step[]) => rowsIn(run(true, start, events).state.wholeLayout).map(({ px }) => px);
  it('is that of the return to Stack', () => {
    const back: Step[] = [act({ type: 'mode', mode: 'fit' }), area(600), act({ type: 'mode', mode: 'stack' })];
    expect(whole(back)).toEqual([201, 902]);
    expect(rows(run(true, start, [...back, { declare: { shown: { detail: true } } }], 5000))).toEqual({ stored: [['main', 201], ['detail', 902]], drawn: [201, 600] });
  });
  it('is worked out from the rows left by a deletion', () => {
    const gone: Step[] = [area(600), act({ type: 'delete', panelId: 'peer' })];
    expect(rows(run(true, start, gone, 5000))).toEqual({ stored: [['main', 201], ['detail', 451], ['extra', 451]], drawn: [201, 300, 300] });
  });
});

// ---- FIX5 regression tests (N1..N5, R3) ----------------------------------------------------------------------------------------------------
describe.each([['without steps', false], ['with steps', true]] as const)('N1: waiting entry proportions survive until the first valid observation, %s', (_, steps) => {
  const lower = group('third');
  const seen = { preferredSeen: { main: 302 } };
  const dragged = record([[upper, 302], [lower, 280]], seen);
  const start: Start = { shown: { third: true }, prefs: { main: 302 }, record: dragged, area: null };

  it('reset while narrow settles the 3:1 preset share to 215px on first observation and after reopen', () => {
    // 860 * 1 / (3 + 1) = 215
    expect(rows(run(steps, start, [act({ type: 'reset' }), area(600)]))).toEqual({
      stored: [['main', 302], ['third', 215]], drawn: [302, 215],
    });
    // After seeing an area once, becoming narrow, resetting and serializing before widening: reopen in wide or narrow->wide still gets 215.
    const wideFirst: Start = { ...start, area: 600 };
    expect(rows(run(steps, wideFirst, [area(null), act({ type: 'reset' }), { open: 'A', area: 600 }]))).toEqual({
      stored: [['main', 302], ['third', 215]], drawn: [302, 215],
    });
    expect(rows(run(steps, wideFirst, [area(null), act({ type: 'reset' }), { open: 'A', area: null }, area(600)]))).toEqual({
      stored: [['main', 302], ['third', 215]], drawn: [302, 215],
    });
  });

  it('preset wide (1:4) while narrow settles to 688px on first observation and after reopen', () => {
    // 860 * 4 / (1 + 4) = 688
    expect(rows(run(steps, start, [act({ type: 'preset', id: 'wide' }), area(600)]))).toEqual({
      stored: [['main', 302], ['third', 688]], drawn: [302, 600],
    });
    expect(rows(run(steps, start, [act({ type: 'preset', id: 'wide' }), { open: 'A', area: 600 }]))).toEqual({
      stored: [['main', 302], ['third', 688]], drawn: [302, 600],
    });
  });

  it('C10: preset waiting row keeps its share (215 at 860) after a tab choice before the measurement', () => {
    expect(rows(run(steps, start, [act({ type: 'reset' }), act({ type: 'activate', panelId: 'tab' }), area(600)]))).toEqual({
      stored: [['main', 302], ['third', 215]], drawn: [302, 215],
    });
  });

  it('C14: the first measurement and a new minimum settle the preset share together', () => {
    const result = run(steps, { ...start, thirdMinimum: 200 }, [
      act({ type: 'reset' }), { declare: { thirdMinimum: 210 }, area: 600 },
    ]);
    expect(rows(result)).toEqual({ stored: [['main', 302], ['third', 215]], drawn: [302, 215] });
    expect(rowsIn(wholeOf(result.state)).map(({ px }) => px)).toEqual([302, 215]);
  });

  it.runIf(steps)('C14: a command answering a new preference also settles the waiting preset share', () => {
    const d: Declared = { steps, shown: { third: true }, prefs: { main: 302 }, minimum: 200, revision: 0 };
    const opening = open('A', { A: JSON.stringify(dragged) }, d, null);
    const waiting = dispatch(opening, [{ type: 'reset' }], d, null);
    expect(rowsIn(waiting.state.layout).map(({ px }) => px)).toEqual([302, undefined]);
    const next = dispatch(waiting, [{ type: 'activate', panelId: 'tab' }], { ...d, prefs: { main: 440 } }, 600);
    expect(rowsIn(next.state.layout).map(({ px }) => px)).toEqual([440, 215]);
    expect(rowsIn(wholeOf(next.state)).map(({ px }) => px)).toEqual([440, 215]);
    expect(next.state.preferredSeen?.main).toBe(440);
  });

  it('C18: a tab arriving in another preset row leaves the lower row waiting', () => {
    const reset = act({ type: 'reset' });
    const arrival = { declare: { shown: { third: true, extra: true } } };
    const opening = { ...start, presetExtra: true };
    const pending = run(steps, opening, [reset, arrival]);
    expect(rowsIn(pending.state.layout).map(({ panels, px }) => [[...panels].sort(), px])).toEqual([
      [['extra', 'main', 'tab'], 302], [['third'], undefined],
    ]);
    const measured = run(steps, opening, [reset, arrival, area(600)]);
    expect(measured.stored).toEqual([['main', 302], ['third', 215]]);
  });

  it.runIf(steps).each([null, 600])('C17: a waiting row answers its preference in both holders at area %s', area => {
    const stored = record([[upper, 302], [lower, undefined]], {
      ...seen, wholeLayout: record([[upper, 302], [lower, undefined], [group('peer'), 420]]).layout,
    });
    const result = run(steps, { ...start, record: stored }, [
      act({ type: 'activate', panelId: 'tab' }), { declare: { prefs: { main: 302, third: 480 } }, area },
    ]);
    expect(result.stored).toEqual([['main', 302], ['third', 480]]);
    expect(result.state.preferredSeen?.third).toBe(480);
    expect(rowsIn(result.state.wholeLayout).map(({ px }) => px)).toEqual([302, 480, 420]);
  });

  it.runIf(steps)('C15: only the matching row in the whole layout takes the first measurement', () => {
    const d: Declared = { steps, shown: { third: true }, prefs: { main: 302 }, minimum: 200, revision: 0 };
    const absentPeer = split('row', [1, 1], lower, group('peer'));
    const cases = [
      { node: lower, expected: 215, extra: [{ node: group('peer'), px: 420 }] },
      { node: absentPeer, expected: undefined, extra: [] },
    ];
    for (const { node, expected, extra } of cases) {
      const stored = record([[upper, 302], [lower, undefined]], {
        ...seen, wholeLayout: { mode: 'stack', rows: [{ node: upper, px: 302 }, { node }, ...extra] },
      });
      const waiting = open('A', { A: JSON.stringify(stored) }, d, null);
      expect(waiting.state.wholeLayout).toBeDefined();
      for (const measured of [observe(waiting, d, 600), declare(waiting, d, { ...d, thirdMinimum: 210 }, 600)]) {
        expect(rowsIn(measured.state.layout).map(({ px }) => px)).toEqual([302, 215]);
        expect(rowsIn(measured.state.wholeLayout).map(({ px }) => px)).toEqual([302, expected, ...extra.map(({ px }) => px)]);
      }
    }
  });

  it('C15: a preset group with reordered tabs keeps its share, rounded to the nearest pixel', () => {
    // The lower 3:1 preset share of 862 is 215.5, rounded up to 216.
    const d: Declared = { steps, shown: { third: true }, prefs: { main: 302 }, minimum: 200, revision: 0, fitHeight: 862 };
    const waiting = open('A', { A: JSON.stringify(record([[group('tab', 'main'), 302], [lower, undefined]], seen)) }, d, null);
    expect(rowsIn(waiting.state.layout).map(({ px }) => px)).toEqual([302, undefined]);
    const expected = expectedWaitingPx(waiting, d);
    expect(expected).toEqual([302, 216]);
    const shown = layoutWithRowPx(waiting.state, ctxOf(d, 600));
    const settled = observe(waiting, d, 600);
    for (const layout of [shown, settled.state.layout, wholeOf(settled.state)]) {
      expect(rowsIn(layout).map(({ px }) => px)).toEqual(expected);
    }
  });

  it('C10: own Fit 2:3 unmeasured -> Stack stores 360/360 at once, unchanged by tab choice and reopen before/after measurement', () => {
    const inFit = { version: 2, preset: 'base', layout: { mode: 'fit', root: split('column', [2, 3], upper, group('extra')) } };
    const ownStart: Start = { shown: { extra: true }, record: inFit, area: null };
    // Immediate 360/360 without waiting.
    expect(run(steps, ownStart, [act({ type: 'mode', mode: 'stack' })]).stored).toEqual([['main', 360], ['extra', 360]]);
    // Unchanged by measurement.
    expect(rows(run(steps, ownStart, [act({ type: 'mode', mode: 'stack' }), area(600)]))).toEqual({
      stored: [['main', 360], ['extra', 360]], drawn: [360, 360],
    });
    // Unchanged by a tab choice before measurement, then measurement.
    expect(rows(run(steps, ownStart, [act({ type: 'mode', mode: 'stack' }), act({ type: 'activate', panelId: 'tab' }), area(600)]))).toEqual({
      stored: [['main', 360], ['extra', 360]], drawn: [360, 360],
    });
    // Unchanged by reopening before measurement (narrow -> wide) and after measurement.
    expect(rows(run(steps, ownStart, [act({ type: 'mode', mode: 'stack' }), { open: 'A', area: null }, area(600)]))).toEqual({
      stored: [['main', 360], ['extra', 360]], drawn: [360, 360],
    });
    expect(rows(run(steps, ownStart, [act({ type: 'mode', mode: 'stack' }), { open: 'A', area: 600 }]))).toEqual({
      stored: [['main', 360], ['extra', 360]], drawn: [360, 360],
    });
    expect(rows(run(steps, ownStart, [act({ type: 'mode', mode: 'stack' }), area(600), { open: 'A', area: 600 }]))).toEqual({
      stored: [['main', 360], ['extra', 360]], drawn: [360, 360],
    });
    // Own Fit matching the preset's panel structure (non-automatic) also stores 360 at once instead of waiting for preset 215.
    const sameShapeFit = { version: 2, preset: 'base', layout: { mode: 'fit', root: split('column', [2, 3], upper, lower) } };
    expect(rows(run(steps, { shown: { third: true }, prefs: { main: 302 }, record: sameShapeFit, area: null }, [act({ type: 'mode', mode: 'stack' }), area(600)]))).toEqual({
      stored: [['main', 302], ['third', 360]], drawn: [302, 360],
    });
  });
});

describe.each([['without steps', false], ['with steps', true]] as const)('N3: first switch from automatic rows to Fit uses drawn heights, %s', (_, steps) => {
  it('uses 380:900 when half of oneRow falls below the 200px row minimum, and keeps automatic rows without px in otherMode', () => {
    const start: Start = { shown: { low: true }, prefs: { low: 900 }, oneRow: 380, area: 1000 };
    const opened = run(steps, start, []);
    expect(opened.stored).toEqual([['main', undefined], ['low', undefined]]);
    expect(opened.drawn).toEqual([380, 900]);

    const inFit = run(steps, start, [act({ type: 'mode', mode: 'fit' })]);
    expect(inFit.state.layout.mode).toBe('fit');
    if (inFit.state.layout.mode === 'fit' && inFit.state.layout.root.type === 'branch') {
      expect(inFit.state.layout.root.sizes).toEqual([380, 900]);
    } else {
      throw new Error('expected fit branch');
    }
    // Stack record in otherMode keeps automatic rows without px.
    expect(rowsIn(inFit.state.otherMode?.layout).map(({ px }) => px)).toEqual([undefined, undefined]);

    // Switching back to Stack restores automatic rows without px, and switching to Fit again restores the kept Fit layout.
    const back = run(steps, start, [act({ type: 'mode', mode: 'fit' }), act({ type: 'mode', mode: 'stack' })]);
    expect(back.stored).toEqual([['main', undefined], ['low', undefined]]);
    const backToFit = run(steps, start, [act({ type: 'mode', mode: 'fit' }), act({ type: 'mode', mode: 'stack' }), act({ type: 'mode', mode: 'fit' })]);
    expect(backToFit.state.layout).toEqual(inFit.state.layout);
  });
});

describe('N4: joined wholeLayout row height respects MAX_STORED_ROW_PX across save and reopen (with steps)', () => {
  const column = split('row', [1, 1], split('column', [1, 1], group('detail'), group('extra')), group('peer'));
  const start: Start = { shown: { detail: true, extra: true }, prefs: { detail: 600_000, extra: 600_000 }, record: record([[upper, 201], [column, 902]]), area: 600 };

  it('caps the joined wholeLayout row at 1,000,000, preserves drawn limit and survives serialize/reopen/return', () => {
    const afterPref = run(true, start, [{ declare: { prefs: { detail: 600_000, extra: 600_000 } } }]);
    const wholeRows = rowsIn(afterPref.state.wholeLayout);
    expect(wholeRows[1]?.px).toBe(MAX_STORED_ROW_PX);
    expect(afterPref.drawn).toEqual([201, 600, 600]);

    // Serialize, reopen, and bring peer back: peer must stay beside column[detail, extra], not tabbed with detail.
    const serialized = serializePreference(afterPref.state);
    const d: Declared = { steps: true, shown: { detail: true, extra: true, peer: true }, prefs: { detail: 600_000, extra: 600_000 }, minimum: 200, revision: 0 };
    const reopened = openScope(ctxOf(d, 600), JSON.parse(serialized));
    expect(rowsIn(reopened.state.layout)).toHaveLength(2);
    expect(reopened.state.layout.mode).toBe('stack');
    if (reopened.state.layout.mode === 'stack') {
      const secondRow = reopened.state.layout.rows[1]!.node;
      expect(secondRow.type).toBe('branch');
      if (secondRow.type === 'branch') {
        expect(secondRow.dir).toBe('row');
        expect(secondRow.children[0]?.type).toBe('branch');
        expect(secondRow.children[1]).toMatchObject({ type: 'group', panels: ['peer'] });
      }
    }
  });
});

describe.each([['without steps', false], ['with steps', true]] as const)('R3: unfixed automatic rows do not record preferredSeen, %s', (_, steps) => {
  it('omits preferredSeen on open and after tab activation, and records it only when a drag freezes the row', () => {
    const opening: Start = { shown: { low: true }, prefs: { low: 900 }, oneRow: 600, area: 900 };
    const initial = run(steps, opening, []);
    expect(initial.stored).toEqual([['main', undefined], ['low', undefined]]);
    expect(initial.drawn).toEqual([296, 296]);
    expect(initial.state.preferredSeen).toBeUndefined();

    // Tab switch only: still automatic without px, preferredSeen stays omitted in state and serialized form.
    const switched = run(steps, opening, [act({ type: 'activate', panelId: 'tab' })]);
    expect(switched.stored).toEqual([['main', undefined], ['low', undefined]]);
    expect(switched.state.preferredSeen).toBeUndefined();
    expect(JSON.parse(serializePreference(switched.state)).preferredSeen).toBeUndefined();

    // Drag freezes the automatic rows: low stays at 296 and 900 is now recorded (law 5 precedence).
    const dragged = run(steps, opening, [act({ type: 'resizeRow', index: 0, px: 290 })]);
    expect(dragged.stored).toEqual([['main', 290], ['low', 296]]);
    expect(dragged.state.preferredSeen).toEqual({ low: 900 });
  });
});

// ---- FIX6 regression tests (A, B, C) -------------------------------------------------------------------------------------------------------
describe.each([['without steps', false], ['with steps', true]] as const)('FIX6-A: reset/preset before first measurement is an edit at once and survives reopen, %s', (_, steps) => {
  it('keeps reset of stored 200px main row when leaving before any measurement (seed 3660)', () => {
    const start: Start = { record: record([[upper, 200]]), area: null };
    const afterReset = run(steps, start, [act({ type: 'reset' })]);
    expect(afterReset.edited).toBe(true);
    expect(afterReset.stored).toEqual([['main', undefined]]);
    // Leave before any measurement and reopen at 600: single automatic row stays undefined (drawn at oneRow 300), not stale 200.
    const reopened = run(steps, start, [act({ type: 'reset' }), { open: 'A', area: 600 }]);
    expect(rows(reopened)).toEqual({ stored: [['main', undefined]], drawn: [300] });
  });
});

describe.each([['without steps', false], ['with steps', true]] as const)('FIX6-B: preset clears stale preferredSeen when rows become automatic, %s', (_, steps) => {
  it('gives equal stored state and undefined preferredSeen on measured and unmeasured histories (seed 90210)', () => {
    const seq: Step[] = [
      act({ type: 'move', panelId: 'detail', target: { panelId: 'main', position: 'center' } }),
      act({ type: 'preset', id: 'base' }),
    ];
    const measured = run(steps, { shown: { detail: true, third: true }, prefs: { third: 301 }, area: 300 }, seq);
    const unmeasured = run(steps, { shown: { detail: true, third: true }, prefs: { third: 301 }, area: null }, seq);
    expect(measured.stored).toEqual([['main', undefined], ['detail', undefined]]);
    expect(unmeasured.stored).toEqual([['main', undefined], ['detail', undefined]]);
    expect(measured.state.preferredSeen).toBeUndefined();
    expect(unmeasured.state.preferredSeen).toBeUndefined();
  });

  it('clears preferredSeen after declare + preset on measured and unmeasured histories (seed 8675309)', () => {
    const seq: Step[] = [
      act({ type: 'move', panelId: 'detail', target: { panelId: 'main', position: 'center' } }),
      { declare: { prefs: { third: 301 }, revision: 1 } },
      { declare: { shown: { detail: true, third: true }, revision: 2 } },
      act({ type: 'preset', id: 'base' }),
    ];
    const measured = run(steps, { shown: { detail: true }, area: 300 }, seq);
    const unmeasured = run(steps, { shown: { detail: true }, area: null }, seq);
    expect(measured.state.preferredSeen).toBeUndefined();
    expect(unmeasured.state.preferredSeen).toBeUndefined();
  });
});

describe('FIX6-C: unmeasured panel arrival and withdrawal with steps does not send a sized row back to waiting (seed 4242)', () => {
  const start: Start = { shown: { third: true }, prefs: { main: 301 }, area: null };

  it('keeps third at 360px when low arrives and leaves while unmeasured', () => {
    const afterArrival = run(true, start, [{ declare: { shown: { third: true, low: true } } }]);
    expect(afterArrival.stored).toEqual([['main', 301], ['third', 360], ['low', 360]]);
    const afterWithdrawal = run(true, start, [
      { declare: { shown: { third: true, low: true } } },
      { declare: { shown: { third: true } } },
    ]);
    expect(afterWithdrawal.stored).toEqual([['main', 301], ['third', 360]]);
  });

  it('keeps third at 360px when observed before low leaves', () => {
    const afterWithdrawal = run(true, start, [
      { declare: { shown: { third: true, low: true } } },
      area(300),
      { declare: { shown: { third: true } } },
    ]);
    expect(rows(afterWithdrawal)).toEqual({ stored: [['main', 301], ['third', 360]], drawn: [300, 300] });
  });
});

describe('FIX6-D: seed 8675309 and seed 57721 counterexamples', () => {
  it('seed 8675309: dragged third stays 200 after extra leaves with revise', () => {
    const res = run(true, { shown: { peer: true, third: true, extra: true }, area: 301 }, [
      { declare: { shown: { third: true, extra: true }, prefs: { third: 302 } } },
      act({ type: 'resizeRow', index: 1, px: 200 }),
      { declare: { shown: { third: true }, revision: 1 } },
    ]);
    expect(rows(res)).toEqual({ stored: [['main', 300], ['third', 200]], drawn: [300, 200] });
  });

  it('seed 57721: reopen after hide tab and resize row 0 keeps wholeLayout in both histories', () => {
    const stepsSeq = (a2: Area): Step[] => [
      { open: 'B', area: 301 },
      act(hide('tab')),
      area(a2),
      act({ type: 'resizeRow', index: 0, px: 249 }),
      { open: 'B', area: a2 },
    ];
    const h0 = run(true, { shown: { detail: true }, prefs: { detail: 901 }, area: 301 }, stepsSeq(null));
    const h1 = run(true, { shown: { detail: true }, prefs: { detail: 901 }, area: 301 }, stepsSeq(303));
    expect(rowsIn(h0.state.wholeLayout).map(({ panels }) => panels)).toEqual(rowsIn(h1.state.wholeLayout).map(({ panels }) => panels));
  });
});

describe.each([['without steps', false], ['with steps', true]] as const)('FIX11: one rule for waiting rows and answer before minimum, %s', (_, steps) => {
  it('narrow reset after declaring a preference on a nonpreset row creates no edit and reopens in the same row order as a measured window', () => {
    const seq: Step[] = [
      { declare: { prefs: { main: 302 } } },
      act({ type: 'reset' }),
    ];
    const narrowReset = run(steps, { shown: { low: true }, area: null }, seq);
    const wideReset = run(steps, { shown: { low: true }, area: 301 }, seq);
    expect(narrowReset.edited).toBe(wideReset.edited);
    if (!steps) expect(narrowReset.edited).toBe(false);
    expect(narrowReset.stored).toEqual([['main', 302], ['low', 360]]);
    expect(wideReset.stored).toEqual([['main', 302], ['low', 360]]);

    const afterReopen: Step[] = [...seq, { declare: { shown: { low: true, detail: true } } }, { open: 'A', area: 301 }];
    const narrowReopened = run(steps, { shown: { low: true }, area: null }, afterReopen);
    const wideReopened = run(steps, { shown: { low: true }, area: 301 }, afterReopen);
    expect(rows(narrowReopened)).toEqual(rows(wideReopened));
    if (!steps) expect(narrowReopened.stored.map(([id]) => id)).toEqual(['main', 'detail', 'low']);
  });

  it('narrow reset after declaring a preference follows a new default revision in the same row order as a measured window', () => {
    const seq: Step[] = [
      { declare: { prefs: { main: 302 } } },
      act({ type: 'reset' }),
      { declare: { shown: { low: true, detail: true }, revision: 1 }, area: 301 },
    ];
    const narrow = run(steps, { shown: { low: true }, area: null }, seq);
    const wide = run(steps, { shown: { low: true }, area: 301 }, seq);
    expect(narrow.edited).toBe(wide.edited);
    if (!steps) expect(narrow.edited).toBe(false);
    expect(rows(narrow)).toEqual(rows(wide));
    if (!steps) expect(narrow.stored.map(([id]) => id)).toEqual(['main', 'detail', 'low']);
  });

  it('a panel split into a waiting row gives the changed row 360 at once instead of the preset share', () => {
    const d0: Declared = { steps, shown: { third: true }, prefs: { main: 302 }, minimum: 200, revision: 0 };
    const stored = record([[upper, 302], [group('third'), undefined]], { preferredSeen: { main: 302 } });
    const opening = openScope(ctxOf(d0, null), stored);
    expect(rowsIn(opening.state.layout).map(({ px }) => px)).toEqual([302, undefined]);

    const d1: Declared = { ...d0, shown: { third: true, extra: true } };
    const spec1: WorkspaceSpec = {
      ...specOf(d1),
      panelSplits: { extra: { before: 'third', share: 500_000 } },
    };
    const declared = reconcileWorkspaceDeclaration(
      { state: opening.state, opened: opening },
      { followsDefault: false, seen: opening.state.layout, rowMinimum: specOf(d0).rowMinimum },
      { spec: spec1, viewport: null },
    );
    expect(rowsIn(declared.state.layout).map(({ panels, px }) => [[...panels].sort(), px])).toEqual([
      [['main', 'tab'], 302],
      [['extra', 'third'], 360],
    ]);

    const measured = settleWaitingRows(declared, { spec: spec1, viewport: { visible: 600, fitBaseline: 860, oneRow: 300 } });
    expect(rowsIn(measured.state.layout).map(({ panels, px }) => [[...panels].sort(), px])).toEqual([
      [['main', 'tab'], 302],
      [['extra', 'third'], 360],
    ]);
  });

  it('a preset that becomes a single group gives an old waiting row its 360 fallback at once', () => {
    const d0: Declared = { steps, shown: { third: true }, prefs: { main: 302 }, minimum: 200, revision: 0 };
    const stored = record([[upper, 302], [group('third'), undefined]], { preferredSeen: { main: 302 } });
    const opening = openScope(ctxOf(d0, null), stored);
    expect(rowsIn(opening.state.layout).map(({ px }) => px)).toEqual([302, undefined]);

    const baseSpec = specOf(d0);
    const singleGroupSpec: WorkspaceSpec = {
      ...baseSpec,
      presets: [{ id: 'base', layout: group('main', 'tab', 'third') }],
      initialPreset: 'base',
    };
    const ctx1: Ctx = { spec: singleGroupSpec, viewport: null };
    const declared = reconcileWorkspaceDeclaration(
      { state: opening.state, opened: opening },
      { followsDefault: false, seen: opening.state.layout, rowMinimum: baseSpec.rowMinimum },
      ctx1,
    );
    expect(rowsIn(declared.state.layout).map(({ px }) => px)).toEqual([302, 360]);
  });

  it.runIf(steps)('a returning row carries its 300 answer into the whole layout, not a temporary 700 row minimum', () => {
    const stored = record([[upper, 302]], {
      sharedRows: { details: { height: 300 } },
      preferredSeen: { main: 302, third: 300 },
      wholeLayout: record([[upper, 302], [group('third'), undefined], [group('peer'), 420]]).layout,
    });
    const baseStart: Start = { shown: {}, prefs: { main: 302, third: 300 }, record: stored, area: null };
    const duringHighMin = run(true, baseStart, [
      { declare: { shown: { third: true }, prefs: { main: 302, third: 300 }, thirdMinimum: 700 } },
    ]);
    expect(duringHighMin.stored).toEqual([['main', 302], ['third', 700]]);
    expect(rowsIn(duringHighMin.state.wholeLayout).map(({ px }) => px)).toEqual([302, 300, 420]);

    const afterLowMin = run(true, baseStart, [
      { declare: { shown: { third: true }, prefs: { main: 302, third: 300 }, thirdMinimum: 700 } },
      { declare: { shown: {}, prefs: { main: 302, third: 300 }, thirdMinimum: 200 } },
      { declare: { shown: { third: true }, prefs: { main: 302, third: 300 }, thirdMinimum: 200 }, area: 600 },
    ]);
    expect(rows(afterLowMin)).toEqual({ stored: [['main', 302], ['third', 300]], drawn: [302, 300] });
    expect(rowsIn(afterLowMin.state.wholeLayout).map(({ px }) => px)).toEqual([302, 300, 420]);
  });

  it('a waiting row takes its preset share when only a panel split into another row makes the preset fit', () => {
    const d: Declared = { steps, shown: { third: true, peer: true }, prefs: { main: 302 }, minimum: 200, revision: 0 };
    const specWith = (...own: Parameters<typeof split>[2][]): WorkspaceSpec => ({ ...specOf(d), sharedRows: [], presets: [{ id: 'base', layout: split('column', [1, 2, 1], upper, group('third'), ...own) }] });
    const stored = record([[upper, 302], [group('third'), undefined], [group('peer'), 420]], { preferredSeen: { main: 302 } });
    const opening = openScope({ spec: specWith(group('peer')), viewport: null }, stored);
    expect(rowsIn(opening.state.layout).map(({ px }) => px)).toEqual([302, undefined, 420]);

    const base = specWith(group('extra'));
    const spec: WorkspaceSpec = { ...base, panelIds: [...base.panelIds, 'extra'], panelSplits: { extra: { before: 'peer', share: 500_000 } } };
    const declared = reconcileWorkspaceDeclaration({ state: opening.state, opened: opening }, { followsDefault: false, seen: opening.state.layout, rowMinimum: base.rowMinimum }, { spec, viewport: null });
    expect(rowsIn(declared.state.layout).map(({ panels, px }) => [panels, px])).toEqual([[['main', 'tab'], 302], [['third'], undefined], [['extra', 'peer'], 420]]);
    const measured = settleWaitingRows(declared, { spec, viewport: { visible: 600, fitBaseline: 560, oneRow: 300 } });
    expect(rowsIn(measured.state.layout).map(({ px }) => px)).toEqual([302, 540, 420]);
  });

  it.each<[string, Area]>([['measured', 900], ['narrow, then widened', null]])('a panel split into the only automatic row brings its preferred height, %s', (_name, at) => {
    const d: Declared = { steps, shown: {}, prefs: {}, minimum: 200, revision: 0 };
    const only: WorkspaceSpec = { ...specOf(d), presets: [{ id: 'base', layout: upper }] };
    const viewportOf = (visible: Area) => ctxOf(d, visible).viewport;
    const opening = openScope({ spec: only, viewport: viewportOf(at) }, null);
    expect(rowsIn(opening.state.layout).map(({ px }) => px)).toEqual([undefined]);
    const spec: WorkspaceSpec = {
      ...only, panelIds: [...only.panelIds, 'extra'], panelSplits: { extra: { before: 'main', share: 500_000 } },
      preferredHeights: new Map([['extra', 700]]), rowPreferred: node => rowsIn({ mode: 'stack', rows: [{ node: node as never }] })[0]?.panels.includes('extra') ? 700 : undefined,
    };
    const declared = reconcileWorkspaceDeclaration({ state: opening.state, opened: opening }, { followsDefault: false, seen: opening.state.layout, rowMinimum: only.rowMinimum }, { spec, viewport: viewportOf(at) });
    const settled = settleWaitingRows(declared, { spec, viewport: { visible: 900, fitBaseline: 860, oneRow: 300 } });
    expect(rowsIn(settled.state.layout).map(({ px }) => px)).toEqual([700]);
    expect(settled.state.preferredSeen).toEqual({ extra: 700 });
  });

  it.each<Area>([null, 600])('a panel split into a waiting row brings its preferred height, declared at %s', (at) => {
    const d: Declared = { steps, shown: { third: true }, prefs: { main: 302 }, minimum: 200, revision: 0 };
    const opening = openScope(ctxOf(d, null), record([[upper, 302], [group('third'), undefined]], { preferredSeen: { main: 302 } }));
    const joined: Declared = { ...d, shown: { third: true, extra: true }, prefs: { main: 302, extra: 700 } };
    const spec: WorkspaceSpec = { ...specOf(joined), panelSplits: { extra: { before: 'third', share: 500_000 } } };
    const declared = reconcileWorkspaceDeclaration({ state: opening.state, opened: opening }, { followsDefault: false, seen: opening.state.layout, rowMinimum: specOf(d).rowMinimum }, { spec, viewport: ctxOf(d, at).viewport });
    const settled = settleWaitingRows(declared, { spec, viewport: { visible: 600, fitBaseline: 860, oneRow: 300 } });
    expect(rowsIn(settled.state.layout).map(({ px }) => px)).toEqual([302, 700]);
  });

  it.each<Area>([null, 900])('a shared row that returns with a chain of two split panels has its remembered height, at %s', (at) => {
    const d: Declared = { steps, shown: { low: true }, prefs: {}, minimum: 200, revision: 0 };
    const opening = openScope(ctxOf(d, at), record([[upper, 400], [group('low'), 320]], memory(548)));
    const base = specOf({ ...d, shown: { low: true, peer: true, extra: true } });
    const spec: WorkspaceSpec = { ...base, panelIds: [...base.panelIds, 'last'], panelSplits: { extra: { before: 'peer', share: 500_000 }, last: { before: 'extra', share: 500_000 } } };
    const declared = reconcileWorkspaceDeclaration({ state: opening.state, opened: opening }, { followsDefault: false, seen: opening.state.layout, rowMinimum: base.rowMinimum }, { spec, viewport: ctxOf(d, at).viewport });
    const settled = settleWaitingRows(declared, { spec, viewport: { visible: 900, fitBaseline: 860, oneRow: 300 } });
    expect(rowsIn(settled.state.layout).find(({ panels }) => panels.includes('last'))).toMatchObject({ panels: ['last', 'extra', 'peer'], px: 548 });
  });

  it('a returning shared row has its own memory when a hint of its member names another shared row', () => {
    const d: Declared = { steps, shown: { low: true }, prefs: {}, minimum: 200, revision: 0 };
    const opening = openScope(ctxOf(d, 900), record([[upper, 400], [group('low'), 320]], { sharedRows: { later: { height: 548 } } }));
    const base = specOf({ ...d, shown: { low: true, peer: true, extra: true } });
    const spec: WorkspaceSpec = { ...base, sharedRows: [{ id: 'earlier', panels: ['low'] }, { id: 'later', panels: ['peer'] }], panelSplits: { peer: { before: 'low', share: 500_000 }, extra: { before: 'peer', share: 500_000 } } };
    const { state } = reconcileWorkspaceDeclaration({ state: opening.state, opened: opening }, { followsDefault: false, seen: opening.state.layout, rowMinimum: base.rowMinimum }, { spec, viewport: ctxOf(d, 900).viewport });
    expect(rowsIn(state.layout).find(({ panels }) => panels.includes('extra'))).toMatchObject({ panels: ['extra', 'peer'], px: 548 });
  });

  it.each([
    ['a chain into the upper row leaves the shares of the preset', ['main', 'peer', 'extra'], { last: 'extra', extra: 'peer' }, {}, [645, 215]],
    ['a chain through an absent panel leaves the rows automatic', ['main', 'peer'], { last: 'bridge', bridge: 'peer' }, { below: ['last'], sharedHeight: 548 }, [undefined, undefined]],
  ] as const)('%s', (_name, top, hints, { below = [], sharedHeight }: { below?: readonly string[]; sharedHeight?: number }, expected) => {
    const base = specOf({ steps: false, shown: {}, prefs: {}, minimum: 200, revision: 0 });
    const spec: WorkspaceSpec = {
      ...base, panelIds: [...top, 'last'], below: [...below], sharedRows: [{ id: 'details', panels: ['peer'] }], presets: [{ id: 'base', layout: split('column', [3, 1], group(...top), group('last')) }],
      panelSplits: Object.fromEntries(Object.entries(hints).map(([id, before]) => [id, { before, share: 500_000 }])), ...(steps ? { awayIds: new Set<string>() } : {}),
    };
    const opening = openScope({ spec, viewport: { visible: 900, fitBaseline: 860, oneRow: 860 } }, null);
    const { layout } = applyWorkspaceCommands({ ...opening.state, ...(sharedHeight ? { sharedRows: { details: { height: sharedHeight } } } : {}) }, [{ type: 'preset', id: 'base' }], { spec, viewport: { visible: 900, fitBaseline: 860, oneRow: 860 } });
    expect(rowsIn(layout).map(({ px }) => px)).toEqual(expected);
  });

  it('a lower row the preset itself fills keeps the shares of the preset, also when split hints link its panels', () => {
    const base = specOf({ steps: false, shown: {}, prefs: {}, minimum: 200, revision: 0 });
    const lower = split('row', [1, 1, 1], group('peer'), group('extra'), group('last'));
    const spec: WorkspaceSpec = {
      ...base, panelIds: ['main', 'a', 'peer', 'extra', 'last'], sharedRows: [{ id: 'earlier', panels: ['a'] }, { id: 'details', panels: ['peer'] }],
      presets: [{ id: 'base', layout: split('column', [3, 1], group('main', 'a'), lower) }],
      panelSplits: { peer: { before: 'a', share: 500_000 }, extra: { before: 'peer', share: 500_000 }, last: { before: 'extra', share: 500_000 } }, ...(steps ? { awayIds: new Set<string>() } : {}),
    };
    const ctx = { spec, viewport: { visible: 900, fitBaseline: 860, oneRow: 860 } };
    const { layout } = applyWorkspaceCommands({ ...openScope(ctx, null).state, sharedRows: { earlier: { height: 548 } } }, [{ type: 'preset', id: 'base' }], ctx);
    expect(rowsIn(layout).map(({ px }) => px)).toEqual([645, 215]);
  });

  it.runIf(steps)('a height that only a past minimum gave does not come back after a tab choice and another step', () => {
    const at = (minimum: number, detail: boolean): Step => ({ declare: { shown: { detail, low: true }, minimum } });
    const start: Start = { shown: { detail: true, low: true }, minimum: 200, record: record([[upper, 400], [group('detail'), 300], [group('low'), 320]]), area: 900 };
    const steady: Step[] = [act({ type: 'activate', panelId: 'tab' }), at(200, false), at(200, true)];
    const minimumCame: Step[] = [at(200, false), at(200, true), at(700, true), at(200, true)];
    const expected: Rows = { stored: [['main', 400], ['detail', 300], ['low', 320]], drawn: [400, 300, 320] };
    expect(rows(run(true, start, steady))).toEqual(expected);
    expect(rows(run(true, start, [...minimumCame, ...steady]))).toEqual(expected);
  });
});
