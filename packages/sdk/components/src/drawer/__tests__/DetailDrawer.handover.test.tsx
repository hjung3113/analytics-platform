import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { StrictMode, useContext, useRef, useState, type ReactNode } from 'react';
import { House } from 'lucide-react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { defineEndpoint, groupId, spaceId, type MenuViewPanels } from '@ap/contracts';
import { I18nProvider, PlatformProvider, createRegistry } from '@ap/kernel';
import { memoryStorage, noContext, testAdapter, testSession, testSpace } from '@ap/kernel/testing';
import { DetailPanelFullscreenContext, DetailPanelSlotProvider, DirtyConfirmation, useDetailPanelSlotHost } from '@ap/ui';
import { NextAnalysisRowsDrawer, type NextAnalysisRows } from '../../chart/NextAnalysisRowsDrawer';
import { DetailDrawer } from '../DetailDrawer';
import { PanelSettingsDrawer } from '../../workspace/PanelSettingsDrawer';

const registry = createRegistry({
  spaces: [testSpace({ homeMenuId: 'home' })],
  groups: [{ id: groupId('overview'), label: { ko: '개요', en: 'Overview' }, icon: House, space: spaceId('mars') }],
  menus: [{
    id: 'home', primary: true, group: groupId('overview'), label: { ko: 'home', en: 'home' }, description: { ko: '', en: '' }, path: '/', icon: House,
    permission: 'platform:view' as const, requiresScope: false, context: noContext, pageType: 'overview' as const,
    features: { export: false, savedView: false, annotate: false, compare: false }, pageKeys: [],
  }],
});
const session = testSession(['platform:view']);
const adapter = testAdapter({ session: () => session });

beforeEach(() => {
  for (const name of ['localStorage', 'sessionStorage'] as const) vi.stubGlobal(name, memoryStorage());
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  window.history.replaceState(null, '', '/');
});

function SlotHost({ name = '상세 패널' }: { name?: string }) {
  const slot = useDetailPanelSlotHost();
  return <aside ref={slot.ref} aria-label={name} />;
}

function InertBody({ children }: { children: ReactNode }) {
  const fullscreen = useContext(DetailPanelFullscreenContext);
  return <div data-test-body inert={fullscreen?.expanded || undefined}>{children}</div>;
}

function tree(ui: ReactNode, strict = false) {
  const inner = <I18nProvider><PlatformProvider adapter={adapter} registry={registry}>{ui}</PlatformProvider></I18nProvider>;
  return strict ? <StrictMode>{inner}</StrictMode> : inner;
}

const tabs = (label: string) => [{ id: 'a', label, content: <p>{label}</p> }];
const flushTask = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 50)); });

