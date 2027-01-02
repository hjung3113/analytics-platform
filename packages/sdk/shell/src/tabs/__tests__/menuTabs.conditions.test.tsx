import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import * as fc from 'fast-check';
import { House } from 'lucide-react';
import { StrictMode, type ComponentType } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { contextCapabilities, groupId, parseQuery, spaceId } from '@ap/contracts';
import { PlatformPage } from '@ap/components';
import { I18nProvider, PlatformProvider, createRegistry, useUnsavedGuard } from '@ap/kernel';
import { useHostPlatform, useMainTab } from '@ap/kernel/host';
import { memoryStorage, testAdapter, testSession, testSpace } from '@ap/kernel/testing';
import { AppShell } from '../../frame/AppShell';
import { MAIN_PANE } from '../../frame/sideSplit';
import { RouteOutlet } from '../../routing/RouteOutlet';
import { tabsText } from '../text';
import { resetLiveTabsForTests } from '../liveTabsSession';
import { useTabsOwner } from '../forPerson';
import { useMenuPick } from '../menuPick';
import * as code from '../tabConditions';
import { stubLayout } from './test-support';

const entry = (id: string, extra: object = {}) => ({
  id, path: `/mars/${id}`, group: groupId('g'), label: { ko: `메뉴 ${id}`, en: id }, description: { ko: '', en: '' }, icon: House,
  component: (() => <PlatformPage><p>{id}</p></PlatformPage>) as unknown as React.LazyExoticComponent<ComponentType<{ params: Record<string, string> }>>,
  permission: 'platform:view' as const, requiresScope: false,
  context: contextCapabilities({ time: 'apply', lot: 'apply' }),
  pageType: 'management' as const,
  features: { export: false, savedView: false, annotate: false, compare: false, board: true },
  pageKeys: ['part', 'keep'],
  ...extra,
});

const registry = createRegistry({
  spaces: [testSpace({ homeMenuId: 'a' })],
  groups: [{ id: groupId('g'), label: { ko: '그룹', en: 'G' }, icon: House, space: spaceId('mars') }],
  menus: [
    entry('a', { primary: true, contextResetKeys: ['part'] }),
    entry('b', { contextResetKeys: ['part'] }),
    entry('c'),
    entry('periodless', { context: contextCapabilities({ time: 'reference', lot: 'apply' }) }),
    entry('condition', { context: contextCapabilities({ time: 'apply', condition: 'apply' }) }),
    entry('plain', { features: { export: false, savedView: false, annotate: false, compare: false, board: false } }),
    entry('scoped', { requiresScope: true }),
  ],
});

let host: ReturnType<typeof useHostPlatform>;
let main: ReturnType<typeof useMainTab>;
let pickHandle: ReturnType<typeof useMenuPick>;
let owner: string;
function Probe() { host = useHostPlatform(); main = useMainTab(); return null; }
function HandleProbe() { pickHandle = useMenuPick(); owner = useTabsOwner(); return null; }
/** What the item in the menu of a pane's page asks, with its code there. */
const offOf = (pane: string) => {
  const preview = pickHandle.previewConditions!({ owner, tab: main.tab, pane }, code);
  return preview ? preview.reason ?? null : undefined;
};
const applyFrom = (pane: string) => { let written = false; act(() => { written = pickHandle.applyConditions!({ owner, tab: main.tab, pane }, code); }); return written; };

const session = testSession(['platform:view'], { scopes: [{ id: 'MEM', label: '메모리', grantedRooms: 1, totalRooms: 1 }] });
const otherPerson = { ...session, user: { ...session.user, id: 'another-person' } };
let validateScopeImpl: (id: string) => Promise<{ status: 'valid' | 'forbidden'; grantedRooms: string[] }>;

const app = (person = session) => (
  <StrictMode>
    <I18nProvider>
      <PlatformProvider
        adapter={testAdapter({ session: () => person, validateScope: id => validateScopeImpl(id) })}
        registry={registry}
        mainTabs
      >
        <Probe />
        <AppShell>
          <HandleProbe />
          <RouteOutlet />
        </AppShell>
      </PlatformProvider>
    </I18nProvider>
  </StrictMode>
);

const settle = () => act(async () => { await new Promise(resolve => { setTimeout(resolve, 0); }); });
const startAt = async (address: string) => {
  window.history.replaceState(null, '', address);
  const view = render(app());
  await screen.findAllByRole('heading', { level: 1 });
  await settle();
  return view;
};
const openSide = async (menuId: string, query: string) => {
  await act(async () => { main.setSide({ menuId, params: {}, query }); });
  await waitFor(() => { expect(main.sides.map(one => one.screen.menuId)).toContain(menuId); });
  await settle();
};

const T1 = 'from=2026-09-01T00:00:00&to=2026-09-02T00:00:00';
const T2 = 'from=2026-08-01T00:00:00&to=2026-08-02T00:00:00';

beforeEach(() => {
  validateScopeImpl = async () => ({ status: 'valid', grantedRooms: [] });
  Object.defineProperty(HTMLElement.prototype, 'scrollTo', { configurable: true, value: vi.fn() });
  Object.defineProperty(Element.prototype, 'scrollIntoView', { configurable: true, value: vi.fn() });
  stubLayout();
  vi.stubGlobal('localStorage', memoryStorage());
  vi.stubGlobal('sessionStorage', memoryStorage());
  vi.stubGlobal('innerWidth', 1440);
});
afterEach(() => {
  cleanup();
  resetLiveTabsForTests();
  vi.unstubAllGlobals();
  window.history.replaceState(null, '', '/');
});

