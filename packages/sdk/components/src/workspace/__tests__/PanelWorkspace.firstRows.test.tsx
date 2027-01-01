import { useContext, useState } from 'react';
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { groupId, spaceId } from '@ap/contracts';
import { createRegistry, I18nProvider, PlatformProvider, usePlatform } from '@ap/kernel';
import { SideScreenProvider, useMainTab } from '@ap/kernel/host';
import { memoryStorage, noContext, testAdapter, testMenu, testSpace } from '@ap/kernel/testing';
import { House } from 'lucide-react';
import { PlatformPage } from '../../archetypes/PlatformPage';
import { PlatformPageOneLineHead } from '../../archetypes/pageHost';
import { WorkspaceQueryBarContext, WorkspaceQueryBarRow } from '../../archetypes/WorkspaceQueryBar';
import { WorkspaceCommandsHost } from '../../dock/WorkspaceCommandsHost';
import { installResizeObserver } from '../../dock/__tests__/harness';
import { group } from '../state/__tests__/rowHeightSession';
import { PanelWorkspace, type PanelWorkspaceLayout } from '../PanelWorkspace';

const text = (value: string) => ({ ko: value, en: value });
const rowsOf = (...children: PanelWorkspaceLayout[]): PanelWorkspaceLayout => ({
  type: 'branch', dir: 'column', sizes: children.map(() => 100 / children.length), children,
});

const registryOf = (requiresScope = false) => createRegistry({
  spaces: [testSpace()],
  groups: [{ id: groupId('analysis'), label: text('Analysis'), icon: House, space: spaceId('mars') }],
  menus: [testMenu({
    id: 'home', path: '/mars/ws', group: groupId('analysis'), pageType: 'analysis',
    context: { ...noContext, time: 'apply' }, query: { mode: 'apply' }, requiresScope,
  })],
});

const REGISTRY = registryOf(false);
const SCOPED_REGISTRY = registryOf(true);

const PANELS = [
  { id: 'trend', title: text('추세'), primary: true, preferredHeight: 480, render: () => <div>trend</div> },
  { id: 'dist', title: text('분포'), preferredHeight: 460, render: () => <div>dist</div> },
];
const PRESETS = [{ id: 'column', label: text('세로'), layout: rowsOf(group('trend'), group('dist')) }];

function MockContextBar() {
  const workspace = useContext(WorkspaceQueryBarContext);
  const active = workspace?.line?.active === true;
  return (
    <section data-query-bar="" data-query-bar-collapsed="">
      {active ? <WorkspaceQueryBarRow line={{ query: [], chip: { query: '', page: '' }, actions: null, queryOpen: false, queryEditorId: 'ed', onQueryChip: () => {}, queryHandle: <button type="button">조회 조건</button> }} /> : <div>legacy bar</div>}
    </section>
  );
}

let observer: ReturnType<typeof installResizeObserver>;
let mainHeight = 440;

beforeEach(() => {
  mainHeight = 440;
  vi.stubGlobal('localStorage', memoryStorage());
  vi.stubGlobal('sessionStorage', memoryStorage());
  window.history.replaceState(null, '', '/mars/ws?v=1');
  observer = installResizeObserver();
  observer.resize(680, 440);
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockImplementation(function (this: HTMLElement) {
    if (this.matches('main, [data-side-screen]')) return mainHeight;
    return 0;
  });
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    if (this.matches('main, [data-side-screen]')) return new DOMRect(0, 0, 680, mainHeight);
    if (this.matches('[data-page-sticky-header]')) {
      const hidden = this.classList.contains('hidden');
      return new DOMRect(0, 0, 680, hidden ? 0 : 50);
    }
    if (this.matches('[data-query-bar][data-query-bar-collapsed]')) {
      // Before WorkspaceQueryBarRow mounts the one-line bar, the legacy bar is 78px tall; once active it is 44px.
      const oneLineReady = this.querySelector('[data-workspace-query-row]') !== null;
      return new DOMRect(0, 0, 680, oneLineReady ? 44 : 78);
    }
    if (this.matches('[data-panel-workspace]')) return new DOMRect(0, 0, 680, mainHeight);
    return new DOMRect(0, 0, 680, 0);
  });
});