describe('DetailDrawer focus handover when explicit-return drawer closes over a returning detail (#3671)', () => {
  it.each(['detail', 'source rows'] as const)('autofocuses the first %s body when both drawers registered in the same commit', kind => {
    vi.useFakeTimers();
    const sourceRows: NextAnalysisRows<Record<string, never>, string> = {
      endpoint: defineEndpoint({
        id: 'overview.sourceRows', menuId: 'home', paramKeys: {}, permission: 'platform:view',
        requiresScope: false, context: {}, kinds: [], mergeTimeDomain: false,
      }),
      params: () => ({}),
      columns: [{ id: 'id', header: 'ID', value: row => row }],
      getRowId: row => row,
    };
    const title = kind === 'detail' ? 'Equipment Detail' : '원본 행';
    function Fixture() {
      const [settingsOpen, setSettingsOpen] = useState(true);
      const settingsTrigger = useRef<HTMLButtonElement>(null);
      return <DetailPanelSlotProvider>
        <button type="button" ref={settingsTrigger}>open settings</button>
        {kind === 'detail'
          ? <DetailDrawer title={title} focusOnOpen onClose={() => {}} tabs={tabs('Detail body')} />
          : <NextAnalysisRowsDrawer chartId="source" declaration={sourceRows} selection={{ shape: 'set', values: ['row'] }}
              formatRange={value => value} returnFocusRef={settingsTrigger} onClose={() => {}} />}
        {settingsOpen && <DetailDrawer title="Panel Settings" returnFocusRef={settingsTrigger} onClose={() => setSettingsOpen(false)} tabs={tabs('Settings body')} />}
        <SlotHost />
      </DetailPanelSlotProvider>;
    }
    render(tree(<Fixture />));
    expect(screen.queryByRole('dialog', { name: title })).toBeNull();
    fireEvent.keyDown(screen.getByRole('dialog', { name: 'Panel Settings' }), { key: 'Escape' });
    act(() => { vi.runAllTimers(); });

    const detail = screen.getByRole('dialog', { name: title });
    expect(document.activeElement).toBe(within(detail).getByRole('button', { name: '상세 닫기' }));
  });

  it('F1: closing an explicit-return drawer with Escape returns focus to its opener, not the returning detail close button', async () => {
    vi.useFakeTimers();
    function Fixture() {
      const [detailOpen, setDetailOpen] = useState(false);
      const [settingsOpen, setSettingsOpen] = useState(false);
      const settingsTrigger = useRef<HTMLButtonElement>(null);
      return <DetailPanelSlotProvider>
        <button type="button" onClick={() => setDetailOpen(true)}>open detail</button>
        <button type="button" ref={settingsTrigger} onClick={() => setSettingsOpen(true)}>open settings</button>
        {detailOpen && <DetailDrawer title="Equipment Detail" onClose={() => setDetailOpen(false)} tabs={tabs('Detail body')} />}
        {settingsOpen && <DetailDrawer title="Panel Settings" closeOnSuperseded returnFocusRef={settingsTrigger} onClose={() => setSettingsOpen(false)} tabs={tabs('Settings body')} />}
        <SlotHost />
      </DetailPanelSlotProvider>;
    }
    render(tree(<Fixture />));
    fireEvent.click(screen.getByRole('button', { name: 'open detail' }));
    expect(screen.getByRole('dialog', { name: 'Equipment Detail' })).toBeTruthy();

    const trigger = screen.getByRole('button', { name: 'open settings' });
    fireEvent.click(trigger);
    const settingsDialog = screen.getByRole('dialog', { name: 'Panel Settings' });
    expect(settingsDialog).toBeTruthy();

    fireEvent.keyDown(settingsDialog, { key: 'Escape' });
    expect(screen.queryByRole('dialog', { name: 'Panel Settings' })).toBeNull();
    expect(screen.getByRole('dialog', { name: 'Equipment Detail' })).toBeTruthy();
    act(() => { vi.runAllTimers(); });
    expect(document.activeElement).toBe(trigger);
  });

  it('F1 fallback order: when opener is unavailable on close, focus falls back to the returning detail close button before page fallback', () => {
    vi.useFakeTimers();
    function Fixture() {
      const [detailOpen, setDetailOpen] = useState(true);
      const [settingsOpen, setSettingsOpen] = useState(false);
      const [showTrigger, setShowTrigger] = useState(true);
      const settingsTrigger = useRef<HTMLButtonElement>(null);
      return <main id="platform-main" tabIndex={-1}>
        <DetailPanelSlotProvider>
          {showTrigger && <button type="button" ref={settingsTrigger} onClick={() => setSettingsOpen(true)}>open settings</button>}
          <button type="button" onClick={() => setShowTrigger(false)}>hide trigger</button>
          {detailOpen && <DetailDrawer title="Equipment Detail" onClose={() => setDetailOpen(false)} tabs={tabs('Detail body')} />}
          {settingsOpen && <DetailDrawer title="Panel Settings" closeOnSuperseded returnFocusRef={settingsTrigger} onClose={() => setSettingsOpen(false)} tabs={tabs('Settings body')} />}
          <SlotHost />
        </DetailPanelSlotProvider>
      </main>;
    }
    render(tree(<Fixture />));
    fireEvent.click(screen.getByRole('button', { name: 'open settings' }));
    fireEvent.click(screen.getByRole('button', { name: 'hide trigger' }));
    const settingsDialog = screen.getByRole('dialog', { name: 'Panel Settings' });
    fireEvent.keyDown(settingsDialog, { key: 'Escape' });
    expect(document.activeElement).toBe(document.body);
    act(() => { vi.runAllTimers(); });
    expect(document.activeElement).toBe(screen.getByRole('button', { name: '상세 닫기' }));
  });

  it('F1 outside focus: the returning detail preserves focus the user moved outside settings', () => {
    vi.useFakeTimers();
    function Fixture() {
      const [settingsOpen, setSettingsOpen] = useState(false);
      const trigger = useRef<HTMLButtonElement>(null);
      return <DetailPanelSlotProvider>
        <button type="button" ref={trigger} onClick={() => setSettingsOpen(true)}>open settings</button>
        <button type="button" onClick={() => setSettingsOpen(false)}>outside action</button>
        <DetailDrawer title="Equipment Detail" onClose={() => {}} tabs={tabs('Detail body')} />
        {settingsOpen && <DetailDrawer title="Panel Settings" focusOnOpen={false} returnFocusRef={trigger} onClose={() => setSettingsOpen(false)} tabs={tabs('Settings body')} />}
        <SlotHost />
      </DetailPanelSlotProvider>;
    }
    render(tree(<Fixture />));
    fireEvent.click(screen.getByRole('button', { name: 'open settings' }));
    const outside = screen.getByRole('button', { name: 'outside action' });
    outside.focus();
    fireEvent.click(outside);
    act(() => { vi.runAllTimers(); });

    expect(screen.getByRole('dialog', { name: 'Equipment Detail' })).toBeTruthy();
    expect(document.activeElement).toBe(outside);
  });

  it('R1: handover in one DetailPanelSlotProvider never suppresses autofocus in a second Provider', () => {
    vi.useFakeTimers();
    function Fixture() {
      const [slot1Settings, setSlot1Settings] = useState(false);
      const [slot2Detail, setSlot2Detail] = useState(false);
      const trigger1 = useRef<HTMLButtonElement>(null);
      return <>
        <DetailPanelSlotProvider>
          <button type="button" ref={trigger1} onClick={() => setSlot1Settings(true)}>slot1 settings</button>
          <button type="button" onClick={() => { setSlot1Settings(false); setSlot2Detail(true); }}>close1 open2</button>
          <DetailDrawer title="Slot 1 Detail" onClose={() => {}} tabs={tabs('S1 Detail')} />
          {slot1Settings && <DetailDrawer title="Slot 1 Settings" closeOnSuperseded returnFocusRef={trigger1} onClose={() => setSlot1Settings(false)} tabs={tabs('S1 Settings')} />}
          <SlotHost name="slot-1" />
        </DetailPanelSlotProvider>
        <DetailPanelSlotProvider>
          {slot2Detail && <DetailDrawer title="Slot 2 Detail" onClose={() => setSlot2Detail(false)} tabs={tabs('S2 Detail')} />}
          <SlotHost name="slot-2" />
        </DetailPanelSlotProvider>
      </>;
    }
    render(tree(<Fixture />, true));
    fireEvent.click(screen.getByRole('button', { name: 'slot1 settings' }));
    expect(screen.getByRole('dialog', { name: 'Slot 1 Settings' })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'close1 open2' }));
    const slot2Dialog = screen.getByRole('dialog', { name: 'Slot 2 Detail' });
    const slot2Close = within(slot2Dialog).getByRole('button', { name: '상세 닫기' });
    expect(document.activeElement).toBe(slot2Close);
    act(() => { vi.runAllTimers(); });
    // Slot 2's newly opened detail claimed focus, so Slot 1's timer must not steal it back.
    expect(document.activeElement).toBe(slot2Close);
  });

  it('S1: returning detail in StrictMode keeps the handover across effect replays and returnFocusRef changes without leaking to a later detail', () => {
    vi.useFakeTimers();
    function Fixture() {
      const [detailOpen, setDetailOpen] = useState(true);
      const [settingsOpen, setSettingsOpen] = useState(false);
      const [laterOpen, setLaterOpen] = useState(false);
      const [refFlip, setRefFlip] = useState(false);
      const detailRef1 = useRef<HTMLButtonElement>(null);
      const detailRef2 = useRef<HTMLButtonElement>(null);
      const settingsTrigger = useRef<HTMLButtonElement>(null);
      return <DetailPanelSlotProvider>
        <button type="button" ref={detailRef1}>detail ref 1</button>
        <button type="button" ref={detailRef2}>detail ref 2</button>
        <button type="button" ref={settingsTrigger} onClick={() => setSettingsOpen(true)}>open settings</button>
        <button type="button" onClick={() => setRefFlip(v => !v)}>flip detail ref</button>
        <button type="button" onClick={() => { setDetailOpen(false); setLaterOpen(true); }}>open later</button>
        {detailOpen && <DetailDrawer title="Equipment Detail" returnFocusRef={refFlip ? detailRef2 : detailRef1} onClose={() => setDetailOpen(false)} tabs={tabs('Detail body')} />}
        {settingsOpen && <DetailDrawer title="Panel Settings" closeOnSuperseded returnFocusRef={settingsTrigger} onClose={() => setSettingsOpen(false)} tabs={tabs('Settings body')} />}
        {laterOpen && <DetailDrawer title="Later Detail" onClose={() => setLaterOpen(false)} tabs={tabs('Later body')} />}
        <SlotHost />
      </DetailPanelSlotProvider>;
    }
    render(tree(<Fixture />, true));
    const trigger = screen.getByRole('button', { name: 'open settings' });
    fireEvent.click(trigger);
    const settingsDialog = screen.getByRole('dialog', { name: 'Panel Settings' });
    fireEvent.keyDown(settingsDialog, { key: 'Escape' });
    act(() => { vi.runAllTimers(); });
    expect(document.activeElement).toBe(trigger);

    // Changing returnFocusRef on the returning detail re-runs its layout effect; it must not steal focus.
    fireEvent.click(screen.getByRole('button', { name: 'flip detail ref' }));
    act(() => { vi.runAllTimers(); });
    expect(document.activeElement).toBe(trigger);

    // Re-focus trigger, flip ref via state without moving focus (simulate prop change while trigger stays focused).
    trigger.focus();
    expect(document.activeElement).toBe(trigger);
    fireEvent.click(screen.getByRole('button', { name: 'flip detail ref' }));
    // Focus stays on trigger (fireEvent.click does not move focus in jsdom); returning detail must NOT steal it.
    expect(document.activeElement).toBe(trigger);

    // Opening a brand-new later detail still autofocuses its close button (no leaked handover).
    fireEvent.click(screen.getByRole('button', { name: 'open later' }));
    const laterDialog = screen.getByRole('dialog', { name: 'Later Detail' });
    expect(document.activeElement).toBe(laterDialog.querySelector('button[aria-label="상세 닫기"]'));
  });

  it('R2 (aria-hidden): closing an explicit-return drawer through a confirm dialog over a returning detail returns focus to its opener', async () => {
    function Fixture() {
      const [settingsOpen, setSettingsOpen] = useState(false);
      const [asking, setAsking] = useState(false);
      const trigger = useRef<HTMLButtonElement>(null);
      return <DetailPanelSlotProvider>
        <button type="button" ref={trigger} onClick={() => setSettingsOpen(true)}>open settings</button>
        <DetailDrawer title="Equipment Detail" onClose={() => {}} tabs={tabs('Detail body')} />
        {settingsOpen && <DetailDrawer title="Panel Settings" closeOnSuperseded returnFocusRef={trigger} onClose={() => setAsking(true)}
          tabs={[{ id: 'a', label: 'Settings', content: <>
            <textarea aria-label="draft" />
            <DirtyConfirmation open={asking} onCancel={() => setAsking(false)} onConfirm={() => { setAsking(false); setSettingsOpen(false); }} />
          </> }]} />}
        <SlotHost />
      </DetailPanelSlotProvider>;
    }
    render(tree(<Fixture />));
    const trigger = screen.getByRole('button', { name: 'open settings' });
    fireEvent.click(trigger);
    screen.getByLabelText('draft').focus();
    fireEvent.click(screen.getByRole('button', { name: '상세 닫기' }));
    fireEvent.click(await screen.findByRole('button', { name: '이동' }));
    expect(screen.queryByRole('dialog', { name: 'Panel Settings' })).toBeNull();
    expect(screen.getByRole('dialog', { name: 'Equipment Detail' })).toBeTruthy();
    await flushTask();
    expect(document.activeElement).toBe(trigger);
  });

  it('R2 (inert): closing an expanded explicit-return drawer over a returning detail returns focus to its opener once inert clears', () => {
    vi.useFakeTimers();
    function Fixture() {
      const [settingsOpen, setSettingsOpen] = useState(false);
      const [expanded, setExpanded] = useState(false);
      const trigger = useRef<HTMLButtonElement>(null);
      return <DetailPanelSlotProvider expanded={expanded} onExpandedChange={setExpanded}>
        <div data-test-body inert={settingsOpen && expanded || undefined}>
          <button type="button" ref={trigger} onClick={() => setSettingsOpen(true)}>open settings</button>
        </div>
        <DetailDrawer title="Equipment Detail" onClose={() => {}} tabs={tabs('Detail body')} />
        {settingsOpen && <DetailDrawer title="Panel Settings" closeOnSuperseded returnFocusRef={trigger} onClose={() => setSettingsOpen(false)} tabs={tabs('Settings body')} />}
        <SlotHost />
      </DetailPanelSlotProvider>;
    }
    render(tree(<Fixture />));
    const trigger = screen.getByRole('button', { name: 'open settings' });
    fireEvent.click(trigger);
    fireEvent.click(screen.getByRole('button', { name: '크게 보기' }));
    expect(document.querySelector('[data-test-body]')?.hasAttribute('inert')).toBe(true);

    fireEvent.click(screen.getByRole('button', { name: '상세 닫기' }));
    expect(document.querySelector('[data-test-body]')?.hasAttribute('inert')).toBe(false);
    act(() => { vi.runAllTimers(); });
    expect(document.activeElement).toBe(trigger);
  });

  it.each(['inert', 'disabled'] as const)('S2 (with returning detail): closing PanelSettingsDrawer with an %s group menu focuses the returning close button', unavailable => {
    vi.useFakeTimers();
    const panel = { id: 'p1', source: { kind: 'declared', panel: 'p1' } as const, inputs: [], outputs: [] };
    const value: MenuViewPanels = { version: 1, instances: [panel] };
    function Fixture() {
      const [opener, setOpener] = useState<HTMLButtonElement | null>(null);
      const [opened, setOpened] = useState(false);
      return <main id="platform-main" tabIndex={-1}>
        <DetailPanelSlotProvider>
          <InertBody>
            <div data-dock-layout>
              <div data-dock-group-actions data-dock-active="p1">
                <button type="button" data-dock-group-menu disabled={unavailable === 'disabled' && opened} onClick={event => { setOpened(true); setOpener(event.currentTarget); }}>패널 동작</button>
              </div>
            </div>
          </InertBody>
          <DetailDrawer title="Equipment Detail" onClose={() => {}} tabs={tabs('Detail body')} />
          {opener && <PanelSettingsDrawer panel={panel} title={{ ko: '패널 1', en: 'Panel 1' }} value={value}
            trigger={opener} selectionOf={() => null} onChange={vi.fn()} onClose={() => setOpener(null)} />}
          <SlotHost />
        </DetailPanelSlotProvider>
      </main>;
    }
    render(tree(<Fixture />));
    fireEvent.click(screen.getByRole('button', { name: '패널 동작' }));
    expect(screen.getByRole('dialog', { name: '패널 1' })).toBeTruthy();

    if (unavailable === 'inert') fireEvent.click(screen.getByRole('button', { name: '크게 보기' }));
    expect(document.querySelector('[data-test-body]')?.hasAttribute('inert')).toBe(unavailable === 'inert');

    fireEvent.click(screen.getByRole('button', { name: '상세 닫기' }));
    expect(screen.queryByRole('dialog', { name: '패널 1' })).toBeNull();
    expect(screen.getByRole('dialog', { name: 'Equipment Detail' })).toBeTruthy();
    // Returning detail inherited expansion, so the dock layout stays inert.
    expect(document.querySelector('[data-test-body]')?.hasAttribute('inert')).toBe(unavailable === 'inert');

    expect(document.activeElement).toBe(document.body);
    act(() => { vi.runAllTimers(); });
    expect(document.activeElement).toBe(screen.getByRole('button', { name: '상세 닫기' }));
  });

  it('S2 (no returning detail): closing PanelSettingsDrawer when group menu is gone still falls back to #platform-main', () => {
    vi.useFakeTimers();
    const panel = { id: 'p1', source: { kind: 'declared', panel: 'p1' } as const, inputs: [], outputs: [] };
    const value: MenuViewPanels = { version: 1, instances: [panel] };
    function Fixture() {
      const [opener, setOpener] = useState<HTMLButtonElement | null>(null);
      const [showMenu, setShowMenu] = useState(true);
      return <main id="platform-main" tabIndex={-1}>
        <DetailPanelSlotProvider>
          <div data-dock-layout>
            <div data-dock-group-actions data-dock-active="p1">
              {showMenu && <button type="button" data-dock-group-menu onClick={event => setOpener(event.currentTarget)}>패널 동작</button>}
            </div>
          </div>
          <button type="button" onClick={() => setShowMenu(false)}>remove menu</button>
          {opener && <PanelSettingsDrawer panel={panel} title={{ ko: '패널 1', en: 'Panel 1' }} value={value}
            trigger={opener} selectionOf={() => null} onChange={vi.fn()} onClose={() => setOpener(null)} />}
          <SlotHost />
        </DetailPanelSlotProvider>
      </main>;
    }
    render(tree(<Fixture />));
    fireEvent.click(screen.getByRole('button', { name: '패널 동작' }));
    fireEvent.click(screen.getByRole('button', { name: 'remove menu' }));
    fireEvent.keyDown(screen.getByRole('dialog', { name: '패널 1' }), { key: 'Escape' });
    act(() => { vi.runAllTimers(); });
    expect(document.activeElement).toBe(document.getElementById('platform-main'));
  });

  it('S2 (no returning detail, outside AppShell): closing PanelSettingsDrawer when group menu is gone falls back to [data-platform-page-content]', () => {
    vi.useFakeTimers();
    const panel = { id: 'p1', source: { kind: 'declared', panel: 'p1' } as const, inputs: [], outputs: [] };
    const value: MenuViewPanels = { version: 1, instances: [panel] };
    function Fixture() {
      const [opener, setOpener] = useState<HTMLButtonElement | null>(null);
      const [showMenu, setShowMenu] = useState(true);
      return <div data-platform-page-content tabIndex={-1}>
        <DetailPanelSlotProvider>
          <div data-dock-layout>
            <div data-dock-group-actions data-dock-active="p1">
              {showMenu && <button type="button" data-dock-group-menu onClick={event => setOpener(event.currentTarget)}>패널 동작</button>}
            </div>
          </div>
          <button type="button" onClick={() => setShowMenu(false)}>remove menu</button>
          {opener && <PanelSettingsDrawer panel={panel} title={{ ko: '패널 1', en: 'Panel 1' }} value={value}
            trigger={opener} selectionOf={() => null} onChange={vi.fn()} onClose={() => setOpener(null)} />}
          <SlotHost />
        </DetailPanelSlotProvider>
      </div>;
    }
    render(tree(<Fixture />));
    fireEvent.click(screen.getByRole('button', { name: '패널 동작' }));
    fireEvent.click(screen.getByRole('button', { name: 'remove menu' }));
    fireEvent.keyDown(screen.getByRole('dialog', { name: '패널 1' }), { key: 'Escape' });
    act(() => { vi.runAllTimers(); });
    expect(document.activeElement).toBe(document.querySelector('[data-platform-page-content]'));
  });

  it('F1 (reveal): revealing the detail behind an explicit-return drawer supersedes settings and autofocuses the detail close button', () => {
    vi.useFakeTimers();
    function Fixture() {
      const [opens, setOpens] = useState(0);
      const [settingsOpen, setSettingsOpen] = useState(false);
      const trigger = useRef<HTMLButtonElement>(null);
      return <DetailPanelSlotProvider>
        <button type="button" onClick={() => setOpens(count => count + 1)}>open detail again</button>
        <button type="button" ref={trigger} onClick={() => setSettingsOpen(true)}>open settings</button>
        <DetailDrawer title="Equipment Detail" reveal={opens} onClose={() => {}} tabs={tabs('Detail body')} />
        {settingsOpen && <DetailDrawer title="Panel Settings" closeOnSuperseded returnFocusRef={trigger} onClose={() => setSettingsOpen(false)} tabs={tabs('Settings body')} />}
        <SlotHost />
      </DetailPanelSlotProvider>;
    }
    render(tree(<Fixture />));
    fireEvent.click(screen.getByRole('button', { name: 'open settings' }));
    expect(screen.getByRole('dialog', { name: 'Panel Settings' })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'open detail again' }));
    expect(screen.queryByRole('dialog', { name: 'Panel Settings' })).toBeNull();
    act(() => { vi.runAllTimers(); });
    expect(document.activeElement).toBe(screen.getByRole('button', { name: '상세 닫기' }));
  });
});
