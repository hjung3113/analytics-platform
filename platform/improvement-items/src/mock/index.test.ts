import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { NO_FEATURES, contextCapabilities, groupId, type MenuMeta } from '@ap/contracts';
import { createMockAdapter, getRole, setRole } from '@ap/mock-server';
import { MOCK_QUESTS, QUEST_DOWN_ID, QUEST_UNSUPPORTED_QUERY, improvementItemsMock, improvementItemsActionsMock, resetItems } from './index';
import { MANAGE_PERMISSION, QUEST_QUERY_MAX, QUEST_SEARCH_PAGE_SIZE_MAX, type Quest, type QuestSearchPage } from '../endpoints';
const menu: MenuMeta = { id: 'improvement-items', group: groupId('improvementItems'), label: { ko: '개선 아이템', en: 'Improvement items' }, description: { ko: '', en: '' }, path: '/improvement-items', permission: 'platform:view', requiresScope: false, context: contextCapabilities(), pageType: 'management', features: NO_FEATURES, pageKeys: [] };
const registry = { menus: [menu] };
const previous = getRole();
beforeEach(() => { setRole('admin'); resetItems(); });
afterEach(() => setRole(previous));
const adapter = () => createMockAdapter({ endpoints: [...improvementItemsMock], actions: [...improvementItemsActionsMock], registry, permissions: ['platform:view', MANAGE_PERMISSION] });
const params = { page: 0, pageSize: 25, sorting: [] };
const id = '13280000-0000-4000-8000-000000000001';
const query = (a: ReturnType<typeof adapter>, endpoint: string, p: object) => a.menuQuery({ endpoint, context: {}, params: p });
const write = (a: ReturnType<typeof adapter>, action: string, input: object, expectedVersion?: string) => a.menuAction({ action: `improvement.${action}`, context: {}, input, idempotencyKey: crypto.randomUUID(), ...(expectedVersion ? { expectedVersion } : {}) });

