// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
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

/** How many times `CycleTimeDrilldown` itself rendered: a rerender of the page is confirmed by this count, not assumed. */
const pageRenders = vi.hoisted(() => ({ count: 0 }));
vi.mock('../CycleTimeDrilldown', async importOriginal => {
  const actual = await importOriginal<typeof import('../CycleTimeDrilldown')>();
  return { ...actual, default: (props: Parameters<typeof actual.default>[0]) => { pageRenders.count += 1; return <actual.default {...props} />; } };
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
  pageRenders.count = 0;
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

const pageParams = {};
const tree = () => (
  <I18nProvider>
    <PlatformProvider equipmentAxes={TEST_AXES} adapter={adapter} registry={registry}>
      <CycleTimeDrilldown params={pageParams} />
    </PlatformProvider>
  </I18nProvider>
);
const PAGE_URL = '/analytics/cycle-time?v=1&scopeId=MEM&roomNames=PHOTO&from=2026-09-26T00:00:00&to=2026-09-26T09:00:00';
/** The table calls and page renders as one stamp: both are read together, so a baseline is a point both settled at. */
const stamp = () => `${pageRenders.count}:${tableProps.refs.length}`;
/** Waits until the page shows `wanted` and then nothing renders or calls the table for `QUIET_POLLS` polls in a row. */
const settled = async (wanted: () => boolean) => {
  await waitFor(() => expect(wanted()).toBe(true));
  let last = '', stable = 0;
  for (let poll = 0; stable < QUIET_POLLS && poll < 400; poll++) {
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 25)); });
    stable = stamp() === last ? stable + 1 : 0;
    last = stamp();
  }
  expect(stable).toBe(QUIET_POLLS);
};
const QUIET_POLLS = 20;

it('reuses the slow-executions table element across equal confirmed parent renders', async () => {
  window.history.replaceState(null, '', PAGE_URL);
  const ui = render(tree());
  await settled(() => tableProps.refs.length > 0);
  const baseline = tableProps.refs.length;
  const rendersBefore = pageRenders.count;
  expect(tableProps.refs.at(-1)!.export).toBeDefined();
  // Same props, same URL, same Context: nothing the table is built from changed.
  act(() => { ui.rerender(tree()); });
  await settled(() => pageRenders.count > rendersBefore);
  expect(tableProps.refs.length).toBe(baseline);
});

it('keeps the export object when a change unrelated to it does rerender the table', async () => {
  window.history.replaceState(null, '', PAGE_URL);
  render(tree());
  await settled(() => tableProps.refs.length > 0);
  const before = tableProps.refs.at(-1)!;
  expect(before.export).toBeDefined();
  // Refresh reads the page's queries again under a new request key: the table must render for it, with the same rows and filters to export.
  // The action sits in the page header's «더보기» menu.
  fireEvent.click(screen.getByRole('button', { name: '더보기' }));
  const baseline = tableProps.refs.length;
  fireEvent.click(await screen.findByRole('button', { name: '새로고침' }));
  await waitFor(() => expect(tableProps.refs.length).toBeGreaterThan(baseline));
  await settled(() => tableProps.refs.at(-1) !== before);
  expect(tableProps.refs.at(-1)).not.toBe(before);
  expect(tableProps.refs.at(-1)!.export).toBe(before.export);
});
