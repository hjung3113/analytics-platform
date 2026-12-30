import { lazy, StrictMode, Suspense, useEffect, useRef, useState } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { groupId, spaceId, type MenuMeta } from '@ap/contracts';
import { House } from 'lucide-react';
import { PlatformPage, useFocusContextEditor } from '@ap/components';
import { createRegistry, I18nProvider, PlatformLink, PlatformProvider, usePlatform } from '@ap/kernel';
import { createFakeSavedViewStore, memoryStorage, noContext, testAdapter, testSavedView, testSession, testSpace } from '@ap/kernel/testing';
import { GlobalContextBar } from '../GlobalContextBar';
import { ScreenOutlet } from '../../routing/RouteOutlet';

const group = groupId('overview');
const registry = createRegistry({
  spaces: [testSpace()],
  groups: [{ id: group, label: { ko: '개요', en: 'Overview' }, icon: House, space: spaceId('mars') }],
  menus: [{
    id: 'home', group, primary: true, label: { ko: '홈', en: 'Home' }, description: { ko: '', en: '' }, path: '/',
    icon: House, permission: 'platform:view', requiresScope: false, context: { ...noContext, time: 'apply', condition: 'apply' },
    pageType: 'overview', features: { export: false, savedView: false, annotate: false, compare: false }, pageKeys: ['view', 'returnTo'],
    conditionPresets: [{ id: 'org', label: { ko: '조직 기준', en: 'By organization' }, axes: ['team'] }, { id: 'eqp', label: { ko: '설비 기준', en: 'By equipment' }, axes: ['maker'] }],
    conditionPreset: { key: 'view', default: 'org' },
  }],
});

const equipmentAxes = [{ id: 'team', label: { ko: '팀', en: 'Team' }, membershipHistory: false }, { id: 'maker', label: { ko: '제조사', en: 'Maker' }, membershipHistory: false }];

const longValue = 'LongValueThatNeedsTruncation';
let laneWidth: number;
const bar = () => screen.getByRole('region', { name: '전역 Context' });
const period = () => within(bar()).getByRole('button', { name: /^기간 / });

type SummaryItem = { key: string; label: string; value: string };
let setPageSummary: (items: SummaryItem[]) => void = () => {};
/** `focusInserted` focuses that overflow item from a passive effect once it first appears, as a fast Tab could before React replays refs. */
function LinePage({ summary, focusInserted }: { summary: SummaryItem[]; focusInserted?: string }) {
  const [items, update] = useState(summary);
  setPageSummary = update;
  const focused = useRef(false);
  useEffect(() => {
    if (!focusInserted || focused.current) return;
    const item = document.querySelector<HTMLElement>(`[role="dialog"] [aria-label="${focusInserted}"]`);
    if (!item) return;
    focused.current = true;
    item.focus();
  }, [items, focusInserted]);
  return <PlatformPage contextExtension={<input aria-label="집계 단위 입력" />} queryBarExtension={{ appliedPageSummary: items }}>
    <p>본문</p>
  </PlatformPage>;
}

function mount({ returnTo, condition, savedViews, scopeId, pageSummary = [{ key: 'grain', label: '집계 단위', value: '시간' }], focusInserted, strict = false }: {
  returnTo?: string;
  condition?: Record<string, string[]>;
  savedViews?: ReturnType<typeof createFakeSavedViewStore>;
  scopeId?: string;
  pageSummary?: SummaryItem[];
  focusInserted?: string;
  strict?: boolean;
} = {}) {
  let url = `/?v=1&from=2026-09-25T09:00:00&to=2026-09-26T09:00:00&ppid=${longValue}`;
  if (condition) url += `&equipmentGroup=${encodeURIComponent(JSON.stringify(condition))}`;
  if (scopeId) url += `&scopeId=${encodeURIComponent(scopeId)}`;
  window.history.replaceState(null, '', returnTo ? `${url}&returnTo=${encodeURIComponent(returnTo)}` : url);
  const session = returnTo || scopeId ? testSession(['platform:view']) : undefined;
  const app = <I18nProvider><PlatformProvider registry={registry} savedViews={savedViews} slots={{ contextBar: <GlobalContextBar /> }}
    equipmentAxes={equipmentAxes}
    adapter={testAdapter(session ? { session: () => session, listEquipmentFacts: async () => ({ version: '1', items: [
      { equipmentId: 'E1', room: 'PHOTO', axes: { team: ['T1'] } },
      { equipmentId: 'E2', room: 'PHOTO', axes: { team: ['T2'] } },
    ] }) } : {})}>
    <LinePage summary={pageSummary} focusInserted={focusInserted} />
  </PlatformProvider></I18nProvider>;
  return render(strict ? <StrictMode>{app}</StrictMode> : app);
}

beforeEach(() => {
  laneWidth = 2000;
  vi.stubGlobal('localStorage', memoryStorage());
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    let width = 0;
    if (this.hasAttribute('data-context-chip-lane')) width = laneWidth;
    if (this.parentElement?.hasAttribute('data-context-chip-measure')) width = this.textContent?.startsWith('+') ? 30 : 100;
    return { width, height: 32, x: 0, y: 0, top: 0, left: 0, right: width, bottom: 32, toJSON() {} };
  });
});