describe('improvement mock dispatch', () => {
  it('registers all five reads and six writes', () => {
    expect(improvementItemsMock).toHaveLength(5); expect(improvementItemsActionsMock).toHaveLength(6); expect(adapter).not.toThrow();
  });
  it('reads real rows, saved-view filters, target history, missing detail, and errors', async () => {
    const a = adapter();
    const mine = await query(a, 'improvement.items', { ...params, filters: [{ id: 'assignee', op: 'in', value: ['me'] }, { id: 'status', op: 'notIn', value: ['verified', 'dropped'] }] });
    expect(mine).toMatchObject({ outcome: 'ok', data: { total: 3 } });
    const history = await query(a, 'improvement.items', { ...params, targetKind: 'equipment', targetKey: 'EQ01' });
    expect(history).toMatchObject({ outcome: 'ok', data: { total: 5 } });
    expect(await query(a, 'improvement.itemDetail', { itemNo: 'IM-1' })).toMatchObject({ outcome: 'ok', data: { id } });
    expect(await query(a, 'improvement.itemDetail', { itemId: '13280000-0000-4000-8000-000000000099' })).toMatchObject({ data: null });
    expect(await query(a, 'improvement.items', { ...params, filters: [{ id: 'status', op: 'in', value: ['bad'] }] })).toMatchObject({ outcome: 'error' });
  });
  it.each(['admin', 'viewer'] as const)('serves one-row home count reads for %s using the existing saved-view rule', async role => {
    setRole(role);
    const a = adapter();
    const mine = [{ id: 'assignee', op: 'in', value: ['me'] }, { id: 'status', op: 'notIn', value: ['verified', 'dropped'] }];
    const pending = [{ id: 'assignee', op: 'in', value: ['me'] }, { id: 'status', op: 'in', value: ['done'] }];
    const assigned = await query(a, 'improvement.items', { ...params, pageSize: 1, filters: mine });
    const done = await query(a, 'improvement.items', { ...params, pageSize: 1, filters: pending });
    expect(assigned).toMatchObject({ outcome: role === 'admin' ? 'ok' : 'empty', data: { total: role === 'admin' ? 3 : 0 } });
    expect(done).toMatchObject({ outcome: role === 'admin' ? 'ok' : 'empty', data: { total: role === 'admin' ? 1 : 0 } });
    expect((assigned.data as { rows: unknown[] }).rows).toHaveLength(role === 'admin' ? 1 : 0);
  });
  it('creates, reads detail/events and rejects blank and origin-less items', async () => {
    const a = adapter();
    expect(await write(a, 'itemCreate', { problem: ' ' })).toMatchObject({ outcome: 'invalid' });
    expect(await write(a, 'itemCreate', { problem: 'no origin' })).toMatchObject({ outcome: 'invalid' });
    const res = await write(a, 'itemCreate', { problem: 'new problem', origin: { menuId: 'cycle-time', context: { from: '2026-11-01T00:00', to: '2026-11-05T00:00' } } });
    expect(res).toMatchObject({ outcome: 'ok', data: { itemNo: 7, version: '1' } });
    const created = res.data as { itemId: string };
    expect(await query(a, 'improvement.itemEvents', { itemId: created.itemId })).toMatchObject({ outcome: 'ok', data: { total: 1, rows: [{ eventType: 'created' }] } });
  });
  it('uses CAS, never silently overwrites, and preserves the first update', async () => {
    const a = adapter();
    expect(await write(a, 'itemUpdate', { itemId: id, problem: 'first' }, '1')).toMatchObject({ outcome: 'ok', version: '2' });
    expect(await write(a, 'itemUpdate', { itemId: id, problem: 'second' }, '1')).toMatchObject({ outcome: 'conflict', version: '2' });
    expect(await query(a, 'improvement.itemDetail', { itemId: id })).toMatchObject({ data: { problem: 'first' } });
  });
  it('requires action, action day, fresh effect and reopen/drop reasons', async () => {
    const a = adapter();
    expect(await write(a, 'itemSetStatus', { itemId: id, status: 'done' }, '1')).toMatchObject({ outcome: 'invalid' });
    expect(await write(a, 'itemSetStatus', { itemId: id, status: 'in_progress', action: 'repair' }, '1')).toMatchObject({ outcome: 'ok' });
    expect(await write(a, 'itemSetStatus', { itemId: id, status: 'done' }, '2')).toMatchObject({ outcome: 'invalid' });
    expect(await write(a, 'itemSetStatus', { itemId: id, status: 'done', actionDate: '2026-11-05' }, '2')).toMatchObject({ outcome: 'ok' });
    expect(await write(a, 'itemSetStatus', { itemId: id, status: 'verified' }, '3')).toMatchObject({ outcome: 'invalid' });
    expect(await write(a, 'itemSetStatus', { itemId: id, status: 'verified', effect: { result: 'ineffective' } }, '3')).toMatchObject({ outcome: 'ok' });
    expect(await write(a, 'itemReopen', { itemId: id, reason: '' }, '4')).toMatchObject({ outcome: 'invalid' });
    expect(await write(a, 'itemReopen', { itemId: id, reason: 'review' }, '4')).toMatchObject({ outcome: 'ok' });
    expect(await write(a, 'itemSetStatus', { itemId: id, status: 'dropped' }, '5')).toMatchObject({ outcome: 'invalid' });
    expect(await write(a, 'itemSetStatus', { itemId: id, status: 'dropped', reason: 'duplicate' }, '5')).toMatchObject({ outcome: 'ok' });
  });
  it('answers conflict before row-state judgments, like the server (C2)', async () => {
    const a = adapter();
    expect(await write(a, 'itemSetStatus', { itemId: id, status: 'in_progress', action: 'repair' }, '1')).toMatchObject({ outcome: 'ok', version: '2' });
    // a stale in_progress move against the already moved row carries the current version, not illegal_transition
    expect(await write(a, 'itemSetStatus', { itemId: id, status: 'in_progress', action: 'late' }, '1')).toMatchObject({ outcome: 'conflict', version: '2' });
    // replaying with the current version is judged on the row: a repeat of the status is illegal
    expect(await write(a, 'itemSetStatus', { itemId: id, status: 'in_progress', action: 'late' }, '2')).toMatchObject({ outcome: 'invalid', fieldErrors: [{ path: ['status'], code: 'illegal_transition' }] });
    // a stale reopen against an open row conflicts first as well
    expect(await write(a, 'itemReopen', { itemId: id, reason: 'r' }, '1')).toMatchObject({ outcome: 'conflict', version: '2' });
  });
  it('registers assignment and Quest linking, keeps reads open to viewers, and refuses writes', async () => {
    const a = adapter();
    expect(await write(a, 'itemAssign', { itemId: id, assigneeId: null }, '1')).toMatchObject({ outcome: 'ok' });
    expect(await write(a, 'itemLinkQuest', { itemId: id, questId: 'Q-1', questTitle: 'snapshot' }, '2')).toMatchObject({ outcome: 'ok' });
    setRole('viewer');
    expect(await query(a, 'improvement.items', params)).toMatchObject({ outcome: 'ok' });
    expect(await write(a, 'itemUpdate', { itemId: id, problem: 'no' }, '3')).toMatchObject({ outcome: 'forbidden' });
  });
  it('mirrors the server input schemas: required keys, bounds, codes and nested shapes (C3)', async () => {
    const a = adapter();
    const id2 = '13280000-0000-4000-8000-000000000002';
    // itemAssign without the key is a required error and never clears the stored assignee
    expect(await write(a, 'itemAssign', { itemId: id }, '1')).toMatchObject({ outcome: 'invalid', fieldErrors: [{ path: ['assigneeId'], code: 'required' }] });
    expect(await query(a, 'improvement.itemDetail', { itemId: id })).toMatchObject({ data: { assignee: { id: 'admin' } } });
    // itemLinkQuest without the key pair is required and never unlinks the stored Quest
    expect(await write(a, 'itemLinkQuest', { itemId: id2 }, '1')).toMatchObject({ outcome: 'invalid', fieldErrors: [{ path: ['questId'], code: 'required' }, { path: ['questTitle'], code: 'required' }] });
    expect(await query(a, 'improvement.itemDetail', { itemId: id2 })).toMatchObject({ data: { quest: { id: 'Q-1' } } });
    // a wrong-typed text is required like the server (#1411); a wrong-typed itemId too
    expect(await write(a, 'itemCreate', { problem: 5, targets: [{ kind: 'equipment', externalKey: 'EQ01', displayName: 'x' }] }))
      .toMatchObject({ outcome: 'invalid', fieldErrors: [{ path: ['problem'], code: 'required' }] });
    expect(await write(a, 'itemCreate', { problem: 'p', targets: [{ kind: 'equipment', externalKey: 'EQ01', displayName: 5 }] }))
      .toMatchObject({ outcome: 'invalid', fieldErrors: [{ path: ['targets', '0', 'displayName'], code: 'required' }] });
    // an oversized problem is too_long, not malformed
    expect(await write(a, 'itemCreate', { problem: '가'.repeat(501), targets: [{ kind: 'equipment', externalKey: 'EQ01', displayName: 'x' }] }))
      .toMatchObject({ outcome: 'invalid', fieldErrors: [{ path: ['problem'], code: 'too_long' }] });
    // a nested effect compareLink must be an app-relative path, like the server schema
    expect(await write(a, 'itemSetStatus', { itemId: '13280000-0000-4000-8000-000000000003', status: 'verified', effect: { result: 'effective', compareLink: 'https://evil.example/x' } }, '1'))
      .toMatchObject({ outcome: 'invalid', fieldErrors: [{ path: ['effect', 'compareLink'], code: 'malformed' }] });
    // a repeated (kind, externalKey) target is a duplicate at the second index
    const dup = { kind: 'equipment', externalKey: 'EQ01', displayName: 'x' };
    expect(await write(a, 'itemCreate', { problem: 'p', targets: [dup, dup] }))
      .toMatchObject({ outcome: 'invalid', fieldErrors: [{ path: ['targets', '1'], code: 'duplicate' }] });
    // an unknown status value is malformed, not illegal_transition
    expect(await write(a, 'itemSetStatus', { itemId: id, status: 'bogus' }, '1')).toMatchObject({ outcome: 'invalid', fieldErrors: [{ path: ['status'], code: 'malformed' }] });
    // explicit nulls stay the clearing operation on a quested row
    expect(await write(a, 'itemLinkQuest', { itemId: id2, questId: null, questTitle: null }, '1')).toMatchObject({ outcome: 'ok' });
    expect(await query(a, 'improvement.itemDetail', { itemId: id2 })).toMatchObject({ data: { quest: null } });
  });
  it('trims targets before the duplicate check and storage, like the server (C3)', async () => {
    const a = adapter();
    const origin = { menuId: 'cycle-time', context: { scopeId: 'MEM', from: '2026-11-01T00:00', to: '2026-11-05T00:00' } };
    // leading/trailing space and tab collapse before the duplicate check: the second occurrence is the duplicate
    expect(await write(a, 'itemCreate', { problem: 'p', origin, targets: [
      { kind: 'equipment', externalKey: ' EQ9 ', displayName: 'x' },
      { kind: 'equipment', externalKey: '\tEQ9', displayName: 'y' },
    ] })).toMatchObject({ outcome: 'invalid', fieldErrors: [{ path: ['targets', '1'], code: 'duplicate' }] });
    // a single padded target is stored trimmed, so its history answers the trimmed key
    const res = await write(a, 'itemCreate', { problem: 'p2', origin, targets: [{ kind: 'equipment', externalKey: ' EQ10 ', displayName: ' 설비 EQ10 ' }] });
    expect(res).toMatchObject({ outcome: 'ok' });
    const created = (res.data as { itemId: string }).itemId;
    expect(await query(a, 'improvement.items', { ...params, targetKind: 'equipment', targetKey: 'EQ10' })).toMatchObject({ outcome: 'ok', data: { total: 1 } });
    expect(await query(a, 'improvement.itemDetail', { itemId: created })).toMatchObject({ outcome: 'ok', data: { targets: [{ kind: 'equipment', externalKey: 'EQ10', displayName: '설비 EQ10' }] } });
    // itemUpdate stores the trimmed copy too
    await write(a, 'itemUpdate', { itemId: created, targets: [{ kind: 'process', externalKey: ' PR-1\t', displayName: 'x' }] }, '1');
    expect(await query(a, 'improvement.itemDetail', { itemId: created })).toMatchObject({ outcome: 'ok', data: { targets: [{ kind: 'process', externalKey: 'PR-1', displayName: 'x' }] } });
  });
});

