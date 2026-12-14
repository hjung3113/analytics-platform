// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { webcrypto } from 'node:crypto';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { stubCompactTableGeometry } from '@ap/components/testing';
import { PlatformDataTableStateCollection } from '../PlatformDataTableStateCollection';

// Lead-approved case table, independent of the manifest and the example implementation.
const EXPECTED_IDS = [
  'ready', 'initial-loading', 'refreshing-with-rows', 'refresh-failed-after-rows',
  'withholding-same-scope', 'withholding-changed-scope', 'withholding-revealed',
  'empty', 'filtered-empty', 'error', 'timeout', 'forbidden', 'too_large',
  'active-row', 'selected-row', 'selected-hover-focus', 'pinned-selected-hover',
  'muted-row', 'muted-active-or-selected', 'highlighted-row',
  'page-selection-partial', 'all-results-selected', 'all-results-excluded',
  'grid-focus', 'grid-selected-focus', 'grid-adjacent-selection',
  'sort-ascending', 'sort-descending', 'filter-applied',
  'size-small', 'size-normal', 'size-large', 'group-expanded', 'group-collapsed-with-selection',
] as const;

it('exposes every approved state as a runnable card', () => {
  const { container } = render(<PlatformDataTableStateCollection />);
  const runnable = [...container.querySelectorAll('[data-state-card]')]
    .filter(card => card.querySelector('button'))
    .map(card => card.getAttribute('data-state-card'));
  expect(EXPECTED_IDS.filter(id => !runnable.includes(id)), 'missing runnable state IDs').toEqual([]);
  expect(runnable.slice().sort(), 'runnable cards without exactly one approved DOM check').toEqual([...EXPECTED_IDS].sort());
});

let restoreGeometry: () => void;
beforeEach(() => {
  restoreGeometry = stubCompactTableGeometry(800);
  vi.stubGlobal('crypto', webcrypto);
});
afterEach(() => {
  cleanup();
  restoreGeometry();
  vi.unstubAllGlobals();
});

type ExpectedId = typeof EXPECTED_IDS[number];
type Sample = ReturnType<typeof within>;
const button = (sample: Sample, name: string | RegExp) => sample.getByRole('button', { name });
const checkbox = (sample: Sample, id: string) => sample.getByRole('checkbox', { name: `선택 ${id}` });
const headCheckbox = (sample: Sample) => sample.getByRole('checkbox', { name: /현재 페이지 전체 선택|필터 결과 전체 선택 해제/ });
const row = (sample: Sample, name: string) => sample.getByRole('row', { name: new RegExp(name) });
const table = (sample: Sample) => sample.getByRole('table');
const count = (sample: Sample) => sample.getByTestId('selected-count');
const marker = (cell: HTMLElement) => cell.querySelector(':scope > .bg-border-selected[aria-hidden="true"]');

async function launch(id: ExpectedId, container: HTMLElement) {
  const card = container.querySelector<HTMLElement>(`[data-state-card="${id}"]`)!;
  fireEvent.click(button(within(card), '예시 열기'));
  return within(card.querySelector<HTMLElement>('[data-state-sample]')!);
}

async function choose(sample: Sample, menu: RegExp, value: string) {
  fireEvent.keyDown(button(sample, menu), { key: 'Enter' });
  fireEvent.click(await screen.findByRole('menuitemradio', { name: value }));
}

async function filter(sample: Sample, text: string) {
  fireEvent.click(button(sample, '이름 필터'));
  fireEvent.change(await screen.findByRole('textbox', { name: '값' }), { target: { value: text } });
  fireEvent.click(await screen.findByRole('button', { name: '적용' }));
}

async function pendingRefresh(sample: Sample) {
  await sample.findByText('Alpha');
  fireEvent.click(button(sample, '다시 읽기'));
  expect(await sample.findByText('같은 조건으로 갱신 중')).toBeVisible();
  expect(table(sample)).toHaveAttribute('aria-busy', 'true');
  expect(sample.getByText('Alpha')).toBeVisible();
  expect(sample.getByText(/3건/)).toBeVisible();
}

