import { useState } from 'react';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { House } from 'lucide-react';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { groupId, spaceId } from '@ap/contracts';
import { I18nProvider, PlatformProvider, createRegistry } from '@ap/kernel';
import { memoryStorage, noContext, testAdapter, testSession, testSpace } from '@ap/kernel/testing';
import { AnalysisChartFrame } from '../../chart/AnalysisChartFrame';
import { installResizeObserver } from '../../dock/__tests__/harness';
import { PanelWorkspace, type PanelWorkspaceLayout, type PanelWorkspaceProps } from '../PanelWorkspace';

vi.mock('../../chart/EChartImpl', () => ({ default: () => <div role="img" aria-label="plot" /> }));

const observer = installResizeObserver();
beforeAll(() => { observer.resize(1200, 600); });
afterAll(() => { observer.restore(); });

const apply = { ...noContext, time: 'apply' as const };
const registry = createRegistry({
  spaces: [testSpace()],
  groups: [{ id: groupId('overview'), label: { ko: '개요', en: 'Overview' }, icon: House, space: spaceId('mars') }],
  menus: [{ id: 'home', group: groupId('overview'), primary: true, label: { ko: '홈', en: 'Home' }, description: { ko: '', en: '' }, path: '/', icon: House, permission: 'platform:view', requiresScope: false, context: apply, pageType: 'analysis', features: { export: false, savedView: false, annotate: false, compare: false }, pageKeys: [] }],
});
const session = testSession(['platform:view'], { user: { id: 'u1', name: 'u', title: { ko: 'u', en: 'u' } } });
const adapter = testAdapter({ session: () => session });

const group = (panels: string[]): PanelWorkspaceLayout => ({ type: 'group', panels });

function makeProps(trendRender: () => React.ReactNode): PanelWorkspaceProps {
  return {
    panels: [
      { id: 'trend', title: { ko: '추세', en: 'Trend' }, primary: true, render: trendRender },
      { id: 'selector', title: { ko: '선택기', en: 'Selector' }, render: () => <button type="button">peeked action</button> },
    ],
    presets: [{ id: 'balanced', label: { ko: '균형', en: 'Balanced' }, layout: group(['trend']) }],
    initialPreset: 'balanced',
    initialMode: 'fit',
    persistKey: 'peek-focus',
    label: { ko: '작업 영역 패널', en: 'Analysis panels' },
  };
}

function pointerEvent(type: string, pointerType: 'mouse' | 'touch', pointerId = 1) {
  return Object.assign(new MouseEvent(type, { bubbles: true, cancelable: true }), {
    pointerId,
    pointerType,
    isPrimary: true,
  });
}

async function openLeftEdgePeek() {
  await screen.findAllByRole('tab');
  await userEvent.click(document.querySelector<HTMLElement>('[role="tab"][data-tab-panel-id="selector"]')!);
  await userEvent.click(screen.getByRole('button', { name: '선택기 동작' }));
  await userEvent.click(await screen.findByRole('menuitem', { name: '왼쪽으로 접기' }));
  const chip = document.querySelector<HTMLElement>('[data-workspace-edge-panel="selector"]')!;
  await userEvent.click(chip);
  await waitFor(() => expect(document.querySelector('[data-dock-floating="selector"]')).not.toBeNull());
  return chip;
}

beforeEach(() => {
  vi.stubGlobal('localStorage', memoryStorage());
  vi.stubGlobal('sessionStorage', memoryStorage());
  observer.resize(1200, 600);
  window.history.replaceState(null, '', '/?from=2026-09-01T00:00:00&to=2026-09-02T00:00:00');
});
afterEach(() => {
  cleanup();
  if (vi.isFakeTimers()) vi.advanceTimersByTime(400);
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  window.history.replaceState(null, '', '/');
});

