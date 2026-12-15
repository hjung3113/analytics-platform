// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { composeStories } from '@storybook/react-vite';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { withPlatform } from '../../platform';
import * as stories from '../ShellLayoutStates.stories';

const { AllStates } = composeStories(stories, { decorators: [withPlatform] });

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