async function startHold(sample: Sample) {
  await sample.findByText('Alpha');
  const before: HTMLElement = table(sample);
  const header = sample.getByRole('columnheader', { name: '이름' });
  const width = header.style.width;
  const body = sample.getAllByRole('rowgroup')[1]!;
  const measured = 420;
  const rect = body.getBoundingClientRect();
  vi.spyOn(body, 'getBoundingClientRect').mockReturnValue({ ...rect, height: measured, bottom: rect.top + measured });
  fireEvent.click(checkbox(sample, 'r1'));
  expect(count(sample)).toHaveTextContent('1행 선택');
  fireEvent.click(button(sample, '다시 읽기'));
  const held = before.querySelector<HTMLElement>('[data-table-held-body]');
  expect(held?.style.height).toBe(`${measured}px`);
  expect(table(sample)).toBe(before);
  expect(sample.getByRole('columnheader', { name: '이름' })).toBe(header);
  expect(header.style.width).toBe(width);
}

async function selectAll(sample: Sample) {
  await sample.findByText('Alpha');
  fireEvent.click(headCheckbox(sample));
  fireEvent.click(await sample.findByRole('button', { name: '필터 결과 전체 12행 선택' }));
  expect(headCheckbox(sample)).toBeChecked();
  expect(count(sample)).toHaveTextContent('전체 12행 선택');
}

async function navigateGrid(sample: Sample) {
  const alpha = await sample.findByRole('gridcell', { name: 'Alpha' });
  const beta = sample.getByRole('gridcell', { name: 'Beta' });
  expect(alpha).toHaveAttribute('tabindex', '0');
  await act(async () => { alpha.focus(); });
  return { alpha, beta };
}

const key = (node: HTMLElement, key: string, extra: KeyboardEventInit = {}) => fireEvent.keyDown(node, { key, ...extra });

async function sort(sample: Sample, direction: 'ascending' | 'descending', order: string[]) {
  await sample.findByText('Alpha');
  const header = sample.getByRole('columnheader', { name: '수량' });
  const trigger = button(sample, '수량');
  fireEvent.click(trigger);
  if (header.getAttribute('aria-sort') !== direction) fireEvent.click(trigger);
  expect(header).toHaveAttribute('aria-sort', direction);
  expect([...table(sample).querySelectorAll('[data-row-id] [data-column="name"]')].map(node => node.textContent)).toEqual(order);
}

async function size(sample: Sample, value: string, label: string, minHeight: string) {
  await sample.findByText('Alpha');
  await choose(sample, /^표 크기/, label);
  await waitFor(() => expect(sample.getByRole('region', { name: '설비 표' })).toHaveAttribute('data-table-size', value));
  expect(sample.getByRole('region', { name: '설비 표' }).style.getPropertyValue('--ap-table-row-h')).toBe(minHeight);
  const minHeightClass = value === 'normal' ? 'min-h-8' : 'min-h-(--ap-table-row-h)';
  expect(sample.getByRole('columnheader', { name: '이름' })).toHaveClass('t-table-header', minHeightClass, 'pointer-coarse:min-h-11');
  expect(sample.getByRole('cell', { name: 'Alpha' })).toHaveClass('t-body', minHeightClass, 'pointer-coarse:min-h-11');
}

async function expandGroup(sample: Sample) {
  await sample.findByText('Alpha');
  await choose(sample, /^그룹/, '라인');
  expect(await sample.findByRole('button', { name: 'A 그룹 접기' })).toHaveAttribute('aria-expanded', 'true');
  expect(sample.getByText('Alpha')).toBeVisible();
  expect(table(sample)).toHaveAttribute('aria-rowcount', '-1');
}

function expectSelected(sample: Sample, id: string, name: string) {
  expect(checkbox(sample, id)).toBeChecked();
  expect(row(sample, name)).toHaveAttribute('aria-selected', 'true');
}