describe('effect comparison persistence', () => {
  const doneId = '13280000-0000-4000-8000-000000000003';
  it.each(['effective', 'ineffective', 'inconclusive'])('stores %s, normalized memo and comparison, and keeps them on reopen', async result => {
    const a = adapter(), compareLink = '/mars/cycle-time?v=1&scopeId=MEM&from=2026-11-04T00%3A00%3A00&to=2026-11-11T00%3A00%3A00';
    expect(await write(a, 'itemSetStatus', { itemId: doneId, status: 'verified', effect: { result, note: '  reviewed  ', compareLink: `  ${compareLink}  ` } }, '1')).toMatchObject({ outcome: 'ok' });
    expect(await query(a, 'improvement.itemDetail', { itemId: doneId })).toMatchObject({ data: { status: 'verified', effectResult: result, effectNote: 'reviewed', effectCompareLink: compareLink } });
    expect(await query(a, 'improvement.itemEvents', { itemId: doneId })).toMatchObject({ data: { rows: [{ changes: { after: { effectResult: result, effectCompareLink: compareLink } } }] } });
    expect(await write(a, 'itemReopen', { itemId: doneId, reason: 'review again' }, '2')).toMatchObject({ outcome: 'ok' });
    expect(await query(a, 'improvement.itemDetail', { itemId: doneId })).toMatchObject({ data: { status: 'done', effectResult: result, effectNote: 'reviewed', effectCompareLink: compareLink } });
  });
  it('clears blank memo and comparison and requires a fresh result after reopening', async () => {
    const a = adapter();
    expect(await write(a, 'itemSetStatus', { itemId: doneId, status: 'verified', effect: { result: 'inconclusive', note: '  ', compareLink: '  ' } }, '1')).toMatchObject({ outcome: 'ok' });
    expect(await query(a, 'improvement.itemDetail', { itemId: doneId })).toMatchObject({ data: { effectNote: null, effectCompareLink: null } });
    expect(await write(a, 'itemReopen', { itemId: doneId, reason: 'review' }, '2')).toMatchObject({ outcome: 'ok' });
    expect(await write(a, 'itemSetStatus', { itemId: doneId, status: 'verified' }, '3')).toMatchObject({ outcome: 'invalid', fieldErrors: [{ path: ['effect'], code: 'required' }] });
  });
  it.each<[Record<string, string>, readonly string[], string]>([
    [{ result: 'other' }, ['effect', 'result'], 'malformed'],
    [{ result: 'effective', note: 'x'.repeat(2001) }, ['effect', 'note'], 'too_long'],
    [{ result: 'effective', compareLink: '/x?q=' + 'x'.repeat(2000) }, ['effect', 'compareLink'], 'too_long'],
    ...['//evil.test/x', '/%09/evil.test/x', '/x#fragment', '/x\\evil'].map(compareLink => [{ result: 'effective', compareLink }, ['effect', 'compareLink'], 'malformed'] as [Record<string, string>, string[], string]),
  ])('rejects invalid effect data %j', async (effect, path, code) => {
    expect(await write(adapter(), 'itemSetStatus', { itemId: doneId, status: 'verified', effect }, '1')).toMatchObject({ outcome: 'invalid', fieldErrors: [{ path, code }] });
  });
});

