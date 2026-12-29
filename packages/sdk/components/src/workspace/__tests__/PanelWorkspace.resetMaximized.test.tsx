import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { House } from 'lucide-react';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { groupId, spaceId } from '@ap/contracts';
import { I18nProvider, PlatformProvider, createRegistry } from '@ap/kernel';
import { memoryStorage, noContext, testAdapter, testSession, testSpace } from '@ap/kernel/testing';
import { group, installResizeObserver, row } from '../../dock/__tests__/harness';
import { PanelWorkspace, type PanelWorkspaceProps } from '../PanelWorkspace';

vi.mock('../../chart/EChartImpl', () => ({ default: () => <div role="img" aria-label="plot" /> }));

const observer = installResizeObserver();
beforeAll(() => { observer.resize(1200, 600); });
afterAll(() => { observer.restore(); });

const label = (text: string) => ({ ko: text, en: text });
const apply = { ...noContext, time: 'apply' as const };
const registry = createRegistry({
  spaces: [testSpace()],
  groups: [{ id: groupId('overview'), label: label('개요'), icon: House, space: spaceId('mars') }],
  menus: [{
    id: 'home', group: groupId('overview'), primary: true, label: label('홈'), description: label(''), path: '/',
    icon: House, permission: 'platform:view', requiresScope: false, context: apply, pageType: 'analysis',
    features: { export: false, savedView: false, annotate: false, compare: false }, pageKeys: [],
  }],
});
const session = testSession(['platform:view'], { user: { id: 'u1', name: 'u', title: label('u') } });
const adapter = testAdapter({ session: () => session });

const PROPS: PanelWorkspaceProps = {
  panels: [
    { id: 'trend', title: label('추세'), primary: true, render: () => <div>trend body</div> },
    { id: 'detail', title: label('상세'), render: () => <div>detail body</div> },
    { id: 'selector', title: label('선택기'), collapse: { summary: label('요약') }, render: () => <div>selector body</div> },
  ],
  presets: [
    { id: 'balanced', label: label('균형'), layout: row([50, 50], group(['trend']), group(['detail', 'selector'], 'detail')) },
    { id: 'focused', label: label('집중'), layout: row([50, 50], group(['detail']), group(['trend'])) },
  ],
  initialPreset: 'balanced',
  initialMode: 'fit',
  persistKey: 'reset-maximized',
  label: label('작업 영역 패널'),
};

const queryTab = (id: string) => document.querySelector<HTMLElement>(`[role="tab"][data-tab-panel-id="${id}"]`);
const queryBody = (id: string) => document.querySelector<HTMLElement>(`[data-dock-panel="${id}"]`);
const queryFloating = (id: string) => document.querySelector<HTMLElement>(`[data-dock-floating="${id}"]`);
const queryEdgeChip = (id: string) => document.querySelector<HTMLElement>(`[data-workspace-edge-panel="${id}"]`);

async function mountMaximizedWithPeek() {
  const user = userEvent.setup();
  render(
    <I18nProvider>
      <PlatformProvider adapter={adapter} registry={registry}>
        <PanelWorkspace {...PROPS} />
      </PlatformProvider>
    </I18nProvider>,
  );
  await screen.findByRole('tab', { name: '추세' });
  await waitFor(() => {
    expect(queryBody('trend')).toHaveAttribute('data-dock-visible', 'true');
    expect(queryBody('detail')).toHaveAttribute('data-dock-visible', 'true');
  });

  // Collapse selector to the left edge.
  await user.click(queryTab('selector')!);
  await user.click(screen.getByRole('button', { name: '선택기 동작' }));
  await user.click(await screen.findByRole('menuitem', { name: '왼쪽으로 접기' }));
  await waitFor(() => expect(queryEdgeChip('selector')).not.toBeNull());

  // Maximize trend via its real header control, then open selector as a floating peek.
  await user.click(screen.getByRole('button', { name: '추세 최대화' }));
  await waitFor(() => {
    expect(screen.getByRole('button', { name: '원래 크기로' })).toBeInTheDocument();
    expect(queryBody('detail')).toHaveAttribute('data-dock-visible', 'false');
  });
  await user.click(queryEdgeChip('selector')!);
  await waitFor(() => {
    expect(queryFloating('selector')).not.toBeNull();
    expect(screen.getByRole('button', { name: '원래 크기로' })).toBeInTheDocument();
  });

  return user;
}

beforeEach(() => {
  vi.stubGlobal('localStorage', memoryStorage());
  vi.stubGlobal('sessionStorage', memoryStorage());
  observer.resize(1200, 600);
  window.history.replaceState(null, '', '/?from=2026-09-01T00:00:00&to=2026-09-02T00:00:00');
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  window.history.replaceState(null, '', '/');
});

describe('PanelWorkspace: reset and preset exit maximize and close peek (#4493 F1)', () => {
  it('기본 배치 exits maximize, closes a floating peek, and restores the default multi-panel layout', async () => {
    const user = await mountMaximizedWithPeek();

    await user.click(screen.getByRole('button', { name: '기본 배치' }));

    await waitFor(() => {
      expect(screen.queryByRole('button', { name: '원래 크기로' })).toBeNull();
      expect(queryBody('trend')).toHaveAttribute('data-dock-visible', 'true');
      expect(queryBody('detail')).toHaveAttribute('data-dock-visible', 'true');
      expect(queryFloating('selector')).toBeNull();
      expect(queryEdgeChip('selector')).toBeNull();
      expect(queryTab('selector')).not.toBeNull();
    });
  });

  it('picking a preset exits maximize, closes a floating peek, and applies the chosen preset layout', async () => {
    const user = await mountMaximizedWithPeek();

    await user.click(screen.getByRole('radio', { name: '집중' }));

    await waitFor(() => {
      expect(screen.getByRole('radio', { name: '집중' })).toBeChecked();
      expect(screen.queryByRole('button', { name: '원래 크기로' })).toBeNull();
      expect(queryBody('trend')).toHaveAttribute('data-dock-visible', 'true');
      expect(queryBody('detail')).toHaveAttribute('data-dock-visible', 'true');
      expect(queryFloating('selector')).toBeNull();
      // The focused preset puts detail before trend in reading order.
      const order = [...document.querySelectorAll<HTMLElement>('[role="tab"][data-tab-panel-id]')]
        .map(tab => tab.dataset.tabPanelId);
      expect(order.indexOf('detail')).toBeLessThan(order.indexOf('trend'));
    });
  });
});
