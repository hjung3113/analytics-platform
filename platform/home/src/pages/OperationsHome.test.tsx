import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useEffect, useLayoutEffect, useState, StrictMode, Suspense } from 'react';
import { createHomeComponent } from '../launcher';
import { House } from 'lucide-react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider, PlatformProvider, createRegistry, type HomeTodoState, type PlatformSlots } from '@ap/kernel';
import { memoryStorage, testAdapter, testScreen, testSession } from '@ap/kernel/testing';
import OperationsHome, { summarizeHomeTodoState } from './OperationsHome';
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
  it('derives empty, skeleton, checking-empty and hidden states from publisher words and settled flag', () => {
    const words: readonly HomeTodoState[] = ['reading', 'none', 'empty', 'shown'];
    for (const settled of [false, true]) {
      for (const a of words) {
        for (const b of words) {
          const states = [a, b];
          const s = summarizeHomeTodoState(states, settled);
          expect(s.allNone).toBe(a === 'none' && b === 'none');
          expect(s.anyReading).toBe(a === 'reading' || b === 'reading');
          expect(s.anyShown).toBe(a === 'shown' || b === 'shown');
          expect(s.showEmpty).toBe((a === 'empty' || b === 'empty') && (a === 'empty' || a === 'none') && (b === 'empty' || b === 'none'));
          expect(s.showSkeleton).toBe(!settled && s.anyReading && !s.anyShown);
          expect(s.showCheckingEmpty).toBe(settled && s.anyReading && !s.anyShown && !s.showEmpty && !s.allNone);
        }
      }
    }
    expect(summarizeHomeTodoState(['none'], true).showEmpty).toBe(false);
    expect(summarizeHomeTodoState(['none'], true).allNone).toBe(true);
    expect(summarizeHomeTodoState([], true).allNone).toBe(true);
  });

  it('shows the single empty message only after at least one source says empty and none is reading or shown', async () => {
    const report = (state: HomeTodoState) => ({ onState }: { onState: (s: HomeTodoState) => void }) => {
      useLayoutEffect(() => { onState(state); }, [onState]);
      return null;
    };
    mount(BOTH, '/?v=1&scopeId=MEM', {
      homeTodo: {
        sources: [
          { id: 'one', Todo: report('empty') },
          { id: 'two', Todo: report('none') },
        ],
      },
    });
    const todo = await screen.findByRole('region', { name: '내 할 일' });
    expect(within(todo).getByText('할 일이 없습니다')).toBeTruthy();
  });

  it('hides the section while keeping publishers mounted when all say none, and unhides when one changes', async () => {
    let setState!: (state: HomeTodoState) => void;
    let mounts = 0;
    const Todo: NonNullable<PlatformSlots['homeTodo']>['sources'][number]['Todo'] = ({ onState }) => {
      const [state, update] = useState<HomeTodoState>('none');
      setState = update;
      useEffect(() => { mounts += 1; }, []);
      useLayoutEffect(() => { onState(state); }, [onState, state]);
      return state === 'shown' ? <a href="/item">할 일 1</a> : null;
    };
    mount(BOTH, '/?v=1&scopeId=MEM', { homeTodo: { sources: [{ id: 'one', Todo }] } });
    await settled();
    expect(mounts).toBe(1);
    const work = document.querySelector('[data-home-work]') as HTMLElement;
    expect(work.hidden).toBe(true);
    expect(work.getAttribute('data-home-work')).toBe('hidden');
    expect(screen.queryByRole('region', { name: '내 할 일' })).toBeNull();

    act(() => { setState('shown'); });
    expect(mounts).toBe(1);
    expect(work.hidden).toBe(false);
    expect(work.getAttribute('data-home-work')).toBe('shown');
    expect(within(await screen.findByRole('region', { name: '내 할 일' })).getByRole('link', { name: '할 일 1' })).toBeTruthy();
  });

  it('announces busy state and loading text in a persistent status region outside the aria-busy subtree (#4694 C6)', async () => {
    let setState!: (state: HomeTodoState) => void;
    const Todo: NonNullable<PlatformSlots['homeTodo']>['sources'][number]['Todo'] = ({ onState }) => {
      const [state, update] = useState<HomeTodoState>('empty');
      setState = update;
      useLayoutEffect(() => { onState(state); }, [onState, state]);
      return null;
    };
    mount(BOTH, '/?v=1&scopeId=MEM', { homeTodo: { sources: [{ id: 'one', Todo }] } });
    const panel = await screen.findByRole('region', { name: '내 할 일' });
    const status = within(panel).getByRole('status');
    expect(panel.getAttribute('aria-busy')).toBeNull();
    expect(status.closest('[aria-busy="true"]')).toBeNull();
    act(() => { setState('reading'); });
    expect(panel.getAttribute('aria-busy')).toBeNull();
    expect(status.closest('[aria-busy="true"]')).toBeNull();
    expect(panel.querySelector('[aria-busy="true"]')).toBeTruthy();
    expect(within(panel).getByRole('status') === status).toBe(true);
    expect(status.textContent).toContain('내 할 일 불러오는 중');
    expect(within(panel).queryByText('할 일이 없습니다')).toBeNull();
  });

  it('keeps every line in place while a settled list is read again (#4694)', async () => {
    let setState!: (state: { word: HomeTodoState; row: boolean }) => void;
    const Todo: NonNullable<PlatformSlots['homeTodo']>['sources'][number]['Todo'] = ({ onState }) => {
      const [now, update] = useState<{ word: HomeTodoState; row: boolean }>({ word: 'reading', row: false });
      setState = update;
      useLayoutEffect(() => { onState(now.word); }, [onState, now.word]);
      return now.row ? <ul><li><a href="/a">a</a></li></ul> : null;
    };
    mount(BOTH, '/?v=1&scopeId=MEM', { homeTodo: { sources: [{ id: 'one', Todo }] } });
    const panel = await screen.findByRole('region', { name: '내 할 일' });
    expect(panel.querySelector('.animate-pulse')).toBeTruthy();
    act(() => { setState({ word: 'empty', row: false }); });
    expect(panel.querySelector('.animate-pulse')).toBeNull();
    expect(within(panel).getByText('할 일이 없습니다')).toBeTruthy();
    act(() => { setState({ word: 'reading', row: false }); });
    expect(panel.querySelector('.animate-pulse')).toBeNull();
    expect(within(panel).getByText('내 할 일 불러오는 중', { selector: 'p' })).toBeTruthy();
    act(() => { setState({ word: 'shown', row: true }); });
    expect(within(panel).getByRole('link', { name: 'a' })).toBeTruthy();
    act(() => { setState({ word: 'reading', row: true }); });
    expect(panel.querySelector('.animate-pulse')).toBeNull();
    expect(within(panel).getByRole('link', { name: 'a' })).toBeTruthy();
  });

  it('satisfies the Home state rule across seeded random sequences of words, mounts and unmounts (#4694 property)', async () => {
    const seed = 46943;
    let rng = seed >>> 0;
    const nextInt = (max: number) => {
      rng = (Math.imul(rng, 1664525) + 1013904223) >>> 0;
      return rng % max;
    };
    const words: readonly HomeTodoState[] = ['reading', 'none', 'empty', 'shown'];

    const reporters = new Map<string, (state: HomeTodoState) => void>();
    const retired = new Set<(state: HomeTodoState) => void>();
    const makeTodo = (id: string): NonNullable<PlatformSlots['homeTodo']>['sources'][number]['Todo'] =>
      function SeededPublisher({ onState }) {
        useLayoutEffect(() => {
          retired.delete(onState); // Strict Mode can replay the same mount's effect.
          reporters.set(id, onState);
          return () => {
            retired.add(onState);
            reporters.delete(id);
          };
        }, [onState]);
        return <span data-pub={id} />;
      };
    const allSources = ['s1', 's2', 's3'].map(id => ({ id, Todo: makeTodo(id) }));

    let activeIds = ['s1', 's2'];
    const currentSlots = (ids: string[]): PlatformSlots => ({
      homeTodo: { sources: allSources.filter(s => ids.includes(s.id)) },
    });
    window.history.replaceState(null, '', '/?v=1&scopeId=MEM');
    const page = (ids: string[]) => (
      <StrictMode>
        <I18nProvider>
          <PlatformProvider equipmentAxes={equipmentAxes} adapter={adapter(BOTH)} registry={registry} slots={currentSlots(ids)}>
            <OperationsHome />
          </PlatformProvider>
        </I18nProvider>
      </StrictMode>
    );
    const view = render(page(activeIds));
    await screen.findByRole('heading', { name: '플랫폼 홈' });

    const modelStates = new Map<string, HomeTodoState>();
    let modelSettled = false;

    const checkInvariants = (stepIndex: number) => {
      const work = document.querySelector('[data-home-work]') as HTMLElement | null;
      if (activeIds.length === 0) {
        expect(work === null, `seed=${seed} step=${stepIndex}: work should be absent`).toBe(true);
        return;
      }
      expect(work !== null, `seed=${seed} step=${stepIndex}: work should be mounted`).toBe(true);
      const states = activeIds.map(id => modelStates.get(id) ?? 'reading');
      const visible = states.filter(word => word !== 'none');
      const reading = visible.includes('reading');
      const body = visible.length === 0 ? 'hidden'
        : visible.includes('shown') ? 'content'
          : !reading ? 'empty'
            : modelSettled ? 'checking' : 'skeleton';
      const at = `seed=${seed} step=${stepIndex} states=${states.join(',')}`;
      expect(work!.hidden, at).toBe(body === 'hidden');
      const panel = work!.querySelector('section')!;
      const status = panel.querySelector('[role="status"]')!;
      expect(status.closest('[aria-busy="true"]') === null, `seed=${seed} step=${stepIndex}: status must stay outside aria-busy`).toBe(true);
      expect(status.textContent, at).toBe(reading ? '내 할 일 불러오는 중' : '');
      expect(panel.querySelector('[aria-busy="true"]') !== null, at).toBe(reading);
      expect(within(panel as HTMLElement).queryByText('할 일이 없습니다') !== null, at).toBe(body === 'empty');
      expect(panel.querySelector('.animate-pulse') !== null, at).toBe(body === 'skeleton');
      expect(within(panel as HTMLElement).queryByText('내 할 일 불러오는 중', { selector: 'p' }) !== null, at).toBe(body === 'checking');
    };

    const renderIds = (ids: string[]) => {
      for (const id of activeIds) if (!ids.includes(id)) modelStates.delete(id);
      activeIds = ids;
      if (ids.length === 0) modelSettled = false;
      else if (ids.every(id => modelStates.has(id) && modelStates.get(id) !== 'reading')) modelSettled = true;
      view.rerender(page(ids));
    };
    const report = (id: string, word: HomeTodoState) => {
      modelStates.set(id, word);
      act(() => { reporters.get(id)!(word); });
      if (activeIds.every(active => modelStates.has(active) && modelStates.get(active) !== 'reading')) modelSettled = true;
    };

    checkInvariants(-10);
    report('s1', 'empty');
    report('s2', 'empty');
    checkInvariants(-9);
    renderIds(['s2']);
    const late = [...retired].at(-1)!;
    act(() => late('shown'));
    checkInvariants(-8);
    renderIds(['s1', 's2']);
    checkInvariants(-7);
    act(() => late('empty'));
    checkInvariants(-6);
    report('s1', 'none');
    checkInvariants(-5);
    renderIds([]);
    checkInvariants(-4);
    act(() => late('empty'));
    renderIds(['s1', 's2']);
    checkInvariants(-3);

    for (let step = 0; step < 100; step += 1) {
      const action = nextInt(10);
      if (action < 7 && activeIds.length > 0) {
        const id = activeIds[nextInt(activeIds.length)]!;
        report(id, words[nextInt(words.length)]!);
      } else if (action < 9 && activeIds.length > 0) {
        const removed = activeIds[nextInt(activeIds.length)]!;
        renderIds(activeIds.filter(id => id !== removed));
      } else if (activeIds.length < 3) {
        const candidate = allSources.find(s => !activeIds.includes(s.id))!.id;
        renderIds([...activeIds, candidate]);
      } else {
        act(() => [...retired][nextInt(retired.size)]!(words[nextInt(words.length)]!));
      }
      const statesNow = activeIds.map(id => modelStates.get(id) ?? 'reading');
      if (statesNow.length > 0 && statesNow.every(s => s !== 'reading')) modelSettled = true;
      checkInvariants(step);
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
    mount(BOTH, '/?v=1&scopeId=MEM', { homeTodo: { sources: [{ id: 'work', Todo: ({ onState }) => { useLayoutEffect(() => { onState('shown'); }, [onState]); return <section aria-label="내 담당 개선 아이템">내 담당 3건</section>; } }] } });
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
    function ToggleTodo({ onState }: { onState: (state: HomeTodoState) => void }) {
      const [show, setShow] = useState(false);
      setShowTodo = setShow;
      useLayoutEffect(() => { onState(show ? 'shown' : 'none'); }, [onState, show]);
      return show ? <section aria-label="내 담당 개선 아이템">내 담당 3건</section> : null;
    }
    mount(BOTH, '/?v=1&scopeId=MEM', { homeTodo: { sources: [{ id: 'work', Todo: ToggleTodo }] } });
    await settled();
    const recentNullSlot = screen.getByRole('heading', { name: '최근 방문' }).closest('section')!;
    const firstRow = recentNullSlot.closest('[data-home-personal]')!.parentElement!;
    expect(screen.queryByRole('region', { name: '내 담당 개선 아이템' })).toBeNull();
    expect((firstRow.firstElementChild as HTMLElement)?.hidden).toBe(true);
    expect(firstRow.firstElementChild?.getAttribute('data-home-work')).toBe('hidden');

    act(() => { setShowTodo(true); });
    const todo = await screen.findByRole('region', { name: '내 담당 개선 아이템' });
    expect(firstRow.firstElementChild?.contains(todo)).toBe(true);
    expect(todo.compareDocumentPosition(recentNullSlot) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('omits the recent-visits card when only tasks have content', async () => {
    mount(BOTH, '/?v=1&scopeId=MEM', { homeTodo: { sources: [{ id: 'work', Todo: ({ onState }) => { useLayoutEffect(() => { onState('shown'); }, [onState]); return <section aria-label="내 담당 개선 아이템">내 담당 3건</section>; } }] } });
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

describe('My tasks keeps the focus of what leaves it (#4694 C4)', () => {
  type Todo = NonNullable<PlatformSlots['homeTodo']>['sources'][number]['Todo'];
  const leaving = (Content: (props: { leave: () => void }) => React.ReactNode): Todo => function LeavingTodo({ onState }) {
    const [left, setLeft] = useState(false);
    useLayoutEffect(() => { onState(left ? 'empty' : 'shown'); }, [onState, left]);
    return left ? null : <Content leave={() => setLeft(true)} />;
  };

  it.each([
    ['a Retry button that succeeded', leaving(({ leave }) => <button type="button" onClick={leave}>떠나는 것</button>)],
    ['the last row, after its re-read', leaving(({ leave }) => { useEffect(() => { onLeave = leave; }, [leave]); return <a href="/a">떠나는 것</a>; })],
  ])('%s', async (_name, Todo) => {
    onLeave = undefined;
    mount(BOTH, '/?v=1&scopeId=MEM', { homeTodo: { sources: [{ id: 'one', Todo }] } });
    const panel = await screen.findByRole('region', { name: '내 할 일' });
    const control = within(panel).getByText('떠나는 것');
    control.focus();
    if (onLeave) act(onLeave); else fireEvent.click(control);
    await waitFor(() => expect(within(panel).queryByText('떠나는 것')).toBeNull());
    await waitFor(() => expect(document.activeElement === panel).toBe(true));
  });
});
let onLeave: (() => void) | undefined;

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
