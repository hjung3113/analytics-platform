import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { House } from 'lucide-react';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { groupId, spaceId } from '@ap/contracts';
import { I18nProvider, PlatformProvider, createRegistry } from '@ap/kernel';
import { memoryStorage, noContext, testAdapter, testSession, testSpace } from '@ap/kernel/testing';
import { installResizeObserver } from '../../dock/__tests__/harness';
import { PanelWorkspace, type PanelWorkspaceLayout, type PanelWorkspaceProps } from '../PanelWorkspace';

// The engine's api, taken from its ready event: the test reaches the real engine through the components engine seam.
const engine = await vi.hoisted(async () => (await import('../../testing-engines')).probeDockEngine());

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
// One session for every read: a new session object is a new generation and reads again (ADR-0086).
const session = testSession(['platform:view'], { user: { id: 'u1', name: 'u', title: { ko: 'u', en: 'u' } } });
const adapter = testAdapter({ session: () => session });

const clicked = vi.fn();
const group = (panels: string[]): PanelWorkspaceLayout => ({ type: 'group', panels });
const PROPS: PanelWorkspaceProps = {
  panels: [
    { id: 'trend', title: { ko: '추세', en: 'Trend' }, primary: true, render: () => <div>probe trend</div> },
    { id: 'selector', title: { ko: '선택기', en: 'Selector' }, render: () => <button onClick={clicked}>peeked action</button> },
  ],
  presets: [{ id: 'balanced', label: { ko: '균형', en: 'Balanced' }, layout: group(['trend']) }],
  initialPreset: 'balanced', initialMode: 'fit', persistKey: 'peek', label: { ko: '작업 영역 패널', en: 'Analysis panels' },
};

beforeEach(() => {
  vi.stubGlobal('localStorage', memoryStorage());
  vi.stubGlobal('sessionStorage', memoryStorage());
  vi.useFakeTimers({ shouldAdvanceTime: true });
  observer.resize(1200, 600);
  window.history.replaceState(null, '', '/?from=2026-09-01T00:00:00&to=2026-09-02T00:00:00');
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); window.history.replaceState(null, '', '/'); });

describe('PanelWorkspace: a click inside the peeked panel (#3999)', () => {
  it.each([
    { edge: 'top', collapse: '위로 접기' },
    { edge: 'left', collapse: '왼쪽으로 접기' },
  ])('$edge edge: a click inside the peek reaches the panel and keeps the peek open', async ({ collapse }) => {
    render(<I18nProvider><PlatformProvider adapter={adapter} registry={registry}><PanelWorkspace {...PROPS} /></PlatformProvider></I18nProvider>);
    await screen.findAllByRole('tab');
    expect(engine.api).toBeDefined();
    // The group actions belong to the active tab's panel.
    await userEvent.click(document.querySelector<HTMLElement>('[role="tab"][data-tab-panel-id="selector"]')!);
    await userEvent.click(screen.getByRole('button', { name: '선택기 동작' }));
    await userEvent.click(await screen.findByRole('menuitem', { name: collapse }));
    const chip = document.querySelector<HTMLElement>('[data-workspace-edge-panel="selector"]')!;
    await userEvent.click(chip);
    await waitFor(() => expect(document.querySelector('[data-dock-floating="selector"]')).not.toBeNull());
    await userEvent.click(screen.getByRole('button', { name: 'peeked action' }));
    expect(clicked).toHaveBeenCalledTimes(1);
    expect(document.querySelector('[data-dock-floating="selector"]')).not.toBeNull();
    // The outside click still closes it, and focus returns to the chip.
    act(() => { fireEvent.pointerDown(document.body); });
    await waitFor(() => expect(document.querySelector('[data-dock-floating="selector"]')).toBeNull());
    expect(chip).toHaveFocus();
  });
});