describe('Quest reads (BRAVO is not served by the platform; the mock answers the shapes the real BRAVO server must)', () => {
  const quest = (a: ReturnType<typeof adapter>, id: string) => query(a, 'improvement.quest', { id });
  const search = (a: ReturnType<typeof adapter>, p: object) => query(a, 'improvement.questSearch', p);
  const pageOf = (r: Awaited<ReturnType<typeof search>>) => r.data as QuestSearchPage | null;

  it('answers ok with the Quest for every mock row; the ids the item fixtures link to resolve', async () => {
    const a = adapter();
    for (const row of MOCK_QUESTS) expect(await quest(a, row.id)).toMatchObject({ outcome: 'ok', data: row, trust: null, assessments: [] });
    expect(await quest(a, 'Q-1')).toMatchObject({ data: { title: '챔버 압력 변동 검토', status: '진행 중' } });
    for (const q of ['Q-1', 'Q-2', 'Q-9']) expect((await quest(a, q)).outcome).toBe('ok');
  });

  it('has rows a picker must render: at least six, mixed statuses, a Korean title, a very long title', () => {
    expect(MOCK_QUESTS.length).toBeGreaterThanOrEqual(6);
    expect(new Set(MOCK_QUESTS.map(row => row.status)).size).toBeGreaterThanOrEqual(3);
    expect(MOCK_QUESTS.some(row => /[가-힣]/.test(row.title))).toBe(true);
    expect(MOCK_QUESTS.some(row => row.title.length > 300)).toBe(true);
    expect(new Set(MOCK_QUESTS.map(row => row.id)).size).toBe(MOCK_QUESTS.length);
  });

  it('an unknown id is ok with data null, as the sibling item detail answers a miss', async () => {
    expect(await quest(adapter(), 'Q-404')).toMatchObject({ outcome: 'ok', data: null });
  });

  it('the down id answers outcome error with no data', async () => {
    expect(await quest(adapter(), QUEST_DOWN_ID)).toMatchObject({ outcome: 'error', data: null });
  });

  it.each([['an empty id', { id: '' }], ['a non-string id', { id: 7 }]])('rejects %s as outcome error', async (_name, p) => {
    expect(await query(adapter(), 'improvement.quest', p)).toMatchObject({ outcome: 'error', data: null });
  });

  it('search pages through every row: 9 rows in pages of 3, the last page has hasMore false', async () => {
    const a = adapter();
    const pages = [];
    for (const page of [0, 1, 2, 3]) pages.push(pageOf(await search(a, { page, pageSize: 3 })));
    expect(pages.map(p => [p?.supported, p?.items.length, p?.page, p?.hasMore])).toEqual([[true, 3, 0, true], [true, 3, 1, true], [true, 3, 2, false], [true, 0, 3, false]]);
    expect(pages.flatMap(p => p?.items ?? [])).toEqual(MOCK_QUESTS);
  });

  it('search matches id or title text case-insensitively, and status exactly; both together narrow', async () => {
    const a = adapter();
    const ids = async (p: object) => pageOf(await search(a, { page: 0, pageSize: 10, ...p }))?.items.map((q: Quest) => q.id);
    expect(await ids({ query: 'q-3' })).toEqual(['Q-3']);
    expect(await ids({ query: '설비' })).toEqual(['Q-3']);
    expect(await ids({ status: 'Open' })).toEqual(['Q-7', 'Q-9']);
    expect(await ids({ query: 'pump', status: 'Open' })).toEqual([]);
  });

  it('a query matching nothing is supported with no items: "no match", not "cannot search"', async () => {
    expect((await search(adapter(), { query: 'zzz-no-such-quest', page: 0, pageSize: 5 })).data).toEqual({ supported: true, items: [], page: 0, hasMore: false });
  });

  it('the unsupported trigger answers ok with supported false, no items and no next page', async () => {
    expect(await search(adapter(), { query: QUEST_UNSUPPORTED_QUERY, page: 0, pageSize: 5 })).toMatchObject({ outcome: 'ok', data: { supported: false, items: [], page: 0, hasMore: false } });
  });

  it('the down trigger as a search text answers outcome error', async () => {
    expect(await search(adapter(), { query: QUEST_DOWN_ID, page: 0, pageSize: 5 })).toMatchObject({ outcome: 'error', data: null });
  });

  it.each([
    ['a query over the limit', { query: 'x'.repeat(QUEST_QUERY_MAX + 1), page: 0, pageSize: 5 }],
    ['a non-string status', { status: 3, page: 0, pageSize: 5 }],
    ['a negative page', { page: -1, pageSize: 5 }],
    ['a fractional page', { page: 0.5, pageSize: 5 }],
    ['an unsafe page', { page: Number.MAX_SAFE_INTEGER + 1, pageSize: 5 }],
    ['page size 0', { page: 0, pageSize: 0 }],
    ['a page size over the limit', { page: 0, pageSize: QUEST_SEARCH_PAGE_SIZE_MAX + 1 }],
    ['an unknown key', { page: 0, pageSize: 5, userId: 'admin' }],
  ])('rejects %s as outcome error with no data', async (_name, p) => {
    expect(await search(adapter(), p)).toMatchObject({ outcome: 'error', data: null });
  });

  it('accepts the largest safe page and refuses its first successor', async () => {
    const a = adapter(), big = Number.MAX_SAFE_INTEGER;
    expect(await search(a, { page: big, pageSize: 3 })).toMatchObject({ outcome: 'ok', data: { supported: true, items: [], page: big, hasMore: false } });
    expect(await search(a, { page: big + 1, pageSize: 3 })).toMatchObject({ outcome: 'error', data: null });
  });

  it('answers are copies: changing a returned Quest does not change the mock', async () => {
    const a = adapter();
    const first = (await quest(a, 'Q-1')).data as Quest;
    first.title = 'changed';
    expect(((await quest(a, 'Q-1')).data as Quest).title).toBe('챔버 압력 변동 검토');
    const listed = pageOf(await search(a, { page: 0, pageSize: 1 }))!.items[0] as Quest;
    listed.title = 'changed';
    expect(pageOf(await search(a, { page: 0, pageSize: 1 }))!.items[0]!.title).toBe('챔버 압력 변동 검토');
  });
});