it.each(['floating', 'pinned'])('keeps the %s live editor open and focused after one preset push, preserving carried axes', async mode => {
  const condition = { team: ['T1'], maker: ['A'] };
  mount({ condition });
  const user = userEvent.setup();
  const push = vi.spyOn(window.history, 'pushState');
  const line = within(bar());
  await user.click(line.getByRole('button', { name: '조건 묶음 조직 기준' }));
  let editor = screen.getByRole('dialog', { name: '전역 Context' });
  if (mode === 'pinned') {
    await user.click(within(editor).getByRole('button', { name: '편집기 고정' }));
    editor = screen.getByRole('button', { name: '편집기 고정 해제' }).closest<HTMLElement>('[data-context-editor-pinned]')!;
  }
  const presets = within(editor).getByRole('radiogroup', { name: '조건 묶음' });
  const organization = within(presets).getByRole('radio', { name: '조직 기준' });
  const equipment = within(presets).getByRole('radio', { name: '설비 기준' });
  expect(organization).toBeChecked();
  organization.focus();
  await user.keyboard('{ArrowRight}');
  expect(push).toHaveBeenCalledTimes(1);
  const params = new URLSearchParams(location.search);
  expect(params.get('view')).toBe('eqp');
  expect(JSON.parse(params.get('equipmentGroup')!)).toEqual(condition);
  expect(equipment).toHaveFocus();
  expect(equipment).toBeChecked();
  expect(editor).toBeVisible();
  expect(line.getByRole('button', { name: '조건 묶음 설비 기준' })).toBeVisible();
  expect(line.getByRole('button', { name: /^팀 T1.*설비 기준/ })).toBeVisible();
});

it('puts the live Context pin and period control in one row on both surfaces', async () => {
  mount();
  const user = userEvent.setup();
  await user.click(period());
  const floating = within(screen.getByRole('dialog', { name: '전역 Context' }));
  const pin = floating.getByRole('button', { name: '편집기 고정' });
  expect(pin.closest('.grid')).toContainElement(floating.getByRole('button', { name: /^기간/ }));
  const floatingRow = pin.parentElement?.parentElement;
  expect(floatingRow).toHaveClass('grid-cols-[minmax(0,1fr)_auto]');
  expect(floatingRow?.firstElementChild).toContainElement(floating.getByRole('button', { name: /^기간/ }));
  expect(floatingRow?.lastElementChild).toBe(pin.parentElement);
  await user.click(pin);
  const unpin = screen.getByRole('button', { name: '편집기 고정 해제' });
  const pinned = within(unpin.closest<HTMLElement>('[data-context-editor-pinned]')!);
  expect(unpin.closest('.grid')).toContainElement(pinned.getByRole('button', { name: /^기간/ }));
  const pinnedRow = unpin.parentElement?.parentElement;
  expect(pinnedRow).toHaveClass('grid-cols-[minmax(0,1fr)_auto]');
  expect(pinnedRow?.firstElementChild).toContainElement(pinned.getByRole('button', { name: /^기간/ }));
  expect(pinnedRow?.lastElementChild).toBe(unpin.parentElement);
});

it('closes the focused period popover on the first Escape while hovering the live pin', async () => {
  mount();
  const user = userEvent.setup();
  await user.click(period());
  const editor = screen.getByRole('dialog', { name: '전역 Context' });
  await user.click(within(editor).getByRole('button', { name: '편집기 고정' }));
  const unpin = screen.getByRole('button', { name: '편집기 고정 해제' });
  const pinned = within(unpin.closest<HTMLElement>('[data-context-editor-pinned]')!);
  const periodTrigger = pinned.getByRole('button', { name: /^기간/ });
  await user.click(periodTrigger);
  const periodEditor = await screen.findByRole('dialog', { name: '기간' });
  const start = within(periodEditor).getByLabelText('시작일');
  await user.click(start);
  await user.hover(unpin);
  const hoverTooltip = document.querySelector('[role="tooltip"]');
  expect(start).toHaveFocus();

  await user.keyboard('{Escape}');

  expect(periodEditor).not.toBeInTheDocument();
  await waitFor(() => expect(periodTrigger).toHaveFocus());
  expect(unpin).toBeVisible();
  expect(unpin).toHaveAttribute('title', '편집기 고정 해제');
  expect(hoverTooltip).toBeNull();
});

it('closes the pinned live editor on the first Escape with its focused pin tooltip visible', async () => {
  mount();
  const user = userEvent.setup();
  const opener = period();
  act(() => { opener.focus(); });
  await user.keyboard('{Enter}');
  const editor = await screen.findByRole('dialog', { name: '전역 Context' });
  const pin = within(editor).getByRole('button', { name: '편집기 고정' });
  act(() => { pin.focus(); });
  await user.keyboard('{Enter}');
  const unpin = screen.getByRole('button', { name: '편집기 고정 해제' });
  expect(unpin).toHaveFocus();
  await user.tab({ shift: true });
  await user.tab();
  expect(unpin).toHaveFocus();
  expect(screen.getByRole('tooltip')).toHaveTextContent('편집기 고정 해제');

  await user.keyboard('{Escape}');

  expect(unpin).not.toBeInTheDocument();
  expect(opener).toHaveFocus();
});

