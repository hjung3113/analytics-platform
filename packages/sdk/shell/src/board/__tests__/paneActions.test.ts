import { admitPaneScreen, canMountPaneScreen } from '../boardMenus';
import { House } from 'lucide-react';
import { describe, expect, it, vi } from 'vitest';
import { emptyGlobal, parseQuery, groupId, spaceId } from '@ap/contracts';
import { createRegistry } from '@ap/kernel';
import { type PaneScreen } from '@ap/kernel/host';
import { noContext, testAdapter, testSpace } from '@ap/kernel/testing';
import { matchesCopySource } from '../boardCopySource';
import type { Board, Sheet } from '../boardModel';
import { contextValues, defaultQuery, outcomeNotice, paneGlobal, paneSignals, planPaneAction, type PaneAction, type PaneSource, type ReadPaneCopySource } from '../paneActions';
import { boardText, hasFinalConsonant } from '../text';
import { v2Sheet } from '../__fixtures__/legacyBoard';

const features = { export: false, savedView: false, annotate: false, compare: false, board: true };
const entry = (id: string, path: string, over: Record<string, unknown> = {}) => ({
  id, group: groupId('equipment'), label: { ko: id, en: id }, description: { ko: '', en: '' }, path, icon: House, permission: 'platform:view' as const,
  requiresScope: false, context: { ...noContext, time: 'apply' as const, condition: 'apply' as const, lot: 'apply' as const }, pageType: 'analysis' as const,
  features, pageKeys: ['tab'], ...over,
});
const registry = createRegistry({
  spaces: [testSpace({ homeMenuId: 'home' })],
  groups: [{ id: groupId('equipment'), label: { ko: '그룹', en: 'Group' }, icon: House, space: spaceId('mars') }],
  menus: [
    { ...entry('home', '/', { features: { ...features, board: false } }), primary: true },
    entry('alpha', '/alpha'),
    entry('beta', '/beta'),
    entry('locked', '/locked', { permission: 'console:access' }),
  ],
});
const canOpen = (menuId: string) => menuId !== 'locked';
const sourceFor = (registry: ReturnType<typeof createRegistry>): ReadPaneCopySource => (_sheet, { screen }) => {
  if (screen === null) return { ok: false, why: 'empty' };
  const global = canMountPaneScreen(registry, canOpen, screen) ? paneGlobal(registry, screen) : null;
  return global === null ? { ok: false, why: 'unavailable' } : { ok: true, global };
};
const readSource = sourceFor(registry);
const pane = (query: string, menuId = 'alpha') => ({ menuId, params: {}, query });
const sheet = (panes: (PaneScreen | null)[]) => v2Sheet('s', { layout: '1x2', panes });
const boardOf = (from: Sheet, ...others: Sheet[]): Board => ({ v: 2, activeSheetId: from.id, sheets: [from, ...others] });
const slotAt = (from: Sheet, index: number) => ({ sheetId: from.id, slotId: from.panes[index].id, number: index + 1, before: from.panes[index].screen });
const copyTo = (from: Sheet, to: Sheet) => ({ kind: 'copy' as const, sheetId: from.id, targetId: to.id, targetName: to.name });
const condition = (axis: string) => `?equipmentGroup=${encodeURIComponent(JSON.stringify({ axis, id: 'X' }))}`;
const differing = (panes: (PaneScreen | null)[]) => paneSignals(registry, canOpen, panes, '없음').map(signal => signal?.differing.map(row => row.key) ?? null);

it.each(['apply', 'copy'] as const)('names the incompatible recipient when %s would change its retained membership', kind => {
  const source = pane(`?equipmentGroup=${encodeURIComponent(JSON.stringify({ customGroup: ['G'] }))}&lotIds=NEW`);
  const recipient = pane('?prcGroups=P&membershipBasis=asOf&lotIds=OLD&tab=kept');
  const from = sheet([source, kind === 'apply' ? recipient : null]);
  const target = v2Sheet('target', { layout: '1x2', panes: [recipient, null] });
  const action = kind === 'apply' ? { ...slotAt(from, 0), kind } : copyTo(from, target);
  const outcome = planPaneAction(boardOf(from, target), action, { registry, canOpen }, readSource);
  const index = kind === 'apply' ? 1 : 0;
  expect(outcome).toMatchObject({ kind: 'nothing', skipped: [index], membershipConflicts: [index] });
  expect(outcomeNotice(action, outcome, boardText('ko'))).toContain(`칸 ${index + 1}에는 조건을 적용하지 못했습니다`);
});

