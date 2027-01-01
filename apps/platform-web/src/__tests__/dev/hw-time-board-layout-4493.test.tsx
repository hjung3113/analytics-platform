// @vitest-environment jsdom
// #4493: two panes of HW Time, the left at step 3 and the right at step 4, share one stored layout (same user, menu, Scope, no view).
import { useState } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { I18nProvider, PlatformProvider } from '@ap/kernel';
import { PaneScreenProvider } from '@ap/kernel/host';
import { AppShell, ScreenOutlet } from '@ap/shell';
import { createAssembly } from '#platform-assembly';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { EQUIPMENT_AXES } from '../../equipmentAxes';
import { registry } from '../../menus';

await vi.hoisted(async () => { (await import('./test-support')).mockEchartsCanvas(); });

const INDEX = 'platform:workspace:preference:v2:["engineer","hw-time","hw-time-v2"]:scopes';
beforeEach(() => {
  localStorage.clear();
  HTMLElement.prototype.scrollIntoView ??= vi.fn();
  Object.defineProperty(HTMLElement.prototype, 'scrollTo', { configurable: true, value: vi.fn() });
  // jsdom has no layout: the workspace draws panels once its container reports a size. Wide enough that no panel is drawn at its minimum.
  vi.stubGlobal('ResizeObserver', class {
    constructor(private readonly callback: ResizeObserverCallback) {}
    observe(target: Element) {
      const contentRect = { width: 1600, height: 800, top: 0, left: 0, right: 1600, bottom: 800, x: 0, y: 0 };
      this.callback([{ target, contentRect } as ResizeObserverEntry], this as unknown as ResizeObserver);
    }
    unobserve() {}
    disconnect() {}
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  localStorage.clear();
  window.history.replaceState(null, '', '/');
});

const settle = () => act(async () => { await new Promise(resolve => { setTimeout(resolve, 60); }); });
const query = (drill: string) => `?v=1&scopeId=MEM&roomNames=PHOTO&from=2026-12-03T00:00:00&to=2026-12-11T00:00:00&moduleType=PM&drillMotion=Pump${drill}`;
type Pane = 1 | 2;
const pane = (number: Pane) => document.querySelector<HTMLElement>(`[data-pane-id="pane-${number}"]`)!;
const workspace = (number: Pane) => pane(number).querySelector<HTMLElement>('[data-panel-workspace]');
const ready = (number: Pane) => waitFor(() => {
  expect(workspace(number)?.querySelector(`[data-tab-panel-id="${number === 1 ? 'current' : 'motion-equipment'}"], [data-dock-floating]`)).toBeTruthy();
  // A chart that arrives while a menu is open takes the menu's commands into its own «더보기».
  expect(workspace(number)?.querySelector('[aria-busy="true"]')).toBeNull();
}, { timeout: 10_000 });
const tab = (number: Pane, id: string) => workspace(number)!.querySelector<HTMLElement>(`[data-tab-panel-id="${id}"]`);
const separators = (number: Pane) => [...workspace(number)!.querySelectorAll<HTMLElement>('[role="separator"]')];
const groups = (number: Pane) => [...workspace(number)!.querySelectorAll('[role="tablist"]')]
  .map(list => [...list.querySelectorAll<HTMLElement>('[data-tab-panel-id]')].map(item => item.dataset.tabPanelId!));
const groupOf = (number: Pane, id: string) => groups(number).find(group => group.includes(id))?.toSorted().join('+');
const shown = (number: Pane, id: string) => !tab(number, id) ? 'not shown' : tab(number, id)!.closest('[data-dock-floating]') ? 'floating' : `docked ${groupOf(number, id)}`;
const share = (number: Pane, label: RegExp) => separators(number).find(line => label.test(line.getAttribute('aria-label') ?? ''))?.getAttribute('aria-valuenow') ?? 'no such border';

function TwoPanes() {
  const [open, setOpen] = useState<[boolean, boolean]>([true, true]);
  const [screens, setScreens] = useState([
    { menuId: 'hw-time', params: {}, query: query('') },
    { menuId: 'hw-time', params: {}, query: query('&drillModule=PM1') },
  ]);
  const toggle = (index: 0 | 1) => setOpen(prev => (index === 0 ? [!prev[0], prev[1]] : [prev[0], !prev[1]]));
  return <div>
    {([0, 1] as const).map(index => (
      <div key={index} data-pane-id={`pane-${index + 1}`}>
        <button type="button" onClick={() => toggle(index)}>{`toggle-pane-${index + 1}`}</button>
        {open[index] && (
          <PaneScreenProvider paneId={`pane-${index + 1}`} screen={screens[index]!} onChange={next => setScreens(prev => prev.map((s, i) => (i === index ? next : s)))} onLeave={() => {}}>
            <ScreenOutlet />
          </PaneScreenProvider>
        )}
      </div>
    ))}
  </div>;
}

async function mountPanes() {
  window.history.replaceState(null, '', '/');
  const assembly = await createAssembly({ registry, basePath: '/' });
  if (!('adapter' in assembly)) throw new Error('expected mock assembly');
  render(<I18nProvider><PlatformProvider adapter={assembly.adapter} registry={registry} equipmentAxes={EQUIPMENT_AXES}><AppShell><TwoPanes /></AppShell></PlatformProvider></I18nProvider>);
  await ready(1);
  await ready(2);
  await settle();
}
/** Unmounts and remounts a pane while the other pane stays. */
async function reopen(number: Pane) {
  fireEvent(window, new Event('pagehide'));
  fireEvent.click(screen.getByRole('button', { name: `toggle-pane-${number}` }));
  await waitFor(() => { expect(workspace(number)).toBeNull(); });
  fireEvent.click(screen.getByRole('button', { name: `toggle-pane-${number}` }));
  await ready(number);
  await settle();
}
async function command(number: Pane, id: string, name: string | RegExp) {
  fireEvent.keyDown(tab(number, id)!, { key: 'F10', shiftKey: true });
  // A chart that fills its group has the layout commands in its own «더보기».
  const menu = await waitFor(() => {
    const open = document.querySelector<HTMLElement>('[role="menu"], [role="dialog"][aria-label="더보기"]');
    expect(open).not.toBeNull();
    return open!;
  });
  fireEvent.click(within(menu).getByRole(menu.getAttribute('role') === 'menu' ? 'menuitem' : 'button', { name }));
  await settle();
}
async function resize(number: Pane, label: RegExp, key: string) {
  for (let press = 0; press < 3; press++) {
    fireEvent.keyDown(separators(number).find(line => label.test(line.getAttribute('aria-label') ?? ''))!, { key });
    await settle();
  }
}
const TREE_BORDER = /^계층 · .* 너비$/;
const ANSWER_BORDER = /^구간 분포 · 설비 목록 .*너비$/;
/** Every panel of each step once, whatever its place. */
const PANELS = { 1: ['current', 'previous', 'tree'], 2: ['current', 'default-trend', 'motion-breakdown', 'motion-distribution', 'motion-equipment', 'previous', 'tree'] };

type Case = { at: Pane; what: string; act: () => Promise<void>; read: () => string; made: RegExp; gone?: string };
it.each<Case>([
  { at: 2, what: 'hides the distribution', act: () => command(2, 'motion-distribution', '숨기기'), read: () => shown(2, 'motion-distribution'), made: /^not shown$/, gone: 'motion-distribution' },
  { at: 2, what: 'floats the trend', act: () => command(2, 'default-trend', '띄우기'), read: () => shown(2, 'default-trend'), made: /^floating$/ },
  { at: 2, what: 'moves the distribution beside the equipment list', act: () => command(2, 'motion-distribution', '설비 목록 묶음으로 옮기기'), read: () => shown(2, 'motion-distribution'), made: /^docked .*\+/ },
  { at: 2, what: 'resizes the distribution', act: () => resize(2, ANSWER_BORDER, 'ArrowLeft'), read: () => share(2, ANSWER_BORDER), made: /^\d+$/ },
  { at: 2, what: 'moves the trend into the hierarchy group', act: () => command(2, 'default-trend', '계층 묶음으로 옮기기'), read: () => shown(2, 'default-trend'), made: /^docked .*\+/ },
  { at: 1, what: 'hides the previous step', act: () => command(1, 'previous', '숨기기'), read: () => shown(1, 'previous'), made: /^not shown$/, gone: 'previous' },
  { at: 1, what: 'moves the previous step into the current group', act: () => command(1, 'previous', /^PM · Pump .*묶음으로 옮기기$/), read: () => shown(1, 'previous'), made: /^docked .*\+/ },
  { at: 1, what: 'resizes the hierarchy', act: () => resize(1, TREE_BORDER, 'ArrowRight'), read: () => share(1, TREE_BORDER), made: /^\d+$/ },
])('pane $at $what: still so there, live and reopened, after the other pane is opened again and after it is resized', async ({ at, act: gesture, read, made, gone }) => {
  await mountPanes();
  const other: Pane = at === 1 ? 2 : 1;
  const before = read();
  await gesture();
  const done = read();
  expect(done).not.toBe(before);
  expect(done).toMatch(made);
  const panels = (number: Pane) => groups(number).flat().toSorted();
  const kept = (number: Pane) => PANELS[number].filter(id => id !== gone);

  const seen: Record<string, unknown> = { 'other pane, live': panels(other) };
  await reopen(other);
  Object.assign(seen, { 'other pane, reopened': panels(other), 'after the other is reopened': read() });
  await reopen(at);
  seen['itself reopened'] = read();
  await (other === 1 ? resize(1, /너비$/, 'ArrowLeft') : resize(2, ANSWER_BORDER, 'ArrowLeft'));
  seen['after an edit in the other'] = read();
  await reopen(at);
  seen['itself reopened after that edit'] = read();
  expect(seen).toEqual({
    'other pane, live': kept(other), 'other pane, reopened': kept(other),
    'after the other is reopened': done, 'itself reopened': done, 'after an edit in the other': done, 'itself reopened after that edit': done,
  });
  fireEvent(window, new Event('pagehide'));
  expect(JSON.parse(localStorage.getItem(INDEX)!)).toHaveLength(1);
}, 60_000);