describe('apply conditions across tab panes with real PlatformProvider (#4523)', () => {
  it('shows the source dates in the action row and keeps them out of the toast', async () => {
    await startAt(`/mars/a?v=1&${T1}`);
    await openSide('b', `?v=1&${T2}`);
    await waitFor(() => { expect(offOf(MAIN_PANE)).toBeNull(); });
    await act(async () => { fireEvent.click(within(screen.getByRole('main')).getByRole('button', { name: '더보기' })); });
    const row = await screen.findByRole('button', { name: '이 조건을 모든 칸에 적용' });
    await waitFor(() => { expect(row).toHaveTextContent('09-01 → 09-01'); });
    expect(row).toHaveAccessibleDescription('2026-09-01 → 2026-09-01 (1일)');
    fireEvent.click(row);
    await waitFor(() => { expect(document.querySelector('[data-toast-item]')).toHaveTextContent('적용했습니다'); });
    expect(document.querySelector('[data-toast-item]')).not.toHaveTextContent('09-01');
  });

  it('disables the row and names the conflicting menus when every recipient clashes on membership', async () => {
    const condition = encodeURIComponent(JSON.stringify({ customGroup: ['G'] }));
    await startAt(`/mars/condition?v=1&${T1}&equipmentGroup=${condition}`);
    await openSide('b', `?v=1&${T2}&prcGroups=P&membershipBasis=asOf&part=keep`);
    const before = main.sides[0].screen;
    await waitFor(() => { expect(offOf(MAIN_PANE)).toBe('소속 기준이 달라 적용할 수 없습니다: 메뉴 b'); });
    await act(async () => { fireEvent.click(within(screen.getByRole('main')).getByRole('button', { name: '더보기' })); });
    const row = await screen.findByRole('button', { name: '이 조건을 모든 칸에 적용' });
    await waitFor(() => { expect(row).toHaveAccessibleDescription('소속 기준이 달라 적용할 수 없습니다: 메뉴 b'); });
    expect(row).toHaveAttribute('aria-disabled', 'true');
    expect(applyFrom(MAIN_PANE)).toBe(false);
    expect(main.sides[0].screen).toEqual(before);
    expect(document.querySelector('[data-toast-item]')).toHaveTextContent('소속 기준이 달라 적용할 수 없습니다: 메뉴 b');
  });

  it('keeps the row enabled when one compatible receiver already matches and another clashes on membership', async () => {
    const condition = encodeURIComponent(JSON.stringify({ customGroup: ['G'] }));
    await startAt(`/mars/condition?v=1&${T1}&equipmentGroup=${condition}`);
    await act(async () => {
      main.activate('t-same-and-conflict', `/mars/condition?v=1&${T1}&equipmentGroup=${condition}`, [
        { id: 's1', screen: { menuId: 'b', params: {}, query: `?v=1&${T1}&equipmentGroup=${condition}` } },
        { id: 's2', screen: { menuId: 'c', params: {}, query: `?v=1&${T2}&prcGroups=P&membershipBasis=asOf` } },
      ]);
    });
    await settle();
    await settle();
    await waitFor(() => { expect(offOf(MAIN_PANE)).toBeNull(); });
    expect(applyFrom(MAIN_PANE)).toBe(false);
    expect(document.querySelector('[data-toast-item]')).toHaveTextContent('다른 칸에 바꿀 조건이 없습니다. 메뉴 c에는 적용하지 못했습니다');
  });

  it('names only membership clashes in clash and lists other skipped receivers after it, keeping denied menus anonymous (R1)', async () => {
    const condition = encodeURIComponent(JSON.stringify({ customGroup: ['G'] }));
    const mixedRegistry = createRegistry({
      spaces: [testSpace({ homeMenuId: 'condition' })],
      groups: [{ id: groupId('g'), label: { ko: '그룹', en: 'G' }, icon: House, space: spaceId('mars') }],
      menus: [
        entry('condition', { primary: true, context: contextCapabilities({ time: 'apply', condition: 'apply' }) }),
        entry('b'),
        entry('plain', { features: { export: false, savedView: false, annotate: false, compare: false, board: false } }),
        entry('secret', { permission: 'console:access' as const }),
      ],
    });
    window.history.replaceState(null, '', `/mars/condition?v=1&${T1}&equipmentGroup=${condition}`);
    render(
      <StrictMode>
        <I18nProvider>
          <PlatformProvider adapter={testAdapter({ session: () => session, validateScope: id => validateScopeImpl(id) })} registry={mixedRegistry} mainTabs>
            <Probe />
            <AppShell>
              <HandleProbe />
              <RouteOutlet />
            </AppShell>
          </PlatformProvider>
        </I18nProvider>
      </StrictMode>,
    );
    await screen.findAllByRole('heading', { level: 1 });
    await settle();
    await act(async () => {
      main.activate('t-clash-and-other', `/mars/condition?v=1&${T1}&equipmentGroup=${condition}`, [
        { id: 's1', screen: { menuId: 'b', params: {}, query: `?v=1&${T2}&prcGroups=P&membershipBasis=asOf` } },
        { id: 's2', screen: { menuId: 'plain', params: {}, query: `?v=1&${T2}` } },
        { id: 's3', screen: { menuId: 'secret', params: {}, query: `?v=1&${T2}` } },
      ]);
    });
    await settle();
    await settle();
    const expected = '소속 기준이 달라 적용할 수 없습니다: 메뉴 b. 메뉴 plain, 권한이 없는 화면에는 적용하지 못했습니다';
    await waitFor(() => { expect(offOf(MAIN_PANE)).toBe(expected); });
    expect(applyFrom(MAIN_PANE)).toBe(false);
    expect(document.querySelector('[data-toast-item]')).toHaveTextContent(expected);
    expect(document.querySelector('[data-toast-item]')!.textContent).not.toContain('secret');
  });

  it('applies from the first screen (including one without board support), clears contextResetKeys, keeps other pageKeys, and supports Undo', async () => {
    await startAt(`/mars/plain?v=1&${T1}&lotIds=L1`);
    await openSide('b', `?v=1&${T2}&part=reset-me&keep=stay`);
    await waitFor(() => { expect(offOf(MAIN_PANE)).toBeNull(); });

    applyFrom(MAIN_PANE);
    await settle();

    const parsedSide = parseQuery(main.sides[0].screen.query, ['part', 'keep']);
    expect(parsedSide.global.from).toBe('2026-09-01T00:00:00');
    expect(parsedSide.global.lotIds).toEqual(['L1']);
    expect(parsedSide.page).toEqual([['keep', 'stay']]);
    expect(document.querySelector('[data-toast-item]')).toHaveTextContent('메뉴 plain 조건(기간, Lot)을 메뉴 b에 적용했습니다');

    // Undo restores the side's old conditions and contextResetKeys.
    fireEvent.click(screen.getByRole('button', { name: '실행 취소' }));
    await settle();
    const restoredSide = parseQuery(main.sides[0].screen.query, ['part', 'keep']);
    expect(restoredSide.global.from).toBe('2026-08-01T00:00:00');
    expect(restoredSide.page).toEqual([['part', 'reset-me'], ['keep', 'stay']]);
  });

  it('applies from a side screen to the first screen (even without board support) and refuses Undo after a later change', async () => {
    await startAt(`/mars/plain?v=1&${T2}&keep=main-stay`);
    await openSide('b', `?v=1&${T1}&lotIds=L2`);
    const sideId = main.sides[0].id;
    await waitFor(() => { expect(offOf(sideId)).toBeNull(); });

    applyFrom(sideId);
    await settle();

    expect(parseQuery(host.appliedUrl.split('?')[1] ?? '', ['part', 'keep']).global.from).toBe('2026-09-01T00:00:00');
    expect(parseQuery(host.appliedUrl.split('?')[1] ?? '', ['part', 'keep']).page).toEqual([['keep', 'main-stay']]);
    expect(document.querySelector('[data-toast-item]')).toHaveTextContent('메뉴 b 조건(기간, Lot)을 메뉴 plain에 적용했습니다');

    // Change the first screen before clicking Undo -> Undo is refused and says why.
    await act(async () => { host.navigate(`/mars/plain?v=1&${T2}&lotIds=CHANGED`); });
    await settle();
    fireEvent.click(screen.getByRole('button', { name: '실행 취소' }));
    await settle();
    expect(document.body.textContent).toContain('그 뒤에 화면이나 조건이 바뀌어 되돌리지 못했습니다.');
    expect(parseQuery(host.appliedUrl.split('?')[1] ?? '', ['part', 'keep']).global.lotIds).toEqual(['CHANGED']);
  });

  it('skips a side receiver without board support and names it in the notice', async () => {
    await startAt(`/mars/a?v=1&${T1}`);
    await act(async () => {
      main.activate('t-mixed', `/mars/a?v=1&${T1}`, [
        { id: 's1', screen: { menuId: 'b', params: {}, query: `?v=1&${T2}` } },
        { id: 's2', screen: { menuId: 'plain', params: {}, query: `?v=1&${T2}` } },
      ]);
    });
    await settle();
    await settle();

    await waitFor(() => { expect(offOf(MAIN_PANE)).toBeNull(); });
    applyFrom(MAIN_PANE);
    await settle();

    expect(parseQuery(main.sides[0].screen.query, []).global.from).toBe('2026-09-01T00:00:00');
    expect(parseQuery(main.sides[1].screen.query, []).global.from).toBe('2026-08-01T00:00:00');
    expect(document.querySelector('[data-toast-item]')).toHaveTextContent('메뉴 a 조건(기간)을 메뉴 b에 적용했습니다. 메뉴 plain에는 적용하지 못했습니다');
  });

  it('skips a receiver whose address does not parse', async () => {
    await startAt(`/mars/a?v=1&${T1}`);
    await act(async () => {
      main.activate('t-bad', `/mars/a?v=1&${T1}`, [
        { id: 's1', screen: { menuId: 'b', params: {}, query: `?v=1&${T2}` } },
        { id: 's2', screen: { menuId: 'c', params: {}, query: '?v=999' } },
      ]);
    });
    await settle();
    await settle();

    await waitFor(() => { expect(offOf(MAIN_PANE)).toBeNull(); });
    applyFrom(MAIN_PANE);
    await settle();

    expect(parseQuery(main.sides[0].screen.query, []).global.from).toBe('2026-09-01T00:00:00');
    expect(main.sides[1].screen.query).toBe('?v=999');
    expect(document.querySelector('[data-toast-item]')).toHaveTextContent('메뉴 a 조건(기간)을 메뉴 b에 적용했습니다. 메뉴 c에는 적용하지 못했습니다');
  });

  it.each([
    ['several panes', [['s1', 'a'], ['s2', 'b']], '메뉴 a 조건(기간)을 다른 칸 2개에 적용했습니다'],
    ['one pane of the same menu', [['s1', 'a']], '메뉴 a 조건(기간)을 다른 칸 1개에 적용했습니다'],
    ['one pane of the same menu and a skipped one', [['s1', 'a'], ['s2', 'plain']], '메뉴 a 조건(기간)을 다른 칸 1개에 적용했습니다. 메뉴 plain에는 적용하지 못했습니다'],
  ] as [string, [string, string][], string][])('says how many panes received where a name would not tell them: %s', async (_name, sides, notice) => {
    await startAt(`/mars/a?v=1&${T1}`);
    await act(async () => { main.activate(`t-${sides.map(one => one.join('-')).join('-')}`, `/mars/a?v=1&${T1}`, sides.map(([id, menuId]) => ({ id, screen: { menuId, params: {}, query: `?v=1&${T2}` } }))); });
    await settle();
    await settle();
    await waitFor(() => { expect(offOf(MAIN_PANE)).toBeNull(); });
    applyFrom(MAIN_PANE);
    await settle();
    expect(document.querySelector('[data-toast-item]')!.textContent).toMatch(new RegExp(`${notice.replace(/[()]/g, '\\$&')}(?!\\.)`));
  });

  it('says the same in English', () => {
    const { conditions } = tabsText('en');
    expect([conditions.applied('X', 'Y', 'Lot cleared'), conditions.applied('X', conditions.others(2), 'Period'), conditions.applied('X', conditions.others(1), 'Process')])
      .toEqual(['Applied conditions (Lot cleared) from X to Y', 'Applied conditions (Period) from X to 2 other panes', 'Applied conditions (Process) from X to 1 other pane']);
  });

  it('reports none to receive and all the same already', async () => {
    await startAt(`/mars/a?v=1&${T1}`);
    await act(async () => {
      main.activate('t-none', `/mars/a?v=1&${T1}`, [
        { id: 's1', screen: { menuId: 'plain', params: {}, query: `?v=1&${T2}` } },
      ]);
    });
    await waitFor(() => { expect(offOf(MAIN_PANE)).toBe('조건을 받을 다른 칸이 없습니다'); });

    await openSide('b', `?v=1&${T1}`);
    await waitFor(() => { expect(offOf(MAIN_PANE)).toBeNull(); });
    await act(async () => { fireEvent.click(within(screen.getByRole('main')).getByRole('button', { name: '더보기' })); });
    const sameRow = await screen.findByRole('button', { name: '이 조건을 모든 칸에 적용' });
    await waitFor(() => { expect(sameRow).not.toHaveAttribute('aria-disabled', 'true'); });
    expect(sameRow).not.toHaveTextContent('09-01');
    fireEvent.click(sameRow);
    await settle();
    expect(document.querySelector('[data-toast-item]')).toHaveTextContent('다른 칸에 바꿀 조건이 없습니다');
  });

  it('omits dates from the preview when only another field changes (#4694 C7)', async () => {
    await startAt(`/mars/a?v=1&${T1}&lotIds=L1`);
    await openSide('b', `?v=1&${T1}&lotIds=L2`);
    await waitFor(() => { expect(offOf(MAIN_PANE)).toBeNull(); });
    await act(async () => { fireEvent.click(within(screen.getByRole('main')).getByRole('button', { name: '더보기' })); });
    const row = await screen.findByRole('button', { name: '이 조건을 모든 칸에 적용' });
    await waitFor(() => { expect(row).not.toHaveAttribute('aria-disabled', 'true'); });
    expect(row).not.toHaveTextContent('09-01');
  });

  it('invalidates an open preview row when side-only Back removes the only eligible recipient (#4694 C6)', async () => {
    await startAt(`/mars/a?v=1&${T1}`);
    await openSide('plain', `?v=1&${T2}`);
    await waitFor(() => { expect(offOf(MAIN_PANE)).toBe('조건을 받을 다른 칸이 없습니다'); });
    await act(async () => { main.setSide({ menuId: 'scoped', params: {}, query: `?v=1&${T2}` }); });
    await waitFor(() => { expect(main.sides.map(one => one.screen.menuId)).toEqual(['scoped']); });
    await waitFor(() => { expect(offOf(MAIN_PANE)).toBeNull(); });
    await act(async () => { fireEvent.click(within(screen.getByRole('main')).getByRole('button', { name: '더보기' })); });
    const row = await screen.findByRole('button', { name: '이 조건을 모든 칸에 적용' });
    await waitFor(() => { expect(row).toHaveTextContent('09-01 → 09-01'); });
    await act(async () => {
      const popped = new Promise(resolve => { window.addEventListener('popstate', resolve, { once: true }); });
      window.history.back();
      await popped;
    });
    await waitFor(() => { expect(main.sides.map(one => one.screen.menuId)).toEqual(['plain']); });
    await waitFor(() => { expect(row).not.toHaveTextContent('09-01 → 09-01'); });
    expect(row).toHaveAttribute('aria-disabled', 'true');
  });

  it('invalidates an open side-source preview when the primary recipient period changes (#4694 C12)', async () => {
    let resolveScope!: (verdict: { status: 'valid'; grantedRooms: string[] }) => void;
    validateScopeImpl = () => new Promise(resolve => { resolveScope = resolve; });

    await startAt(`/mars/scoped?v=1&scopeId=MEM&${T2}`);
    await openSide('b', `?v=1&${T1}`);
    const sideId = main.sides[0]!.id;
    await waitFor(() => { expect(offOf(sideId)).toBeNull(); });

    await act(async () => { fireEvent.click(within(document.getElementById(`platform-side-${sideId}`)!).getByRole('button', { name: '더보기' })); });
    const row = await screen.findByRole('button', { name: '이 조건을 모든 칸에 적용' });
    await waitFor(() => { expect(row).toHaveTextContent('09-01 → 09-01'); });

    // Primary period becomes September without changing tab, sides, or side source verdict.
    await act(async () => { host.setGlobal({ from: '2026-09-01T00:00:00', to: '2026-09-02T00:00:00' }); });
    await waitFor(() => {
      const fresh = pickHandle.previewConditions!({ owner, tab: main.tab, pane: sideId }, code);
      expect(fresh?.period).toBeUndefined();
      expect(row).not.toHaveTextContent('09-01');
    });
    expect(row).not.toHaveAttribute('aria-disabled', 'true');
    resolveScope({ status: 'valid', grantedRooms: [] });
  });

  it('never turns a ready row off for a commit that leaves its answer as it was', async () => {
    await startAt(`/mars/a?v=1&${T1}`);
    await openSide('b', `?v=1&${T2}`);
    await waitFor(() => { expect(offOf(MAIN_PANE)).toBeNull(); });
    await act(async () => { fireEvent.click(within(screen.getByRole('main')).getByRole('button', { name: '더보기' })); });
    const row = await screen.findByRole('button', { name: '이 조건을 모든 칸에 적용' });
    await waitFor(() => { expect(row).toHaveTextContent('09-01 → 09-01'); });
    // What is committed to the DOM and taken back within one act is seen only as mutations.
    const records: MutationRecord[] = [];
    const seen = new MutationObserver(list => { records.push(...list); });
    seen.observe(row, { attributes: true, attributeFilter: ['aria-disabled'], childList: true, characterData: true, subtree: true });
    const before = pickHandle.conditionsCommit!.version();
    await act(async () => { main.setSide({ menuId: 'b', params: {}, query: `?v=1&${T2}&part=other` }, { replace: true }); });
    expect(pickHandle.conditionsCommit!.version()).toBeGreaterThan(before);
    await settle();
    seen.disconnect();
    expect(records.map(one => one.attributeName ?? one.target.textContent)).toEqual([]);
    expect(row).toHaveTextContent('09-01 → 09-01');
  });

  it('keeps an open preview equal to a fresh plan across seeded mixed changes and applies exact dates (#4694 C17)', async () => {
    const PERIODS = [
      { from: '2026-07-01T00:00:00', to: '2026-07-02T00:00:00' },
      { from: '2026-08-01T00:00:00', to: '2026-08-02T00:00:00' },
      { from: '2026-09-01T00:00:00', to: '2026-09-02T00:00:00' },
    ] as const;
    const queryOf = (p: (typeof PERIODS)[number]) => `?v=1&from=${p.from}&to=${p.to}`;
    type Step =
      | { kind: 'primaryPeriod'; idx: number }
      | { kind: 'sidePeriod'; idx: number }
      | { kind: 'sideMenu'; menuId: 'b' | 'c' | 'plain' }
      | { kind: 'toggleSide'; open: boolean; menuId: 'b' | 'c'; idx: number }
      | { kind: 'scopeVerdict'; verdict: 'valid' | 'forbidden' }
      | { kind: 'sourceVerdict' }
      | { kind: 'toggleMenu'; open: boolean; target: 'main' | 'side' };

    const stepArb: fc.Arbitrary<Step> = fc.oneof(
      { weight: 3, arbitrary: fc.integer({ min: 0, max: 2 }).map(idx => ({ kind: 'primaryPeriod' as const, idx })) },
      { weight: 3, arbitrary: fc.integer({ min: 0, max: 2 }).map(idx => ({ kind: 'sidePeriod' as const, idx })) },
      { weight: 2, arbitrary: fc.constantFrom<'b' | 'c' | 'plain'>('b', 'c', 'plain').map(menuId => ({ kind: 'sideMenu' as const, menuId })) },
      {
        weight: 2,
        arbitrary: fc.record({
          kind: fc.constant('toggleSide' as const),
          open: fc.boolean(),
          menuId: fc.constantFrom<'b' | 'c'>('b', 'c'),
          idx: fc.integer({ min: 0, max: 2 }),
        }),
      },
      { weight: 2, arbitrary: fc.constantFrom<'valid' | 'forbidden'>('valid', 'forbidden').map(verdict => ({ kind: 'scopeVerdict' as const, verdict })) },
      { weight: 2, arbitrary: fc.constant({ kind: 'sourceVerdict' as const }) },
      {
        weight: 3,
        arbitrary: fc.record({
          kind: fc.constant('toggleMenu' as const),
          open: fc.oneof({ weight: 2, arbitrary: fc.constant(true) }, { weight: 1, arbitrary: fc.constant(false) }),
          target: fc.constantFrom<'main' | 'side'>('main', 'side'),
        }),
      },
    );

    const sequences = fc.sample(
      fc.array(stepArb, { minLength: 6, maxLength: 9 }),
      { seed: 4694, numRuns: 10 },
    );

    const previewSpy = vi.spyOn(code, 'previewTabConditions');
    try {
      let sawScopeResolveWhileMainOpen = 0;
      let sawRecipientChangeWhileOpen = 0;
      for (const steps of sequences) {
        let pendingScopes: Array<(verdict: { status: 'valid' | 'forbidden'; grantedRooms: string[] }) => void> = [];
        let scopeAsks = 0;
        validateScopeImpl = () => new Promise(resolve => { scopeAsks += 1; pendingScopes.push(resolve); });

        // Use `/mars/a?scopeId=MEM` so the main overflow menu stays openable while Scope validates and resolves.
        const view = await startAt(`/mars/a?v=1&scopeId=MEM&from=${PERIODS[1].from}&to=${PERIODS[1].to}`);
        await openSide('b', queryOf(PERIODS[0]));
        await waitFor(() => { expect(scopeAsks).toBeGreaterThan(0); });
        const readSideId = () => main.sides[0]?.id;
        let openPane: string | null = null;
        let activeRow: HTMLElement | null = null;
        let closedCalls = 0;

        const closeMenu = async () => {
          if (openPane === null) return;
          const closing = activeRow;
          await act(async () => { fireEvent.keyDown(closing ?? document.activeElement ?? document.body, { key: 'Escape' }); });
          if (closing) await waitFor(() => { expect(closing.isConnected).toBe(false); });
          await settle();
          openPane = null;
          activeRow = null;
        };
        const openMenu = async (target: 'main' | 'side') => {
          if (openPane !== null) return;
          const sid = readSideId();
          const wantMain = target === 'main' || !sid;
          const mainHasMore = !!within(screen.getByRole('main')).queryByRole('button', { name: '더보기' });
          // While a scoped main page is still validating, its overflow trigger is withheld; open the side pane's menu instead.
          const pane = wantMain && mainHasMore ? MAIN_PANE : sid ?? MAIN_PANE;
          // The main page shows no ⋯ while its Scope is checked; a side always gets one, once its code is there.
          if (pane === MAIN_PANE && !mainHasMore) return;
          const container = pane === MAIN_PANE ? screen.getByRole('main') : await waitFor(() => {
            const side = document.getElementById(`platform-side-${pane}`);
            expect(side).not.toBeNull();
            return side!;
          });
          const more = await within(container).findByRole('button', { name: '더보기' });
          await act(async () => { fireEvent.click(more); });
          activeRow = await screen.findByRole('button', { name: '이 조건을 모든 칸에 적용' });
          openPane = pane;
        };
        const assertMatchesFresh = async () => {
          if (openPane === null) return;
          const pane = openPane;
          const row = activeRow!;
          await waitFor(() => {
            expect(row.isConnected).toBe(true);
            const fresh = pickHandle.previewConditions!({ owner, tab: main.tab, pane }, code)!;
            expect(fresh).toBeDefined();
            if (fresh.reason !== undefined) {
              expect(row).toHaveAttribute('aria-disabled', 'true');
              expect(row).toHaveAccessibleDescription(fresh.reason);
            } else {
              expect(row).not.toHaveAttribute('aria-disabled', 'true');
              if (fresh.period) {
                expect(row).toHaveTextContent(fresh.period.label);
                expect(row).toHaveAccessibleDescription(fresh.period.full);
              }
              else expect(row).not.toHaveTextContent('→');
            }
          });
        };

        // Each signal alone moves the same open row once in every seed, so neither can stand in for the other.
        const versions = () => ({ commits: pickHandle.conditionsCommit!.version(), sources: pickHandle.conditionSources!.version() });
        const sidePeriod = steps.length % PERIODS.length;
        const ofMain = pendingScopes.length;
        await act(async () => { main.setSide({ menuId: 'b', params: {}, query: `${queryOf(PERIODS[sidePeriod]!)}&scopeId=MEM` }, { replace: true }); });
        // The side asks for its Scope in an effect of its own; the main page has asked for its own before.
        await waitFor(() => { expect(pendingScopes.length).toBeGreaterThan(ofMain); });
        await settle();
        const ofSide = pendingScopes.splice(ofMain);
        await openMenu('side');
        expect(openPane).toBe(readSideId());
        await waitFor(() => { expect(activeRow).toHaveAccessibleDescription('이 칸의 조건이 확인되지 않았습니다'); });
        const pending = versions();
        await act(async () => { for (const resolve of ofSide) resolve({ status: 'valid', grantedRooms: [] }); });
        await settle();
        expect(versions()).toEqual({ commits: pending.commits, sources: expect.any(Number) });
        expect(versions().sources).toBeGreaterThan(pending.sources);
        expect(activeRow).not.toHaveAttribute('aria-disabled', 'true');
        await assertMatchesFresh();
        for (const idx of [sidePeriod, (sidePeriod + 1) % PERIODS.length]) {
          const before = versions();
          const shownBefore = activeRow!.textContent;
          await act(async () => { host.setGlobal({ from: PERIODS[idx]!.from, to: PERIODS[idx]!.to }); });
          await settle();
          expect(versions().sources).toBe(before.sources);
          expect(versions().commits).toBeGreaterThan(before.commits);
          if (idx !== sidePeriod) expect(activeRow!.textContent).not.toBe(shownBefore);
          await assertMatchesFresh();
        }

        for (const step of steps) {
          const prevFresh = openPane !== null ? pickHandle.previewConditions!({ owner, tab: main.tab, pane: openPane }, code) : undefined;
          const wasOpen = openPane !== null;
          const callsBefore = previewSpy.mock.calls.length;
          if (step.kind === 'primaryPeriod') {
            const p = PERIODS[step.idx]!;
            await act(async () => { host.setGlobal({ from: p.from, to: p.to }); });
            expect(parseQuery(host.appliedUrl.split('?')[1] ?? '', []).global).toMatchObject({ from: p.from, to: p.to });
          } else if (step.kind === 'sidePeriod') {
            const sid = readSideId();
            if (sid) {
              const p = PERIODS[step.idx]!;
              await act(async () => { main.setSide({ menuId: main.sides[0]!.screen.menuId, params: {}, query: queryOf(p) }, { replace: true }); });
              expect(parseQuery(main.sides[0]!.screen.query, []).global).toMatchObject({ from: p.from, to: p.to });
            }
          } else if (step.kind === 'sideMenu') {
            const sid = readSideId();
            if (sid) {
              const q = main.sides[0]!.screen.query;
              if (openPane !== null && openPane !== MAIN_PANE) await closeMenu();
              await act(async () => { main.setSide({ menuId: step.menuId, params: {}, query: q }, { replace: true }); });
              expect(main.sides[0]!.screen.menuId).toBe(step.menuId);
            }
          } else if (step.kind === 'toggleSide') {
            const sid = readSideId();
            if (step.open && !sid) {
              await act(async () => { main.setSide({ menuId: step.menuId, params: {}, query: queryOf(PERIODS[step.idx]!) }); });
              expect(main.sides.map(one => one.screen.menuId)).toEqual([step.menuId]);
              expect(parseQuery(main.sides[0]!.screen.query, []).global).toMatchObject(PERIODS[step.idx]!);
            } else if (!step.open && sid) {
              if (openPane !== null && openPane !== MAIN_PANE) await closeMenu();
              await act(async () => { main.closeSide(sid); });
              expect(main.sides).toEqual([]);
            }
          } else if (step.kind === 'scopeVerdict') {
            const waiters = pendingScopes;
            pendingScopes = [];
            await act(async () => { for (const resolve of waiters) resolve({ status: step.verdict, grantedRooms: [] }); });
          } else if (step.kind === 'sourceVerdict') {
            const asked = scopeAsks;
            await act(async () => { host.retryScope(); });
            expect(scopeAsks, 'a retry asks for the Scope again').toBeGreaterThan(asked);
            const waiters = pendingScopes;
            pendingScopes = [];
            await act(async () => { for (const resolve of waiters) resolve({ status: 'valid', grantedRooms: [] }); });
          } else if (step.kind === 'toggleMenu') {
            if (step.open) await openMenu(step.target);
            else await closeMenu();
          }
          await settle();
          if (openPane !== null) {
            const nextFresh = pickHandle.previewConditions!({ owner, tab: main.tab, pane: openPane }, code);
            const changed = nextFresh?.reason !== prevFresh?.reason || nextFresh?.period?.label !== prevFresh?.period?.label;
            if (changed && openPane === MAIN_PANE && (step.kind === 'scopeVerdict' || step.kind === 'sourceVerdict')) sawScopeResolveWhileMainOpen += 1;
            if (changed && (step.kind === 'primaryPeriod' || step.kind === 'sidePeriod' || step.kind === 'sideMenu' || step.kind === 'toggleSide')) sawRecipientChangeWhileOpen += 1;
          }
          if (!wasOpen && openPane === null && step.kind !== 'toggleMenu') {
            const delta = previewSpy.mock.calls.length - callsBefore;
            expect(delta, `closed planner call on step ${JSON.stringify(step)}`).toBe(0);
            closedCalls += delta;
          }
          await assertMatchesFresh();
        }
        expect(closedCalls).toBe(0);

        if (!readSideId()) await openSide('b', queryOf(PERIODS[0]));
        const finalWaiters = pendingScopes;
        pendingScopes = [];
        await act(async () => { for (const resolve of finalWaiters) resolve({ status: 'valid', grantedRooms: [] }); });
        await settle();
        if (openPane === null) {
          const sid = readSideId()!;
          const target = within(screen.getByRole('main')).queryByRole('button', { name: '더보기' })
            ? MAIN_PANE
            : sid;
          const container = target === MAIN_PANE ? screen.getByRole('main') : document.getElementById(`platform-side-${sid}`)!;
          const more = await within(container).findByRole('button', { name: '더보기' });
          await act(async () => { fireEvent.click(more); });
          activeRow = await screen.findByRole('button', { name: '이 조건을 모든 칸에 적용' });
          openPane = target;
        }
        await assertMatchesFresh();

        const beforeMain = parseQuery(host.appliedUrl.split('?')[1] ?? '', []).global;
        const beforeSides = main.sides.map(s => ({ id: s.id, global: parseQuery(s.screen.query, []).global }));
        const sourceId = openPane!;
        const freshBefore = pickHandle.previewConditions!({ owner, tab: main.tab, pane: sourceId }, code);
        const pressable = freshBefore !== undefined && freshBefore.reason === undefined;
        const namedPeriod = pressable && freshBefore.period ? freshBefore.period.label : null;
        const sourceGlobal = sourceId === MAIN_PANE
          ? beforeMain
          : beforeSides.find(s => s.id === sourceId)?.global ?? beforeMain;

        fireEvent.click(activeRow!);
        await settle();

        const afterMain = parseQuery(host.appliedUrl.split('?')[1] ?? '', []).global;
        const afterSides = main.sides.map(s => ({ id: s.id, global: parseQuery(s.screen.query, []).global }));
        const checkPane = (isSource: boolean, before: { from: string | null; to: string | null }, after: { from: string | null; to: string | null }) => {
          if (!pressable || isSource || !namedPeriod || (before.from === sourceGlobal.from && before.to === sourceGlobal.to)) {
            expect(after).toEqual(before);
          } else {
            expect(after).toEqual({ from: sourceGlobal.from, to: sourceGlobal.to });
          }
        };
        checkPane(sourceId === MAIN_PANE, { from: beforeMain.from, to: beforeMain.to }, { from: afterMain.from, to: afterMain.to });
        for (const b of beforeSides) {
          const a = afterSides.find(s => s.id === b.id)!;
          checkPane(b.id === sourceId, { from: b.global.from, to: b.global.to }, { from: a.global.from, to: a.global.to });
        }

        view.unmount();
        resetLiveTabsForTests();
      }
      expect({ sawScopeResolveWhileMainOpen, sawRecipientChangeWhileOpen }).toEqual({
        sawScopeResolveWhileMainOpen: expect.any(Number),
        sawRecipientChangeWhileOpen: expect.any(Number),
      });
      expect(sawScopeResolveWhileMainOpen).toBeGreaterThan(0);
      expect(sawRecipientChangeWhileOpen).toBeGreaterThan(0);
    } finally {
      previewSpy.mockRestore();
    }
  });

  it('keeps seconds in visible and accessible previews for distinct second-aligned periods (#4694 C8)', async () => {
    const first = await startAt('/mars/a?v=1&from=2026-09-01T09:00:01&to=2026-09-01T09:00:31');
    await openSide('b', `?v=1&${T2}`);
    await waitFor(() => { expect(offOf(MAIN_PANE)).toBeNull(); });
    await act(async () => { fireEvent.click(within(screen.getByRole('main')).getByRole('button', { name: '더보기' })); });
    const row1 = await screen.findByRole('button', { name: '이 조건을 모든 칸에 적용' });
    await waitFor(() => { expect(row1).toHaveTextContent('09-01 09:00:01~09:00:31'); });
    expect(row1).toHaveAccessibleDescription('2026-09-01 09:00:01~09:00:31');
    const text1 = row1.textContent;
    const desc1 = row1.getAttribute('aria-describedby')
      ? document.getElementById(row1.getAttribute('aria-describedby')!)?.textContent
      : null;
    first.unmount();
    resetLiveTabsForTests();

    await startAt('/mars/a?v=1&from=2026-09-01T09:00:21&to=2026-09-01T09:00:51');
    await openSide('b', `?v=1&${T2}`);
    await waitFor(() => { expect(offOf(MAIN_PANE)).toBeNull(); });
    await act(async () => { fireEvent.click(within(screen.getByRole('main')).getByRole('button', { name: '더보기' })); });
    const row2 = await screen.findByRole('button', { name: '이 조건을 모든 칸에 적용' });
    await waitFor(() => { expect(row2).toHaveTextContent('09-01 09:00:21~09:00:51'); });
    expect(row2).toHaveAccessibleDescription('2026-09-01 09:00:21~09:00:51');
    expect(row2.textContent).not.toBe(text1);
    const desc2 = row2.getAttribute('aria-describedby')
      ? document.getElementById(row2.getAttribute('aria-describedby')!)?.textContent
      : null;
    expect(desc2).not.toBe(desc1);
  });

  it('names a cleared Lot and keeps the recipient period when the source has none', async () => {
    await startAt('/mars/periodless?v=1');
    await openSide('b', `?v=1&${T2}&lotIds=old`);
    expect(applyFrom(MAIN_PANE)).toBe(true);
    await settle();
    expect(parseQuery(main.sides[0]!.screen.query).global).toMatchObject({ from: '2026-08-01T00:00:00', lotIds: null });
    expect(document.querySelector('[data-toast-item]')).toHaveTextContent('메뉴 periodless 조건(Lot 비움)을 메뉴 b에 적용했습니다');
  });

  it('reports no changes when only the source period is missing', async () => {
    await startAt('/mars/periodless?v=1');
    await openSide('b', '?v=1&from=2026-09-11T00:00:00&to=2026-09-20T00:00:00&part=keep');
    const before = window.history.state.apIdx;
    expect(offOf(MAIN_PANE)).toBeNull();
    expect(applyFrom(MAIN_PANE)).toBe(false);
    await settle();
    expect(window.history.state.apIdx).toBe(before);
    expect(parseQuery(main.sides[0]!.screen.query, ['part']).page).toEqual([['part', 'keep']]);
    expect(document.querySelector('[data-toast-item]')).toHaveTextContent('다른 칸에 바꿀 조건이 없습니다');
  });

  it('refuses a source whose Scope is still being checked, with the board reason', async () => {
    let resolveScope!: (verdict: { status: 'valid'; grantedRooms: string[] }) => void;
    validateScopeImpl = () => new Promise(resolve => { resolveScope = resolve; });

    await startAt(`/mars/scoped?v=1&scopeId=MEM&${T1}`);
    await openSide('b', `?v=1&${T2}`);
    await settle();

    expect(offOf(MAIN_PANE)).toBe('이 칸의 조건이 확인되지 않았습니다');
    const applied = applyFrom(MAIN_PANE);
    expect(applied).toBe(false);
    expect(parseQuery(main.sides[0].screen.query, []).global.from).toBe('2026-08-01T00:00:00');

    // Once Scope validation finishes, applying succeeds.
    await act(async () => { resolveScope({ status: 'valid', grantedRooms: [] }); });
    await waitFor(() => { expect(offOf(MAIN_PANE)).toBeNull(); });
  });

  it('an open page menu takes back the reason once the Scope of its screen is found valid', async () => {
    let resolveScope!: (verdict: { status: 'valid'; grantedRooms: string[] }) => void;
    validateScopeImpl = () => new Promise(resolve => { resolveScope = resolve; });
    await startAt(`/mars/a?v=1&scopeId=MEM&${T1}`);
    await openSide('b', `?v=1&${T2}`);
    await act(async () => { fireEvent.click(within(screen.getByRole('main')).getByRole('button', { name: '더보기' })); });
    const item = await screen.findByRole('button', { name: '이 조건을 모든 칸에 적용' });
    await waitFor(() => { expect(item).toHaveAccessibleDescription('이 칸의 조건이 확인되지 않았습니다'); });
    await act(async () => { resolveScope({ status: 'valid', grantedRooms: [] }); });
    await settle();
    expect([item.isConnected, item.getAttribute('aria-disabled')]).toEqual([true, null]);
  });

  it('answers nothing about the tab of the next person to what the one before asked, nor about another tab', async () => {
    const view = await startAt(`/mars/a?v=1&${T1}`);
    await openSide('b', `?v=1&${T2}`);
    await waitFor(() => { expect(offOf(MAIN_PANE)).toBeNull(); });
    const before = { owner, tab: main.tab, pane: MAIN_PANE };
    expect(pickHandle.previewConditions!({ ...before, tab: 'another' }, code)).toBeUndefined();
    view.rerender(app(otherPerson));
    await settle();
    await openSide('b', `?v=1&${T2}`);
    await waitFor(() => { expect(offOf(MAIN_PANE)).toBeNull(); });
    const asked = { ...before, tab: main.tab };
    let written = true;
    act(() => { written = pickHandle.applyConditions!(asked, code); });
    expect([pickHandle.previewConditions!(asked, code), written, parseQuery(main.sides[0].screen.query, []).global.from]).toEqual([undefined, false, '2026-08-01T00:00:00']);
  });

  it('does nothing when another person signs in before Undo', async () => {
    const view = await startAt(`/mars/a?v=1&${T1}`);
    await openSide('b', `?v=1&${T2}`);
    await waitFor(() => { expect(offOf(MAIN_PANE)).toBeNull(); });
    applyFrom(MAIN_PANE);
    await settle();

    const undoButton = screen.getByRole('button', { name: '실행 취소' });
    const props = Object.entries(undoButton).find(([key]) => key.startsWith('__reactProps'))![1] as { onClick: (event: object) => void };
    view.rerender(app(otherPerson));
    await settle();
    await act(async () => { props.onClick({ currentTarget: undoButton, preventDefault() {}, stopPropagation() {} }); });
    await settle();

    view.rerender(app());
    await settle();
    expect(parseQuery(main.sides[0].screen.query, []).global.from).toBe('2026-09-01T00:00:00');
  });

  it('refuses a same-turn retryScope on the source with unchanged address before React commits (C2)', async () => {
    await startAt(`/mars/scoped?v=1&scopeId=MEM&${T1}`);
    await openSide('b', `?v=1&${T2}`);
    await waitFor(() => { expect(offOf(MAIN_PANE)).toBeNull(); });

    let resolveRetry!: (verdict: { status: 'valid'; grantedRooms: string[] }) => void;
    validateScopeImpl = () => new Promise(resolve => { resolveRetry = resolve; });
    const idxBefore = (window.history.state as { apIdx: number }).apIdx;
    let written = true;
    act(() => {
      host.retryScope();
      written = pickHandle.applyConditions!({ owner, tab: main.tab, pane: MAIN_PANE }, code);
    });
    expect(written).toBe(false);
    expect((window.history.state as { apIdx: number }).apIdx).toBe(idxBefore);
    expect(parseQuery(main.sides[0].screen.query, []).global.from).toBe('2026-08-01T00:00:00');
    expect(document.querySelector('[data-toast-item]')).toHaveTextContent('이 칸의 조건이 확인되지 않았습니다');
    expect(document.body.textContent).not.toContain('적용했습니다');
    resolveRetry({ status: 'valid', grantedRooms: [] });
  });

  it('refuses a held confirmation when source Scope becomes invalid before or during discard (C2)', async () => {
    const DirtySide = () => {
      useUnsavedGuard(true, { leaves: 'address' });
      return <PlatformPage><p>dirty-side</p></PlatformPage>;
    };
    const dirtyRegistry = createRegistry({
      spaces: [testSpace({ homeMenuId: 'scoped' })],
      groups: [{ id: groupId('g'), label: { ko: '그룹', en: 'G' }, icon: House, space: spaceId('mars') }],
      menus: [
        entry('scoped', { primary: true, requiresScope: true }),
        entry('b', { component: DirtySide as unknown as React.LazyExoticComponent<ComponentType<{ params: Record<string, string> }>> }),
      ],
    });
    window.history.replaceState(null, '', `/mars/scoped?v=1&scopeId=MEM&${T1}`);
    render(
      <StrictMode>
        <I18nProvider>
          <PlatformProvider adapter={testAdapter({ session: () => session, validateScope: id => validateScopeImpl(id) })} registry={dirtyRegistry} mainTabs>
            <Probe />
            <AppShell>
              <HandleProbe />
              <RouteOutlet />
            </AppShell>
          </PlatformProvider>
        </I18nProvider>
      </StrictMode>,
    );
    await screen.findAllByRole('heading', { level: 1 });
    await settle();
    await openSide('b', `?v=1&scopeId=MEM&${T2}`);
    await waitFor(() => { expect(offOf(MAIN_PANE)).toBeNull(); });

    const idxBefore = (window.history.state as { apIdx: number }).apIdx;
    expect(applyFrom(MAIN_PANE)).toBe(false);
    const leaveBtn = await screen.findByRole('button', { name: '변경 버리고 이동' });

    let resolveRetry!: (verdict: { status: 'valid'; grantedRooms: string[] }) => void;
    validateScopeImpl = () => new Promise(resolve => { resolveRetry = resolve; });
    act(() => { host.retryScope(); });
    fireEvent.click(leaveBtn);
    await settle();

    expect((window.history.state as { apIdx: number }).apIdx).toBe(idxBefore);
    expect(parseQuery(main.sides[0].screen.query, []).global.from).toBe('2026-08-01T00:00:00');
    expect(document.querySelector('[data-toast-item]')).toHaveTextContent('조건을 적용하지 못했습니다.');
    expect(document.body.textContent).not.toContain('적용했습니다');
    resolveRetry({ status: 'valid', grantedRooms: [] });
  });

  it('skips a receiver whose Registry permission was revoked during a held confirmation under the same adapter and session (C2)', async () => {
    const DirtyC = () => {
      useUnsavedGuard(true, { leaves: 'address' });
      return <PlatformPage><p>dirty-c</p></PlatformPage>;
    };
    const makeRegistry = (bPermission: 'platform:view' | 'console:access') => createRegistry({
      spaces: [testSpace({ homeMenuId: 'a' })],
      groups: [{ id: groupId('g'), label: { ko: '그룹', en: 'G' }, icon: House, space: spaceId('mars') }],
      menus: [
        entry('a', { primary: true }),
        entry('b', { permission: bPermission }),
        entry('c', { component: DirtyC as unknown as React.LazyExoticComponent<ComponentType<{ params: Record<string, string> }>> }),
      ],
    });
    const sameAdapter = testAdapter({ session: () => session, validateScope: id => validateScopeImpl(id) });
    const renderWith = (reg: ReturnType<typeof makeRegistry>) => (
      <StrictMode>
        <I18nProvider>
          <PlatformProvider adapter={sameAdapter} registry={reg} mainTabs>
            <Probe />
            <AppShell>
              <HandleProbe />
              <RouteOutlet />
            </AppShell>
          </PlatformProvider>
        </I18nProvider>
      </StrictMode>
    );
    window.history.replaceState(null, '', `/mars/a?v=1&${T1}`);
    const view = render(renderWith(makeRegistry('platform:view')));
    await screen.findAllByRole('heading', { level: 1 });
    await settle();
    await act(async () => {
      main.activate('t-reg-perm', `/mars/a?v=1&${T1}`, [
        { id: 's1', screen: { menuId: 'b', params: {}, query: `?v=1&${T2}` } },
        { id: 's2', screen: { menuId: 'c', params: {}, query: `?v=1&${T2}` } },
      ]);
    });
    await settle();
    await settle();
    await waitFor(() => { expect(offOf(MAIN_PANE)).toBeNull(); });

    const idxBefore = (window.history.state as { apIdx: number }).apIdx;
    const bBefore = main.sides[0]!.screen;
    expect(applyFrom(MAIN_PANE)).toBe(false);
    const leaveBtn = await screen.findByRole('button', { name: '변경 버리고 이동' });

    view.rerender(renderWith(makeRegistry('console:access')));
    await settle();
    fireEvent.click(leaveBtn);
    await settle();

    expect((window.history.state as { apIdx: number }).apIdx).toBe(idxBefore + 1);
    expect(main.sides[0]!.screen).toEqual(bBefore);
    expect(parseQuery(main.sides[1]!.screen.query, []).global.from).toBe('2026-09-01T00:00:00');
    const notice = document.querySelector('[data-toast-item]');
    expect(notice).toHaveTextContent('메뉴 a 조건(기간)을 메뉴 c에 적용했습니다. 권한이 없는 화면에는 적용하지 못했습니다');
    expect(notice?.textContent).not.toContain('메뉴 b');
  });

  it('refuses a held Apply when the source pane is unmounted and remounted at the same id and address during the question (C2)', async () => {
    const DirtyMain = () => {
      useUnsavedGuard(true, { leaves: 'address' });
      return <PlatformPage><p>dirty-main</p></PlatformPage>;
    };
    const makeRegistry = (bBoard: boolean) => createRegistry({
      spaces: [testSpace({ homeMenuId: 'a' })],
      groups: [{ id: groupId('g'), label: { ko: '그룹', en: 'G' }, icon: House, space: spaceId('mars') }],
      menus: [
        entry('a', { primary: true, component: DirtyMain as unknown as React.LazyExoticComponent<ComponentType<{ params: Record<string, string> }>> }),
        entry('b', { features: { export: false, savedView: false, annotate: false, compare: false, board: bBoard } }),
      ],
    });
    const sameAdapter = testAdapter({ session: () => session, validateScope: id => validateScopeImpl(id) });
    const renderWith = (reg: ReturnType<typeof makeRegistry>) => (
      <StrictMode>
        <I18nProvider>
          <PlatformProvider adapter={sameAdapter} registry={reg} mainTabs>
            <Probe />
            <AppShell>
              <HandleProbe />
              <RouteOutlet />
            </AppShell>
          </PlatformProvider>
        </I18nProvider>
      </StrictMode>
    );
    window.history.replaceState(null, '', `/mars/a?v=1&${T2}`);
    const view = render(renderWith(makeRegistry(true)));
    await screen.findAllByRole('heading', { level: 1 });
    await settle();
    await openSide('b', `?v=1&${T1}`);
    const sideId = main.sides[0]!.id;
    await waitFor(() => { expect(offOf(sideId)).toBeNull(); });

    const idxBefore = (window.history.state as { apIdx: number }).apIdx;
    const mainUrlBefore = host.appliedUrl;
    expect(applyFrom(sideId)).toBe(false);
    const leaveBtn = await screen.findByRole('button', { name: '변경 버리고 이동' });

    view.rerender(renderWith(makeRegistry(false)));
    await settle();
    view.rerender(renderWith(makeRegistry(true)));
    await settle();
    await settle();
    expect(main.sides[0]!.id).toBe(sideId);

    fireEvent.click(leaveBtn);
    await settle();

    expect((window.history.state as { apIdx: number }).apIdx).toBe(idxBefore);
    expect(host.appliedUrl).toBe(mainUrlBefore);
    expect(document.querySelector('[data-toast-item]')).toHaveTextContent('조건을 적용하지 못했습니다.');
    expect(document.body.textContent).not.toContain('적용했습니다');
  });

  it('completes a legal held Apply when the source Scope is rechecked and valid again (C2)', async () => {
    const DirtySide = () => {
      useUnsavedGuard(true, { leaves: 'address' });
      return <PlatformPage><p>dirty-side</p></PlatformPage>;
    };
    const dirtyRegistry = createRegistry({
      spaces: [testSpace({ homeMenuId: 'scoped' })],
      groups: [{ id: groupId('g'), label: { ko: '그룹', en: 'G' }, icon: House, space: spaceId('mars') }],
      menus: [
        entry('scoped', { primary: true, requiresScope: true }),
        entry('b', { component: DirtySide as unknown as React.LazyExoticComponent<ComponentType<{ params: Record<string, string> }>> }),
      ],
    });
    window.history.replaceState(null, '', `/mars/scoped?v=1&scopeId=MEM&${T1}`);
    render(
      <StrictMode>
        <I18nProvider>
          <PlatformProvider adapter={testAdapter({ session: () => session, validateScope: id => validateScopeImpl(id) })} registry={dirtyRegistry} mainTabs>
            <Probe />
            <AppShell>
              <HandleProbe />
              <RouteOutlet />
            </AppShell>
          </PlatformProvider>
        </I18nProvider>
      </StrictMode>,
    );
    await screen.findAllByRole('heading', { level: 1 });
    await settle();
    await openSide('b', `?v=1&scopeId=MEM&${T2}`);
    await waitFor(() => { expect(offOf(MAIN_PANE)).toBeNull(); });

    const idxBefore = (window.history.state as { apIdx: number }).apIdx;
    expect(applyFrom(MAIN_PANE)).toBe(false);
    const leaveBtn = await screen.findByRole('button', { name: '변경 버리고 이동' });

    let resolveRetry!: (verdict: { status: 'valid'; grantedRooms: string[] }) => void;
    validateScopeImpl = () => new Promise(resolve => { resolveRetry = resolve; });
    act(() => { host.retryScope(); });
    await act(async () => { resolveRetry({ status: 'valid', grantedRooms: [] }); });
    await settle();

    fireEvent.click(leaveBtn);
    await settle();

    expect((window.history.state as { apIdx: number }).apIdx).toBe(idxBefore + 1);
    expect(parseQuery(main.sides[0]!.screen.query, []).global.from).toBe('2026-09-01T00:00:00');
    expect(document.querySelector('[data-toast-item]')).toHaveTextContent('메뉴 scoped 조건(기간)을 메뉴 b에 적용했습니다');
  });

  it('applies from a side screen after closing the first screen, and Back undoes it in one step (#5120)', async () => {
    await startAt(`/mars/a?v=1&${T1}`);
    await act(async () => {
      main.activate('t-close-first', `/mars/a?v=1&${T1}`, [
        { id: 's1', screen: { menuId: 'b', params: {}, query: `?v=1&${T1}` } },
        { id: 's2', screen: { menuId: 'c', params: {}, query: `?v=1&${T2}` } },
      ]);
    });
    await settle();
    await settle();

    act(() => { expect(main.closeFirst('s1')).toBe(true); });
    await settle();
    expect(main.first).toBe('s1');
    expect(host.route?.menu.id).toBe('b');
    expect(main.sides.map(one => one.id)).toEqual(['s2']);

    await waitFor(() => { expect(offOf('s2')).toBeNull(); });
    expect(applyFrom('s2')).toBe(true);
    await settle();
    expect(parseQuery(host.appliedUrl.split('?')[1] ?? '', []).global.from).toBe('2026-08-01T00:00:00');
    expect(document.querySelector('[data-toast-item]')).toHaveTextContent('메뉴 c 조건(기간)을 메뉴 b에 적용했습니다');

    await act(async () => {
      const popped = new Promise(resolve => { window.addEventListener('popstate', resolve, { once: true }); });
      window.history.back();
      await popped;
    });
    await settle();
    expect(main.first).toBe('s1');
    expect(host.route?.menu.id).toBe('b');
    expect(parseQuery(host.appliedUrl.split('?')[1] ?? '', []).global.from).toBe('2026-09-01T00:00:00');
  });

  it('applies and undoes in a tab assembled by «지금 탭 옆에 놓기», and Back steps cleanly through each (#5133)', async () => {
    await startAt(`/mars/a?v=1&${T1}`);
    const firstTab = main.tab;
    await act(async () => { pickHandle.pick({ menuId: 'b', href: `/mars/b?v=1&${T2}`, via: 'sidebar', newTab: true }); });
    const tabStrip = await screen.findByRole('tablist', { name: '열린 탭' });
    await act(async () => { main.activate(firstTab, `/mars/a?v=1&${T1}`); });
    await settle();

    const sourceTab = within(tabStrip).getByRole('tab', { name: /메뉴 b/ });
    fireEvent.contextMenu(sourceTab);
    fireEvent.click(await screen.findByRole('menuitem', { name: '지금 탭 옆에 놓기' }));
    await waitFor(() => { expect(main.sides).toHaveLength(1); });
    await settle();
    expect(main.sides[0]!.screen.menuId).toBe('b');
    expect(parseQuery(main.sides[0]!.screen.query, []).global.from).toBe('2026-08-01T00:00:00');

    await waitFor(() => { expect(offOf(MAIN_PANE)).toBeNull(); });
    expect(applyFrom(MAIN_PANE)).toBe(true);
    await settle();
    expect(parseQuery(main.sides[0]!.screen.query, []).global.from).toBe('2026-09-01T00:00:00');
    expect(document.querySelector('[data-toast-item]')).toHaveTextContent('메뉴 a 조건(기간)을 메뉴 b에 적용했습니다');

    fireEvent.click(screen.getByRole('button', { name: '실행 취소' }));
    await settle();
    expect(parseQuery(main.sides[0]!.screen.query, []).global.from).toBe('2026-08-01T00:00:00');

    const back = () => act(async () => {
      const popped = new Promise(resolve => { window.addEventListener('popstate', resolve, { once: true }); });
      window.history.back();
      await popped;
    });
    await back();
    await settle();
    expect(parseQuery(main.sides[0]!.screen.query, []).global.from).toBe('2026-09-01T00:00:00');
    await back();
    await settle();
    expect(parseQuery(main.sides[0]!.screen.query, []).global.from).toBe('2026-08-01T00:00:00');
    await back();
    await settle();
    expect(main.sides).toHaveLength(0);
  });
});
