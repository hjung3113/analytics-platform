// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { groupId, menuPermission, spaceId, type ApiResponse } from '@ap/contracts';
import { createRegistry, I18nProvider, PlatformProvider } from '@ap/kernel';
import { memoryStorage, testAdapter, testSession } from '@ap/kernel/testing';
import { LayoutDashboard } from 'lucide-react';
import { manifests } from '../index';
import HwTimePage from '../HwTimePage';

// Keep QueryView and OutcomeView real; stub only Dockview/canvas components unavailable in jsdom.
vi.mock('@ap/components', async importOriginal => {
  const actual = await importOriginal<typeof import('@ap/components')>();
  return {
    ...actual,
    PanelWorkspace: (props: import('@ap/components').PanelWorkspaceProps) => (
      <div data-testid="workspace">
        {props.panels.map(panel => (
          <section key={panel.id} aria-label={`panel ${panel.id}`}>
            {panel.render()}
          </section>
        ))}
      </div>
    ),
    AnalysisChart: () => <div data-testid="chart-stub" />,
    AnalysisChartFrame: () => <div data-testid="chart-frame-stub" />,
  };
});

const registry = createRegistry({
  permissions: [menuPermission('analytics:view')],
  spaces: [{
    id: spaceId('mars'),
    label: { ko: '분석', en: 'Analytics' },
    description: { ko: '목적', en: 'Purpose' },
    permission: menuPermission('analytics:view'),
    homeMenuId: 'hw-time',
  }],
  groups: [{ id: groupId('hwTime'), label: { ko: '동작시간분석', en: 'Operation time' }, icon: LayoutDashboard, space: spaceId('mars') }],
  menus: manifests,
});

const session = testSession(['analytics:view', 'platform:view']);
const assessments = [
  { kind: 'collection', state: 'clear' },
  { kind: 'processing_delay', state: 'clear' },
  { kind: 'coverage', state: 'clear' },
] as const;

describe('HW Time screen equipment limit guidance (#4057)', () => {
  beforeEach(() => {
    vi.stubGlobal('localStorage', memoryStorage());
    vi.stubGlobal('sessionStorage', memoryStorage());
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    window.history.replaceState(null, '', '/');
  });

  it('states the chosen count and 64 limit when the overview query returns fixed_equipment_limit: 65/64', async () => {
    const adapter = testAdapter({
      session: () => session,
      menuQuery: async (request): Promise<ApiResponse<unknown>> => {
        if (request.endpoint === 'hwTime.hierarchy') {
          return {
            outcome: 'ok',
            data: [{ id: 'PM', modules: ['PM1'], motions: ['Chuck'], modulesByMotion: { Chuck: ['PM1'] } }],
            assessments: [...assessments],
            trust: null,
            correlationId: 'limit-guidance',
          };
        }
        return {
          outcome: 'too_large',
          data: null,
          assessments: [...assessments],
          trust: null,
          correlationId: 'limit-guidance',
          message: 'fixed_equipment_limit: 65/64',
        };
      },
    });

    window.history.replaceState(null, '', '/mars/hw-time?v=1&scopeId=MEM&roomNames=PHOTO&from=2026-09-25T09:00:00&to=2026-09-26T09:00:00');
    render(
      <I18nProvider>
        <PlatformProvider adapter={adapter} registry={registry}>
          <HwTimePage params={{}} />
        </PlatformProvider>
      </I18nProvider>,
    );

    expect(await screen.findByText('고정 설비는 최대 64대입니다. 현재 65대를 선택했습니다. 설비를 64대 이하로 줄여 다시 조회하세요.')).toBeTruthy();
  });
});