describe('Scope masking (#2076)', () => {
  it('keeps rows readable while masking targets, origin, history and links outside granted Sites', async () => {
    const a = adapter();
    const created: string[] = [];
    for (const site of ['MEM', 'FDRY', 'missing', 'no-origin']) {
      const res = await write(a, 'itemCreate', { problem: `mask-${site}`, origin: site === 'no-origin' ? null : { menuId: 'cycle-time', context: site === 'missing' ? {} : { scopeId: site, selection: ['SECRET-EQ'], roomNames: ['SECRET-ROOM'], page: { drillEquipment: 'SECRET-EQ' } } }, targets: [{ kind: 'equipment', externalKey: 'SECRET-EQ', displayName: 'SECRET-NAME' }, { kind: 'process', externalKey: 'SECRET-ROOM', displayName: 'SECRET-ROOM' }] });
      expect(res.outcome).toBe('ok'); created.push((res.data as { itemId: string }).itemId);
    }
    setRole('viewer');
    const listed = (await query(a, 'improvement.items', { ...params, q: 'mask-' })).data as { rows: { restricted?: boolean; id: string }[]; total: number };
    expect(listed.total).toBe(4);
    for (const [i, itemId] of created.entries()) {
      const detail = await query(a, 'improvement.itemDetail', { itemId });
      const events = await query(a, 'improvement.itemEvents', { itemId });
      expect((detail.data as { restricted?: boolean }).restricted).toBe(true);
      expect(listed.rows.find(r => r.id === itemId)?.restricted).toBe(true);
      expect(JSON.stringify(detail.data)).not.toContain('SECRET-'); expect(JSON.stringify(events.data)).not.toContain('SECRET-');
    }
    setRole('admin');
    // Masking is a response projection: recording a Site later reveals the unchanged stored targets.
    expect(await write(a, 'itemUpdate', { itemId: created[1], origin: { menuId: 'cycle-time', context: { scopeId: 'MEM' } } }, '1')).toMatchObject({ outcome: 'ok' });
    expect(await query(a, 'improvement.itemDetail', { itemId: created[1] })).toMatchObject({ data: { targets: [{ externalKey: 'SECRET-EQ' }, { externalKey: 'SECRET-ROOM' }] } });
  });
});