const checks: Record<ExpectedId, (sample: Sample) => void | Promise<void>> = {
  ready: async sample => {
    expect(await sample.findByRole('cell', { name: 'Alpha' })).toBeVisible();
    expect(sample.getAllByRole('columnheader')).toHaveLength(2);
    expect(sample.getAllByRole('row')).toHaveLength(4);
    expect(table(sample)).toHaveAttribute('aria-rowcount', '4');
    expect(sample.getByText(/3건/)).toBeVisible();
  },
  'initial-loading': sample => {
    expect(table(sample)).toHaveAttribute('aria-busy', 'true');
    expect(sample.getByRole('columnheader', { name: '이름' })).toBeVisible();
    expect(table(sample).querySelector('.animate-pulse')).toBeInTheDocument();
    expect(sample.queryByText('Alpha')).toBeNull();
  },
  'refreshing-with-rows': pendingRefresh,
  'refresh-failed-after-rows': async sample => {
    await pendingRefresh(sample);
    fireEvent.click(button(sample, '오류로 완료'));
    expect(await sample.findByText('데이터를 불러오지 못했습니다')).toBeVisible();
    expect(sample.queryByText('Alpha')).toBeNull();
    expect(sample.queryByText(/0건/)).toBeNull();
    expect(await sample.findByRole('button', { name: '다시 시도' })).toBeEnabled();
  },
  'withholding-same-scope': async sample => {
    await startHold(sample);
    expect(table(sample)).toHaveAttribute('aria-busy', 'true');
    expect(table(sample)).toHaveAttribute('aria-rowcount', '-1');
    expect(headCheckbox(sample)).toBeDisabled();
    expect(button(sample, /^내보내기/)).toHaveAttribute('aria-disabled', 'true');
    expect(button(sample, /^복사/)).toHaveAttribute('aria-disabled', 'true');
    expect(sample.queryByText('Alpha')).toBeNull();
    expect(sample.queryByText(/\d건/)).toBeNull();
    expect(sample.queryByTestId('selected-count')).toBeNull();
  },
  'withholding-changed-scope': async sample => {
    await startHold(sample);
    fireEvent.click(button(sample, '조회 조건 변경'));
    expect(table(sample).querySelector('[data-table-held-body]')).toBeNull();
    expect(table(sample)).toHaveAttribute('aria-busy', 'true');
    expect(sample.getByRole('columnheader', { name: '이름' })).toBeVisible();
    expect(sample.queryByText('Alpha')).toBeNull();
  },
  'withholding-revealed': async sample => {
    await startHold(sample);
    fireEvent.click(button(sample, '새 행 표시'));
    expect(await sample.findByText('Epsilon')).toBeVisible();
    expect(sample.queryByText('Alpha')).toBeNull();
    expect(table(sample)).toHaveAttribute('aria-busy', 'false');
    expect(table(sample).querySelector('[data-table-held-body]')).toBeNull();
  },
  empty: async sample => {
    expect(await sample.findByText('조건에 맞는 결과가 없습니다')).toBeVisible();
    expect(sample.getByText(/결과가 0건입니다/)).toBeVisible();
    expect(sample.queryByRole('button', { name: '조건 초기화' })).toBeNull();
  },
  'filtered-empty': async sample => {
    await sample.findByText('Alpha');
    await filter(sample, 'Delta');
    expect(await sample.findByText('조건에 맞는 결과가 없습니다')).toBeVisible();
    fireEvent.click(button(sample, '조건 초기화'));
    expect(await sample.findByText('Alpha')).toBeVisible();
    expect(sample.queryByText('조건에 맞는 결과가 없습니다')).toBeNull();
  },
  error: async sample => {
    expect(await sample.findByText('데이터를 불러오지 못했습니다')).toBeVisible();
    fireEvent.click(button(sample, '다시 시도'));
    expect(await sample.findByText('Alpha')).toBeVisible();
    expect(sample.queryByRole('alert')).toBeNull();
  },
  timeout: async sample => {
    expect(await sample.findByText('조회 시간이 초과되었습니다')).toBeVisible();
    expect(sample.getByText(/기간을 줄이거나/)).toBeVisible();
    expect(button(sample, '다시 시도')).toBeEnabled();
  },
  forbidden: async sample => {
    expect(await sample.findByText('이 Scope에 접근 권한이 없습니다')).toBeVisible();
    expect(sample.getByText(/관리자에게 요청하세요/)).toBeVisible();
    expect(sample.queryByRole('button', { name: '다시 시도' })).toBeNull();
  },
  too_large: async sample => {
    expect(await sample.findByText('조회 범위가 너무 큽니다')).toBeVisible();
    expect(sample.getByText(/조회 조건을 좁혀/)).toBeVisible();
    expect(sample.queryByRole('button', { name: '다시 시도' })).toBeNull();
  },
  'active-row': async sample => {
    await sample.findByText('Alpha');
    expect(row(sample, 'Alpha')).toHaveAttribute('aria-current', 'true');
    expect(row(sample, 'Alpha').querySelector('[data-active-row-marker]')).toBeInTheDocument();
    expect(checkbox(sample, 'r1')).not.toBeChecked();
  },
  'selected-row': async sample => {
    await sample.findByText('Beta');
    fireEvent.click(checkbox(sample, 'r2'));
    expectSelected(sample, 'r2', 'Beta');
    expect(row(sample, 'Beta')).not.toHaveAttribute('aria-current');
    expect(row(sample, 'Alpha')).toHaveAttribute('aria-current', 'true');
  },
  'selected-hover-focus': async sample => {
    await sample.findByText('Beta');
    const box = checkbox(sample, 'r2');
    fireEvent.click(box);
    await act(async () => { box.focus(); });
    fireEvent.mouseEnter(row(sample, 'Beta'));
    expectSelected(sample, 'r2', 'Beta');
    expect(box).toHaveFocus();
    expect(box.querySelector('svg')).toBeInTheDocument();
  },
  'pinned-selected-hover': async sample => {
    await sample.findByText('Beta');
    fireEvent.click(checkbox(sample, 'r2'));
    const beta = row(sample, 'Beta');
    expectSelected(sample, 'r2', 'Beta');
    expect(beta.querySelector('[data-column="name"]')).toHaveStyle({ position: 'sticky' });
    expect(beta.querySelector('[data-column="quantity"]')).not.toHaveStyle({ position: 'sticky' });
    expect(beta.querySelector('[data-column="_action"]')).toHaveStyle({ position: 'sticky' });
    expect(within(beta).getByRole('button', { name: 'Beta 열기' })).toBeVisible();
  },
  'muted-row': async sample => {
    await sample.findByText('Beta');
    expect(row(sample, 'Beta')).toHaveAttribute('data-muted', 'true');
    expect(sample.getByRole('cell', { name: 'Beta' })).toHaveClass('text-text-muted');
    expect(sample.getByRole('cell', { name: 'Gamma' })).not.toHaveClass('text-text-muted');
  },
  'muted-active-or-selected': async sample => {
    await sample.findByText('Beta');
    expect(sample.getByRole('cell', { name: 'Alpha' })).toHaveClass('text-text-secondary');
    fireEvent.click(checkbox(sample, 'r2'));
    expectSelected(sample, 'r2', 'Beta');
    expect(sample.getByRole('cell', { name: 'Beta' })).toHaveClass('group-aria-selected:text-text-secondary');
  },
  'highlighted-row': async sample => {
    await sample.findByText('Beta');
    const cell = () => within(row(sample, 'Beta')).getByRole('cell', { name: 'Beta' });
    expect(cell()).toHaveClass('from-accent-primary');
    expect(within(row(sample, 'Beta')).getByText('분석 선택에 포함')).toBeInTheDocument();
    fireEvent.click(checkbox(sample, 'r2'));
    expectSelected(sample, 'r2', 'Beta');
    expect(cell()).not.toHaveClass('from-accent-primary');
  },
  'page-selection-partial': async sample => {
    await sample.findByText('Alpha');
    fireEvent.click(checkbox(sample, 'r1'));
    expect(headCheckbox(sample)).toBePartiallyChecked();
    expect(count(sample)).toHaveTextContent('1행 선택');
    expect(sample.queryByRole('button', { name: /필터 결과 전체 .* 선택/ })).toBeNull();
  },
  'all-results-selected': selectAll,
  'all-results-excluded': async sample => {
    await selectAll(sample);
    fireEvent.click(checkbox(sample, 'r2'));
    expect(headCheckbox(sample)).toBePartiallyChecked();
    expect(row(sample, 'Beta')).toHaveAttribute('aria-selected', 'false');
    expect(count(sample)).toHaveTextContent('전체 12행 중 1행 제외');
  },
  'grid-focus': async sample => {
    const { alpha, beta } = await navigateGrid(sample);
    key(alpha, 'ArrowDown');
    expect(beta).toHaveFocus();
    expect(beta).toHaveAttribute('tabindex', '0');
    expect(beta).toHaveAttribute('aria-selected', 'false');
  },
  'grid-selected-focus': async sample => {
    const { alpha } = await navigateGrid(sample);
    key(alpha, 'Enter');
    expect(alpha).toHaveFocus();
    expect(alpha).toHaveAttribute('aria-selected', 'true');
    expect(marker(alpha)).toBeInTheDocument();
  },
  'grid-adjacent-selection': async sample => {
    const { alpha, beta } = await navigateGrid(sample);
    key(alpha, 'Enter');
    key(alpha, 'ArrowDown');
    key(beta, 'Enter', { shiftKey: true });
    for (const cell of [alpha, beta]) {
      expect(cell).toHaveAttribute('aria-selected', 'true');
      expect(marker(cell)).toBeInTheDocument();
    }
    expect(beta).toHaveFocus();
  },
  'sort-ascending': sample => sort(sample, 'ascending', ['Beta', 'Alpha', 'Gamma']),
  'sort-descending': sample => sort(sample, 'descending', ['Gamma', 'Alpha', 'Beta']),
  'filter-applied': async sample => {
    await sample.findByText('Alpha');
    await filter(sample, 'Beta');
    expect(await sample.findByRole('cell', { name: 'Beta' })).toBeVisible();
    expect(button(sample, /이름.*Beta/)).toBeVisible();
    expect(sample.queryByRole('cell', { name: 'Alpha' })).toBeNull();
    expect(sample.getByText(/1건/)).toBeVisible();
  },
  'size-small': sample => size(sample, 'small', '작게', '28px'),
  'size-normal': sample => size(sample, 'normal', '보통', '32px'),
  'size-large': sample => size(sample, 'large', '크게', '40px'),
  'group-expanded': expandGroup,
  'group-collapsed-with-selection': async sample => {
    await expandGroup(sample);
    fireEvent.click(checkbox(sample, 'r1'));
    fireEvent.click(button(sample, 'A 그룹 접기'));
    expect(button(sample, 'A 그룹 펼치기')).toHaveAttribute('aria-expanded', 'false');
    expect(sample.queryByText('Alpha')).toBeNull();
    expect(sample.getByText('Gamma')).toBeVisible();
    expect(sample.getByTestId('selected-collapsed-note')).toHaveTextContent('접힌 그룹의 1행 포함');
  },
};

it.each(EXPECTED_IDS)('reaches %s and exposes its DOM semantics', async id => {
  const { container } = render(<PlatformDataTableStateCollection />);
  await checks[id](await launch(id, container));
});

it('reopens size cards with a fresh preference session', async () => {
  const { container } = render(<PlatformDataTableStateCollection />);
  const original = localStorage.getItem('platform:table-size');
  await checks['size-large'](await launch('size-large', container));
  const next = await launch('size-small', container);
  expect(button(next, /^표 크기/)).toHaveTextContent('보통');
  expect(localStorage.getItem('platform:table-size')).toBe(original);
});