it('announces only the excluded axis when a saved custom group is selected', async () => {
  const savedViews = createFakeSavedViewStore([
    testSavedView({ id: 'g1', kind: 'custom-group', name: 'Photo set', savedScopeId: 'MEM', target: { fixed: ['E1'] } }),
  ]);
  mount({ condition: { customGroup: ['g1'], team: ['T1'] }, savedViews, scopeId: 'MEM' });
  await within(bar()).findByRole('button', { name: '커스텀 조회 그룹 Photo set' });
  const user = userEvent.setup();
  await user.click(period());
  const editor = screen.getByRole('dialog', { name: '전역 Context' });
  await user.click(within(editor).getByRole('radio', { name: '설비 기준' }));
  expect(within(editor).getByRole('status')).toHaveTextContent('조건 묶음: 설비 기준. 1개 조건은 이 보기에서 미적용입니다.');
});

it('operates the owned target dialog and returns focus to its trigger on Escape', async () => {
  mount({ scopeId: 'MEM' });
  const user = userEvent.setup();
  await user.click(period());
  const editor = screen.getByRole('dialog', { name: '전역 Context' });
  const target = within(editor).getByRole('button', { name: '대상 전체' });
  const id = target.getAttribute('aria-controls');
  await user.click(target);
  const dialog = await screen.findByRole('dialog', { name: '대상' });
  expect(id).toBeTruthy();
  expect(dialog).toHaveAttribute('id', id);
  const search = within(dialog).getByRole('textbox');
  await waitFor(() => expect(search).toBeEnabled());
  await user.type(search, 'E1');
  expect(search).toHaveValue('E1');
  await user.keyboard('{Escape}');
  await waitFor(() => expect(target).toHaveFocus());
  expect(editor).toBeVisible();
  await user.click(target);
  expect(await screen.findByRole('dialog', { name: '대상' })).toHaveAttribute('id', id);
});

it.each([2000, 140])('uses the saved custom-group label at lane width %d and keeps its ID in the URL', async width => {
  laneWidth = width;
  const condition = { customGroup: ['g1'] };
  const savedViews = createFakeSavedViewStore([
    testSavedView({ id: 'g1', kind: 'custom-group', name: 'Photo set', savedScopeId: 'MEM', target: { fixed: ['E1'] } }),
  ]);
  mount({ condition, savedViews, scopeId: 'MEM' });
  let surface = bar();
  const more = within(surface).queryByRole('button', { name: /^조건 \d+개 더 보기$/ });
  if (more) {
    fireEvent.click(more);
    surface = await screen.findByRole('dialog', { name: '나머지 조건' });
  }
  expect(await within(surface).findByRole('button', { name: '커스텀 조회 그룹 Photo set' })).toBeVisible();
  expect(JSON.parse(new URLSearchParams(location.search).get('equipmentGroup')!)).toEqual(condition);
});

it('shows the stored ID as a fallback for an unresolved custom group', async () => {
  const savedViews = createFakeSavedViewStore();
  mount({ condition: { customGroup: ['missing-group'] }, savedViews, scopeId: 'MEM' });
  expect(within(bar()).getByRole('button', { name: '커스텀 조회 그룹 missing-group' })).toBeVisible();
  fireEvent.click(period());
  const editor = await screen.findByRole('dialog', { name: '전역 Context' });
  expect(await within(editor).findByRole('button', { name: /missing-group · 없는 그룹/ })).toBeVisible();
  expect(within(bar()).getByRole('button', { name: '커스텀 조회 그룹 missing-group' })).toBeVisible();
});