// The adapter boundary covers the same-Site room decision and independent link Context.
describe('room Scope masking (#2076 FIX2)', () => {
  it.each([
    ['MEM', ['PHOTO'], ['PHOTO'], false, false],
    ['MEM', ['ETCH'], ['PHOTO'], true, true],
    ['MEM', ['PHOTO', 'ETCH'], ['PHOTO'], true, true],
    ['MEM', undefined, undefined, false, false],
    ['MEM', [], [], false, false],
    ['MEM', ['PHOTO'], ['ETCH'], false, true],
    ['MEM', ['PHOTO'], ['PHOTO', 'ETCH'], false, true],
    ['UNKNOWN', ['PHOTO'], ['PHOTO'], true, true],
    ['constructor', ['PHOTO'], ['PHOTO'], true, true],
  ])('projects %s origin rooms %j and link rooms %j', async (site, rooms, linkRooms, restricted, linkRestricted) => {
    const a = adapter();
    const link = `/mars/cycle-time?scopeId=${site}${(linkRooms ?? []).map(room => `&roomNames=${room}`).join('')}&selection=PRIVATE-EQ`;
    const res = await write(a, 'itemCreate', { problem: 'room-mask', origin: { menuId: 'cycle-time', context: { scopeId: site, ...(rooms ? { roomNames: rooms } : {}), selection: ['PRIVATE-EQ'] } }, targets: [{ kind: 'equipment', externalKey: 'PRIVATE-EQ', displayName: 'PRIVATE-NAME' }] });
    expect(res.outcome).toBe('ok');
    const itemId = (res.data as { itemId: string }).itemId;
    for (const [i, input] of [{ status: 'in_progress', action: 'repair' }, { status: 'done', actionDate: '2026-11-14' }, { status: 'verified', effect: { result: 'effective', compareLink: link } }].entries()) {
      expect(await write(a, 'itemSetStatus', { itemId, ...input }, String(i + 1))).toMatchObject({ outcome: 'ok' });
    }
    setRole('viewer');
    const detail = await query(a, 'improvement.itemDetail', { itemId });
    const list = await query(a, 'improvement.items', { ...params, q: 'room-mask' });
    const history = await query(a, 'improvement.itemEvents', { itemId });
    expect(detail).toMatchObject({ data: { targets: [{ externalKey: restricted ? '' : 'PRIVATE-EQ' }], effectCompareLink: linkRestricted ? null : link } });
    expect(list).toMatchObject({ data: { rows: [{ targets: [{ externalKey: restricted ? '' : 'PRIVATE-EQ' }], effectCompareLink: linkRestricted ? null : link }] } });
    expect(JSON.stringify(history.data).includes('PRIVATE-EQ')).toBe(!restricted);
    expect(JSON.stringify(history.data).includes(link)).toBe(!linkRestricted);
  });
});

