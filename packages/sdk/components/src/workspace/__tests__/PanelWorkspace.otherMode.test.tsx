// #4493 F2: the user's own panel sizes survive the 화면 맞춤 / 아래로 쌓기 switch. Every step goes through the real radios,
// separators and buttons; `stored` reads the record the workspace wrote.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { I18nProvider } from '@ap/kernel';
import { memoryStorage } from '@ap/kernel/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installResizeObserver } from '../../dock/__tests__/harness';
import { PanelWorkspace, type PanelWorkspaceLayout, type PanelWorkspaceProps } from '../PanelWorkspace';
import type { WorkspaceState } from '../state/types';

const label = (text: string) => ({ ko: text, en: text });
const tabs = (...panels: string[]): PanelWorkspaceLayout => ({ type: 'group', panels, active: panels[0]! });
const split = (dir: 'row' | 'column', ...parts: [number, PanelWorkspaceLayout][]): PanelWorkspaceLayout => (
  { type: 'branch', dir, sizes: parts.map(([size]) => size), children: parts.map(([, child]) => child) });
const panel = (id: string, extra: Partial<PanelWorkspaceProps['panels'][number]> = {}) => (
  { id, title: label(id), render: () => <span>{id}</span>, ...extra });

type Menu = Pick<PanelWorkspaceProps, 'panels' | 'presets' | 'initialPreset' | 'stackPreset' | 'initialMode' | 'awayPanels' | 'removedPanels'>;

/** A Fit preset pair and an authored Stack form, as in a paired menu. */
const paired: Menu = {
  panels: [panel('trend', { primary: true }), panel('summary'), panel('dist'), panel('slow')],
  presets: [
    { id: 'balanced', label: label('기본'), layout: split('row', [60, tabs('trend')], [40, split('column', [38, tabs('summary')], [62, tabs('dist', 'slow')])]) },
    { id: 'focus', label: label('집중'), layout: split('row', [70, tabs('trend')], [30, tabs('summary', 'dist', 'slow')]) },
    { id: 'column', label: label('세로'), layout: split('column', [34, tabs('trend')], [33, split('row', [40, tabs('summary')], [60, tabs('dist')])], [33, tabs('slow')]) },
  ],
  initialPreset: 'balanced', stackPreset: 'column', initialMode: 'fit',
};

/** One declared layout for both modes. */
const unpaired: Menu = {
  panels: [panel('p', { primary: true }), panel('a'), panel('b'), panel('c')],
  presets: [{ id: 'base', label: label('Base'), layout: split('column',
    [60, split('row', [20, tabs('p')], [80, tabs('a', 'b')])], [40, tabs('c')]) }],
  initialPreset: 'base', initialMode: 'fit',
};

const trio: Menu = {
  panels: [panel('a', { primary: true }), panel('b'), panel('c'), panel('d')],
  presets: [{ id: 'base', label: label('Base'), layout: split('column',
    [60, split('row', [20, tabs('a')], [30, tabs('b')], [50, tabs('c')])], [40, tabs('d')]) }],
  initialPreset: 'base', initialMode: 'fit',
};

const sharedRow: Menu = {
  panels: [panel('p', { primary: true }), panel('s', { placement: { row: 'shared' } }), panel('t', { placement: { row: 'shared' } })],
  presets: [{ id: 'base', label: label('Base'), layout: split('column', [60, tabs('p')], [40, split('row', [50, tabs('s')], [50, tabs('t')])]) }],
  initialPreset: 'base',
};