it('updates the target chip in one push and keeps the live editor open after target Apply', async () => {
  mount({ scopeId: 'MEM' });
  const user = userEvent.setup();
  await user.click(period());
  const editor = screen.getByRole('dialog', { name: '전역 Context' });
  await user.click(within(editor).getByRole('button', { name: '대상 전체' }));
  const target = await screen.findByRole('dialog', { name: '대상' });
  await within(target).findByRole('table');
  await user.click(within(target).getByRole('button', { name: /^팀 2개/ }));
  await user.click(within(target).getByRole('button', { name: 'T1만 선택' }));
  const push = vi.spyOn(window.history, 'pushState');
  await user.click(await within(target).findByRole('button', { name: '조건 적용 · 1대' }));
  expect(push).toHaveBeenCalledOnce();
  expect(within(bar()).getByRole('button', { name: '팀 T1' })).toBeVisible();
  expect(editor).toBeVisible();
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it('shows the applied query, preset and page chips on one line with share and reset in the actions popover', async () => {
  mount();
  expect(await screen.findByText('본문')).toBeVisible();
  expect(bar().querySelectorAll('[data-workspace-query-row]')).toHaveLength(1);
  expect(period()).toHaveAttribute('aria-expanded', 'false');
  expect(within(bar()).getByRole('button', { name: '조건 묶음 조직 기준' })).toBeVisible();
  const page = within(bar()).getByRole('button', { name: '집계 단위 시간' });
  expect(screen.queryByRole('textbox', { name: '집계 단위 입력' })).toBeNull();
  fireEvent.click(page);
  expect(await screen.findByRole('textbox', { name: '집계 단위 입력' })).toBeVisible();
  fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
  await waitFor(() => expect(page).toHaveFocus());
  fireEvent.click(within(bar()).getByRole('button', { name: '조회 조건 동작' }));
  expect(await screen.findByRole('button', { name: '현재 조건 공유' })).toBeVisible();
  expect(screen.getByRole('button', { name: '조건 초기화' })).toBeVisible();
});

it('applies a period edit immediately in one navigation and refreshes the chip', async () => {
  mount();
  const push = vi.spyOn(window.history, 'pushState');
  fireEvent.click(period());
  const editor = await screen.findByRole('dialog', { name: '전역 Context' });
  fireEvent.click(within(editor).getByRole('button', { name: /^기간:/ }));
  const range = await screen.findByRole('dialog', { name: '기간' });
  fireEvent.change(range.querySelector('input[type="date"]')!, { target: { value: '2026-09-24' } });
  fireEvent.click(within(range).getByRole('button', { name: '적용' }));
  expect(push).toHaveBeenCalledTimes(1);
  expect(new URLSearchParams(location.search).get('from')).toContain('2026-09-24');
  expect(period()).toHaveAccessibleName(/09-24/);
});

it('folds chips by measured width and exposes the full value in the overflow', async () => {
  laneWidth = 140;
  mount();
  expect(period()).toBeVisible();
  expect(within(bar()).queryByRole('button', { name: new RegExp(longValue) })).toBeNull();
  const more = within(bar()).getByRole('button', { name: /^조건 \d+개 더 보기$/ });
  fireEvent.click(more);
  const carried = await screen.findByRole('button', { name: new RegExp(longValue) });
  expect(carried).toHaveAttribute('title', expect.stringContaining(longValue));
  fireEvent.click(carried);
  expect(await screen.findByRole('dialog', { name: '전역 Context' })).toBeVisible();
  fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
  await waitFor(() => expect(more).toHaveFocus());
});

it('keeps the period dialog open for Apply after a pointer click on a preset', async () => {
  mount();
  const user = userEvent.setup();
  await user.click(period());
  const editor = screen.getByRole('dialog', { name: '전역 Context' });
  await user.click(within(editor).getByRole('button', { name: /^기간:/ }));
  const range = screen.getByRole('dialog', { name: /^기간$/ });
  await user.click(within(range).getByRole('button', { name: '최근 7일' }));
  const apply = within(screen.getByRole('dialog', { name: /^기간$/ })).getByRole('button', { name: '적용' });
  expect(apply).toBeEnabled();
  expect(new URLSearchParams(location.search).get('from')).toBe('2026-09-25T09:00:00');
  await user.click(apply);
  expect(new URLSearchParams(location.search).get('from')).toBe('2026-09-20T00:00:00');
});

it('keeps the return row first with the live editor closed or pinned', async () => {
  mount({ returnTo: '/mars/home?v=1' });
  const body = document.querySelector('[data-platform-page-body]')!;
  const row = body.querySelector('[data-return-row]');
  expect(row).toBeInTheDocument();
  expect(body.firstElementChild).toBe(row);
  fireEvent.click(period());
  fireEvent.click(await screen.findByRole('button', { name: '편집기 고정' }));
  const pinned = body.querySelector<HTMLElement>('[data-context-editor-pinned]');
  expect(pinned).toBeInTheDocument();
  expect(body.firstElementChild).toBe(row);
  expect(row!.nextElementSibling).toContainElement(pinned);
});

it('returns keyboard focus from overflow to its trigger while the live editor stays pinned', async () => {
  laneWidth = 140;
  mount();
  const user = userEvent.setup();
  const more = within(bar()).getByText(/^\+\d+$/, { selector: 'button' });
  await user.click(period());
  await user.click(await screen.findByRole('button', { name: '편집기 고정' }));
  const pinned = screen.getByRole('button', { name: '편집기 고정 해제' });
  more.focus();
  await user.keyboard('{Enter}');
  expect(await screen.findByRole('dialog', { name: '나머지 조건' })).toBeVisible();
  await user.keyboard('{Escape}');
  await waitFor(() => expect(more).toHaveFocus());
  expect(pinned).toBeVisible();
});

it('names the keyboard-operated overflow by the number of hidden conditions', async () => {
  laneWidth = 140;
  mount();
  const user = userEvent.setup();
  const more = within(bar()).getByRole('button', { name: '조건 3개 더 보기' });
  expect(more).toHaveTextContent('+3');
  expect(more).toHaveAttribute('aria-expanded', 'false');
  more.focus();
  await user.keyboard('{Enter}');
  expect(more).toHaveAttribute('aria-expanded', 'true');
  await user.keyboard('{Escape}');
  expect(more).toHaveAttribute('aria-expanded', 'false');
  expect(more).toHaveAccessibleName('조건 3개 더 보기');
});

it('clears the applied target chip from context actions while preserving Scope', async () => {
  mount({ condition: { team: ['T1'] }, scopeId: 'MEM' });
  const chip = within(bar()).getByRole('button', { name: '팀 T1' });
  expect(chip).toBeVisible();
  fireEvent.click(within(bar()).getByRole('button', { name: '조회 조건 동작' }));
  fireEvent.click(await screen.findByRole('button', { name: '조건 초기화' }));
  const params = new URLSearchParams(location.search);
  expect(params.has('equipmentGroup')).toBe(false);
  expect(params.get('scopeId')).toBe('MEM');
  expect(chip).not.toBeInTheDocument();
});

it('operates the split-button menu by keyboard and returns focus to context actions', async () => {
  mount();
  const user = userEvent.setup();
  const actions = within(bar()).getByRole('button', { name: '조회 조건 동작' });
  actions.focus();
  await user.keyboard('{Enter}');
  const popover = await screen.findByRole('dialog', { name: '조회 조건 동작' });
  const choose = within(popover).getByRole('button', { name: '링크 복사 방식 선택' });
  await user.tab();
  expect(choose).toHaveFocus();
  await user.keyboard('{Enter}');
  const menu = screen.getByRole('menu');
  expect(within(menu).getByRole('menuitem', { name: '메뉴 주소 복사' })).toBeVisible();
  await user.keyboard('{Escape}');
  await waitFor(() => expect(choose).toHaveFocus());
  await user.keyboard('{Escape}');
  await waitFor(() => expect(actions).toHaveFocus());
});

it('moves focus between a chip and overflow when measured fit changes in both directions', () => {
  vi.stubGlobal('ResizeObserver', undefined);
  mount();
  const carried = within(bar()).getByRole('button', { name: new RegExp(longValue) });
  carried.focus();
  laneWidth = 140;
  fireEvent(window, new Event('resize'));
  const more = within(bar()).getByRole('button', { name: '조건 3개 더 보기' });
  expect(more).toHaveFocus();
  fireEvent(window, new Event('resize'));
  expect(more).toHaveFocus();
  laneWidth = 2000;
  fireEvent(window, new Event('resize'));
  expect(more).not.toBeInTheDocument();
  const exposed = within(bar()).getByRole('button', { name: new RegExp(longValue) });
  expect(exposed).toBeVisible();
  expect(exposed).toHaveFocus();
});

it('keeps overflow closed and retains current focus when chips fold again after all fitting', async () => {
  vi.stubGlobal('ResizeObserver', undefined);
  laneWidth = 140;
  mount();
  const user = userEvent.setup();
  const more = within(bar()).getByRole('button', { name: '조건 3개 더 보기' });
  more.focus();
  await user.keyboard('{Enter}');
  expect(await screen.findByRole('dialog', { name: '나머지 조건' })).toBeVisible();

  laneWidth = 2000;
  fireEvent(window, new Event('resize'));
  expect(more).not.toBeInTheDocument();
  expect(screen.queryByRole('dialog', { name: '나머지 조건' })).not.toBeInTheDocument();
  const actions = within(bar()).getByRole('button', { name: '조회 조건 동작' });
  actions.focus();

  laneWidth = 140;
  fireEvent(window, new Event('resize'));
  expect(within(bar()).getByRole('button', { name: '조건 3개 더 보기' })).toHaveAttribute('aria-expanded', 'false');
  expect(actions).toHaveFocus();
});

// #3587: where focus goes when fewer live conditions change what +n holds. The three query chips and each page chip are
// 100px and +n 30px, so a 430px lane shows four chips and +n, and a 500px lane shows all five of five.
describe('focus when fewer live conditions fold the row', () => {
  const values = (letters: string) => [...letters].map(value => ({ key: value, label: '설비', value }));
  const more = () => within(bar()).queryByRole('button', { name: /^조건 \d+개 더 보기$/ });
  const visible = (name: string) => within(bar()).getByRole('button', { name });
  it.each([
    { focus: '+n', lane: 430, from: 'ABC', to: 'A', left: null, target: () => within(bar()).getByRole('button', { name: /^페이지/ }) },
    { focus: '+n', lane: 500, from: 'ABC', to: 'BC', left: null, target: () => visible('설비 C') },
    { focus: '+n', lane: 430, from: 'ABC', to: 'AB', left: '+1', target: () => more()! },
    { focus: 'B', lane: 430, from: 'ABC', to: 'A', left: null, target: () => within(bar()).getByRole('button', { name: /^페이지/ }) },
    { focus: 'C', lane: 500, from: 'ABC', to: 'BC', left: null, target: () => visible('설비 C') },
    { focus: 'B', lane: 500, from: 'ABC', to: 'AC', left: null, target: () => visible('설비 C') },
    { focus: 'B', lane: 430, from: 'ABC', to: 'AC', left: '+1', target: () => more()! },
    { focus: 'C', lane: 430, from: 'ABCD', to: 'ABC', left: '+2', target: () => screen.getByRole('button', { name: '설비 C' }) },
    { focus: 'B', lane: 430, from: 'ABCD', to: 'AXCD', left: '+3', target: () => more()! },
  ])('moves focus from $focus when $from becomes $to in a $lane px lane', async ({ focus, lane, from, to, left, target }) => {
    vi.stubGlobal('ResizeObserver', undefined);
    laneWidth = lane;
    mount({ pageSummary: values(from) });
    const trigger = more()!;
    if (focus === '+n') trigger.focus();
    else {
      await userEvent.click(trigger);
      const list = await screen.findByRole('dialog', { name: '나머지 조건' });
      within(list).getByRole('button', { name: `설비 ${focus}` }).focus();
    }

    act(() => setPageSummary(values(to)));

    expect(more()?.textContent ?? null).toBe(left);
    expect(target()).toHaveFocus();
  });

  // Strict Mode (development) replays the ref of an item a commit inserts after that commit's passive effects. When the item already has
  // focus then, the replay's detach notes it and its reattach must withdraw that note, or the next real item removal is not captured
  // (R4-3587 C5).
  it('moves focus to +n in Strict Mode when the focused item leaves after an inserted item took focus before its ref replay', async () => {
    vi.stubGlobal('ResizeObserver', undefined);
    laneWidth = 430;
    mount({ pageSummary: values('ABCD'), focusInserted: '설비 X', strict: true });
    await userEvent.click(more()!);
    const list = await screen.findByRole('dialog', { name: '나머지 조건' });
    within(list).getByRole('button', { name: '설비 B' }).focus();
    act(() => setPageSummary(values('ABXD')));
    expect(within(list).getByRole('button', { name: '설비 X' })).toHaveFocus();
    within(list).getByRole('button', { name: '설비 D' }).focus();

    act(() => setPageSummary(values('ABX')));

    expect(more()?.textContent).toBe('+2');
    expect(more()).toHaveFocus();
  });

  // Radix Presence unmounts a closed list in a follow-up commit of its own, after the row's last commit: an item removed there must
  // leave no claim on focus for a later count drop.
  it('leaves focus on the page when a list closed outside unmounts in its own commit before fewer conditions remove its item', async () => {
    vi.stubGlobal('ResizeObserver', undefined);
    laneWidth = 430;
    mount({ pageSummary: values('ABC') });
    await userEvent.click(more()!);
    const list = await screen.findByRole('dialog', { name: '나머지 조건' });
    within(list).getByRole('button', { name: '설비 B' }).focus();
    const outside = screen.getByText('본문');
    fireEvent.pointerDown(outside, { button: 0, pointerType: 'mouse' });
    fireEvent.click(outside);
    await waitFor(() => expect(list).not.toBeInTheDocument());
    expect(document.activeElement).toBe(document.body);

    act(() => setPageSummary(values('AC')));

    expect(document.activeElement).toBe(document.body);
  });
});

it('preserves carried values and the independent page extension when Context is unsupported', async () => {
  mountRouteScreens('/mars/local?v=1&ppid=carried');
  expect(screen.queryByRole('region', { name: '전역 Context' })).toBeNull();
  expect(await screen.findByRole('textbox', { name: '독립 페이지 조건' })).toBeVisible();
  expect(new URLSearchParams(location.search).get('ppid')).toBe('carried');
});

it('replaces pinned and open editor state, summary, and recovery across live → apply → live', async () => {
  mountRouteScreens('/mars/home?v=1&from=2026-09-25T09:00:00&to=2026-09-26T09:00:00');
  await screen.findByRole('heading', { name: 'home' });
  fireEvent.click(period());
  fireEvent.click(await screen.findByRole('button', { name: '편집기 고정' }));
  expect(screen.getByRole('button', { name: '편집기 고정 해제' })).toBeVisible();
  fireEvent.click(screen.getByRole('link', { name: 'apply' }));
  expect(await screen.findByRole('heading', { name: 'apply' })).toBeVisible();
  expect(screen.queryByRole('button', { name: '편집기 고정 해제' })).toBeNull();
  expect(screen.queryByRole('button', { name: '페이지 home' })).toBeNull();
  fireEvent.click(screen.getByRole('link', { name: 'next' }));
  expect(await screen.findByRole('button', { name: '페이지 next' })).toBeVisible();
  expect(screen.queryByRole('button', { name: '편집기 고정 해제' })).toBeNull();
  expect(screen.queryByRole('dialog', { name: '전역 Context' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: '조건 열기' }));
  expect(await screen.findByRole('dialog', { name: '기간' })).toBeVisible();
});

function mountRouteScreens(url: string) {
  const component = lazy(async () => ({ default: RouteTestPage }));
  const entry = (id: string, context: MenuMeta['context']) => ({
    id, group, primary: id === 'home', label: { ko: id, en: id }, description: { ko: '', en: '' },
    path: id === 'home' ? '/' : `/${id}`, icon: House, permission: 'platform:view' as const, requiresScope: false,
    pageType: 'overview' as const, pageKeys: [], context, component,
    features: { export: false, savedView: false, annotate: false, compare: false },
  });
  const time = { ...noContext, time: 'apply' } as const;
  const menus = createRegistry({
    spaces: [testSpace()],
    groups: [{ id: group, label: { ko: '개요', en: 'Overview' }, icon: House, space: spaceId('mars') }],
    menus: [entry('home', time), { ...entry('apply', time), query: { mode: 'apply', required: { context: ['time'] } } },
      entry('next', time), entry('local', noContext)],
  });
  window.history.replaceState(null, '', url);
  const session = testSession(['platform:view']);
  render(<I18nProvider><PlatformProvider registry={menus} adapter={testAdapter({ session: () => session })} slots={{ contextBar: <GlobalContextBar /> }}>
    <PlatformLink href="/mars/apply?v=1&amp;from=2026-09-25T09:00:00&amp;to=2026-09-26T09:00:00">apply</PlatformLink>
    <PlatformLink href="/mars/next?v=1&amp;from=2026-09-25T09:00:00&amp;to=2026-09-26T09:00:00">next</PlatformLink>
    <Suspense fallback={null}><ScreenOutlet /></Suspense>
  </PlatformProvider></I18nProvider>);
}

function RouteTestPage() {
  const id = usePlatform().route?.menu.id;
  return <PlatformPage contextExtension={<input aria-label="독립 페이지 조건" />}
    queryBarExtension={id === 'local' ? undefined : { appliedPageSummary: [{ key: 'route', label: '페이지', value: id ?? '' }] }}>
    <RecoveryButton />
  </PlatformPage>;
}

function RecoveryButton() {
  const open = useFocusContextEditor();
  return <button type="button" onClick={open}>조건 열기</button>;
}

const [home] = registry.menus;
const applyRegistry = createRegistry({ spaces: registry.spaces, groups: registry.groups, menus: [{ ...home!, pageType: 'analysis', query: { mode: 'apply' } }] });
it.each([
  { from: 'live', menus: registry },
  { from: 'Apply', menus: applyRegistry },
])('starts the live line closed when the first applied summary replaces a head the person opened on a page mounted as $from (#4615)', async ({ menus }) => {
  const user = userEvent.setup();
  let supply: (items: SummaryItem[]) => void = () => {};
  function LiveFillPage() {
    const [items, setItems] = useState<SummaryItem[]>();
    supply = setItems;
    return <PlatformPage layout="fill" contextExtension={<input aria-label="집계 단위 입력" />} queryBarExtension={{ appliedPageSummary: items }}><p>본문</p></PlatformPage>;
  }
  const adapter = testAdapter();
  window.history.replaceState(null, '', '/?v=1');
  const page = (current: typeof registry) => <I18nProvider><PlatformProvider registry={current} equipmentAxes={equipmentAxes} adapter={adapter} slots={{ contextBar: <GlobalContextBar /> }}>
    <LiveFillPage />
  </PlatformProvider></I18nProvider>;
  const { rerender } = render(page(menus));
  await user.click(screen.getByRole('button', { name: '페이지 머리 펼치기' }));
  expect(screen.getByRole('button', { name: '페이지 머리 접기' })).toHaveFocus();

  rerender(page(registry));
  act(() => supply([{ key: 'grain', label: '집계 단위', value: '시간' }]));
  expect(within(bar()).getByRole('button', { name: /집계 단위 시간/ })).toHaveAttribute('aria-expanded', 'false');
  expect(screen.queryByRole('region', { name: '페이지 조건' })).toBeNull();
});

it('returns focus on Escape and pins the editor in flow outside the sticky header', async () => {
  mount();
  const opener = period();
  opener.focus();
  fireEvent.click(opener);
  const panel = await screen.findByRole('dialog', { name: '전역 Context' });
  fireEvent.keyDown(within(panel).getByRole('button', { name: '편집기 고정' }), { key: 'Escape' });
  await waitFor(() => expect(opener).toHaveFocus());
  fireEvent.click(opener);
  fireEvent.click(await screen.findByRole('button', { name: '편집기 고정' }));
  const pinned = screen.getByRole('button', { name: '편집기 고정 해제' }).closest('[data-context-editor-pinned]');
  expect(pinned).toBeInTheDocument();
  expect(pinned?.closest('[data-page-sticky-header]')).toBeNull();
  fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
  expect(pinned).not.toBeInTheDocument();
  expect(opener).toHaveFocus();
});

for (const strict of [false, true]) it(`moves focus from a chip of a live line that another Scope replaces to the new line's conditions button${strict ? ' in Strict Mode' : ''} (#4819)`, async () => {
  mount({ scopeId: 'S1', strict });
  const old = bar();
  within(old).getByRole('button', { name: '집계 단위 시간' }).focus();
  expect(old).toContainElement(document.activeElement as HTMLElement);
  act(() => {
    window.history.pushState(null, '', window.location.href.replace('scopeId=S1', 'scopeId=S2'));
    window.dispatchEvent(new PopStateEvent('popstate'));
  });
  await waitFor(() => { expect(old.isConnected).toBe(false); });
  expect(within(bar()).getByRole('button', { name: '조회 조건 펼치기' })).toHaveFocus();
});

describe('short period chip on the live line (#5059)', () => {
  const fullValue = '2026-09-25 09:00 ~ 2026-09-26 09:00 (24시간)';
  const shortValue = '09-25 09:00 ~ 09-26 09:00';
  const fullLabel = `기간 ${fullValue}`;
  const shortLabel = `기간 ${shortValue}`;

  function mockPeriodWidths(initialWidth: number) {
    laneWidth = initialWidth;
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      let width = 0;
      if (this.hasAttribute('data-context-chip-lane')) width = laneWidth;
      else if (this.parentElement?.hasAttribute('data-context-chip-measure')) {
        const text = this.textContent ?? '';
        if (text.startsWith('+')) width = 30;
        else if (text.includes('2026-') || text.includes('2025-')) width = 260;
        else if (text.startsWith('기간 ')) width = 160;
        else width = 100;
      }
      return { width, height: 32, x: 0, y: 0, top: 0, left: 0, right: width, bottom: 32, toJSON() {} };
    });
  }

  it('switches between full, short and +n by measured width, keeps full title/name and focus on the same button, and is stable across 1px borders', async () => {
    vi.stubGlobal('ResizeObserver', undefined);
    mockPeriodWidths(290);
    mount();
    const chip = period();
    expect(chip).toHaveTextContent(fullLabel);
    expect(chip).toHaveAttribute('title', fullLabel);
    expect(chip).toHaveAccessibleName(fullLabel);

    chip.focus();
    const check = (width: number, expected: 'full' | 'short' | 'folded') => {
      laneWidth = width;
      fireEvent(window, new Event('resize'));
      if (expected === 'folded') {
        expect(within(bar()).queryByRole('button', { name: fullLabel })).toBeNull();
        expect(within(bar()).getByRole('button', { name: /^조건 \d+개 더 보기$/ })).toBeVisible();
      } else {
        const current = within(bar()).getByRole('button', { name: fullLabel });
        expect(current).toHaveTextContent(expected === 'full' ? fullLabel : shortLabel);
        expect(current).toHaveAttribute('title', fullLabel);
        expect(current).toHaveAccessibleName(fullLabel);
      }
    };

    // Narrower over full/short border, back wider, narrower again: same DOM button keeps focus.
    check(289, 'short');
    expect(within(bar()).getByRole('button', { name: fullLabel })).toBe(chip);
    expect(chip).toHaveFocus();
    check(290, 'full');
    expect(within(bar()).getByRole('button', { name: fullLabel })).toBe(chip);
    expect(chip).toHaveFocus();
    check(289, 'short');
    expect(within(bar()).getByRole('button', { name: fullLabel })).toBe(chip);
    expect(chip).toHaveFocus();

    // Cross short/fold border by 1px in both directions.
    check(190, 'short');
    check(189, 'folded');
    const more = within(bar()).getByRole('button', { name: /^조건 \d+개 더 보기$/ });
    fireEvent.click(more);
    const list = await screen.findByRole('dialog', { name: '나머지 조건' });
    expect(within(list).getByRole('button', { name: fullLabel })).toHaveTextContent(fullValue);
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });

    check(190, 'short');
    check(289, 'short');
    check(290, 'full');
  });

  it('folds a period from another year into +n instead of shortening it', () => {
    vi.stubGlobal('ResizeObserver', undefined);
    mockPeriodWidths(250);
    window.history.replaceState(null, '', '/?v=1&from=2025-09-25T09:00:00&to=2025-09-26T09:00:00');
    render(<I18nProvider><PlatformProvider registry={registry} slots={{ contextBar: <GlobalContextBar /> }}
      equipmentAxes={equipmentAxes} adapter={testAdapter({})}>
      <LinePage summary={[{ key: 'grain', label: '집계 단위', value: '시간' }]} />
    </PlatformProvider></I18nProvider>);
    expect(within(bar()).queryByRole('button', { name: /^기간 / })).toBeNull();
    expect(within(bar()).getByRole('button', { name: /^조건 \d+개 더 보기$/ })).toBeVisible();
  });

  it.each([
    ['of the server year', '2025', '2025-12-31T00:00:00', true],
    ['of the browser year', '2026', '2025-12-31T00:00:00', false],
    ['without a server time', '2025', null, false],
    ['of the browser year without a server time', '2026', null, false],
  ] as const)('takes the current year from the server, not from the browser: a period %s', (_case, year, reference, short) => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-06-15T00:00:00') });
    onTestFinished(() => { vi.useRealTimers(); });
    vi.stubGlobal('ResizeObserver', undefined);
    mockPeriodWidths(250);
    window.history.replaceState(null, '', `/?v=1&from=${year}-09-25T09:00:00&to=${year}-09-26T09:00:00`);
    render(<I18nProvider><PlatformProvider registry={registry} slots={{ contextBar: <GlobalContextBar /> }}
      equipmentAxes={equipmentAxes} adapter={testAdapter({ defaultRangeTo: () => reference })}>
      <LinePage summary={[{ key: 'grain', label: '집계 단위', value: '시간' }]} />
    </PlatformProvider></I18nProvider>);
    expect(within(bar()).queryByRole('button', { name: /^기간 / })?.textContent ?? null).toBe(short ? shortLabel : null);
  });

  it.each([
    ['unsupported', '이 화면에서 미사용'],
    ['reference', '참조만'],
  ] as const)('keeps the %s suffix on the short period text', (timeCap, suffix) => {
    vi.stubGlobal('ResizeObserver', undefined);
    mockPeriodWidths(250);
    const capRegistry = createRegistry({
      spaces: registry.spaces,
      groups: registry.groups,
      menus: [{ ...home!, context: { ...noContext, time: timeCap, condition: 'apply' } }],
    });
    window.history.replaceState(null, '', '/?v=1&from=2026-09-25T09:00:00&to=2026-09-26T09:00:00');
    render(<I18nProvider><PlatformProvider registry={capRegistry} slots={{ contextBar: <GlobalContextBar /> }}
      equipmentAxes={equipmentAxes} adapter={testAdapter({})}>
      <LinePage summary={[{ key: 'grain', label: '집계 단위', value: '시간' }]} />
    </PlatformProvider></I18nProvider>);
    const fullWithSuffix = `${fullLabel} · ${suffix}`;
    const chip = within(bar()).getByRole('button', { name: fullWithSuffix });
    expect(chip).toHaveTextContent(`${shortLabel} · ${suffix}`);
    expect(chip).toHaveAttribute('title', fullWithSuffix);
  });
});
