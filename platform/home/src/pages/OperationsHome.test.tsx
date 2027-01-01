import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { Suspense, useState } from 'react';
import { createHomeComponent } from '../launcher';
import { House } from 'lucide-react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider, PlatformProvider, createRegistry, type HomeTodoRead, type HomeTodoSource, type PlatformSlots } from '@ap/kernel';
import { memoryStorage, testAdapter, testScreen, testSession } from '@ap/kernel/testing';
import OperationsHome, { summarizeHomeTodo } from './OperationsHome';
import { groupId, menuPermission, spaceId, type Permission, type PlatformAdapter, type Session } from '@ap/contracts';

const none = { time: 'unsupported', roomNames: 'unsupported', line: 'unsupported', prcGroup: 'unsupported', condition: 'unsupported', selection: 'unsupported', lot: 'unsupported', ppid: 'unsupported', recipe: 'unsupported', metric: 'unsupported' } as const;
const noFeatures = { export: false, savedView: false, annotate: false, compare: false };
const purpose = { ko: '목적', en: 'Purpose' };

function menu(id: string, group: 'overview' | 'equipment' | 'metrics' | 'noticeVoc' | 'admin' | 'dashboard', path: string, permission: Permission, label: { ko: string; en: string }, primary = false, pageKeys: string[] = []) {
  return { id, group: groupId(group), path, permission, primary, label, description: { ko: '', en: '' }, icon: House, requiresScope: false, context: none, pageType: 'overview' as const, features: noFeatures, pageKeys, component: testScreen };
}

const registry = createRegistry({
  platformHomeMenuId: 'home',
  permissions: [menuPermission('analytics:view'), menuPermission('equipment:view'), menuPermission('metrics:view')],
  spaces: [
    { id: spaceId('mars'), label: { ko: 'MARS', en: 'MARS' }, subtitle: { ko: '생산성 분석', en: 'Productivity analysis' }, description: { ko: '설비·기간별 생산성 · 사이클타임', en: 'Productivity by equipment and period · Cycle time' }, homeMenuId: 'equipment' },
    { id: spaceId('bravo'), label: { ko: 'BRAVO', en: 'BRAVO' }, subtitle: { ko: '지표관리', en: 'Metrics' }, description: { ko: '지표 정의 · 버전 · 발행', en: 'Metric definitions · Versions · Releases' }, homeMenuId: 'catalog' },
    { id: spaceId('operations'), label: { ko: '운영 콘솔', en: 'Operations console' }, description: purpose, homeMenuId: 'dashboard' },
  ],
  groups: [
    { id: groupId('overview'), label: { ko: '운영 개요', en: 'Overview' }, icon: House, space: null },
    { id: groupId('equipment'), label: { ko: '설비관리', en: 'Equipment' }, icon: House, space: spaceId('mars') },
    { id: groupId('metrics'), label: { ko: '지표관리', en: 'Metrics' }, icon: House, space: spaceId('bravo') },
    { id: groupId('noticeVoc'), label: { ko: '공지·VOC', en: 'Notice & VOC' }, icon: House, space: null },
    { id: groupId('dashboard'), label: { ko: '대시보드', en: 'Dashboard' }, icon: House, space: spaceId('operations') },
    { id: groupId('admin'), label: { ko: '플랫폼 관리', en: 'Platform management' }, icon: House, space: spaceId('operations') },
  ],
  menus: [
    menu('home', 'overview', '/', 'platform:view', { ko: '플랫폼 홈', en: 'Platform home' }, true),
    menu('equipment', 'equipment', '/equipment', menuPermission('equipment:view'), { ko: '설비', en: 'Equipment' }, true, ['page']),
    menu('catalog', 'metrics', '/metrics', menuPermission('metrics:view'), { ko: '지표 카탈로그', en: 'Metric catalog' }, true, ['page']),
    menu('x1', 'metrics', '/x1', menuPermission('metrics:view'), { ko: '추가1', en: 'Extra 1' }),
    menu('x2', 'metrics', '/x2', menuPermission('metrics:view'), { ko: '추가2', en: 'Extra 2' }),
    menu('x3', 'metrics', '/x3', menuPermission('metrics:view'), { ko: '추가3', en: 'Extra 3' }),
    menu('x4', 'metrics', '/x4', menuPermission('metrics:view'), { ko: '추가4', en: 'Extra 4' }),
    menu('x5', 'metrics', '/x5', menuPermission('metrics:view'), { ko: '추가5', en: 'Extra 5' }),
    menu('notices', 'noticeVoc', '/notices', 'notice:view', { ko: '공지', en: 'Notices' }, true),
    menu('voc', 'noticeVoc', '/voc', 'voc:view', { ko: 'VOC', en: 'VOC' }),
    menu('dashboard', 'dashboard', '/dashboard', 'features:access', { ko: '대시보드', en: 'Dashboard' }, true),
    menu('admin-roles', 'admin', '/admin/roles', 'console:access', { ko: '권한/역할', en: 'Roles' }, true),
    // The real menu needs `platform:view`; `voc:view` stands in so a session can lack it and still open the home.
    menu('permission-requests', 'noticeVoc', '/permission-requests', 'voc:view', { ko: '권한 요청', en: 'Permission requests' }),
  ],
});

let queries = 0;
function adapter(permissions: Session['user']['permissions']): PlatformAdapter {
  const session = testSession(permissions);
  return testAdapter({
    session: () => session,
    menuQuery: async () => { queries += 1; return { outcome: 'empty', data: null, assessments: [], trust: null, correlationId: 'fixture' }; },
  });
}

function mount(permissions: Session['user']['permissions'], url = '/?v=1&scopeId=MEM', slots?: PlatformSlots, spaceIdMigrations?: Readonly<Record<string, string>>) {
  window.history.replaceState(null, '', url);
  render(<I18nProvider><PlatformProvider equipmentAxes={equipmentAxes} adapter={adapter(permissions)} registry={registry} slots={slots} spaceIdMigrations={spaceIdMigrations}><OperationsHome /></PlatformProvider></I18nProvider>);
}

async function settled() {
  await screen.findByRole('heading', { name: '플랫폼 홈' });
  await waitFor(() => expect(queries).toBeGreaterThan(0));
}

type MemoryStore = { getItem: (k: string) => string | null; setItem: (k: string, v: string) => void };
let persisted!: MemoryStore;
let tabStore!: MemoryStore;