describe('PanelWorkspace peek focus hand-off (#4831 C2, C3)', () => {
  it('C2: cancelled outside touch does not exempt a later press on the same button', async () => {
    render(
      <I18nProvider>
        <PlatformProvider adapter={adapter} registry={registry}>
          <PanelWorkspace {...makeProps(() => <div>probe trend</div>)} />
          <button type="button">outside action</button>
        </PlatformProvider>
      </I18nProvider>,
    );
    await openLeftEdgePeek();
    const peekedAction = screen.getByRole('button', { name: 'peeked action' });
    const outsideButton = screen.getByRole('button', { name: 'outside action' });
    act(() => { peekedAction.focus(); });

    vi.useFakeTimers();
    act(() => {
      outsideButton.dispatchEvent(pointerEvent('pointerdown', 'touch', 1));
      outsideButton.dispatchEvent(pointerEvent('pointercancel', 'touch', 1));
    });
    expect(document.querySelector('[data-dock-floating="selector"]')).toBeNull();

    // A new press focuses the outside button; the cancelled touch's exemption must already be gone.
    act(() => {
      outsideButton.dispatchEvent(pointerEvent('pointerdown', 'mouse', 2));
      outsideButton.focus();
    });
    expect(outsideButton).toHaveFocus();

    act(() => { vi.advanceTimersByTime(350); });
    expect(outsideButton).toHaveFocus();
  });

  it.each(['button', 'child'] as const)(
    'C2: ordinary outside mouse press on %s still hands focus to the edge chip',
    async targetKind => {
      render(
        <I18nProvider>
          <PlatformProvider adapter={adapter} registry={registry}>
            <PanelWorkspace {...makeProps(() => <div>probe trend</div>)} />
            <button type="button"><span>outside label</span></button>
          </PlatformProvider>
        </I18nProvider>,
      );
      const chip = await openLeftEdgePeek();
      const peekedAction = screen.getByRole('button', { name: 'peeked action' });
      const outsideButton = screen.getByRole('button', { name: 'outside label' });
      const pressed = targetKind === 'child' ? outsideButton.querySelector('span')! : outsideButton;
      act(() => { peekedAction.focus(); });

      vi.useFakeTimers();
      act(() => {
        pressed.dispatchEvent(pointerEvent('pointerdown', 'mouse', 1));
        outsideButton.focus();
      });
      expect(document.querySelector('[data-dock-floating="selector"]')).toBeNull();
      expect(outsideButton).toHaveFocus();

      act(() => { vi.advanceTimersByTime(350); });
      expect(chip).toHaveFocus();
    },
  );

  it('C3: chart header replacement from plain ⋯ to merged More does not cancel peek edge focus', async () => {
    let setLoaded!: (ready: boolean) => void;
    function LoadingTrend() {
      const [loaded, update] = useState(false);
      setLoaded = update;
      return loaded ? <AnalysisChartFrame chartId="trend-chart" title="Trend" unit="s" series={[]} xType="category" /> : <p>Loading</p>;
    }
    render(
      <I18nProvider>
        <PlatformProvider adapter={adapter} registry={registry}>
          <PanelWorkspace {...makeProps(() => <LoadingTrend />)} />
          <button type="button">outside action</button>
        </PlatformProvider>
      </I18nProvider>,
    );
    const chip = await openLeftEdgePeek();
    const plainMore = screen.getByRole('button', { name: '추세 동작' });
    const outsideButton = screen.getByRole('button', { name: 'outside action' });
    act(() => { plainMore.focus(); });
    expect(plainMore).toHaveFocus();

    vi.useFakeTimers();
    act(() => {
      outsideButton.dispatchEvent(pointerEvent('pointerdown', 'touch', 1));
    });
    expect(document.querySelector('[data-dock-floating="selector"]')).toBeNull();

    // Chart finishes loading and swaps plain ⋯ for merged More while the edge hand-off is pending.
    act(() => { setLoaded(true); });
    expect(screen.getByRole('button', { name: / 더보기$/ })).toHaveFocus();

    act(() => { vi.advanceTimersByTime(350); });
    expect(chip).toHaveFocus();
  });

  it('C2: unmounting workspace cleans up focusEdge listeners', async () => {
    const view = render(
      <I18nProvider>
        <PlatformProvider adapter={adapter} registry={registry}>
          <PanelWorkspace {...makeProps(() => <div>probe trend</div>)} />
          <button type="button">outside action</button>
        </PlatformProvider>
      </I18nProvider>,
    );
    await openLeftEdgePeek();
    const outsideButton = screen.getByRole('button', { name: 'outside action' });

    const tracked = new Set<string>();
    const types = new Set(['focusin', 'pointercancel', 'pointerdown', 'keydown']);
    const listeners = new Map<EventListenerOrEventListenerObject, number>();
    let nextId = 1;
    const keyOf = (type: string, listener: EventListenerOrEventListenerObject, options: unknown) => {
      let id = listeners.get(listener);
      if (!id) { id = nextId++; listeners.set(listener, id); }
      const capture = typeof options === 'boolean' ? options : Boolean((options as AddEventListenerOptions | undefined)?.capture);
      return `${type}:${id}:${capture}`;
    };
    const realAdd = document.addEventListener.bind(document);
    const realRemove = document.removeEventListener.bind(document);
    vi.spyOn(document, 'addEventListener').mockImplementation((type, listener, options) => {
      if (types.has(type) && listener) tracked.add(keyOf(type, listener, options));
      realAdd(type, listener, options);
    });
    vi.spyOn(document, 'removeEventListener').mockImplementation((type, listener, options) => {
      if (types.has(type) && listener) tracked.delete(keyOf(type, listener, options));
      realRemove(type, listener, options);
    });

    vi.useFakeTimers();
    act(() => {
      outsideButton.dispatchEvent(pointerEvent('pointerdown', 'touch', 1));
    });
    expect(tracked.size).toBeGreaterThan(0);

    view.unmount();
    act(() => { vi.advanceTimersByTime(35); });
    expect(tracked.size).toBe(0);
  });
});
