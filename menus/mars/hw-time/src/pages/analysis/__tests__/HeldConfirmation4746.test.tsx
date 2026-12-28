// @vitest-environment jsdom
import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { LayoutDashboard } from 'lucide-react';
import type { OpenPanel, PanelWorkspaceProps } from '@ap/components';
import { groupId, menuPermission, spaceId, type ApiResponse, type MenuQuery } from '@ap/contracts';
import { createRegistry, I18nProvider, PlatformProvider } from '@ap/kernel';
import { memoryStorage, testAdapter, testSession } from '@ap/kernel/testing';
import { manifests } from '../../../index';
import { fixtureHierarchy } from '../hierarchy.fixtures';
import HwTimePage from '../../../HwTimePage';

const injected = vi.hoisted(() => ({
  problem: null as OpenPanel['problem'],
  confirmAction: null as OpenPanel['confirmAction'],
}));

vi.mock('@ap/components', async importOriginal => {
  const actual = await importOriginal<typeof import('@ap/components')>();
  return {
    ...actual,
    PanelWorkspace: (p: PanelWorkspaceProps) => (
      <div data-testid="workspace">
        <div role="tablist">
          {p.panels.map(panel => (
            <button key={panel.id} role="tab" aria-description={panel.badge?.description.ko}>{panel.id}</button>
          ))}
        </div>
        {p.panels.map(panel => (
          <section key={panel.id} aria-label={`panel ${panel.id}`}>{panel.render()}</section>
        ))}
      </div>
    ),
    AnalysisChart: () => <div data-testid="chart" />,
    AnalysisChartFrame: () => <div data-testid="chart-frame" />,
    useWorkspacePanels: ((...args: Parameters<typeof actual.useWorkspacePanels>) => {
      const panels = actual.useWorkspacePanels(...args);
      if (injected.problem === null) return panels;
      return {
        ...panels,
        open: panels.open.map(open => open.panel === 'table'
          ? {
            ...open,
            mode: 'hold' as const,
            held: {},
            instance: {
              ...open.instance,
              inputs: [{ key: 'motionEquipment', from: 'held-source.motionEquipment', mode: 'hold' as const, value: { shape: 'set' as const, values: [] } }],
            },
            problem: injected.problem,
            confirmAction: injected.confirmAction,
          }
          : open),
      };
    }) as typeof actual.useWorkspacePanels,
  };
});

const registry = createRegistry({
  permissions: [menuPermission('analytics:view')],
  spaces: [{ id: spaceId('mars'), label: { ko: '분석', en: 'Analytics' }, description: { ko: '목적', en: 'Purpose' }, permission: menuPermission('analytics:view'), homeMenuId: 'hw-time' }],
  groups: [{ id: groupId('hwTime'), label: { ko: '동작시간분석', en: 'Operation time' }, icon: LayoutDashboard, space: spaceId('mars') }],
  menus: manifests,
});

const answer = (request: MenuQuery): ApiResponse<unknown> => ({
  outcome: 'ok',
  data: request.endpoint === 'hwTime.hierarchy' ? fixtureHierarchy
    : request.endpoint === 'hwTime.matrix' ? { equipment: [], modules: [], motions: [], cells: [], limits: { maxRows: 96 } }
    : request.endpoint === 'hwTime.runs' ? { points: [], daily: [], shown: 0, total: 0, bounds: [] }
    : { rows: [], total: 0 },
  assessments: [{ kind: 'collection', state: 'clear' }, { kind: 'processing_delay', state: 'clear' }, { kind: 'coverage', state: 'clear' }],
  trust: null,
  correlationId: 'held-confirm-fixture',
});

afterEach(() => {
  injected.problem = null;
  injected.confirmAction = null;
  cleanup();
  vi.unstubAllGlobals();
  window.history.replaceState(null, '', '/');
});

it.each([
  ['checking', null, '유지한 설비를 확인하는 중입니다.'],
  ['unconfirmed', 'keepConfirmed', '유지한 설비 가운데 지금 확인할 수 없는 것이 있어 표시하지 않습니다.'],
  ['checkFailed', 'retry', '유지한 설비를 확인하지 못했습니다.'],
] as const)('lets the SDK draw %s and hides the rejected badge on a held table', async (problem, confirmAction, expectedSentence) => {
  vi.stubGlobal('localStorage', memoryStorage());
  injected.problem = problem;
  injected.confirmAction = confirmAction;
  const session = testSession(['analytics:view', 'platform:view']);
  const adapter = testAdapter({ session: () => session, menuQuery: async request => answer(request) });
  window.history.replaceState(null, '', '/mars/hw-time?view=overview&v=1&scopeId=MEM&from=2026-09-19T09:00:00&to=2026-09-26T09:00:00&roomNames=PHOTO&moduleType=PM&drillMotion=Chuck&drillModule=PM1&pins=table');

  render(
    <I18nProvider>
      <PlatformProvider adapter={adapter} registry={registry}>
        <HwTimePage params={{}} />
      </PlatformProvider>
    </I18nProvider>,
  );

  const tableRegion = within(await screen.findByRole('region', { name: 'panel table' }));
  expect(await tableRegion.findByText(expectedSentence)).toBeTruthy();

  const tableTab = screen.getByRole('tab', { name: 'table' });
  expect(tableTab.getAttribute('aria-description')).toBeNull();
});