beforeEach(() => {
  queries = 0;
  persisted = memoryStorage();
  tabStore = memoryStorage();
  vi.stubGlobal('localStorage', persisted);
  vi.stubGlobal('sessionStorage', tabStore);
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const BOTH = ['platform:view', 'equipment:view', 'metrics:view', 'notice:view', 'voc:view'] as Session['user']['permissions'];

describe('operations console card (#1099c)', () => {
  it.each([
    ['F only', ['platform:view', 'notice:view', 'voc:view', 'features:access'], '대시보드', ['플랫폼 관리']],
    ['C only', ['platform:view', 'notice:view', 'voc:view', 'console:access'], '플랫폼 관리', ['대시보드']],
    ['F and C', ['platform:view', 'notice:view', 'voc:view', 'features:access', 'console:access'], '대시보드 · 플랫폼 관리', []],
  ])('shows one card for %s that names only the sections this viewer can open', async (_, permissions, sections, forbidden) => {
    mount(permissions as Session['user']['permissions']);
    await settled();
    const card = screen.getByRole('link', { name: /운영 콘솔/ });
    expect(card.textContent).toContain(sections);
    for (const name of forbidden as string[]) expect(card.textContent).not.toContain(name);
    expect(screen.getAllByRole('link', { name: /운영 콘솔/ })).toHaveLength(1);
  });

  it('draws no console card for a viewer with neither F nor C', async () => {
    mount(['platform:view', 'notice:view', 'voc:view'] as Session['user']['permissions']);
    await settled();
    expect(screen.queryByRole('link', { name: /운영 콘솔/ })).toBeNull();
  });
});

describe('platform home recent links (#3507)', () => {
  it('opens a saved page with the latest line, equipment and period', async () => {
    const oldFilters = 'lineNames=L1&selectedEquipmentIds=EQ1&from=2026-09-01T00:00:00&to=2026-09-02T00:00:00';
    const currentFilters = 'lineNames=L2&selectedEquipmentIds=EQ2&from=2026-10-10T00:00:00&to=2026-10-11T00:00:00';
    persisted.setItem('platform:recent:u1', JSON.stringify([
      { menuId: 'catalog', url: `/bravo/catalog?v=1&scopeId=MEM&${oldFilters}&page=2`, at: 6 },
    ]));
    mount(BOTH, `/?v=1&scopeId=MEM&${oldFilters}`);
    await settled();
    act(() => {
      window.history.replaceState(null, '', `/?v=1&scopeId=MEM&${currentFilters}`);
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    const recent = within(screen.getByRole('heading', { name: '최근 방문' }).closest('section')!);
    const href = recent.getByRole('link', { name: '지표 카탈로그' }).getAttribute('href')!;
    const url = new URL(href, window.location.origin);
    expect(url.pathname).toBe('/bravo/catalog');
    expect(Object.fromEntries(url.searchParams)).toEqual({
      v: '1', scopeId: 'MEM', lineNames: 'L2', selectedEquipmentIds: 'EQ2',
      from: '2026-10-10T00:00:00', to: '2026-10-11T00:00:00', page: '2',
    });
  });

  it.each([
    ['denied menu', 'equipment', '/mars/equipment?v=1', '설비'],
    ['mismatched path', 'catalog', '/notices?v=1', '지표 카탈로그'],
    ['malformed query', 'catalog', '/bravo/catalog?v=1&from=only', '지표 카탈로그'],
  ])('omits a recent visit with a %s', async (_reason, menuId, url, label) => {
    persisted.setItem('platform:recent:u1', JSON.stringify([
      { menuId, url, at: 7 },
      { menuId: 'notices', url: '/notices?v=1', at: 6 },
    ]));
    mount(['platform:view', 'metrics:view', 'notice:view']);
    await settled();
    const recent = within(screen.getByRole('heading', { name: '최근 방문' }).closest('section')!);
    expect(recent.getByRole('link', { name: '공지' })).toBeTruthy();
    expect(recent.queryByRole('link', { name: label })).toBeNull();
  });
});

describe('platform home launcher', () => {
  it('derives empty, loading, refusal, failure and retry eligibility over all combinations of two sources', () => {
    const readStates: readonly ('reading' | 'ready' | 'refused' | 'failed-retry' | 'failed-final')[] = [
      'reading', 'ready', 'refused', 'failed-retry', 'failed-final',
    ];
    let checked = 0;
    const makeRead = (id: string, kind: typeof readStates[number], fn: () => void): HomeTodoRead =>
      kind === 'failed-retry'
        ? { id, state: 'failed', message: `${id} fail`, retry: fn }
        : kind === 'failed-final'
          ? { id, state: 'failed', message: `${id} final` }
          : { id, state: kind };
    for (const stateA of readStates) {
      for (const hasRowA of [false, true]) {
        for (const stateB of readStates) {
          for (const hasRowB of [false, true]) {
            checked += 1;
            const retryA = vi.fn();
            const retryB = vi.fn();
            const a: HomeTodoSource = {
              id: 'a',
              rows: hasRowA ? [<li key="a">a</li>] : [],
              reads: [makeRead('ra', stateA, retryA)],
            };
            const b: HomeTodoSource = {
              id: 'b',
              rows: hasRowB ? [<li key="b">b</li>] : [],
              reads: [makeRead('rb', stateB, retryB)],
            };
            const summary = summarizeHomeTodo([a, b]);
            const rowCount = (hasRowA ? 1 : 0) + (hasRowB ? 1 : 0);
            expect(summary.rows).toHaveLength(rowCount);
            expect(summary.empty).toBe(rowCount === 0 && stateA === 'ready' && stateB === 'ready');
            expect(summary.loading).toBe(stateA === 'reading' || stateB === 'reading');
            expect(summary.refused).toBe(stateA === 'refused' || stateB === 'refused');
            expect(summary.hasFailure).toBe(stateA.startsWith('failed') || stateB.startsWith('failed'));
            expect(summary.retryAvailable).toBe(stateA === 'failed-retry' || stateB === 'failed-retry');
            expect(summary.busy).toBe(summary.loading);
            summary.retry();
            expect(retryA).toHaveBeenCalledTimes(stateA === 'failed-retry' ? 1 : 0);
            expect(retryB).toHaveBeenCalledTimes(stateB === 'failed-retry' ? 1 : 0);
          }
        }
      }
    }
    expect(checked).toBe(5 * 2 * 5 * 2);
  });

  it('shows the single empty message after the task sources have answered', async () => {
    mount(BOTH, '/?v=1&scopeId=MEM', {
      homeTodo: { Todo: ({ render }) => render?.([{ id: 'one', rows: [], reads: [{ id: 'r1', state: 'ready' }] }]) },
    });
    const todo = await screen.findByRole('region', { name: '내 할 일' });
    expect(within(todo).getByText('할 일이 없습니다')).toBeTruthy();
  });

  it('keeps combined task rows and one retry visible while other reads are pending or refused', async () => {
    const retryAssignments = vi.fn();
    const retryFeatures = vi.fn();
    mount(BOTH, '/?v=1&scopeId=MEM', {
      homeTodo: { Todo: ({ render }) => render?.([
        { id: 'assignments', rows: [<li key="assigned"><a href="/tasks">담당 작업 1건</a></li>], reads: [{ id: 'assigned', state: 'failed', message: '담당 건수 조회 실패', retry: retryAssignments }] },
        { id: 'loading', rows: [], reads: [{ id: 'l1', state: 'reading' }] },
        { id: 'features', rows: [], reads: [{ id: 'f1', state: 'refused' }] },
        { id: 'survey', rows: [], reads: [{ id: 's1', state: 'failed', message: '설문 조회 실패', retry: retryFeatures }] },
      ]) },
    });

    const todo = within(await screen.findByRole('region', { name: '내 할 일' }));
    expect(todo.getByRole('link', { name: '담당 작업 1건' }).getAttribute('href')).toBe('/tasks');
    expect(todo.getByRole('status').textContent).toContain('내 할 일 불러오는 중');
    expect(todo.getByText('일부 할 일 목록을 볼 권한이 없습니다.')).toBeTruthy();
    expect(todo.queryByText('할 일이 없습니다')).toBeNull();
    const alert = within(todo.getByRole('alert'));
    expect(alert.getByText('담당 건수 조회 실패')).toBeTruthy();
    expect(alert.getByText('설문 조회 실패')).toBeTruthy();
    const retryButton = todo.getByRole('button', { name: '다시 시도' });
    expect(retryButton.getAttribute('aria-busy')).toBeNull();
    fireEvent.click(retryButton);
    expect(retryAssignments).toHaveBeenCalledTimes(1);
    expect(retryFeatures).toHaveBeenCalledTimes(1);
    expect(retryButton.getAttribute('aria-busy')).toBe('true');
    fireEvent.click(retryButton);
    expect(retryAssignments).toHaveBeenCalledTimes(1);
    expect(retryFeatures).toHaveBeenCalledTimes(1);
  });

  it('returns focus to My tasks when its retry button disappears', async () => {
    const Todo: NonNullable<PlatformSlots['homeTodo']>['Todo'] = ({ render }) => {
      const [failed, setFailed] = useState(true);
      return render?.([failed
        ? { id: 'one', rows: [], reads: [{ id: 'r1', state: 'failed', message: '할 일을 불러오지 못했습니다.', retry: () => setFailed(false) }] }
        : { id: 'one', rows: [], reads: [{ id: 'r1', state: 'ready' }] }]);
    };
    mount(BOTH, '/?v=1&scopeId=MEM', { homeTodo: { Todo } });
    const panel = await screen.findByRole('region', { name: '내 할 일' });
    const retry = within(panel).getByRole('button', { name: '다시 시도' });
    retry.focus();
    fireEvent.click(retry);
    expect(within(panel).getByText('할 일이 없습니다')).toBeTruthy();
    await waitFor(() => expect(document.activeElement === panel).toBe(true));
  });

  it('hands focus to the next row, previous row, or panel when a focused task row leaves, and not when the user moved away (#4694 C4)', async () => {
    let setRows!: (rows: string[]) => void;
    const Todo: NonNullable<PlatformSlots['homeTodo']>['Todo'] = ({ render }) => {
      const [rows, update] = useState(['a', 'b', 'c']);
      setRows = update;
      return render?.([{
        id: 'assignments',
        rows: rows.map(id => <li key={id} data-list-row><a href={`/${id}`}>할 일 {id}</a></li>),
        reads: [{ id: 'assignments', state: 'ready' }],
      }]);
    };
    mount(BOTH, '/?v=1&scopeId=MEM', { homeTodo: { Todo } });
    const panel = await screen.findByRole('region', { name: '내 할 일' });
    const linkB = within(panel).getByRole('link', { name: '할 일 b' });
    linkB.focus();
    act(() => { setRows(['a', 'c']); });
    await waitFor(() => expect(document.activeElement === within(panel).getByRole('link', { name: '할 일 c' })).toBe(true));

    act(() => { setRows(['a']); });
    await waitFor(() => expect(document.activeElement === within(panel).getByRole('link', { name: '할 일 a' })).toBe(true));

    act(() => { setRows([]); });
    await waitFor(() => expect(document.activeElement === panel).toBe(true));

    // When the user deliberately moved focus away, a departing row does not steal it back.
    act(() => { setRows(['d']); });
    const linkD = within(panel).getByRole('link', { name: '할 일 d' });
    linkD.focus();
    const outside = screen.getByRole('region', { name: '업무 시스템' });
    outside.focus();
    act(() => { setRows([]); });
    expect(document.activeElement === outside).toBe(true);
  });

  it('attaches focus listeners when task rows appear after starting with no sources (#4694 C4)', async () => {
    let setSources!: (sources: readonly HomeTodoSource[]) => void;
    const Todo: NonNullable<PlatformSlots['homeTodo']>['Todo'] = ({ render }) => {
      const [sources, update] = useState<readonly HomeTodoSource[]>([]);
      setSources = update;
      return render?.(sources);
    };
    mount(BOTH, '/?v=1&scopeId=MEM', { homeTodo: { Todo } });
    await settled();
    act(() => {
      setSources([{
        id: 'late',
        rows: [<li key="1" data-list-row><a href="/late-1">늦게 온 할 일</a></li>],
        reads: [{ id: 'late', state: 'ready' }],
      }]);
    });
    const panel = await screen.findByRole('region', { name: '내 할 일' });
    const link = within(panel).getByRole('link', { name: '늦게 온 할 일' });
    link.focus();
    act(() => { setSources([{ id: 'late', rows: [], reads: [{ id: 'late', state: 'ready' }] }]); });
    await waitFor(() => expect(document.activeElement === panel).toBe(true));
  });

  it('keeps the same busy, focusable Retry button across a data-less failure retry until it leaves reading, and ends on source removal (#4694 C3)', async () => {
    let setSources!: (sources: readonly HomeTodoSource[]) => void;
    const send = vi.fn();
    const Todo: NonNullable<PlatformSlots['homeTodo']>['Todo'] = ({ render }) => {
      const [sources, update] = useState<readonly HomeTodoSource[]>([
        { id: 's1', rows: [], reads: [{ id: 'r1', state: 'failed', message: '조회 실패', retry: send }] },
      ]);
      setSources = update;
      return render?.(sources);
    };
    mount(BOTH, '/?v=1&scopeId=MEM', { homeTodo: { Todo } });
    const panel = await screen.findByRole('region', { name: '내 할 일' });
    const retry = within(panel).getByRole('button', { name: '다시 시도' });
    retry.focus();
    fireEvent.click(retry);
    // Before the publisher emits `reading`, the attempt must stay active on the old `failed` value.
    expect(send).toHaveBeenCalledTimes(1);
    expect(retry.getAttribute('aria-busy')).toBe('true');
    fireEvent.click(retry);
    expect(send).toHaveBeenCalledTimes(1);

    // Data-less first failure switches from `failed` to `reading`.
    act(() => { setSources([{ id: 's1', rows: [], reads: [{ id: 'r1', state: 'reading' }] }]); });
    const sameRetry = within(panel).getByRole('button', { name: '다시 시도' });
    expect(sameRetry === retry).toBe(true);
    expect(sameRetry.getAttribute('aria-busy')).toBe('true');
    expect(document.activeElement === sameRetry).toBe(true);
    fireEvent.click(sameRetry);
    expect(send).toHaveBeenCalledTimes(1);

    // Returning to `failed` after `reading` ends the attempt so the reader can try again.
    act(() => { setSources([{ id: 's1', rows: [], reads: [{ id: 'r1', state: 'failed', message: '조회 실패', retry: send }] }]); });
    expect(sameRetry.getAttribute('aria-busy')).toBeNull();
    fireEvent.click(sameRetry);
    expect(send).toHaveBeenCalledTimes(2);

    // Removing the source ends the active attempt immediately.
    act(() => { setSources([{ id: 'other', rows: [], reads: [{ id: 'o1', state: 'ready' }] }]); });
    expect(within(panel).queryByRole('button', { name: '다시 시도' })).toBeNull();
    expect(within(panel).getByText('할 일이 없습니다')).toBeTruthy();
  });

  it('omits Retry for a failed source without recovery while keeping its message (#4694 C10)', async () => {
    mount(BOTH, '/?v=1&scopeId=MEM', {
      homeTodo: { Todo: ({ render }) => render?.([
        { id: 'ext', rows: [], reads: [{ id: 'r1', state: 'failed', message: '영구 오류' }] },
      ]) },
    });
    const panel = await screen.findByRole('region', { name: '내 할 일' });
    expect(within(panel).getByRole('alert').textContent).toContain('영구 오류');
    expect(within(panel).queryByRole('button', { name: '다시 시도' })).toBeNull();
  });

  it('namespaces row identity by source id so removing one source keeps another focused row with the same local key (#4694 C11)', async () => {
    let setSources!: (sources: readonly HomeTodoSource[]) => void;
    const Todo: NonNullable<PlatformSlots['homeTodo']>['Todo'] = ({ render }) => {
      const [sources, update] = useState<readonly HomeTodoSource[]>([
        { id: 'publisher-a', rows: [<li key="1" data-list-row><a href="/a1">A-1</a></li>], reads: [{ id: 'a', state: 'ready' }] },
        { id: 'publisher-b', rows: [<li key="1" data-list-row><a href="/b1">B-1</a></li>], reads: [{ id: 'b', state: 'ready' }] },
      ]);
      setSources = update;
      return render?.(sources);
    };
    mount(BOTH, '/?v=1&scopeId=MEM', { homeTodo: { Todo } });
    const panel = await screen.findByRole('region', { name: '내 할 일' });
    const linkB = within(panel).getByRole('link', { name: 'B-1' });
    linkB.focus();
    act(() => {
      setSources([
        { id: 'publisher-b', rows: [<li key="1" data-list-row><a href="/b1">B-1</a></li>], reads: [{ id: 'b', state: 'ready' }] },
      ]);
    });
    const linkBAfter = within(panel).getByRole('link', { name: 'B-1' });
    expect(linkBAfter === linkB).toBe(true);
    expect(document.activeElement === linkBAfter).toBe(true);
  });

  it('announces busy state and loading text in a persistent status region outside the aria-busy subtree (#4694 C6)', async () => {
    let setPending!: (pending: boolean) => void;
    const Todo: NonNullable<PlatformSlots['homeTodo']>['Todo'] = ({ render }) => {
      const [pending, update] = useState(false);
      setPending = update;
      return render?.([{ id: 'one', rows: [], reads: [{ id: 'r1', state: pending ? 'reading' : 'ready' }] }]);
    };
    mount(BOTH, '/?v=1&scopeId=MEM', { homeTodo: { Todo } });
    const panel = await screen.findByRole('region', { name: '내 할 일' });
    const status = within(panel).getByRole('status');
    expect(panel.getAttribute('aria-busy')).toBeNull();
    expect(status.closest('[aria-busy="true"]')).toBeNull();
    act(() => { setPending(true); });
    expect(panel.getAttribute('aria-busy')).toBeNull();
    expect(status.closest('[aria-busy="true"]')).toBeNull();
    expect(panel.querySelector('[aria-busy="true"]')).toBeTruthy();
    expect(within(panel).getByRole('status') === status).toBe(true);
    expect(status.textContent).toContain('내 할 일 불러오는 중');
    expect(within(panel).queryByText('할 일이 없습니다')).toBeNull();
  });

  it('keeps every line in place while a settled list is read again (#4694)', async () => {
    let update!: (next: { row: boolean; reading: boolean }) => void;
    const Todo: NonNullable<PlatformSlots['homeTodo']>['Todo'] = ({ render }) => {
      const [now, set] = useState({ row: false, reading: true });
      update = set;
      return render?.([{ id: 'one', rows: now.row ? [<li key="a"><a href="/a">a</a></li>] : [], reads: [{ id: 'r1', state: now.reading ? 'reading' : 'ready' }] }]);
    };
    mount(BOTH, '/?v=1&scopeId=MEM', { homeTodo: { Todo } });
    const panel = await screen.findByRole('region', { name: '내 할 일' });
    const body = () => [...panel.querySelector('[aria-busy], ul, p')!.closest('section, [role="region"]')!.querySelectorAll('ul, p, [data-slot="skeleton"], .animate-pulse')].map(el => el.tagName);
    act(() => { update({ row: false, reading: false }); });
    const empty = body();
    act(() => { update({ row: false, reading: true }); });
    expect(body()).toEqual(empty);
    act(() => { update({ row: true, reading: false }); });
    const listed = body();
    act(() => { update({ row: true, reading: true }); });
    expect(body()).toEqual(listed);
  });

  it('satisfies the Home task state model across sequences of read events and Retry presses (#4694 property)', async () => {
    type ModelReadState = 'reading' | 'ready' | 'refused' | 'failed-retry' | 'failed-final';
    type ModelSource = { id: string; hasRow: boolean; reads: Record<string, ModelReadState> };
    const sends = new Map<string, number>();
    const bump = (key: string) => sends.set(key, (sends.get(key) ?? 0) + 1);
    const toSources = (model: readonly ModelSource[]): HomeTodoSource[] =>
      model.map(src => ({
        id: src.id,
        rows: src.hasRow ? [<li key="row" data-list-row><a href={`/${src.id}`}>{src.id} row</a></li>] : [],
        reads: Object.entries(src.reads).map(([id, st]): HomeTodoRead => {
          const key = `${src.id}:${id}`;
          if (st === 'failed-retry') return { id, state: 'failed', message: `${key} failed`, retry: () => bump(key) };
          if (st === 'failed-final') return { id, state: 'failed', message: `${key} final` };
          return { id, state: st };
        }),
      }));

    let setModel!: (next: readonly ModelSource[]) => void;
    const Todo: NonNullable<PlatformSlots['homeTodo']>['Todo'] = ({ render }) => {
      const [model, update] = useState<readonly ModelSource[]>([
        { id: 's1', hasRow: false, reads: { r1: 'reading' } },
        { id: 's2', hasRow: false, reads: { r1: 'ready' } },
      ]);
      setModel = update;
      return render?.(toSources(model));
    };
    mount(BOTH, '/?v=1&scopeId=MEM', { homeTodo: { Todo } });
    const panel = await screen.findByRole('region', { name: '내 할 일' });

    type Step =
      | { kind: 'set'; sources: readonly ModelSource[] }
      | { kind: 'press-retry' };
    const steps: readonly Step[] = [
      // Settled with a permitted row in s2 and refused sibling in s1
      { kind: 'set', sources: [{ id: 's1', hasRow: false, reads: { r1: 'refused' } }, { id: 's2', hasRow: true, reads: { r1: 'ready' } }] },
      // Terminal failure in s1 + recoverable failure in s2
      { kind: 'set', sources: [{ id: 's1', hasRow: false, reads: { r1: 'failed-final' } }, { id: 's2', hasRow: true, reads: { r1: 'failed-retry' } }] },
      // Press retry: sends ONLY s2:r1, stays busy before reading arrives
      { kind: 'press-retry' },
      { kind: 'press-retry' },
      // s2:r1 starts reading (no error, still busy!)
      { kind: 'set', sources: [{ id: 's1', hasRow: false, reads: { r1: 'failed-final' } }, { id: 's2', hasRow: true, reads: { r1: 'reading' } }] },
      { kind: 'press-retry' },
      // s2:r1 settles ready -> s1 terminal error remains with NO retry button
      { kind: 'set', sources: [{ id: 's1', hasRow: false, reads: { r1: 'failed-final' } }, { id: 's2', hasRow: false, reads: { r1: 'ready' } }] },
      // s1 settles ready -> empty!
      { kind: 'set', sources: [{ id: 's1', hasRow: false, reads: { r1: 'ready' } }, { id: 's2', hasRow: false, reads: { r1: 'ready' } }] },
      // Re-read / pause -> reading blocks empty
      { kind: 'set', sources: [{ id: 's1', hasRow: false, reads: { r1: 'reading' } }, { id: 's2', hasRow: false, reads: { r1: 'ready' } }] },
      // Failure with retry, pressed, then source leaves
      { kind: 'set', sources: [{ id: 's1', hasRow: false, reads: { r1: 'failed-retry' } }, { id: 's2', hasRow: false, reads: { r1: 'ready' } }] },
      { kind: 'press-retry' },
      { kind: 'set', sources: [{ id: 's2', hasRow: false, reads: { r1: 'ready' } }] },
    ];

    let attempt = new Map<string, boolean>(); // key -> seenReading
    let expectedSends = 0;
    let currentModel: readonly ModelSource[] = [
      { id: 's1', hasRow: false, reads: { r1: 'reading' } },
      { id: 's2', hasRow: false, reads: { r1: 'ready' } },
    ];
    let currentModelRetryKeys: string[] = [];
    for (const step of steps) {
      if (step.kind === 'press-retry') {
        const btn = within(panel).queryByRole('button', { name: '다시 시도' });
        if (!btn) continue;
        const wasRetrying = attempt.size > 0;
        fireEvent.click(btn);
        if (!wasRetrying) {
          for (const key of currentModelRetryKeys) {
            attempt.set(key, false);
            expectedSends += 1;
          }
        }
      } else {
        currentModel = step.sources;
        const stateByKey = new Map<string, ModelReadState>();
        for (const s of currentModel) {
          for (const [id, st] of Object.entries(s.reads)) stateByKey.set(`${s.id}:${id}`, st);
        }
        const nextAttempt = new Map<string, boolean>();
        for (const [key, seen] of attempt) {
          const st = stateByKey.get(key);
          if (st === undefined || st === 'ready' || st === 'refused') continue;
          if (st === 'reading') nextAttempt.set(key, true);
          else if (!seen) nextAttempt.set(key, false);
        }
        attempt = nextAttempt;
        act(() => { setModel(currentModel); });
      }
      const allReads = currentModel.flatMap(s => Object.entries(s.reads).map(([id, st]) => ({ key: `${s.id}:${id}`, st })));
      currentModelRetryKeys = allReads.filter(r => r.st === 'failed-retry').map(r => r.key);
      const anyRow = currentModel.some(s => s.hasRow);
      const expectedEmpty = currentModel.length > 0 && !anyRow && allReads.every(r => r.st === 'ready');
      const expectedMessages = [...new Set(allReads.filter(r => r.st.startsWith('failed')).map(r => r.st === 'failed-retry' ? `${r.key} failed` : `${r.key} final`))];
      const expectedRetrying = attempt.size > 0;
      const expectedButton = currentModelRetryKeys.length > 0 || expectedRetrying;

      expect(within(panel).queryByText('할 일이 없습니다') !== null).toBe(expectedEmpty);
      for (const s of currentModel) {
        expect(within(panel).queryByRole('link', { name: `${s.id} row` }) !== null).toBe(s.hasRow);
      }
      for (const msg of expectedMessages) {
        expect(within(panel).getByText(msg)).toBeTruthy();
      }
      const btn = within(panel).queryByRole('button', { name: '다시 시도' });
      expect(btn !== null).toBe(expectedButton);
      if (btn) expect(btn.getAttribute('aria-busy') === 'true').toBe(expectedRetrying);
      const totalSends = [...sends.values()].reduce((a, b) => a + b, 0);
      expect(totalSends).toBe(expectedSends);
    }
  });

  it('omits the favorites card when there are no accessible favorites', async () => {
    mount(BOTH);
    await settled();
    expect(screen.queryByRole('heading', { name: '즐겨찾기' })).toBeNull();
  });

  it('puts assignments and recent visits together before favorites and systems (#1998)', async () => {
    persisted.setItem('platform:favorites:u1', JSON.stringify(['catalog']));
    persisted.setItem('platform:recent:u1', JSON.stringify([{ menuId: 'catalog', url: '/metrics?page=1', at: 6 }]));
    mount(BOTH, '/?v=1&scopeId=MEM', { homeTodo: { Todo: () => <section aria-label="내 담당 개선 아이템">내 담당 3건</section> } });
    await settled();
    const systems = screen.getByRole('region', { name: '업무 시스템' });
    const todo = screen.getByRole('region', { name: '내 담당 개선 아이템' });
    const recent = screen.getByRole('heading', { name: '최근 방문' }).closest('section')!;
    const favorites = screen.getByRole('heading', { name: '즐겨찾기' }).closest('section')!;
    const personal = recent.parentElement!;
    const firstRow = personal.parentElement!;
    expect(firstRow.contains(todo)).toBe(true);
    expect(personal.contains(favorites)).toBe(true);
    expect(firstRow.className).toContain('@xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]');
    expect(todo.compareDocumentPosition(recent) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(recent.compareDocumentPosition(favorites) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(favorites.compareDocumentPosition(systems) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('collapses absent or null-rendering assignment slots so recent visits fill the row (#1998)', async () => {
    persisted.setItem('platform:recent:u1', JSON.stringify([{ menuId: 'catalog', url: '/metrics?page=1', at: 6 }]));
    mount(BOTH);
    await settled();
    expect(screen.queryByRole('region', { name: '내 담당 개선 아이템' })).toBeNull();
    const recentNoSlot = screen.getByRole('heading', { name: '최근 방문' }).closest('section')!;
    expect(recentNoSlot.closest('[data-home-personal]')?.previousElementSibling).toBeNull();

    cleanup();
    let setShowTodo!: (show: boolean) => void;
    const { useState } = await import('react');
    function ToggleTodo() {
      const [show, setShow] = useState(false);
      setShowTodo = setShow;
      return show ? <section aria-label="내 담당 개선 아이템">내 담당 3건</section> : null;
    }
    mount(BOTH, '/?v=1&scopeId=MEM', { homeTodo: { Todo: ToggleTodo } });
    await settled();
    const recentNullSlot = screen.getByRole('heading', { name: '최근 방문' }).closest('section')!;
    const firstRow = recentNullSlot.closest('[data-home-personal]')!.parentElement!;
    expect(screen.queryByRole('region', { name: '내 담당 개선 아이템' })).toBeNull();
    expect(firstRow.firstElementChild?.childElementCount).toBe(0);
    expect(firstRow.firstElementChild?.classList.contains('empty:hidden')).toBe(true);

    act(() => { setShowTodo(true); });
    const todo = await screen.findByRole('region', { name: '내 담당 개선 아이템' });
    expect(firstRow.firstElementChild?.contains(todo)).toBe(true);
    expect(todo.compareDocumentPosition(recentNullSlot) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('omits the recent-visits card when only tasks have content', async () => {
    mount(BOTH, '/?v=1&scopeId=MEM', { homeTodo: { Todo: () => <section aria-label="내 담당 개선 아이템">내 담당 3건</section> } });
    await settled();
    const todo = screen.getByRole('region', { name: '내 담당 개선 아이템' });
    expect(todo.closest('[data-home-work]')?.nextElementSibling).toBeNull();
    expect(screen.queryByRole('heading', { name: '최근 방문' })).toBeNull();
  });

  it('omits the recent-visits card without visited screens or tasks', async () => {
    mount(BOTH);
    await settled();
    expect(screen.queryByRole('heading', { name: '최근 방문' })).toBeNull();
    expect(screen.queryByRole('region', { name: '내 할 일' })).toBeNull();
  });

  it('renders dense system rows with the declared screen name beside the system', async () => {
    mount(BOTH);
    await settled();
    const systems = screen.getByRole('region', { name: '업무 시스템' });
    const list = within(systems).getByRole('list');
    expect(within(list).getAllByRole('listitem')).toHaveLength(2);
    expect(list.querySelectorAll('svg')).toHaveLength(2);
    expect(list.classList.contains('@3xl:grid-cols-2')).toBe(true);
    const mars = within(list).getByRole('link', { name: 'MARS 생산성 분석 설비·기간별 생산성 · 사이클타임' });
    expect(mars.querySelector('.truncate')?.textContent).toBe('설비·기간별 생산성 · 사이클타임');
    expect(within(mars).getByText('생산성 분석').classList.contains('sr-only')).toBe(false);
  });

  it.each([false, true])('applies Home-only spaceNames overrides without hardcoding space ids (grouped=%s, #1998)', async grouped => {
    const toolsRegistry = createRegistry({
      platformHomeMenuId: 'home',
      permissions: [menuPermission('analytics:view'), menuPermission('equipment:view'), menuPermission('metrics:view')],
      spaces: [...registry.spaces, { id: spaceId('tools'), label: { ko: '도구', en: 'Tools' }, subtitle: { ko: '설비 Top View', en: 'Equipment Top View' }, description: { ko: '설비 레이아웃 조회', en: 'View equipment layouts' }, homeMenuId: 'tools-home' }],
      groups: [...registry.groups, { id: groupId('tools'), label: { ko: '도구', en: 'Tools' }, icon: House, space: spaceId('tools') }],
      menus: [...registry.menus, { ...menu('tools-home', 'equipment', '/topview', 'platform:view', { ko: 'Top View', en: 'Top View' }, true), group: groupId('tools') }],
    });
    const spaceNames = {
      [spaceId('mars')]: { ko: '설비 생산성 허브', en: 'Equipment Productivity Hub' },
      [spaceId('tools')]: { ko: '설비 Top View', en: 'Equipment Top View' },
    };
    window.history.replaceState(null, '', '/?v=1&scopeId=MEM');
    render(<I18nProvider><PlatformProvider equipmentAxes={equipmentAxes} adapter={adapter(BOTH)} registry={toolsRegistry}><OperationsHome launcherGroups={grouped ? [{ id: 'tools', label: { ko: '도구', en: 'Tools' }, spaces: [spaceId('tools')] }] : undefined} spaceNames={spaceNames} /></PlatformProvider></I18nProvider>);
    await settled();
    const marsRow = screen.getByRole('link', { name: '설비 생산성 허브 생산성 분석 설비·기간별 생산성 · 사이클타임' });
    expect(marsRow.getAttribute('href')).toBe('/mars/equipment?v=1&scopeId=MEM');
    expect(within(marsRow).getByText('설비 생산성 허브')).toBeTruthy();
    expect(within(marsRow).getByText('생산성 분석').classList.contains('sr-only')).toBe(false);

    const toolsRow = screen.getByRole('link', { name: '설비 Top View 설비 레이아웃 조회' });
    expect(toolsRow.getAttribute('href')).toBe('/tools/tools-home?v=1&scopeId=MEM');
    expect(within(toolsRow).getAllByText('설비 Top View')).toHaveLength(1);

    expect(screen.getByRole('link', { name: /^BRAVO / })).toBeTruthy();
    expect(toolsRegistry.spaces.find(space => space.id === 'mars')?.label.ko).toBe('MARS');
    expect(toolsRegistry.spaces.find(space => space.id === 'tools')?.label.ko).toBe('도구');
    expect(within(screen.getByRole('region', { name: '업무 시스템' })).getAllByRole('listitem')).toHaveLength(3);
  });

  it('falls back to SpaceDef.label when no Home spaceNames override is configured (#1998)', async () => {
    const toolsRegistry = createRegistry({
      platformHomeMenuId: 'home',
      permissions: [menuPermission('analytics:view'), menuPermission('equipment:view'), menuPermission('metrics:view')],
      spaces: [...registry.spaces, { id: spaceId('tools'), label: { ko: '도구', en: 'Tools' }, subtitle: { ko: '설비 Top View', en: 'Equipment Top View' }, description: { ko: '설비 레이아웃 조회', en: 'View equipment layouts' }, homeMenuId: 'tools-home' }],
      groups: [...registry.groups, { id: groupId('tools'), label: { ko: '도구', en: 'Tools' }, icon: House, space: spaceId('tools') }],
      menus: [...registry.menus, { ...menu('tools-home', 'equipment', '/topview', 'platform:view', { ko: 'Top View', en: 'Top View' }, true), group: groupId('tools') }],
    });
    window.history.replaceState(null, '', '/?v=1&scopeId=MEM');
    render(<I18nProvider><PlatformProvider equipmentAxes={equipmentAxes} adapter={adapter(BOTH)} registry={toolsRegistry}><OperationsHome /></PlatformProvider></I18nProvider>);
    await settled();
    const toolsRow = screen.getByRole('link', { name: '도구 설비 Top View 설비 레이아웃 조회' });
    expect(toolsRow.getAttribute('href')).toBe('/tools/tools-home?v=1&scopeId=MEM');
    expect(within(toolsRow).getByText('도구')).toBeTruthy();
  });

  it('links to an openable fallback without exposing the denied home subtitle', async () => {
    const partialRegistry = createRegistry({
      platformHomeMenuId: 'home',
      permissions: [menuPermission('analytics:view'), menuPermission('equipment:view'), menuPermission('metrics:view')],
      spaces: registry.spaces,
      groups: registry.groups,
      menus: [
        ...registry.menus,
        menu('analysis-home', 'equipment', '/analysis-home', menuPermission('analytics:view'), { ko: '분석 홈', en: 'Analysis home' }),
      ],
    });
    const partialSpaces = partialRegistry.spaces.map(space => space.id === 'mars' ? { ...space, homeMenuId: 'analysis-home', subtitle: { ko: '분석 홈', en: 'Analysis home' } } : space);
    const withDeniedHome = createRegistry({ platformHomeMenuId: 'home', permissions: [menuPermission('analytics:view'), menuPermission('equipment:view'), menuPermission('metrics:view')], spaces: partialSpaces, groups: partialRegistry.groups, menus: partialRegistry.menus });
    window.history.replaceState(null, '', '/?v=1&scopeId=MEM&page=9');
    render(<I18nProvider><PlatformProvider equipmentAxes={equipmentAxes} adapter={adapter(['platform:view', 'equipment:view'])} registry={withDeniedHome}><OperationsHome /></PlatformProvider></I18nProvider>);
    await settled();
    const cards = within(screen.getByRole('region', { name: '업무 시스템' })).getAllByRole('link');
    expect(cards).toHaveLength(1);
    expect(cards[0].getAttribute('href')).toBe('/mars/equipment?v=1&scopeId=MEM');
    expect(cards[0].textContent).not.toContain('이어서');
    expect(within(cards[0]).queryByText('분석 홈')).toBeNull();
  });

  it('lists accessible spaces in registration order and continues a stored screen', async () => {
    tabStore.setItem('platform:space-last:u1', JSON.stringify({ bravo: '/metrics?v=1&scopeId=OLD&page=2&extra=1' }));
    mount(BOTH);
    await settled();
    const section = screen.getByRole('region', { name: '업무 시스템' });
    const cards = within(section).getAllByRole('link');
    expect(cards.map(card => card.textContent)).toEqual([
      expect.stringContaining('MARS'),
      expect.stringContaining('BRAVO'),
    ]);
    expect(cards[0].textContent).toContain('생산성 분석');
    expect(cards[0].textContent).toContain('설비·기간별 생산성 · 사이클타임');
    expect(cards[1].textContent).toContain('지표관리');
    expect(cards[0].textContent).not.toContain('이어서');
    expect(cards[0].getAttribute('href')).toContain('/equipment');
    expect(cards[0].getAttribute('href')).not.toContain('page=2');
    expect(cards[1].textContent).toContain('이어서: 지표 카탈로그');
    const href = cards[1].getAttribute('href') ?? '';
    expect(href).toContain('/bravo/catalog');
    expect(href).toContain('page=2');
    expect(href).toContain('scopeId=MEM');
    expect(href).not.toContain('OLD');
    expect(href).not.toContain('extra=1');
    expect(tabStore.getItem('platform:space-last:u1')).toContain('page=2');
  });

  it('continues a screen stored under the former space id after the rename, and rewrites the store under the new id', async () => {
    tabStore.setItem('platform:space-last:u1', JSON.stringify({ metrics: '/metrics?v=1&scopeId=OLD&page=2&extra=1' }));
    mount(BOTH, undefined, undefined, { analytics: 'mars', metrics: 'bravo' });
    await settled();
    const cards = within(screen.getByRole('region', { name: '업무 시스템' })).getAllByRole('link');
    expect(cards[1].textContent).toContain('이어서: 지표 카탈로그');
    const href = cards[1].getAttribute('href') ?? '';
    expect(href).toContain('page=2');
    expect(href).toContain('scopeId=MEM');
    expect(href).not.toContain('extra=1');
    expect(Object.keys(JSON.parse(tabStore.getItem('platform:space-last:u1') ?? '{}'))).toEqual(['bravo']);
  });

  it('shows only the metrics card for a viewer', async () => {
    mount(['platform:view', 'metrics:view', 'notice:view', 'voc:view']);
    await settled();
    const cards = within(screen.getByRole('region', { name: '업무 시스템' })).getAllByRole('link');
    expect(cards).toHaveLength(1);
    expect(cards[0].textContent).toContain('BRAVO');
  });

  it('H1 offers a 권한 요청 link in an empty space list and still shows notices', async () => {
    mount(['platform:view', 'notice:view', 'voc:view']);
    await settled();
    const section = screen.getByRole('region', { name: '업무 시스템' });
    expect(within(section).getByRole('heading', { name: '접근 가능한 업무 시스템이 없습니다' })).toBeTruthy();
    expect(within(section).getByText('업무 시스템 접근 권한은 플랫폼 관리자가 줍니다. 기능 권한이 필요하면 요청하세요.')).toBeTruthy();
    const links = within(section).getAllByRole('link');
    expect(links.map(link => link.textContent)).toEqual(['권한 요청']);
    expect(new URL(links[0].getAttribute('href') ?? '', window.location.origin).pathname).toBe('/permission-requests');
    expect(screen.getByRole('link', { name: '공지 목록' })).toBeTruthy();
  });

  it('H1 without access to 권한 요청 keeps the old text and shows no link', async () => {
    mount(['platform:view', 'notice:view']);
    await settled();
    const section = screen.getByRole('region', { name: '업무 시스템' });
    expect(within(section).getByText('필요한 업무 시스템의 접근 권한을 플랫폼 관리자에게 요청하세요.')).toBeTruthy();
    expect(within(section).queryByRole('link')).toBeNull();
  });

  it('keeps only openable recent rows, drops home, and caps at five', async () => {
    persisted.setItem('platform:recent:u1', JSON.stringify([
      { menuId: 'home', url: '/', at: 8 },
      { menuId: 'equipment', url: '/equipment', at: 7 },
      { menuId: 'catalog', url: '/metrics?page=1', at: 6 },
      { menuId: 'notices', url: '/notices', at: 5 },
      { menuId: 'admin-roles', url: '/admin/roles', at: 4 },
    ]));
    mount(['platform:view', 'metrics:view', 'notice:view']);
    await settled();
    const recent = screen.getByRole('heading', { name: '최근 방문' }).closest('section')!;
    const links = within(recent).getAllByRole('link');
    expect(links.map(link => link.textContent)).toEqual(['지표 카탈로그', '공지']);
    expect(links[0].closest('li')?.textContent).toContain('BRAVO');
    expect(links[0].closest('li')?.textContent).not.toContain('지표관리');
    expect(links[1].closest('li')?.textContent).toContain('플랫폼');
    expect(links[0].getAttribute('href')).toBe('/bravo/catalog?v=1&scopeId=MEM&page=1');
    cleanup();
    persisted.setItem('platform:recent:u1', JSON.stringify(['x1', 'x2', 'x3', 'x4', 'x5', 'catalog'].map((menuId, index) => ({ menuId, url: `/${menuId}`, at: 100 - index }))));
    mount(['platform:view', 'metrics:view', 'notice:view']);
    await settled();
    const capped = within(screen.getByRole('heading', { name: '최근 방문' }).closest('section')!).getAllByRole('link');
    expect(capped.map(link => link.textContent)).toEqual(['추가1', '추가2', '추가3', '추가4', '추가5']);
  });

  it('keeps an openable home favorite and hides a menu the user can no longer open', async () => {
    persisted.setItem('platform:favorites:u1', JSON.stringify(['equipment', 'catalog', 'notices', 'home']));
    mount(['platform:view', 'metrics:view', 'notice:view']);
    await settled();
    const favorites = screen.getByRole('heading', { name: '즐겨찾기' }).closest('section')!;
    expect(within(favorites).queryByRole('link', { name: '설비' })).toBeNull();
    expect(within(favorites).getByRole('link', { name: '지표 카탈로그' })).toBeTruthy();
    expect(within(favorites).getByRole('link', { name: '공지' })).toBeTruthy();
    expect(within(favorites).getByRole('link', { name: '플랫폼 홈' })).toBeTruthy();
    expect(within(favorites).getAllByText('BRAVO')).toHaveLength(1);
    expect(within(favorites).queryByText('지표관리')).toBeNull();
    expect(within(favorites).getAllByText('플랫폼').length).toBeGreaterThanOrEqual(2);
  });

  it.each([
    [true, ['platform:view', 'notice:view'] as Session['user']['permissions']],
    [false, ['platform:view'] as Session['user']['permissions']],
  ])('shows the notice list link only when notices are allowed (%s)', async (allowed, permissions) => {
    mount(permissions);
    await settled();
    expect(screen.queryByRole('link', { name: '공지 목록' }) !== null).toBe(allowed);
  });

  it.each([
    ['ko', '즐겨찾기', '최근 방문', '지금 조회 조건을 유지하고 그 화면의 기본 보기로 이동합니다.', '지금 조회 조건으로 그때 보던 화면을 엽니다. 권한은 다시 확인합니다.', '플랫폼 홈'],
    ['en', 'Favorites', 'Recent', "Opens the screen's default view with your current filters.", 'Opens previously visited screens with your current filters. Access is checked again.', 'Platform home'],
  ])('describes favorites and recent as actions (%s)', async (lang, favoritesHeading, recentHeading, favoritesCopy, recentCopy, pageHeading) => {
    if (lang === 'en') persisted.setItem('platform:lang', 'en');
    persisted.setItem('platform:favorites:u1', JSON.stringify(['catalog']));
    persisted.setItem('platform:recent:u1', JSON.stringify([{ menuId: 'catalog', url: '/metrics?page=1', at: 6 }]));
    mount(['platform:view', 'metrics:view']);
    await screen.findByRole('heading', { name: pageHeading });
    expect(within(screen.getByRole('heading', { name: favoritesHeading }).closest('section')!).getByRole('button', { description: favoritesCopy })).toBeTruthy();
    expect(within(screen.getByRole('heading', { name: recentHeading }).closest('section')!).getByRole('button', { description: recentCopy })).toBeTruthy();
  });

  it.each([
    [true, ['platform:view', 'voc:view'] as Session['user']['permissions']],
    [false, ['platform:view'] as Session['user']['permissions']],
  ])('shows VOC only when voc is allowed (%s)', async (allowed, permissions) => {
    mount(permissions);
    await settled();
    // The header link is a secondary action, so it is inside ⋯ and not mounted until the menu opens (#303).
    if (!allowed) {
      expect(screen.queryByRole('button', { name: '더보기' })).toBeNull();
      expect(screen.queryByRole('link', { name: 'VOC' })).toBeNull();
      return;
    }
    fireEvent.click(screen.getByRole('button', { name: '더보기' }));
    expect(await screen.findByRole('link', { name: 'VOC' })).toBeTruthy();
  });
});

// AA-2 (#398, 06 §26): the row's remove button disappears with the row it removes, so focus must
// move deliberately instead of falling to BODY. Scoped to the favorites section — the header star
// shares the accessible name 즐겨찾기에서 제거 when the home itself is a favorite.
describe('favorites removal focus (#398)', () => {
  function favoritesSection() {
    return screen.getByRole('heading', { name: '즐겨찾기' }).closest('section')!;
  }

  it('focuses the next row remove button after removing a middle favorite', async () => {
    persisted.setItem('platform:favorites:u1', JSON.stringify(['equipment', 'catalog', 'notices']));
    mount(['platform:view', 'equipment:view', 'metrics:view', 'notice:view']);
    await settled();
    const favorites = favoritesSection();
    const [first, middle, last] = within(favorites).getAllByRole('button', { name: '즐겨찾기에서 제거' });
    expect(within(favorites).getAllByRole('link').map(link => link.textContent)).toEqual(['설비', '지표 카탈로그', '공지']);
    middle.focus();
    fireEvent.click(middle);
    expect(within(favorites).getAllByRole('link').map(link => link.textContent)).toEqual(['설비', '공지']);
    expect(document.activeElement).toBe(last);
    expect(document.activeElement).not.toBe(first);
  });

  it('focuses the previous row remove button after removing the last of several favorites', async () => {
    persisted.setItem('platform:favorites:u1', JSON.stringify(['equipment', 'catalog']));
    mount(['platform:view', 'equipment:view', 'metrics:view']);
    await settled();
    const favorites = favoritesSection();
    const [first, last] = within(favorites).getAllByRole('button', { name: '즐겨찾기에서 제거' });
    last.focus();
    fireEvent.click(last);
    expect(within(favorites).getAllByRole('link').map(link => link.textContent)).toEqual(['설비']);
    expect(document.activeElement).toBe(first);
  });

  it('focuses Work systems after removing the last remaining favorite', async () => {
    persisted.setItem('platform:favorites:u1', JSON.stringify(['catalog']));
    mount(['platform:view', 'metrics:view']);
    await settled();
    const favorites = favoritesSection();
    const [remove] = within(favorites).getAllByRole('button', { name: '즐겨찾기에서 제거' });
    remove.focus();
    fireEvent.click(remove);
    expect(screen.queryByRole('heading', { name: '즐겨찾기' })).toBeNull();
    const systems = screen.getByRole('region', { name: '업무 시스템' });
    expect(systems.getAttribute('tabindex')).toBe('-1');
    await waitFor(() => expect(document.activeElement).toBe(systems));
  });

  it('leaves focus where the user moved it before the Work systems focus frame runs', async () => {
    const frames: FrameRequestCallback[] = [];
    const raf = vi.spyOn(window, 'requestAnimationFrame').mockImplementation(callback => frames.push(callback));
    try {
      persisted.setItem('platform:favorites:u1', JSON.stringify(['catalog']));
      mount(['platform:view', 'metrics:view']);
      await settled();
      const favorites = favoritesSection();
      const [remove] = within(favorites).getAllByRole('button', { name: '즐겨찾기에서 제거' });
      remove.focus();
      fireEvent.click(remove);
      expect(screen.queryByRole('heading', { name: '즐겨찾기' })).toBeNull();
      const systems = screen.getByRole('region', { name: '업무 시스템' });
      const elsewhere = screen.getByRole('heading', { name: '플랫폼 홈' });
      elsewhere.focus();
      expect(document.activeElement).toBe(elsewhere);
      act(() => { frames.splice(0).forEach(callback => callback(0)); });
      expect(document.activeElement).toBe(elsewhere);
      expect(document.activeElement).not.toBe(systems);
    } finally {
      raf.mockRestore();
    }
  });
});


const equipmentAxes = [
  { id: 'stgroup', label: { ko: 'StGroup', en: 'StGroup' }, membershipHistory: false },
  { id: 'team', label: { ko: '분임조', en: 'Team' }, membershipHistory: false },
  { id: 'maker', label: { ko: 'Maker', en: 'Maker' }, membershipHistory: false },
  { id: 'model', label: { ko: 'Model', en: 'Model' }, membershipHistory: false, dependsOn: 'maker' },
];

it('shows the notices’ own empty sentence in the home notices section', async () => {
  window.history.replaceState(null, '', '/?v=1&scopeId=MEM');
  const session = testSession(BOTH);
  const adapter = testAdapter({
    session: () => session,
    menuQuery: async () => ({ outcome: 'empty', data: null, assessments: [], trust: null, correlationId: 'fixture' }),
  });
  render(<I18nProvider><PlatformProvider equipmentAxes={equipmentAxes} adapter={adapter} registry={registry}><OperationsHome /></PlatformProvider></I18nProvider>);
  const notices = within(screen.getByRole('region', { name: '공지' }));
  const status = await notices.findByRole('status');
  expect(status.textContent).toContain('새 공지가 없습니다.');
  expect(status.textContent).not.toContain('조건에 맞는 결과가 없습니다');
  expect(within(status).queryByRole('button', { name: '기술 정보' })).toBeNull();
});


// #1139: dismissal is module state (menu code may not touch web storage), so it lasts this visit and
// the notice returns after a reload. The button copy must name that — this visit, not this session.
describe('notice dismissal copy (#1139)', () => {
  // One notice id per variant: module dismissal state has no reset, so variants must not share ids.
  function noticesAdapter(noticeId: string): PlatformAdapter {
    const session = testSession(BOTH);
    return testAdapter({
      session: () => session,
      menuQuery: async () => ({ outcome: 'ok', data: [{ id: noticeId, title: { ko: '점검 안내', en: 'Maintenance' }, scopeId: null, until: '2026-12-31T00:00:00+09:00' }], assessments: [], trust: null, correlationId: 'fixture' }),
    });
  }

  it.each([
    ['ko', '이번 방문 동안 닫기', '플랫폼 홈', '점검 안내', 'N-2026-091'],
    ['en', 'Dismiss for this visit', 'Platform home', 'Maintenance', 'N-2026-092'],
  ])('the dismiss button names this visit (%s)', async (lang, name, pageHeading, noticeTitle, noticeId) => {
    if (lang === 'en') persisted.setItem('platform:lang', 'en');
    window.history.replaceState(null, '', '/?v=1&scopeId=MEM');
    render(<I18nProvider><PlatformProvider equipmentAxes={equipmentAxes} adapter={noticesAdapter(noticeId)} registry={registry}><OperationsHome /></PlatformProvider></I18nProvider>);
    await screen.findByRole('heading', { name: pageHeading });
    expect((await screen.findByRole('status')).textContent).toContain(noticeTitle);
    expect(screen.getByRole('button', { name })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name }));
    expect(screen.queryByRole('status')).toBeNull();
  });
});


describe('configured home launcher (#1109)', () => {
  const groups = [
    { id: 'analysis', label: { ko: '분석', en: 'Analysis' }, spaces: [spaceId('bravo'), spaceId('mars')] },
    { id: 'empty', label: { ko: '빈 그룹', en: 'Empty group' }, spaces: [spaceId('unavailable')] },
    { id: 'platform', label: { ko: '플랫폼 관리', en: 'Platform administration' }, spaces: [spaceId('operations')] },
  ];

  it.each([
    ['ko', '플랫폼 홈', '업무 시스템', '분석', '플랫폼 관리', '빈 그룹', '기타'],
    ['en', 'Platform home', 'Work systems', 'Analysis', 'Platform administration', 'Empty group', 'Other'],
  ])('renders declared groups in order, accessible membership once and localized fallback (%s)', async (lang, title, systems, analysis, platform, empty, other) => {
    if (lang === 'en') persisted.setItem('platform:lang', 'en');
    const Home = createHomeComponent([groups[2], groups[0], groups[1]]);
    window.history.replaceState(null, '', '/?v=1&scopeId=MEM');
    render(<I18nProvider><PlatformProvider equipmentAxes={equipmentAxes} adapter={adapter([...BOTH, 'features:access'])} registry={registry}><Suspense fallback={null}><Home params={{}} /></Suspense></PlatformProvider></I18nProvider>);
    await screen.findByRole('heading', { name: title });
    const section = screen.getByRole('region', { name: systems });
    await within(section).findByRole('heading', { name: analysis });
    expect(within(section).getAllByRole('heading').map(heading => heading.textContent)).toEqual([platform, analysis]);
    expect(within(section).queryByText(empty)).toBeNull();
    expect(within(section).queryByText(other)).toBeNull();
    const cards = within(section).getAllByRole('link');
    expect(cards.map(card => card.textContent)).toEqual([expect.stringContaining(lang === 'ko' ? '운영 콘솔' : 'Operations console'), expect.stringContaining('MARS'), expect.stringContaining('BRAVO')]);
    expect(cards).toHaveLength(3);
    expect(cards[1].getAttribute('href')).toContain('/equipment');
    expect(within(section).queryByRole('button')).toBeNull();
    cleanup();
    const FallbackHome = createHomeComponent([groups[0], groups[1]]);
    render(<I18nProvider><PlatformProvider equipmentAxes={equipmentAxes} adapter={adapter(['platform:view', 'features:access'])} registry={registry}><Suspense fallback={null}><FallbackHome params={{}} /></Suspense></PlatformProvider></I18nProvider>);
    const fallback = await screen.findByRole('heading', { name: other });
    expect(within(fallback.closest('section')!).getAllByRole('link')).toHaveLength(1);
    expect(screen.queryByRole('heading', { name: analysis })).toBeNull();
    expect(screen.queryByRole('heading', { name: empty })).toBeNull();
  });

  it('keeps resume navigation in the accessible name of one whole-row link', async () => {
    tabStore.setItem('platform:space-last:u1', JSON.stringify({ bravo: '/metrics?v=1&scopeId=OLD&page=2&extra=1' }));
    const Home = createHomeComponent(groups);
    window.history.replaceState(null, '', '/?v=1&scopeId=MEM');
    render(<I18nProvider><PlatformProvider equipmentAxes={equipmentAxes} adapter={adapter(BOTH)} registry={registry}><Suspense fallback={null}><Home params={{}} /></Suspense></PlatformProvider></I18nProvider>);
    const card = await screen.findByRole('link', { name: /BRAVO.*이어서/ });
    expect(card.getAttribute('href')).toBe('/bravo/catalog?v=1&scopeId=MEM&page=2');
    expect(card.querySelector('a, button')).toBeNull();
  });

  it('rejects duplicate configured spaces at factory creation', () => {
    expect(() => createHomeComponent([groups[0], { ...groups[2], spaces: [spaceId('mars')] }])).toThrow(/duplicate.*mars/i);
    expect(() => createHomeComponent([{ ...groups[0], spaces: [spaceId('mars'), spaceId('mars')] }])).toThrow(/duplicate.*mars/i);
  });

  it('passes Home-only spaceNames overrides through createHomeComponent (#1998)', async () => {
    const Home = createHomeComponent(groups, { spaceNames: { [spaceId('mars')]: { ko: '생산성 허브', en: 'Productivity hub' } } });
    window.history.replaceState(null, '', '/?v=1&scopeId=MEM');
    render(<I18nProvider><PlatformProvider equipmentAxes={equipmentAxes} adapter={adapter(BOTH)} registry={registry}><Suspense fallback={null}><Home params={{}} /></Suspense></PlatformProvider></I18nProvider>);
    const mars = await screen.findByRole('link', { name: '생산성 허브 생산성 분석 설비·기간별 생산성 · 사이클타임' });
    expect(mars.getAttribute('href')).toBe('/mars/equipment?v=1&scopeId=MEM');
    expect(screen.getByRole('link', { name: /^BRAVO / })).toBeTruthy();
    expect(registry.spaces.find(space => space.id === 'mars')?.label.ko).toBe('MARS');
  });

  it('keeps the default manifest as an unlabeled list', async () => {
    const { manifests } = await import('../index');
    const Home = manifests[0].component!;
    window.history.replaceState(null, '', '/?v=1&scopeId=MEM');
    render(<I18nProvider><PlatformProvider equipmentAxes={equipmentAxes} adapter={adapter(BOTH)} registry={registry}><Suspense fallback={null}><Home params={{}} /></Suspense></PlatformProvider></I18nProvider>);
    const systems = await screen.findByRole('region', { name: '업무 시스템' });
    await within(systems).findByRole('link', { name: /MARS/ });
    expect(within(systems).queryByRole('heading')).toBeNull();
    expect(within(systems).getAllByRole('link')).toHaveLength(2);
  });
});