afterEach(() => {
  cleanup();
  observer.restore();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('PanelWorkspace first-row height limit (#4523)', () => {
  it('waits until a one-line PlatformPage head has its lasting form before fixing the first-row limit', async () => {
    const { container } = render(
      <I18nProvider>
        <PlatformProvider registry={REGISTRY} adapter={testAdapter()} slots={{ contextBar: <MockContextBar /> }}>
          <PlatformPageOneLineHead.Provider value={true}>
            <main style={{ overflowY: 'auto' }}>
              <PlatformPage layout="fill" title="사이클타임 상세">
                <PanelWorkspace label={text('W')} persistKey="first-rows-one-line" initialPreset="column" initialMode="stack" compactBelow={0} presets={PRESETS} panels={PANELS} />
              </PlatformPage>
            </main>
          </PlatformPageOneLineHead.Provider>
        </PlatformProvider>
      </I18nProvider>,
    );

    const separators = await screen.findAllByRole('separator');
    expect(separators.map(s => Number(s.getAttribute('aria-valuemax')))).toEqual([396, 396]);
    // Both rows have preferredHeight > 396, so their drawn height (aria-valuenow) must match the settled 396px limit, not the transient 312px (440 - 50 - 78).
    expect(separators.map(s => Number(s.getAttribute('aria-valuenow')))).toEqual([396, 396]);
  });

  it('still measures a page inside a side card, a page that never registers a toolbar, a standalone workspace, and a gate that opens later', async () => {
    // 1. Standalone (outside PlatformPage)
    const standalone = render(
      <I18nProvider>
        <main style={{ overflowY: 'auto' }}>
          <PanelWorkspace label={text('W')} persistKey="first-rows-standalone" initialPreset="column" initialMode="stack" compactBelow={0} presets={PRESETS} panels={PANELS} />
        </main>
      </I18nProvider>,
    );
    expect((await screen.findAllByRole('separator')).map(s => Number(s.getAttribute('aria-valuenow')))).toEqual([440, 440]);
    standalone.unmount();

    // 2. Inside a side card (SideScreenProvider + PlatformPageOneLineHead)
    let tabs!: ReturnType<typeof useMainTab>;
    function SideHost() {
      tabs = useMainTab();
      return (
        <SideScreenProvider onLeave={vi.fn()}>
          <PlatformPageOneLineHead.Provider value={true}>
            <div data-side-screen="" style={{ overflowY: 'auto' }}>
              <PlatformPage layout="fill" title="Side card">
                <PanelWorkspace label={text('W')} persistKey="first-rows-side" initialPreset="column" initialMode="stack" compactBelow={0} presets={PRESETS} panels={PANELS} />
              </PlatformPage>
            </div>
          </PlatformPageOneLineHead.Provider>
        </SideScreenProvider>
      );
    }
    const sideCard = render(
      <I18nProvider>
        <PlatformProvider registry={REGISTRY} adapter={testAdapter()} mainTabs slots={{ contextBar: <MockContextBar /> }}>
          <SideHost />
        </PlatformProvider>
      </I18nProvider>,
    );
    act(() => { tabs.setSide({ menuId: 'home', params: {}, query: '?v=1' }); });
    expect((await screen.findAllByRole('separator')).map(s => Number(s.getAttribute('aria-valuenow')))).toEqual([396, 396]);
    sideCard.unmount();

    // 3. PlatformPage whose contextBar never mounts WorkspaceQueryBarRow (never sets toolbarTarget)
    const noLine = render(
      <I18nProvider>
        <PlatformProvider registry={REGISTRY} adapter={testAdapter()} slots={{ contextBar: <div data-query-bar="" data-query-bar-collapsed="" /> }}>
          <PlatformPageOneLineHead.Provider value={true}>
            <main style={{ overflowY: 'auto' }}>
              <PlatformPage layout="fill" title="No line">
                <PanelWorkspace label={text('W')} persistKey="first-rows-no-line" initialPreset="column" initialMode="stack" compactBelow={0} presets={PRESETS} panels={PANELS} />
              </PlatformPage>
            </main>
          </PlatformPageOneLineHead.Provider>
        </PlatformProvider>
      </I18nProvider>,
    );
    expect((await screen.findAllByRole('separator')).map(s => Number(s.getAttribute('aria-valuenow')))).toEqual([312, 312]);
    noLine.unmount();

    // 4. ScopeGate that opens later (PlatformPage's real ScopeGate opens when scopeId is chosen)
    let openScope!: () => void;
    function ScopedPage() {
      const { setGlobal } = usePlatform();
      openScope = () => setGlobal({ scopeId: 'MEM' });
      return (
        <PlatformPageOneLineHead.Provider value={true}>
          <main style={{ overflowY: 'auto' }}>
            <PlatformPage layout="fill" title="Gated">
              <PanelWorkspace label={text('W')} persistKey="first-rows-gated" initialPreset="column" initialMode="stack" compactBelow={0} presets={PRESETS} panels={PANELS} />
            </PlatformPage>
          </main>
        </PlatformPageOneLineHead.Provider>
      );
    }
    const gated = render(
      <I18nProvider>
        <PlatformProvider registry={SCOPED_REGISTRY} adapter={testAdapter()} slots={{ contextBar: <MockContextBar /> }}>
          <ScopedPage />
        </PlatformProvider>
      </I18nProvider>,
    );
    expect(screen.queryAllByRole('separator')).toHaveLength(0);
    await act(async () => { openScope(); });
    expect((await screen.findAllByRole('separator')).map(s => Number(s.getAttribute('aria-valuenow')))).toEqual([396, 396]);
    gated.unmount();
  });

  it('waits while the card height is 0px (before --pane-height is set) and measures once height arrives', async () => {
    mainHeight = 0;
    const { container } = render(
      <I18nProvider>
        <PlatformProvider registry={REGISTRY} adapter={testAdapter()} slots={{ contextBar: <MockContextBar /> }}>
          <PlatformPageOneLineHead.Provider value={true}>
            <main style={{ overflowY: 'auto' }}>
              <PlatformPage layout="fill" title="Zero first">
                <PanelWorkspace label={text('W')} persistKey="first-rows-zero" initialPreset="column" initialMode="stack" compactBelow={0} presets={PRESETS} panels={PANELS} />
              </PlatformPage>
            </main>
          </PlatformPageOneLineHead.Provider>
        </PlatformProvider>
      </I18nProvider>,
    );
    expect(container.querySelector('[data-page-sticky-header]')?.classList.contains('hidden')).toBe(true);
    mainHeight = 440;
    await act(async () => { observer.resize(680, 440); });
    expect((await screen.findAllByRole('separator')).map(s => Number(s.getAttribute('aria-valuenow')))).toEqual([396, 396]);
  });

  it('holds measurement while a press is down as the Scope gate opens, then measures once after release', async () => {
    let openScope!: () => void;
    function ScopedPage() {
      const { setGlobal } = usePlatform();
      openScope = () => setGlobal({ scopeId: 'MEM' });
      return (
        <PlatformPageOneLineHead.Provider value={true}>
          <main style={{ overflowY: 'auto' }}>
            <PlatformPage layout="fill" title="Pressed gate">
              <PanelWorkspace label={text('W')} persistKey="first-rows-pressed-gate" initialPreset="column" initialMode="stack" compactBelow={0} presets={PRESETS} panels={PANELS} />
            </PlatformPage>
          </main>
        </PlatformPageOneLineHead.Provider>
      );
    }
    const { container } = render(
      <I18nProvider>
        <PlatformProvider registry={SCOPED_REGISTRY} adapter={testAdapter()} slots={{ contextBar: <MockContextBar /> }}>
          <ScopedPage />
        </PlatformProvider>
      </I18nProvider>,
    );

    const Pointer = typeof PointerEvent === 'function' ? PointerEvent : MouseEvent;
    await act(async () => {
      document.dispatchEvent(new Pointer('pointerdown', { button: 0, buttons: 1, bubbles: true }));
    });
    await act(async () => { openScope(); });
    // Flush passive effects while the press is still held: the legacy head is deliberately kept, so no 312px limit may be fixed.
    await act(async () => {});
    expect(container.querySelector('[data-page-sticky-header]')?.classList.contains('hidden')).toBe(false);
    const heldSeparators = await screen.findAllByRole('separator');
    expect(heldSeparators.map(s => Number(s.getAttribute('aria-valuemax')))).toEqual([900, 900]);
    expect(heldSeparators.map(s => Number(s.getAttribute('aria-valuenow')))).not.toEqual([312, 312]);

    await act(async () => {
      document.dispatchEvent(new Pointer('pointerup', { button: 0, buttons: 0, bubbles: true }));
      await new Promise(resolve => setTimeout(resolve, 10));
    });
    expect(container.querySelector('[data-page-sticky-header]')?.classList.contains('hidden')).toBe(true);
    const settled = await screen.findAllByRole('separator');
    expect(settled.map(s => Number(s.getAttribute('aria-valuemax')))).toEqual([396, 396]);
    expect(settled.map(s => Number(s.getAttribute('aria-valuenow')))).toEqual([396, 396]);
  });

  it('still settles when a workspace inside PlatformPage never registers a toolbar (hosted)', async () => {
    render(
      <I18nProvider>
        <PlatformProvider registry={REGISTRY} adapter={testAdapter()} slots={{ contextBar: <MockContextBar /> }}>
          <PlatformPageOneLineHead.Provider value={true}>
            <main style={{ overflowY: 'auto' }}>
              <PlatformPage layout="fill" title="Hosted workspace">
                <WorkspaceCommandsHost>
                  <PanelWorkspace label={text('W')} persistKey="first-rows-hosted" initialPreset="column" initialMode="stack" compactBelow={0} presets={PRESETS} panels={PANELS} />
                </WorkspaceCommandsHost>
              </PlatformPage>
            </main>
          </PlatformPageOneLineHead.Provider>
        </PlatformProvider>
      </I18nProvider>,
    );
    const separators = await screen.findAllByRole('separator');
    expect(separators.map(s => Number(s.getAttribute('aria-valuemax')))).toEqual([312, 312]);
    expect(separators.map(s => Number(s.getAttribute('aria-valuenow')))).toEqual([312, 312]);
  });

  it('waits for the enclosing PlatformPage head in a nested PanelWorkspace', async () => {
    const nestedPanels = [
      { id: 'inner-a', title: text('안쪽 A'), primary: true, preferredHeight: 480, render: () => <div>inner-a</div> },
      { id: 'inner-b', title: text('안쪽 B'), preferredHeight: 460, render: () => <div>inner-b</div> },
    ];
    const nestedPresets = [{ id: 'column', label: text('세로'), layout: rowsOf(group('inner-a'), group('inner-b')) }];
    const outerPanels = [
      {
        id: 'outer',
        title: text('바깥'),
        primary: true,
        preferredHeight: 480,
        render: () => (
          <div data-nested-ws="">
            <PanelWorkspace label={text('Inner')} persistKey="first-rows-nested-inner" initialPreset="column" initialMode="stack" compactBelow={0} presets={nestedPresets} panels={nestedPanels} />
          </div>
        ),
      },
    ];
    const outerPresets = [{ id: 'single', label: text('단일'), layout: group('outer') }];

    const { container } = render(
      <I18nProvider>
        <PlatformProvider registry={REGISTRY} adapter={testAdapter()} slots={{ contextBar: <MockContextBar /> }}>
          <PlatformPageOneLineHead.Provider value={true}>
            <main style={{ overflowY: 'auto' }}>
              <PlatformPage layout="fill" title="Nested workspace">
                <PanelWorkspace label={text('Outer')} persistKey="first-rows-nested-outer" initialPreset="single" initialMode="stack" compactBelow={0} presets={outerPresets} panels={outerPanels} />
              </PlatformPage>
            </main>
          </PlatformPageOneLineHead.Provider>
        </PlatformProvider>
      </I18nProvider>,
    );

    await screen.findByText('inner-a');
    const nestedSeparators = Array.from(container.querySelectorAll('[data-nested-ws] [role="separator"]'));
    expect(nestedSeparators.map(s => Number(s.getAttribute('aria-valuemax')))).toEqual([396, 396]);
    expect(nestedSeparators.map(s => Number(s.getAttribute('aria-valuenow')))).toEqual([396, 396]);
  });

  it('waits for head settlement when PanelWorkspace mounts after the initial PlatformPage commit', async () => {
    let show!: () => void;
    function DelayedWorkspace() {
      const [ready, setReady] = useState(false);
      show = () => setReady(true);
      return ready
        ? <PanelWorkspace label={text('W')} persistKey="first-rows-delayed" initialPreset="column" initialMode="stack" compactBelow={0} presets={PRESETS} panels={PANELS} />
        : <div>loading</div>;
    }
    render(
      <I18nProvider>
        <PlatformProvider registry={REGISTRY} adapter={testAdapter()} slots={{ contextBar: <MockContextBar /> }}>
          <PlatformPageOneLineHead.Provider value={true}>
            <main style={{ overflowY: 'auto' }}>
              <PlatformPage layout="fill" title="Delayed workspace">
                <DelayedWorkspace />
              </PlatformPage>
            </main>
          </PlatformPageOneLineHead.Provider>
        </PlatformProvider>
      </I18nProvider>,
    );
    await act(async () => {});
    await act(async () => { show(); });
    const separators = await screen.findAllByRole('separator');
    expect(separators.map(s => Number(s.getAttribute('aria-valuemax')))).toEqual([396, 396]);
    expect(separators.map(s => Number(s.getAttribute('aria-valuenow')))).toEqual([396, 396]);
  });
});
