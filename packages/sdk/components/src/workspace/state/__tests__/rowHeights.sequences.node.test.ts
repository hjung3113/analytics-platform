// The sequences that shaped the model of row heights (#3660), each with the numbers it stores and the numbers it draws.
// `rowHeights.laws` holds for any order of events; these are the orders in which a height was once lost, cut or drawn too high.
import { describe, expect, it } from 'vitest';
import { LIMIT } from '../../../dock/engine/rowLimit';
import { sameStored } from '../sameState';
import type { Command } from '../types';
import { declare, dispatch, drawnHeights, enter, group, observe, open, rowsIn, split, type Area, type Declared, type PanelId, type Session } from './rowHeightSession';

type Step =
  | { area: Area }
  /** `area` comes with the declaration in one render. */
  | { declare: Partial<Omit<Declared, 'steps'>>; area?: Area }
  | { act: Command[] }
  | { open: 'A' | 'B'; declare?: Partial<Omit<Declared, 'steps'>>; area?: Area };
type Rows = { stored: [string, number | undefined][]; drawn: (number | undefined)[] };
type Start = Partial<Omit<Declared, 'steps'>> & { record?: object; area: Area };

const record = (rows: [node: ReturnType<typeof split>, px: number][], rest: object = {}) =>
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
function run(steps: boolean, { record: stored, area: first, ...declared }: Start, events: Step[], visible?: number): Rows & { state: Session['state'] } {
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
  return { state: s.state, stored: rowsIn(s.state.layout).map(({ panels, px }) => [panels[0] ?? '', px]), drawn: drawnHeights(s, d, visible ?? area ?? 900) };
}
const area = (value: Area): Step => ({ area: value });
const act = (...commands: Command[]): Step => ({ act: commands });
const hide = (panelId: PanelId): Command => ({ type: 'hide', panelId });
const show = (panelId: PanelId): Command => ({ type: 'show', panelId });
const rows = (result: Rows): Rows => ({ stored: result.stored, drawn: result.drawn });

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
  it('B2: a share that waited for a measurement until the next opening is gone', () => {
    const start = { shown: { detail: true }, record: detailAt500, area: null };
    check(start, [act({ type: 'preset', id: 'base' }), { open: 'A', area: 900 }], { stored: [['main', 360], ['detail', 500]], drawn: [360, 500] });
  });
  // The arriving member makes the row take the height the members share, which is that of the other row. #3647 owns that rule. With steps the
  // whole layout holds the height of the row.
  it('M: a member arriving in one of two rows of a shared declaration', () => {
    const pair = split('row', [1, 1], group('detail'), group('peer'));
    const third = steps ? 840 : 300;
    check({ shown: { detail: true, peer: true }, record: record([[upper, 400], [pair, 840]], memory(840)), area: 900 },
      [act({ type: 'moveBelow', panelId: 'peer' }), act({ type: 'resizeRow', index: 2, px: 300 }), { declare: { shown: { detail: true, peer: true, third: true } } }],
      { stored: [['main', 400], ['detail', third], ['peer', 300]], drawn: [400, third, 300] });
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
    expect([joined?.px, joined?.[LIMIT]]).toEqual([962, 771]);
  });
  it('with steps, the row a column stood for is drawn as high as its parts were together', () => {
    expect(run(true, { shown: detailAndExtra, record: column(302), area: 301 }, [act(hide('detail'))], 900).drawn[1]).toBe(302);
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
    expect(state.sharedRows?.details?.height).toBeGreaterThanOrEqual(481);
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