const observer = installResizeObserver();
let storage = memoryStorage();
beforeEach(() => {
  storage = memoryStorage();
  vi.stubGlobal('innerHeight', 700);
  observer.resize(1200, 700);
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const view = (menu: Menu, key: string) => (
  <I18nProvider>
    <PanelWorkspace {...menu} label={label('Workspace')} persistKey="other-mode" persistence={{ key, storage }} />
  </I18nProvider>
);

function mount(menu: Menu, key = 'other-mode') {
  const mounted = render(view(menu, key));
  return { ...mounted, change: (next: Menu) => { mounted.rerender(view(next, key)); } };
}

const workspace = () => document.querySelector('[data-panel-workspace]')!;
const stored = (key = 'other-mode') => {
  act(() => { window.dispatchEvent(new Event('pagehide')); });
  return JSON.parse(storage.getItem(`${key}:v2`)!) as WorkspaceState;
};
async function setMode(mode: 'fit' | 'stack', within_ = document.body) {
  const scope = within(within_);
  const root = () => (within_.matches('[data-panel-workspace]') ? within_ : within_.querySelector('[data-panel-workspace]'))!;
  fireEvent.keyDown(scope.getByRole('button', { name: '높이 방식' }), { key: 'Enter' });
  fireEvent.click(await screen.findByRole('menuitemradio', { name: mode === 'fit' ? '화면 맞춤' : '아래로 쌓기' }));
  await waitFor(() => expect(root().getAttribute('data-workspace-mode')).toBe(mode));
}
const sash = (before: string, after: string, dir: '너비' | '높이' = '너비') => screen.getByRole('separator', { name: `${before} · ${after} 사이 ${dir}` });
const share = (before: string, after: string, dir: '너비' | '높이' = '너비') => Number(sash(before, after, dir).getAttribute('aria-valuenow'));
const press = (element: HTMLElement, key: string, times = 1) => { for (let i = 0; i < times; i++) fireEvent.keyDown(element, { key }); };
const rowSashes = () => [...document.querySelectorAll<HTMLElement>('[data-dock-row-separator]')];
const heights = () => rowSashes().map(element => Number(element.getAttribute('aria-valuenow')));
const radio = (name: string) => screen.getByRole('radio', { name });
const tab = (id: string) => screen.getByRole('tab', { name: id });
const groups = () => [...workspace().querySelectorAll('.dv-groupview')]
  .map(group => [...group.querySelectorAll('[role="tab"]')].map(item => item.textContent));
async function choose(panelId: string, item: string) {
  await userEvent.click(screen.getAllByRole('button', { name: `${panelId} 동작` })[0]!);
  await userEvent.click(await screen.findByRole('menuitem', { name: item }));
}
const hide = async (panelId: string) => {
  await choose(panelId, '숨기기');
  await waitFor(() => expect(document.querySelector(`[data-dock-panel="${panelId}"]`)).toBeNull());
};
const show = async (panelId: string) => {
  await userEvent.click(screen.getByRole('button', { name: /^숨긴 패널/ }));
  await userEvent.click(await screen.findByRole('menuitem', { name: `${panelId} 다시 보기` }));
  await waitFor(() => expect(document.querySelector(`[data-dock-panel="${panelId}"]`)).not.toBeNull());
};
/** Fit 60/40 dragged to 50/50 on the paired menu's root boundary. */
async function halveTrend() {
  await screen.findByRole('tab', { name: 'trend' });
  await waitFor(() => expect(share('trend', 'summary')).toBe(60));
  press(sash('trend', 'summary'), 'ArrowLeft', 2);
  expect(share('trend', 'summary')).toBe(50);
}

describe('paired menu: the user\'s Fit and Stack sizes', () => {
  it.each(['기본', '집중'])('1. a dragged Fit %s boundary comes back with the same preset radio', async (preset) => {
    mount(paired);
    await screen.findByRole('tab', { name: 'trend' });
    if (preset === '집중') fireEvent.click(radio('집중'));
    const before = preset === '집중' ? 70 : 60;
    await waitFor(() => expect(share('trend', 'summary')).toBe(before));
    press(sash('trend', 'summary'), 'ArrowLeft', 2);
    const dragged = share('trend', 'summary');
    await setMode('stack');
    await setMode('fit');
    expect(share('trend', 'summary')).toBe(dragged);
    expect(radio(preset).getAttribute('aria-checked')).toBe('true');
  });

  it('2. a dragged Stack row comes back and the other rows keep theirs', async () => {
    mount({ ...paired, initialMode: 'stack' });
    await screen.findByRole('tab', { name: 'trend' });
    await waitFor(() => expect(rowSashes()).toHaveLength(3));
    press(rowSashes()[0]!, 'ArrowDown', 8);
    const own = heights();
    await setMode('fit');
    await setMode('stack');
    expect(heights()).toEqual(own);
    expect(radio('세로').getAttribute('aria-checked')).toBe('true');
  });

  it('3. a panel hidden while stacked leaves the other Fit sizes alone', async () => {
    mount(paired);
    await halveTrend();
    await setMode('stack');
    await hide('summary');
    await setMode('fit');
    expect(share('trend', 'dist')).toBe(50);
  });

  it('4. hidden in Fit and shown while stacked returns to the user\'s Fit sizes and preset', async () => {
    mount(paired);
    await halveTrend();
    await hide('summary');
    await setMode('stack');
    await show('summary');
    await setMode('fit');
    expect(Number(screen.getByRole('separator', { name: /^trend · .+ 사이 너비$/ }).getAttribute('aria-valuenow'))).toBe(50);
    expect(radio('기본').getAttribute('aria-checked')).toBe('true');
    // Where Fit's own 다시 보기 puts it: with the panels beside the primary, not over the primary.
    expect(groups()).toEqual([['trend'], ['dist', 'slow', 'summary']]);
  });

  it('5. the Fit sizes survive a remount between the switches', async () => {
    const first = mount(paired);
    await halveTrend();
    await setMode('stack');
    first.unmount();
    mount(paired);
    await screen.findByRole('tab', { name: 'trend' });
    await setMode('fit');
    expect(share('trend', 'summary')).toBe(50);
  });

  it('9. a panel that leaves while stacked returns to its Fit place and share', async () => {
    const mounted = mount(paired);
    await halveTrend();
    const own = share('summary', 'dist', '높이');
    await setMode('stack');
    mounted.change({ ...paired, panels: paired.panels.filter(item => item.id !== 'summary'), awayPanels: ['summary'] });
    await waitFor(() => expect(screen.queryByRole('tab', { name: 'summary' })).toBeNull());
    await setMode('fit');
    mounted.change(paired);
    await screen.findByRole('tab', { name: 'summary' });
    expect(share('trend', 'summary')).toBe(50);
    expect(share('summary', 'dist', '높이')).toBe(own);
  });

  it('18. a panel moved in an earlier Fit visit and shown while stacked keeps the dragged Fit width', async () => {
    mount(paired);
    await screen.findByRole('tab', { name: 'trend' });
    await choose('summary', 'dist 묶음으로 옮기기');
    await hide('summary');
    const trendWidth = () => screen.getByRole('separator', { name: /^trend · .+ 사이 너비$/ });
    const before = Number(trendWidth().getAttribute('aria-valuenow'));
    press(trendWidth(), 'ArrowRight');
    const own = Number(trendWidth().getAttribute('aria-valuenow'));
    expect(own).not.toBe(before);
    await setMode('stack');
    await show('summary');
    await setMode('fit');
    expect(trendWidth().getAttribute('aria-valuenow')).toBe(String(own));
  });

  it.each(['기본 배치', '세로'])('6. %s while stacked brings back the declared Fit', async (name) => {
    mount(paired);
    await halveTrend();
    await setMode('stack');
    // 세로 is already checked while stacked, so it is chosen again after another preset.
    if (name === '세로') fireEvent.click(radio('집중'));
    fireEvent.click(name === '세로' ? radio('세로') : screen.getByRole('button', { name }));
    await setMode('fit');
    expect(share('trend', 'summary')).toBe(60);
  });

  it('14. a maximized panel stays maximized through a switch and restores to the user\'s sizes', async () => {
    mount(paired);
    await halveTrend();
    await setMode('stack');
    await userEvent.click(screen.getAllByRole('button', { name: 'trend 최대화' })[0]!);
    await setMode('fit');
    expect(document.querySelector('[data-dock-panel="summary"]')!.getAttribute('data-dock-visible')).toBe('false');
    await userEvent.click(screen.getByRole('button', { name: '원래 크기로' }));
    await waitFor(() => expect(document.querySelector('[data-dock-panel="summary"]')!.getAttribute('data-dock-visible')).toBe('true'));
    expect(share('trend', 'summary')).toBe(50);
  });

  it('13. two panes on one key: the pane that switched back reads the sizes the other one kept', async () => {
    const panes = render(<>
      <div data-testid="left">{view(paired, 'shared-key')}</div>
      <div data-testid="right">{view(paired, 'shared-key')}</div>
    </>);
    const [left, right] = [panes.getByTestId('left'), panes.getByTestId('right')];
    const widthIn = (pane: HTMLElement) => Number(within(pane).getByRole('separator', { name: 'trend · summary 사이 너비' }).getAttribute('aria-valuenow'));
    await waitFor(() => expect(widthIn(left)).toBe(60));
    press(within(left).getByRole('separator', { name: 'trend · summary 사이 너비' }), 'ArrowLeft', 2);
    await setMode('stack', left);
    await setMode('fit', right);
    expect(widthIn(right)).toBe(50);
    expect(widthIn(left)).toBe(50);
  });
});

describe('unpaired menu', () => {
  const stacked = async () => {
    mount(unpaired);
    await screen.findByRole('tab', { name: 'p' });
    await setMode('stack');
  };

  it('7. an inner width and a front tab changed while stacked are carried back to Fit', async () => {
    await stacked();
    press(sash('p', 'a'), 'ArrowRight', 6);
    const own = share('p', 'a');
    await userEvent.click(tab('b'));
    await setMode('fit');
    expect(share('p', 'a')).toBe(own);
    expect(tab('b').getAttribute('aria-selected')).toBe('true');
    expect(share('p', 'c', '높이')).toBe(60);
  });

  it('8. a panel moved while stacked converts the Stack layout, as before', async () => {
    await stacked();
    await choose('c', 'p 묶음으로 옮기기');
    await setMode('fit');
    expect(groups()).toEqual([['p', 'c'], ['a', 'b']]);
  });

  it('8b. a panel shown and then placed by hand while stacked converts, keeping the placement', async () => {
    mount(unpaired);
    await screen.findByRole('tab', { name: 'p' });
    await hide('c');
    await setMode('stack');
    await show('c');
    await choose('c', 'p 묶음으로 옮기기');
    await setMode('fit');
    expect(groups()[0]).toEqual(['p', 'c']);
  });

  it.each(['the same opening', 'a reload'])('8c. after %s a panel moved before and placed again while stacked converts', async (path) => {
    const first = mount(unpaired);
    await screen.findByRole('tab', { name: 'p' });
    await choose('c', 'a 묶음으로 옮기기');
    await hide('c');
    await setMode('stack');
    await show('c');
    await choose('c', 'p 묶음으로 옮기기');
    if (path === 'a reload') {
      first.unmount();
      mount(unpaired);
      await screen.findByRole('tab', { name: 'p' });
    }
    await setMode('fit');
    expect(groups()[0]).toEqual(['p', 'c']);
  });

  it('19. a panel moved in an earlier Fit visit and brought back by the menu while stacked keeps the Fit row share', async () => {
    const mounted = mount(unpaired);
    await screen.findByRole('tab', { name: 'p' });
    await userEvent.click(tab('b'));
    await choose('b', 'c 묶음으로 옮기기');
    mounted.change({ ...unpaired, panels: unpaired.panels.filter(item => item.id !== 'b'), awayPanels: ['b'] });
    await waitFor(() => expect(screen.queryByRole('tab', { name: 'b' })).toBeNull());
    press(sash('p', 'c', '높이'), 'ArrowDown', 2);
    const own = share('p', 'c', '높이');
    expect(own).not.toBe(60);
    await setMode('stack');
    mounted.change(unpaired);
    await screen.findByRole('tab', { name: 'b' });
    const before = heights()[0]!;
    press(rowSashes()[0]!, 'ArrowDown', 8);
    expect(heights()[0]).toBeGreaterThan(before);
    await setMode('fit');
    expect(share('p', 'c', '높이')).toBe(own);
  });

  it('5b. a shared-row member hidden in Fit and shown while stacked returns to Fit beside its row, not as a tab', async () => {
    mount({ ...sharedRow, initialMode: 'fit' });
    await screen.findByRole('tab', { name: 'p' });
    await hide('t');
    await setMode('stack');
    await show('t');
    await setMode('fit');
    expect(groups()).toEqual([['p'], ['s'], ['t']]);
  });

  it('9b. an unpaired panel that leaves while stacked returns to its Fit place and share', async () => {
    const menu: Menu = {
      ...unpaired,
      panels: [panel('p', { primary: true }), panel('x'), panel('c')],
      presets: [{ id: 'base', label: label('Base'), layout: split('column', [60, split('row', [30, tabs('p')], [70, tabs('x')])], [40, tabs('c')]) }],
    };
    const mounted = mount(menu);
    await screen.findByRole('tab', { name: 'p' });
    await waitFor(() => expect(share('p', 'x')).toBe(30));
    press(sash('p', 'x'), 'ArrowRight', 4);
    const own = share('p', 'x');
    await setMode('stack');
    mounted.change({ ...menu, panels: menu.panels.filter(item => item.id !== 'x'), awayPanels: ['x'] });
    await setMode('fit');
    mounted.change(menu);
    await screen.findByRole('tab', { name: 'x' });
    expect(share('p', 'x')).toBe(own);
  });

  it('9c. a panel that left in Fit returns to its own row after switching back to Stack', async () => {
    const mounted = mount(trio);
    const without: Menu = { ...trio, panels: trio.panels.filter(item => item.id !== 'd'), awayPanels: ['d'] };
    const leave = async () => {
      mounted.change(without);
      await waitFor(() => expect(screen.queryByRole('tab', { name: 'd' })).toBeNull());
    };
    const back = async () => {
      mounted.change(trio);
      await screen.findByRole('tab', { name: 'd' });
    };
    await screen.findByRole('tab', { name: 'd' });
    // Leave Stack without d, so the kept Stack layout does not hold it.
    await setMode('stack');
    await leave();
    await setMode('fit');
    await back();
    await leave();
    await setMode('stack');
    await back();
    expect(groups()).toEqual([['a'], ['b'], ['c'], ['d']]);
  });

  it('10. a shared-row width changed while stacked does not jump when a member leaves and returns', async () => {
    const mounted = mount({ ...sharedRow, initialMode: 'fit' });
    await screen.findByRole('tab', { name: 'p' });
    await setMode('stack');
    press(await waitFor(() => sash('s', 't')), 'ArrowRight', 4);
    const own = share('s', 't');
    await setMode('fit');
    expect(share('s', 't')).toBe(own);
    mounted.change({ ...sharedRow, panels: sharedRow.panels.filter(item => item.id !== 't') });
    await waitFor(() => expect(screen.queryByRole('tab', { name: 't' })).toBeNull());
    mounted.change(sharedRow);
    await screen.findByRole('tab', { name: 't' });
    expect(share('s', 't')).toBe(own);
  });

  it('12. a removed panel leaves both kept layouts', async () => {
    const mounted = mount(unpaired);
    await screen.findByRole('tab', { name: 'p' });
    await setMode('stack');
    await setMode('fit');
    mounted.change({ ...unpaired, panels: unpaired.panels.filter(item => item.id !== 'b'), removedPanels: { ids: ['b'], seq: 1 } });
    await waitFor(() => expect(screen.queryByRole('tab', { name: 'b' })).toBeNull());
    const record = stored();
    expect(record.otherMode).toBeDefined();
    expect(JSON.stringify(record)).not.toContain('"b"');
  });

  it('16. a hide and show in a row at its minimum leaves the user\'s Fit sizes unchanged', async () => {
    mount(trio);
    await screen.findByRole('tab', { name: 'a' });
    press(await waitFor(() => sash('a', 'b')), 'Home');
    const own = [share('a', 'b'), share('b', 'c')];
    await setMode('stack');
    await hide('b');
    await show('b');
    await setMode('fit');
    expect([share('a', 'b'), share('b', 'c')]).toEqual(own);
  });

  it('17. hide, resize the other two while stacked, switch back and show: the new ratio, and the hidden panel returns as a tab', async () => {
    mount(trio);
    await screen.findByRole('tab', { name: 'a' });
    await setMode('stack');
    await hide('c');
    press(await waitFor(() => sash('a', 'b')), 'ArrowRight', 2);
    const resized = share('a', 'b');
    await setMode('fit');
    expect(share('a', 'b')).toBe(resized);
    await show('c');
    expect(share('a', 'b')).toBe(resized);
    expect(groups()).toEqual([['a'], ['b', 'c'], ['d']]);
  });
});

describe('a tall Stack row', () => {
  it.each(['the same opening', 'a reload in Fit'] as const)(
    '11. after %s it is drawn at the visible height, keeps its stored height and drags from the drawn one', async (path) => {
      vi.stubGlobal('innerHeight', 1000);
      observer.resize(1200, 1000);
      let mounted = mount({ ...unpaired, initialMode: 'stack' });
      await screen.findByRole('tab', { name: 'p' });
      await waitFor(() => expect(rowSashes()).toHaveLength(2));
      press(rowSashes()[0]!, 'End');
      const tall = heights()[0]!;
      expect(tall).toBeGreaterThan(800);
      await setMode('fit');
      vi.stubGlobal('innerHeight', 500);
      if (path === 'a reload in Fit') {
        mounted.unmount();
        observer.resize(1200, 500);
        mounted = mount({ ...unpaired, initialMode: 'stack' });
        await screen.findByRole('tab', { name: 'p' });
      } else {
        fireEvent(window, new Event('resize'));
      }
      await setMode('stack');
      const drawn = () => Number(rowSashes()[0]!.getAttribute('aria-valuemax'));
      await waitFor(() => expect(heights()[0]).toBe(drawn()));
      expect(drawn()).toBe(500);
      const row = () => { const { layout } = stored(); return layout.mode === 'stack' ? layout.rows[0]!.px : undefined; };
      expect(row()).toBe(tall);
      const from = heights()[0]!;
      press(rowSashes()[0]!, 'ArrowUp');
      expect(heights()[0]).toBe(from - 24);
      expect(row()).toBe(from - 24);
    });

  it('11b. a pointer drag starts at the drawn height and stores the new one only on release', async () => {
    // jsdom has no PointerEvent: without one the pointer coordinates of a fired event are lost.
    vi.stubGlobal('PointerEvent', class extends MouseEvent { pointerId = 1; });
    vi.stubGlobal('innerHeight', 900);
    observer.resize(1200, 900);
    mount({ ...unpaired, initialMode: 'stack' });
    await screen.findByRole('tab', { name: 'p' });
    await waitFor(() => expect(rowSashes()).toHaveLength(2));
    press(rowSashes()[0]!, 'End');
    expect(heights()[0]).toBe(900);
    await setMode('fit');
    vi.stubGlobal('innerHeight', 500);
    fireEvent(window, new Event('resize'));
    await setMode('stack');
    await waitFor(() => expect(heights()[0]).toBe(500));
    const row = () => { const { layout } = stored(); return layout.mode === 'stack' ? layout.rows[0]!.px : undefined; };
    const separator = rowSashes()[0]!;
    Object.defineProperty(separator, 'setPointerCapture', { configurable: true, value: vi.fn() });
    const at = (clientY: number) => ({ clientY, button: 0, pointerId: 1 });
    fireEvent.pointerDown(separator, at(500));
    fireEvent.pointerMove(separator, at(460));
    await waitFor(() => expect(separator.getAttribute('aria-valuenow')).toBe('460'));
    expect(row()).toBe(900);
    fireEvent.pointerUp(separator, at(460));
    await waitFor(() => expect(row()).toBe(460));
    expect(heights()[0]).toBe(460);
  });
});
