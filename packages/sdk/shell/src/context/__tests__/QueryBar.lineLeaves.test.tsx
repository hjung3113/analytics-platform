import { StrictMode, useState } from 'react';
import { act, cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { House } from 'lucide-react';
import { groupId } from '@ap/contracts';
import { I18nProvider, PlatformProvider, createRegistry } from '@ap/kernel';
import { memoryStorage, noContext, testAdapter, testSession, testSpace } from '@ap/kernel/testing';
import { PanelWorkspace, PlatformPage } from '@ap/components';
import { GlobalContextBar } from '../GlobalContextBar';

const carried = vi.hoisted(() => ({ current: null as null | { source: null; clear: () => void } }));
vi.mock('@ap/kernel/host', async importOriginal => ({ ...await importOriginal<object>(), useCarriedPeriod: () => carried.current }));

/** The whole conditions line leaves with the workspace; the query bar stays and is drawn in its other form in the same commit (#4819). */
let setWorkspace: (shown: boolean) => void;
const summary = [{ key: 'grain', label: '집계', value: '시간' }, { key: 'unit', label: '단위', value: '분' }];
function Page() {
  const [shown, setShown] = useState(true);
  setWorkspace = setShown;
  return <PlatformPage layout="fill" contextExtension={<p>page conditions</p>} queryBarExtension={{ appliedPageSummary: summary }}>
    <button type="button">in the page</button>
    {shown ? <PanelWorkspace persistKey="main" initialPreset="default" label={{ ko: '작업 영역', en: 'Workspace' }}
      presets={[{ id: 'default', label: { ko: '기본', en: 'Default' }, layout: { type: 'group', panels: ['chart'] } }]}
      panels={[{ id: 'chart', primary: true, title: { ko: '차트', en: 'Chart' }, render: () => <p>chart data</p> }]} /> : <p>loading</p>}
  </PlatformPage>;
}
function mount({ laneWidth = 1000, strict = false } = {}) {
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    const width = this.hasAttribute('data-context-chip-lane') ? laneWidth
      : this.parentElement?.hasAttribute('data-context-chip-measure') ? this.textContent.startsWith('+') ? 30 : 60 : 0;
    return { width, height: 30, top: 0, left: 0, right: width, bottom: 30, x: 0, y: 0, toJSON: () => ({}) };
  });
  const group = { id: groupId('overview'), label: { ko: '개요', en: 'Overview' }, icon: House };
  const registry = createRegistry({
    spaces: [testSpace()], groups: [{ ...group, space: testSpace().id }],
    menus: [{
      id: 'home', primary: true, path: '/', group: group.id, label: { ko: '홈', en: 'Home' }, description: { ko: '', en: '' }, icon: House,
      permission: 'platform:view', requiresScope: false, context: { ...noContext, time: 'apply' }, query: { mode: 'apply' }, pageType: 'analysis',
      pageKeys: ['grain', 'unit'], features: { export: false, savedView: false, annotate: false, compare: false },
    }],
  });
  window.history.replaceState(null, '', '/?from=2026-09-25T09:00:00&to=2026-09-26T09:00:00');
  localStorage.setItem('platform:query-bar-collapsed:v1:u1:home', 'true');
  const session = testSession(['platform:view']);
  const app = <I18nProvider><PlatformProvider registry={registry} adapter={testAdapter({ session: () => session })} slots={{ contextBar: <GlobalContextBar /> }}>
    <Page />
  </PlatformProvider></I18nProvider>;
  render(strict ? <StrictMode>{app}</StrictMode> : app);
}
const lane = () => document.querySelector<HTMLElement>('[data-context-chip-lane]');
const leave = async () => {
  act(() => { setWorkspace(false); });
  await act(async () => { await new Promise(done => { setTimeout(done, 20); }); });
  expect(lane()).toBeNull();
};
const queryButton = () => screen.getByRole('button', { name: /^조회 조건 (펼치기|접기)$/ });

beforeEach(() => {
  vi.stubGlobal('localStorage', memoryStorage());
  vi.stubGlobal('sessionStorage', memoryStorage());
  vi.stubGlobal('ResizeObserver', class {
    constructor(private callback: ResizeObserverCallback) {}
    observe(target: Element) { this.callback([{ target, contentRect: { width: 1000, height: 600 } } as ResizeObserverEntry], this as unknown as ResizeObserver); }
    unobserve() {}
    disconnect() {}
  });
  carried.current = null;
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

for (const strict of [false, true]) it(`moves focus from a condition chip to the query conditions button when the line leaves${strict ? ' in Strict Mode' : ''}`, async () => {
  mount({ strict });
  within(lane()!).getByRole('button', { name: '집계 시간' }).focus();
  await leave();
  expect(queryButton()).toHaveFocus();
});

it('moves focus there when the bar keeps its conditions open', async () => {
  mount();
  await userEvent.click(queryButton());
  await userEvent.click(screen.getByRole('button', { name: '편집기 고정' }));
  within(lane()!).getByRole('button', { name: '집계 시간' }).focus();
  await leave();
  expect(queryButton()).toHaveAccessibleName('조회 조건 접기');
  expect(queryButton()).toHaveFocus();
});

it('moves focus there from +n and from its open list', async () => {
  mount({ laneWidth: 100 });
  within(lane()!).getByRole('button', { name: '+2' }).focus();
  await leave();
  expect(queryButton()).toHaveFocus();

  act(() => { setWorkspace(true); });
  await userEvent.click(within(lane()!).getByRole('button', { name: '+2' }));
  expect(await screen.findByRole('dialog', { name: '나머지 조건' })).toHaveFocus();
  await leave();
  expect(queryButton()).toHaveFocus();
});

it('moves focus there from the button that clears a chip', async () => {
  carried.current = { source: null, clear: () => {} };
  mount();
  const chip = within(lane()!).getAllByRole('button')[0]!.parentElement!;
  within(chip).getAllByRole('button')[1]!.focus();
  expect(document.activeElement).toHaveAttribute('title', expect.stringMatching(/지우기|해제/));
  await leave();
  expect(queryButton()).toHaveFocus();
});

it('leaves focus the person moved, or let go of, before the line leaves', async () => {
  mount();
  const chip = within(lane()!).getByRole('button', { name: '집계 시간' });
  chip.focus();
  screen.getByRole('button', { name: 'in the page' }).focus();
  await leave();
  expect(screen.getByRole('button', { name: 'in the page' })).toHaveFocus();

  act(() => { setWorkspace(true); });
  const again = within(lane()!).getByRole('button', { name: '집계 시간' });
  again.focus();
  again.blur();
  await leave();
  expect(document.body).toHaveFocus();
});