describe('paneSignals compares the Context itself, not its displayed text', () => {
  it('a Condition on another axis with the same id differs', () => {
    expect(differing([pane(condition('stgroup')), pane(condition('team'))])).toEqual([['condition'], ['condition']]);
    expect(differing([pane(condition('team')), pane(condition('team'))])).toEqual([[], []]);
  });

  it('periods that differ only by seconds differ', () => {
    const at = (second: string) => pane(`?from=2026-09-01T00:00:${second}&to=2026-09-02T00:00:00`);
    expect(differing([at('01'), at('59')])).toEqual([['time'], ['time']]);
    expect(differing([at('01'), at('01')])).toEqual([[], []]);
  });

  it('periods that differ only by year differ although the display drops the year', () => {
    const year = (y: string) => pane(`?from=${y}-09-25T09:00:00&to=${y}-09-26T09:00:00`);
    expect(differing([year('2025'), year('2026')])).toEqual([['time'], ['time']]);
    expect(differing([year('2026'), year('2026')])).toEqual([[], []]);
  });

  it('shows the period in the one display rule', () => {
    const { global } = parseQuery('?from=2026-09-25T09:00:00&to=2026-09-26T09:00:00');
    expect(contextValues(global, '없음').find(e => e.key === 'time')?.value).toBe('2026-09-25 09:00 ~ 2026-09-26 09:00');
  });
});

