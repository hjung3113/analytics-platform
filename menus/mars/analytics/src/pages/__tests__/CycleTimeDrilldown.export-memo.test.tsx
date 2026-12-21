// @vitest-environment jsdom
import { act, cleanup, render, waitFor } from '@testing-library/react';
import { Timer } from 'lucide-react';
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest';
import { groupId, menuPermission, spaceId, type ApiResponse } from '@ap/contracts';
import { createRegistry, I18nProvider, PlatformProvider } from '@ap/kernel';
import { testAdapter, testSession } from '@ap/kernel/testing';
import { manifests } from '../../index';
import { TEST_AXES } from '../../test-axes';
import { installWorkspaceGeometry } from '../workspaceTestSupport';

const tableProps = vi.hoisted(() => ({ refs: [] as Array<Record<string, unknown>> }));
vi.mock('@ap/components', async importOriginal => {
  const actual = await importOriginal<typeof import('@ap/components')>();
  return {
    ...actual,
    PlatformDataTable: (props: Parameters<typeof actual.PlatformDataTable>[0]) => {
      tableProps.refs.push(props as Record<string, unknown>);
      const Original = actual.PlatformDataTable;
      return <Original {...props} />;
    },
  };
});

import CycleTimeDrilldown from '../CycleTimeDrilldown';

const originalScrollIntoView = HTMLElement.prototype.scrollIntoView;
let restoreGeometry = () => {};
beforeAll(() => {
  HTMLElement.prototype.scrollIntoView = vi.fn();
  restoreGeometry = installWorkspaceGeometry();
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
});
afterAll(() => {
  restoreGeometry();
  vi.restoreAllMocks();
  if (originalScrollIntoView) HTMLElement.prototype.scrollIntoView = originalScrollIntoView;
  else delete (HTMLElement.prototype as Partial<HTMLElement>).scrollIntoView;
});
afterEach(() => {
  cleanup();
  tableProps.refs = [];
});

const registry = createRegistry({
  permissions: [menuPermission('analytics:view')],
  spaces: [{ id: spaceId('mars'), label: { ko: '분석', en: 'Analytics' }, description: { ko: '목적', en: 'Purpose' }, permission: menuPermission('analytics:view'), homeMenuId: 'productivity-overview' }],
  groups: [{ id: groupId('analytics'), label: { ko: '생산성 분석', en: 'Productivity' }, icon: Timer, space: spaceId('mars') }],
  menus: manifests,
});

const session = testSession(['analytics:view', 'platform:view'], { user: { id: 'analyst-a', name: 'analyst-a', title: { ko: '분석가', en: 'Analyst' } } });
const empty: ApiResponse<never> = { outcome: 'empty', data: null, assessments: [], trust: null, correlationId: 'fixture' };
const adapter = testAdapter({
  session: () => session,
  menuQuery: async () => empty,
  saveAnnotation: async () => empty,
  usageSummary: async () => empty,
  auditTrail: async () => empty,
  entityAudit: async () => empty,
  accessDirectory: async () => empty,
});

it('reuses the slow-executions table element across equal confirmed parent renders', async () => {
  window.history.replaceState(null, '', '/analytics/cycle-time?v=1&scopeId=MEM&roomNames=PHOTO&from=2026-09-26T00:00:00&to=2026-09-26T09:00:00');
  const tree = () => (
    <I18nProvider>
      <PlatformProvider equipmentAxes={TEST_AXES} adapter={adapter} registry={registry}>
        <CycleTimeDrilldown params={{}} />
      </PlatformProvider>
    </I18nProvider>
  );
  const ui = render(tree());
  await waitFor(() => expect(tableProps.refs.length).toBeGreaterThan(0));
  const before = tableProps.refs.at(-1)!;
  expect(before.export).toBeDefined();
  act(() => { ui.rerender(tree()); });
  expect(tableProps.refs.length).toBeGreaterThan(1);
  const after = tableProps.refs.at(-1)!;
  expect(after).toBe(before);
  expect(after.export).toBe(before.export);
});
