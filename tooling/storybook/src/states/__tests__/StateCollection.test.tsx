// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { configure, getConfig } from '@testing-library/dom';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { I18nProvider } from '@ap/kernel';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { COMMAND_PALETTE_WORLD, commandPaletteStates, heatmapStates, searchPopupStates } from 'virtual:state-designs';
import { HeatmapStateCollection } from '../HeatmapStateCollection';
import { CommandPaletteStateCollection, SharedSearchPopupCollection } from '../SearchPopupCollections';

await vi.hoisted(async () => { (await import('@ap/components/testing/engines')).mockEchartsCanvas(); });

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class {
    observe() {}
    unobserve() {}
    disconnect() {}
  });
  Element.prototype.scrollIntoView = vi.fn();
  Element.prototype.scrollTo = vi.fn();
  localStorage.clear();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const card = (id: string) => within(document.querySelector<HTMLElement>(`[data-state-card="${id}"]`)!);
const SAMPLE_READY_TIMEOUT_MS = 5_000;
const sampleRoot = (id: string) => document.querySelector<HTMLElement>(`[data-state-card="${id}"] [data-state-sample]`);
async function launch(id: string) {
  // Storybook dispatches reach events without Testing Library's React act wrapper.
  const { eventWrapper } = getConfig();
  configure({ eventWrapper: callback => callback() });
  try {
    const button = card(id).getByText(/^(예시 열기|예시 적용|닫힌 상태 확인)$/);
    const previous = sampleRoot(id);
    const ready = waitFor(() => {
      const current = sampleRoot(id);
      expect(current).not.toBe(previous);
      expect(current?.querySelector('[data-sample-reach]')).toHaveAttribute('data-sample-reach', 'ready');
    }, { timeout: SAMPLE_READY_TIMEOUT_MS });
    button.click();
    await ready;
  } finally {
    configure({ eventWrapper });
  }
}
const paletteInput = () => document.querySelector<HTMLInputElement>('#palette-list')?.parentElement?.querySelector<HTMLInputElement>('input');
const alert = () => screen.findByRole('alertdialog');
const paths = {
  start: COMMAND_PALETTE_WORLD.startAddress,
  equipment: COMMAND_PALETTE_WORLD.menus.find(menu => menu.id === 'equipment-analysis')!.path,
};
const address = () => document.querySelector('[data-preview-path]')?.getAttribute('data-preview-path');
const rendered = (states: Record<string, { reason?: string } | { sample: unknown }>) =>
  Object.entries(states).filter(([, state]) => !('reason' in state)).map(([id]) => id);

async function navigate() {
  await launch('open-filtering');
  const input = await screen.findByRole('combobox', { name: '메뉴 검색' });
  await waitFor(() => expect(input).toHaveValue('설비'));
  await act(async () => { fireEvent.keyDown(input, { key: 'Enter' }); });
  await waitFor(() => expect(address()).toBe(paths.equipment));
}

function paletteSnapshot() {
  const input = paletteInput();
  return {
    address: address(),
    open: !!input,
    query: input?.value,
    active: input?.getAttribute('aria-activedescendant'),
    options: [...document.querySelectorAll('#palette-list [role="option"]')].map(option => option.textContent),
    pending: !!document.querySelector('[role="alertdialog"]'),
  };
}

it('T1 starts guarded leave from the sample address after a different card navigates', async () => {
  render(<CommandPaletteStateCollection />);
  await navigate();
  await launch('leave-guarded');
  expect(await alert()).toHaveTextContent('설비 분석');
  expect(paletteInput()).toHaveValue('설비');
  expect(address()).toBe(paths.start);
});

it.each(rendered(commandPaletteStates))('T2 gives %s the same palette state after navigation', async id => {
  const view = render(<CommandPaletteStateCollection />);
  await launch(id);
  if (id === 'leave-guarded') await alert();
  const fresh = paletteSnapshot();
  view.unmount();
  render(<CommandPaletteStateCollection />);
  await navigate();
  await launch(id);
  if (id === 'leave-guarded') await alert();
  await waitFor(() => expect(paletteSnapshot()).toEqual(fresh));
});

it('T3 keeps the product leave dialog in control of focus, stay, and discard', async () => {
  render(<CommandPaletteStateCollection />);
  await launch('leave-guarded');
  const dialog = await alert();
  const stay = within(dialog).getByRole('button', { name: '머무르기' });
  expect(stay).toHaveFocus();
  const guarded = paletteSnapshot();
  fireEvent.keyDown(window, { key: 'k', metaKey: true });
  expect(paletteSnapshot()).toEqual(guarded);
  fireEvent.click(stay);
  await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
  expect(paletteSnapshot()).toEqual({ ...guarded, pending: false });
  fireEvent.keyDown(paletteInput()!, { key: 'Enter' });
  fireEvent.click(within(await alert()).getByRole('button', { name: '변경 버리고 이동' }));
  await waitFor(() => expect(address()).toBe(paths.equipment));
  expect(paletteInput()).toBeUndefined();
  expect(window.dispatchEvent(new Event('beforeunload', { cancelable: true }))).toBe(true);
  fireEvent.click(await screen.findByRole('button', { name: '표본 닫기' }));
  expect(sampleRoot('leave-guarded')).toBeNull();
});