it('seeds an unassigned restricted row for viewer review without changing existing item identities (#2076 FIX2)', async () => {
  const a = adapter(); setRole('viewer');
  const list = (await query(a, 'improvement.items', params)).data as { rows: { id: string; restricted?: boolean }[] };
  expect(list.rows.some(row => row.restricted)).toBe(true);
  expect(list.rows.some(row => row.id === id)).toBe(true);
});

it.each(['UNKNOWN', 'constructor'])('hides a %s comparison link even when the origin room is granted (#2076 C2)', async site => {
  const a = adapter();
  const link = `/mars/cycle-time?scopeId=${site}&roomNames=PHOTO&selection=PRIVATE-EQ`;
  // Existing done item has a visible, room-less MEM origin.
  const itemId = '13280000-0000-4000-8000-000000000003';
  expect(await write(a, 'itemSetStatus', { itemId, status: 'verified', effect: { result: 'effective', compareLink: link } }, '1')).toMatchObject({ outcome: 'ok' });
  setRole('viewer');
  expect(await query(a, 'improvement.itemDetail', { itemId })).toMatchObject({ data: { effectCompareLink: null, effectCompareRestricted: true } });
  const list = (await query(a, 'improvement.items', params)).data as { rows: { id: string; effectCompareLink: string | null }[] };
  expect(list.rows.find(row => row.id === itemId)?.effectCompareLink).toBeNull();
  expect(JSON.stringify((await query(a, 'improvement.itemEvents', { itemId })).data)).not.toContain(link);
});

describe('people names from the one mock people list (3763i Q38)', () => {
  it('names the seeded assignee and the acting role as the people list does, not by the role id', async () => {
    const a = adapter();
    expect(await query(a, 'improvement.itemDetail', { itemId: id })).toMatchObject({ data: { assignee: { id: 'admin', displayName: '오세진' } } });
    expect(await write(a, 'itemAssign', { itemId: id, assigneeId: null }, '1')).toMatchObject({ outcome: 'ok' });
    const events = await query(a, 'improvement.itemEvents', { itemId: id }) as { data: { rows: { actor: { id: string; displayName: string } }[] } };
    expect(events.data.rows[0]?.actor).toEqual({ id: 'admin', displayName: '오세진' });
  });
});
