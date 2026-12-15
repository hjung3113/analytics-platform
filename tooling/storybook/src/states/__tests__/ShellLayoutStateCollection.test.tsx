// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { composeStories } from '@storybook/react-vite';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { withPlatform } from '../../platform';
import * as stories from '../ShellLayoutStates.stories';

const { AllStates } = composeStories(stories, { decorators: [withPlatform] });
const managerCanvasWidth = 1140;
const shellSidebarPreferenceKey = 'platform:sidebar-collapsed:v1:storybook-shell-layout:';

beforeEach(() => {
  localStorage.clear();
  vi.stubGlobal('innerWidth', 1440);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function launch(id: string) {
  render(<AllStates />);
  return openSample(id);
}

function openSample(id: string) {
  const card = document.querySelector<HTMLElement>(`[data-state-card="${id}"]`);
  expect(card, `Missing shell layout example: ${id}`).toBeInTheDocument();
  fireEvent.click(within(card!).getByRole('button', { name: '예시 열기' }));
  const sample = card!.querySelector<HTMLElement>('[data-state-sample]');
  expect(sample).toBeInTheDocument();
  return within(sample!);
}

it('launches the active AppShell sidebar and returns focus to the rail on collapse', async () => {
  const sample = launch('app-shell-sidebar');
  const rail = await sample.findByRole('button', { name: '분석', expanded: true });
  const content = sample.getByRole('main');
  const collapse = sample.getByRole('button', { name: '사이드바 접기' });
  collapse.focus();
  fireEvent.click(collapse);
  expect(rail).toHaveFocus();
  expect(rail).toHaveAttribute('aria-expanded', 'false');
  expect(sample.queryByRole('navigation', { name: '주 메뉴' })).not.toBeInTheDocument();
  expect(sample.getByRole('main')).toBe(content);
  fireEvent.click(rail);
  expect(rail).toHaveAttribute('aria-controls', 'platform-sidebar');
  expect(rail).toHaveAttribute('aria-expanded', 'true');
});

it('launches all three existing shell examples', () => {
  const sample = launch('page-list-workbench-shells');
  expect(sample.getByRole('heading', { name: '설비 현황' })).toBeVisible();
  expect(sample.getByRole('heading', { name: '설비 목록' })).toBeVisible();
  expect(sample.getByRole('tablist', { name: '설비 구분' })).toBeVisible();
  expect(sample.getByRole('heading', { name: '알람 분류' })).toBeVisible();
});

it('launches regular AnalysisLayout and restores a collapsed chart with focus', () => {
  launch('analysis-layout-regular');
  const sample = within(screen.getByRole('dialog', { name: 'AnalysisLayout · regular' }));
  const collapse = () => sample.getByRole('button', { name: '가동률 접기' });
  fireEvent.click(collapse());
  expect(sample.queryByRole('region', { name: '가동률' })).not.toBeInTheDocument();
  const chip = sample.getByRole('button', { name: '가동률 펼치기' });
  expect(chip).toHaveFocus();
  fireEvent.click(chip);
  expect(collapse()).toHaveFocus();
  expect(sample.getByRole('region', { name: '가동률' })).toBeVisible();
  expect(screen.queryByRole('group', { name: '접힌 항목' })).not.toBeInTheDocument();
});

it('launches compact AnalysisLayout with its explicit full-span section', () => {
  launch('analysis-layout-compact');
  const sample = within(screen.getByRole('dialog', { name: 'AnalysisLayout · compact' }));
  const full = sample.getByRole('region', { name: '공정 비교' });
  expect(full.parentElement).toHaveClass('col-span-full');
  expect(sample.getByRole('region', { name: '알람' }).parentElement).not.toHaveClass('col-span-full');
});

it('FIX1 C1 resets the collapsed sidebar on reentry', async () => {
  const initial = launch('app-shell-sidebar');
  const rail = await initial.findByRole('button', { name: '분석', expanded: true });
  fireEvent.click(initial.getByRole('button', { name: '사이드바 접기' }));
  expect(rail).toHaveAttribute('aria-expanded', 'false');
  openSample('page-list-workbench-shells');
  const reopened = openSample('app-shell-sidebar');
  expect(reopened.getByRole('button', { name: '분석' })).toHaveAttribute('aria-expanded', 'true');
  expect(reopened.getByRole('navigation', { name: '주 메뉴' })).toBeVisible();
});

it('FIX2 opens the sidebar on a clean launch at the 1140px Manager Canvas width', async () => {
  vi.stubGlobal('innerWidth', managerCanvasWidth);
  const sample = launch('app-shell-sidebar');
  const rail = await sample.findByRole('button', { name: '분석' });
  expect(rail).toHaveAttribute('aria-expanded', 'true');
  expect(rail).toHaveAttribute('aria-controls', 'platform-sidebar');
  expect(sample.getByRole('navigation', { name: '주 메뉴' })).toBeVisible();
  expect(sample.getByRole('button', { name: '사이드바 접기' })).toBeVisible();
});

it('FIX2 reopens the sidebar after collapsing and switching cards at 1140px', async () => {
  vi.stubGlobal('innerWidth', managerCanvasWidth);
  const initial = launch('app-shell-sidebar');
  const rail = await initial.findByRole('button', { name: '분석', expanded: true });
  fireEvent.click(initial.getByRole('button', { name: '사이드바 접기' }));
  expect(rail).toHaveAttribute('aria-expanded', 'false');
  expect(initial.queryByRole('navigation', { name: '주 메뉴' })).not.toBeInTheDocument();
  expect(localStorage.getItem(shellSidebarPreferenceKey)).toBe('true');

  openSample('page-list-workbench-shells');
  const reopened = openSample('app-shell-sidebar');
  const reopenedRail = await reopened.findByRole('button', { name: '분석' });
  expect(reopenedRail, 'The rail should be expanded on reentry').toHaveAttribute('aria-expanded', 'true');
  expect(reopenedRail).toHaveAttribute('aria-controls', 'platform-sidebar');
  expect(reopened.getByRole('navigation', { name: '주 메뉴' })).toBeVisible();
  expect(reopened.getByRole('button', { name: '사이드바 접기' })).toBeVisible();
  expect(localStorage.getItem(shellSidebarPreferenceKey)).toBe('false');
});

const analysisDialog = (density: 'regular' | 'compact') =>
  within(screen.getByRole('dialog', { name: `AnalysisLayout · ${density}` }));

function leaveAnalysisCollapsed(density: 'regular' | 'compact') {
  const sample = analysisDialog(density);
  fireEvent.click(sample.getByRole('button', { name: '960px' }));
  fireEvent.click(sample.getByRole('button', { name: '가동률 접기' }));
  expect(sample.getByRole('button', { name: '가동률 펼치기' })).toBeVisible();
  fireEvent.click(sample.getByRole('button', { name: '예시 닫기' }));
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
}

function expectFreshAnalysis(density: 'regular' | 'compact', width: string, regions: readonly string[]) {
  openSample(`analysis-layout-${density}`);
  const sample = analysisDialog(density);
  expect(sample.getByRole('button', { name: width })).toHaveAttribute('aria-pressed', 'true');
  expect(sample.queryByRole('group', { name: '접힌 항목' })).not.toBeInTheDocument();
  expect(sample.getAllByRole('region')).toHaveLength(regions.length);
  for (const name of regions) expect(sample.getByRole('region', { name })).toBeVisible();
}

const regularRegions = ['가동 요약', '가동률', '사이클타임', '알람', '설비별 분해'];
const compactRegions = [...regularRegions, '공정 비교'];

it.each([['compact', '639px', compactRegions], ['regular', '959px', regularRegions]] as const)(
  'FIX1 C1 starts %s expanded after leaving regular collapsed', (density, width, regions) => {
    const ordinaryKey = 'platform:analysis-collapsed:v1:sb:storybook:other-story-section';
    const ordinaryLegacyKey = 'platform:analysis-collapsed:storybook';
    launch('analysis-layout-regular');
    leaveAnalysisCollapsed('regular');
    localStorage.setItem(ordinaryKey, 'true');
    localStorage.setItem(ordinaryLegacyKey, '["other-story-section"]');
    expectFreshAnalysis(density, width, regions);
    if (density === 'compact') {
      leaveAnalysisCollapsed('compact');
      expectFreshAnalysis(density, width, regions);
    }
    expect(localStorage.getItem(ordinaryKey)).toBe('true');
    expect(localStorage.getItem(ordinaryLegacyKey)).toBe('["other-story-section"]');
  },
);

it('FIX1 C2 keeps the width selection visible when focus moves away', () => {
  launch('analysis-layout-regular');
  const sample = analysisDialog('regular');
  const initial = sample.getByRole('button', { name: '959px' });
  const selected = sample.getByRole('button', { name: '960px' });
  fireEvent.click(selected);
  const close = sample.getByRole('button', { name: '예시 닫기' });
  close.focus();
  expect(close).toHaveFocus();
  expect(initial).toHaveAttribute('aria-pressed', 'false');
  expect(selected).toHaveAttribute('aria-pressed', 'true');
  expect(selected).toHaveClass('aria-pressed:border-border-selected', 'aria-pressed:bg-surface-row-selected');
});

it('FIX1 C1 pre-clears the authorized legacy sidebar key before AppShell reads preferences', async () => {
  const legacyKey = 'platform:sidebar-collapsed';
  const paletteKey = 'platform:sidebar-collapsed:v1:storybook-palette:';
  const ordinaryKey = 'platform:sidebar-collapsed:v1:sb:';
  localStorage.setItem(legacyKey, '1');
  localStorage.setItem(shellSidebarPreferenceKey, 'true');
  localStorage.setItem(paletteKey, 'true');
  localStorage.setItem(ordinaryKey, 'true');

  const getItem = Storage.prototype.getItem;
  const legacyAtScopedRead: (string | null)[] = [];
  const reads = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(function (this: Storage, key) {
    if (key === shellSidebarPreferenceKey) legacyAtScopedRead.push(getItem.call(this, legacyKey));
    return getItem.call(this, key);
  });
  try {
    const sample = launch('app-shell-sidebar');
    const rail = await sample.findByRole('button', { name: '분석' });
    expect(reads).toHaveBeenCalledWith(shellSidebarPreferenceKey);
    expect(legacyAtScopedRead[0]).toBeNull();
    expect(rail).toHaveAttribute('aria-expanded', 'true');
    expect(localStorage.getItem(legacyKey)).toBeNull();
    expect(localStorage.getItem(paletteKey)).toBe('true');
    expect(localStorage.getItem(ordinaryKey)).toBe('true');
  } finally {
    reads.mockRestore();
  }
});