describe('paneCleared particle', () => {
  it('follows the final consonant of the Korean number reading', () => {
    const particle = (n: number) => boardText('ko').paneCleared(n).replace(/^칸 \d+/, '').slice(0, 1);
    expect([1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map(particle)).toEqual(['을', '를', '을', '를', '를', '을', '을', '을', '를', '을']);
    expect(hasFinalConsonant(10)).toBe(true);
    expect(boardText('en').paneCleared(2)).toBe('Cleared pane 2');
  });
});

describe('Context is inherited only from a pane the role can mount', () => {
  const secret = '?lotIds=SECRET&from=2026-09-01T00:00:00&to=2026-09-02T00:00:00';
  const beta = registry.matchRoute('/beta')!.menu;

  it('a denied pane\'s saved Context never reaches the replacing screen; a fresh screen takes the given default instead', () => {
    const old = sheet([pane(secret, 'locked'), null]);
    const plan = planPaneAction(boardOf(old), { ...slotAt(old, 0), kind: 'replace', before: old.panes[0].screen!, menu: beta },
      { registry, canOpen }, readSource, { kind: 'default', query: '?from=2026-01-01T00:00:00&to=2026-01-02T00:00:00' });
    expect(plan.kind).toBe('done');
    if (plan.kind !== 'done') return;
    const replaced = plan.edits[0].after!;
    expect(replaced.query).not.toContain('SECRET');
    expect(parseQuery(replaced.query, []).global.from).toBe('2026-01-01T00:00:00');
  });

  it('a mountable pane still hands its Context to the replacing screen', () => {
    const old = sheet([pane(secret), null]);
    const plan = planPaneAction(boardOf(old), { ...slotAt(old, 0), kind: 'replace', before: old.panes[0].screen!, menu: beta }, { registry, canOpen }, readSource);
    expect(plan.kind).toBe('done');
    if (plan.kind !== 'done') return;
    const replaced = plan.edits[0].after!;
    expect(parseQuery(replaced.query, []).global.lotIds).toEqual(['SECRET']);
  });

  it('a denied pane is neither a source for apply-to-all nor for the sheet copy', () => {
    const denied = sheet([pane(secret, 'locked'), pane('?from=2026-08-01T00:00:00&to=2026-08-02T00:00:00')]);
    const to = v2Sheet('target', { layout: '1x2', panes: [pane('?from=2026-08-01T00:00:00&to=2026-08-02T00:00:00'), pane('?from=2026-08-01T00:00:00&to=2026-08-02T00:00:00')] });
    expect(planPaneAction(boardOf(denied), { ...slotAt(denied, 0), kind: 'apply' }, { registry, canOpen }, readSource)).toEqual({ kind: 'refused', why: 'unavailable' });
    expect(planPaneAction(boardOf(denied, to), copyTo(denied, to), { registry, canOpen }, readSource)).toEqual({ kind: 'nothing', why: 'same', skipped: [0], unavailableSources: [0] });
  });
});

describe('board pane admission', () => {
  it('does not mount an admitted pane when canOpen rejects its menu id', () => {
    const screen = pane('');
    expect(admitPaneScreen(registry, screen)).toBe(true);
    expect(canMountPaneScreen(registry, id => id !== 'alpha', screen)).toBe(false);
  });
});

describe('defaultQuery', () => {
  const access = () => ({ canOpen, validateScope: testAdapter().validateScope, signal: new AbortController().signal });
  it('returns an empty query for a malformed Context address', async () => {
    expect(await defaultQuery(registry, [{ menuId: 'alpha', url: '/alpha?from=bad' }], access())).toBe('');
  });

  it('checks a denied Scope once per lookup across different visits and uses the next eligible Scope', async () => {
    const validateScope = vi.fn<ReturnType<typeof testAdapter>['validateScope']>(async scopeId => ({
      status: scopeId === 'DENIED' ? 'forbidden' : 'valid', grantedRooms: [],
    }));
    const visits = [
      { menuId: 'alpha', url: '/alpha?scopeId=DENIED' },
      { menuId: 'beta', url: '/beta?scopeId=DENIED' },
      { menuId: 'home', url: '/?scopeId=MEM&lotIds=LOT' },
    ];
    const query = await defaultQuery(registry, visits, { ...access(), validateScope });
    expect(parseQuery(query, []).global).toMatchObject({ scopeId: 'MEM', lotIds: ['LOT'] });
    expect(validateScope.mock.calls.map(([id]) => id)).toEqual(['DENIED', 'MEM']);
  });

  it('rethrows unexpected registry errors', async () => {
    const broken = { ...registry, get menus(): typeof registry.menus { throw new Error('registry failure'); } };
    await expect(defaultQuery(broken, [{ menuId: 'alpha', url: '/alpha?lotIds=LOT' }], access())).rejects.toThrow('registry failure');
  });

  it('copies only Context from the latest address and handles no recent query', async () => {
    expect(parseQuery(await defaultQuery(registry, [{ menuId: 'alpha', url: '/alpha?lotIds=LOT&tab=detail&unknown=x' }], access()), []).global.lotIds).toEqual(['LOT']);
    expect(await defaultQuery(registry, [{ menuId: 'alpha', url: '/alpha?tab=detail' }], access())).not.toContain('tab');
    expect(await defaultQuery(registry, [], access())).toBe('');
    expect(await defaultQuery(registry, [{ menuId: 'alpha', url: '/alpha' }], access())).toBe('');
  });
});

it('rejects a different or retired generation at the same pane address', () => {
  let live = true;
  const decision = { url: '/mars/alpha?scopeId=MEM', isCurrentGeneration: () => live };
  expect(matchesCopySource(decision, decision)).toBe(true);
  expect(matchesCopySource(decision, { ...decision, isCurrentGeneration: () => true })).toBe(false);
  live = false;
  expect(matchesCopySource(decision, decision)).toBe(false);
});

describe('Condition basis and global Line/PRC copy (#552)', () => {
  it('copies the complete supported map and basis and keeps unsupported sets', () => {
    const source = pane(`?equipmentGroup=${encodeURIComponent(JSON.stringify({ alpha: ['A', 'B'], beta: ['C'] }))}&membershipBasis=asOf&lineNames=L&prcGroups=P&selectedEquipmentIds=E`);
    const s = sheet([source, pane('?selectedEquipmentIds=OTHER')]);
    const plan = planPaneAction(boardOf(s), { ...slotAt(s, 0), kind: 'apply' }, { registry, canOpen }, readSource);
    expect(plan.kind).toBe('done');
    if (plan.kind !== 'done') return;
    const { edits } = plan;
    expect(edits).toHaveLength(1);
    const copied = parseQuery(edits[0].after!.query).global;
    expect(copied).toMatchObject({ condition: { alpha: ['A', 'B'], beta: ['C'] }, membershipBasis: 'asOf', lineNames: null, prcGroups: null, selection: ['OTHER'] });
  });
});

describe('repeated page keys in board Context actions (F4)', () => {
  const repeating = createRegistry({
    spaces: [testSpace({ homeMenuId: 'home' })],
    groups: [{ id: groupId('equipment'), label: { ko: '그룹', en: 'Group' }, icon: House, space: spaceId('mars') }],
    menus: [
      { ...entry('home', '/', { features: { ...features, board: false } }), primary: true },
      entry('alpha', '/alpha', { pageKeys: ['tag'], repeatedPageKeys: ['tag'] }),
      entry('beta', '/beta', { pageKeys: ['tag'], repeatedPageKeys: ['tag'] }),
    ],
  });
  it('a pane whose address repeats a declared key still takes part: signals, apply-to-sheet and sheet copy keep every pair in order', () => {
    const source = pane('?lotIds=LOT&tag=b&tag=a');
    const other = pane('?lotIds=OTHER&tag=y&tag=x', 'beta');
    expect(paneSignals(repeating, canOpen, [source, other], '없음').every(signal => signal !== null)).toBe(true);
    const from = sheet([source, other]);
    const access = { registry: repeating, canOpen };
    const apply = planPaneAction(boardOf(from), { ...slotAt(from, 0), kind: 'apply' }, access, sourceFor(repeating));
    expect(apply.kind).toBe('done');
    if (apply.kind !== 'done') return;
    const applied = apply.edits;
    expect(applied).toHaveLength(1);
    expect(parseQuery(applied[0].after!.query, ['tag'], { repeated: ['tag'] })).toMatchObject({ global: { lotIds: ['LOT'] }, page: [['tag', 'y'], ['tag', 'x']] });
    const target = v2Sheet('target', { layout: '1x2', panes: [other, null] });
    const copy = planPaneAction(boardOf(from, target), copyTo(from, target), access, sourceFor(repeating));
    expect(copy.kind).toBe('done');
    if (copy.kind !== 'done') return;
    const copied = copy.edits;
    expect(parseQuery(copied[0].after!.query, ['tag'], { repeated: ['tag'] }).page).toEqual([['tag', 'y'], ['tag', 'x']]);
  });
});

describe('pane action plans', () => {
  const source = pane('?lotIds=SOURCE');
  const peer = pane('?lotIds=PEER');
  const beta = registry.matchRoute('/beta')!.menu;
  const locked = registry.matchRoute('/locked')!.menu;
  const fixture = (screens: (PaneScreen | null)[] = [source, peer], targets: (PaneScreen | null)[] = [peer, null]) => {
    const from = v2Sheet('from', { layout: '1x2', panes: screens });
    const to = v2Sheet('to', { layout: '1x2', panes: targets });
    return { v: 2 as const, activeSheetId: from.id, sheets: [from, to] };
  };
  const states = {
    empty: { ok: false, why: 'empty' },
    unavailable: { ok: false, why: 'unavailable' },
    unverified: { ok: false, why: 'unverified' },
    verified: { ok: true, global: { ...emptyGlobal, lotIds: ['SOURCE'] } },
  } satisfies Record<string, PaneSource>;
  const actionFor = (kind: PaneAction['kind'], board = fixture()): PaneAction => {
    const [from, to] = board.sheets;
    const slot = slotAt(from, 0);
    switch (kind) {
      case 'apply': return { ...slot, kind };
      case 'copy': return { kind, sheetId: from.id, targetId: to.id, targetName: 'B' };
      case 'duplicate': return { ...slot, kind, canGrow: false };
      case 'replace': return { ...slot, kind, before: source, menu: beta };
      case 'insert': return { ...slot, kind, menu: beta, source: 'current', remembered: [] };
    }
  };

  it.each([
    { sourceState: 'empty', apply: 'changed', copy: 'noPair', duplicate: 'changed', replace: 'changed', insert: 'needsDefault' },
    { sourceState: 'unavailable', apply: 'unavailable', copy: 'noPair', duplicate: 'unavailable', replace: 'needsDefault', insert: 'needsDefault' },
    { sourceState: 'unverified', apply: 'unverified', copy: 'noPair', duplicate: 'unverified', replace: 'needsDefault', insert: 'needsDefault' },
    { sourceState: 'verified', apply: 'done', copy: 'done', duplicate: 'done', replace: 'done', insert: 'done' },
  ] as const)('classifies all five actions with a $sourceState source', ({ sourceState, ...expected }) => {
    const at = sourceState === 'empty' ? null : source;
    const run = (kind: PaneAction['kind']) => {
      const board = fixture(kind === 'insert' ? [null, at] : [at, kind === 'duplicate' ? null : peer]);
      const read: ReadPaneCopySource = (_sheet, slot) => slot.screen?.query === source.query ? states[sourceState] : states.empty;
      const result = planPaneAction(board, actionFor(kind, board), { registry, canOpen }, read);
      return 'why' in result ? result.why : result.kind;
    };
    expect({ apply: run('apply'), copy: run('copy'), duplicate: run('duplicate'), replace: run('replace'), insert: run('insert') }).toEqual(expected);
  });

  it.each([
    { kind: 'apply', change: 'source cleared', expected: { kind: 'refused', why: 'changed' } },
    { kind: 'apply', change: 'no recipient', expected: { kind: 'nothing', why: 'noPair' } },
    { kind: 'apply', change: 'same conditions', expected: { kind: 'nothing', why: 'same' } },
    { kind: 'copy', change: 'target sheet removed', expected: { kind: 'refused', why: 'changed' } },
    { kind: 'copy', change: 'no recipient', expected: { kind: 'nothing', why: 'noPair' } },
    { kind: 'duplicate', change: 'no capacity', expected: { kind: 'refused', why: 'full' } },
    { kind: 'duplicate', change: 'source cleared', expected: { kind: 'refused', why: 'changed' } },
    { kind: 'replace', change: 'slot changed', expected: { kind: 'refused', why: 'changed' } },
    { kind: 'replace', change: 'destination denied', expected: { kind: 'refused', why: 'denied' } },
    { kind: 'insert', change: 'slot changed', expected: { kind: 'refused', why: 'changed' } },
    { kind: 'insert', change: 'destination denied', expected: { kind: 'refused', why: 'denied' } },
  ] as const)('classifies $kind when $change', ({ kind, change, expected }) => {
    const board = fixture(kind === 'insert' ? [null, peer] : undefined);
    const action = actionFor(kind, board);
    const [from, to] = board.sheets;
    switch (change) {
      case 'source cleared': from.panes[0].screen = null; break;
      case 'no recipient': (kind === 'copy' ? to.panes[0] : from.panes[1]).screen = null; break;
      case 'same conditions': from.panes[1].screen = source; break;
      case 'target sheet removed': board.sheets.pop(); break;
      case 'slot changed': from.panes[0].screen = peer; break;
      case 'destination denied': if (action.kind === 'insert' || action.kind === 'replace') action.menu = locked; break;
    }
    expect(planPaneAction(board, action, { registry, canOpen }, () => states.verified)).toMatchObject(expected);
  });

  it.each(['en', 'ko'] as const)('gives each refusal and no-op a notice in %s', lang => {
    const text = boardText(lang);
    const action = actionFor('apply');
    const refusal = ['changed', 'unavailable', 'unverified', 'full', 'denied'] as const;
    expect(refusal.map(why => outcomeNotice(action, { kind: 'refused', why }, text))).toEqual([
      text.boardChanged, text.paneUnavailable, text.paneNotReady, text.noEmptyPane, text.groupAddUnavailable,
    ]);
    expect(outcomeNotice(action, { kind: 'nothing', why: 'same', skipped: [] }, text)).toBe(text.appliedNothing);
    expect(outcomeNotice(action, { kind: 'nothing', why: 'noPair', skipped: [] }, text)).toBe(text.boardChanged);
    expect(outcomeNotice(action, { kind: 'needsDefault' }, text)).toBeNull();
    expect(outcomeNotice(actionFor('copy'), { kind: 'nothing', why: 'noPair', skipped: [0], unavailableSources: [0] }, text))
      .toBe(`${text.copyNoEdits('B')}. ${text.copyUnavailable('1')}`);
  });

  it('lets access.canReceive admit a first screen without board support while keeping the board default', () => {
    const homePeer = pane('?from=2026-08-01T00:00:00&to=2026-08-02T00:00:00', 'home');
    const board = fixture([homePeer, source]);
    const action: PaneAction = { ...slotAt(board.sheets[0], 1), kind: 'apply', before: source };
    const defaultResult = planPaneAction(board, action, { registry, canOpen }, () => states.verified);
    expect(defaultResult).toEqual({ kind: 'nothing', why: 'noPair', skipped: [0] });

    const withFirstRule = planPaneAction(
      board,
      action,
      { registry, canOpen, canReceive: (screen, index) => (index === 0 ? canOpen(screen.menuId) : canMountPaneScreen(registry, canOpen, screen)) },
      () => states.verified,
    );
    expect(withFirstRule.kind).toBe('done');
    if (withFirstRule.kind === 'done') expect(withFirstRule.edits.map(e => e.index)).toEqual([0]);
  });
});

describe('applying only what a source gives', () => {
  it.each(['apply', 'copy'] as const)('%s keeps a timed recipient and clears its Lot', kind => {
    const source = pane('?v=1');
    const target = pane('?from=2026-09-01T00:00:00&to=2026-09-02T00:00:00&lotIds=old');
    const from = sheet([source, kind === 'apply' ? target : null]);
    const to = { ...sheet([target, null]), id: 'to', name: 'Target' };
    const action = kind === 'apply' ? { ...slotAt(from, 0), kind } : copyTo(from, to);
    const outcome = planPaneAction(boardOf(from, to), action, { registry, canOpen }, readSource);
    expect(outcome.kind).toBe('done');
    if (outcome.kind !== 'done') throw new Error('Expected a write');
    expect(parseQuery(outcome.edits[0]!.after!.query).global).toMatchObject({
      from: '2026-09-01T00:00:00', to: '2026-09-02T00:00:00', lotIds: null,
    });
    expect(outcomeNotice(action, outcome, boardText('ko'))).toContain('조건(Lot 비움)');
    expect(outcomeNotice(action, outcome, boardText('en'))).toContain('conditions (Lot cleared)');

    const timed = outcome.edits[0]!.after!;
    const sameSource = sheet([source, kind === 'apply' ? timed : null]);
    const sameTarget = { ...to, panes: [{ ...to.panes[0]!, screen: timed }, to.panes[1]!] };
    const sameAction = kind === 'apply' ? { ...slotAt(sameSource, 0), kind } : copyTo(sameSource, sameTarget);
    const same = planPaneAction(boardOf(sameSource, sameTarget), sameAction, { registry, canOpen }, readSource);
    expect(same).toEqual({ kind: 'nothing', why: 'same', skipped: [] });
    expect(outcomeNotice(sameAction, same, boardText('ko'))).toBe(kind === 'apply' ? '다른 칸에 바꿀 조건이 없습니다' : "'Target'에 복사할 조건이 없습니다");
  });
});