it('T4 restores selected values after clear, close and rerun', async () => {
  render(<SharedSearchPopupCollection />);
  await launch('open-selected-view');
  fireEvent.click(await screen.findByRole('button', { name: '모두 해제' }));
  fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
  await waitFor(() => expect(screen.queryByRole('listbox')).not.toBeInTheDocument());
  await launch('open-selected-view');
  expect(await screen.findByRole('button', { name: '모두 해제' })).toBeInTheDocument();
  expect(screen.getByRole('region', { name: '선택 3건' })).toHaveTextContent('SYN-A');
});

it('T6 keeps recents and the pending leave request inside the mounted sample', async () => {
  const view = render(<CommandPaletteStateCollection />);
  await navigate();
  expect(Object.keys(localStorage).filter(key => key.startsWith('platform:'))).toEqual([]);
  await launch('leave-guarded');
  await alert();
  expect(window.dispatchEvent(new Event('beforeunload', { cancelable: true }))).toBe(false);
  view.unmount();
  expect(window.dispatchEvent(new Event('beforeunload', { cancelable: true }))).toBe(true);
  expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
});

it('T7 restores the starting address on story revisit', async () => {
  const view = render(<CommandPaletteStateCollection />);
  await navigate();
  view.unmount();
  render(<CommandPaletteStateCollection />);
  await launch('open-filtering');
  expect(address()).toBe(paths.start);
});

it.each([
  { id: 'table-view-initial-unknown', values: { A: '30', B: '90' }, destination: 'A' },
  { id: 'table-view-updated-unknown', values: { A: '30', B: '미측정' }, destination: 'B' },
])('T8 reaches $id with an ordered value update and the original execution target', async ({ id, values, destination }) => {
  render(<I18nProvider><HeatmapStateCollection /></I18nProvider>);
  await launch(id);
  const box = await card(id).findByRole('checkbox', { name: /^선택 SYN · B/ });
  await waitFor(() => expect(box).toBeChecked());
  // A screen reader meets the unit header and, in the row of the checked point, that point and its value.
  expect(within(box.closest('table')!).getByRole('columnheader', { name: '값 (s)' })).toBeInTheDocument();
  for (const name of ['B', values.B]) expect(within(box.closest('tr')!).getByRole('cell', { name })).toBeInTheDocument();
  // The header of the value column says the unit once, no other header does, and the cells under it are bare (#4605).
  const [head = [], ...rows] = [...box.closest('table')!.rows].map(row => [...row.cells].map(cell => cell.textContent));
  const [x, y, value] = ['x', 'y', '값 (s)'].map(name => head.indexOf(name));
  expect(head.filter(name => /값|\(s\)/.test(name))).toEqual(['값 (s)']);
  expect(rows.map(row => [row[x!], row[y!], row[value!]])).toEqual([['A', 'SYN', values.A], ['B', 'SYN', values.B]]);
  fireEvent.click(card(id).getByRole('button', { name: '선택 지점 실행' }));
  expect(card(id).getByText(`마지막 동작: 실행: SYN · ${destination}`)).toBeInTheDocument();
  expect(card(id).queryByRole('button', { name: '표본 값 갱신' })).not.toBeInTheDocument();
});

function searchSnapshot(id: string) {
  const popup = screen.queryByRole('listbox');
  const options = popup ? within(popup).queryAllByRole('option') : [];
  const trigger = sampleRoot(id);
  const active = document.activeElement;
  return {
    trigger: trigger?.textContent,
    popup: popup?.textContent,
    query: active instanceof HTMLInputElement ? active.value : null,
    active: options.find(option => option.id === active?.getAttribute('aria-activedescendant'))?.textContent,
    checked: options.filter(option => option.getAttribute('aria-selected') === 'true').map(option => option.textContent),
  };
}

function heatmapSnapshot(id: string) {
  const root = within(sampleRoot(id)!);
  return {
    title: root.queryByRole('heading')?.textContent,
    canvas: root.queryByRole('img')?.getAttribute('aria-label'),
    table: root.queryByRole('table')?.textContent,
    selected: root.queryAllByRole('checkbox', { checked: true }).map(checkbox => checkbox.getAttribute('aria-label')),
    brush: root.queryByRole('button', { name: '구간 선택' })?.getAttribute('aria-pressed'),
    summary: root.queryByRole('region', { name: '선택 요약' })?.textContent,
  };
}

const repeatCases = [
  ...rendered(commandPaletteStates).map(id => ({ collection: 'palette', id, Component: CommandPaletteStateCollection, snapshot: paletteSnapshot })),
  ...rendered(searchPopupStates).map(id => ({ collection: 'search', id, Component: SharedSearchPopupCollection, snapshot: searchSnapshot })),
  ...rendered(heatmapStates).map(id => ({ collection: 'heatmap', id, Component: HeatmapStateCollection, snapshot: heatmapSnapshot })),
];

it.each(repeatCases)('T5 replays $collection/$id from a fresh sample twice', async ({ id, Component, snapshot }) => {
  render(<I18nProvider><Component /></I18nProvider>);
  await launch(id);
  const firstMount = sampleRoot(id);
  const first = snapshot(id);
  await launch(id);
  expect(firstMount).toBeTruthy();
  expect(firstMount).not.toBeInTheDocument();
  expect(document.querySelectorAll('[data-state-sample]')).toHaveLength(1);
  expect(snapshot(id)).toEqual(first);
});
