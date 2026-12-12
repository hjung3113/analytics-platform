// @vitest-environment jsdom
import { Suspense } from 'react';
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { Settings } from 'lucide-react';
import type { startAppHost } from '@ap/app-host';
import { AnalysisSelectionChipZone } from '@ap/components';
import { groupId, menuPermission, spaceId, type ApiResponse, type MenuQuery } from '@ap/contracts';
import { createRegistry, I18nProvider, PlatformProvider } from '@ap/kernel';
import { memoryStorage, settleQueries, testAdapter, testSession, testSpace } from '@ap/kernel/testing';
import { manifests } from '@ap/menu-configuration';
import { manifests as hwTimeMenus } from '@ap/menu-hw-time';
import { stubCompactTableGeometry } from '@ap/components/testing';

const canvas = await vi.hoisted(async () => (await import('@ap/components/testing/engines')).mockEchartsCanvas());
vi.mock('#platform-assembly', () => ({ createAssembly: vi.fn() }));
vi.mock('@ap/app-host', async original => {
  const appHost = await original<typeof import('@ap/app-host')>();
  return {
    ...appHost,
    startAppHost: async ({ declarations, onAssembly }: Parameters<typeof startAppHost>[0]) => {
      onAssembly?.({ adapter: testAdapter(), topBarTools: null }, appHost.buildRegistry(declarations));
    },
  };
});

// Run the real source registration in the composition entry point without starting the app.
beforeAll(async () => {
  const root = document.createElement('div');
  root.id = 'root';
  document.body.append(root);
  try {
    await import('../../main');
  } finally {
    root.remove();
  }
}, 30_000);

const equipment = ['SYNTH-A', 'SYNTH-B'];
const [day16, day17, day18] = ['2026-11-16', '2026-11-17', '2026-11-18'] as const;
const period = { from: `${day16}T00:00:00`, to: '2026-11-19T00:00:00' };
const changeAt = (day: string) => `${day}T01:00:00Z`;
const rowId = 'cfg-000000';
const motion = { moduleType: 'LK', module: 'LK1', motion: 'Pump' };
const item = {
  id: rowId, linkedMotion: motion, key: rowId, module: 'PM1', category: 'Gas', item: 'Pressure', filename: 'synthetic.cfg', group: 'PM1 / Gas',
  coreKnown: true, diff: true, violation: false, missing: false, notComparable: false, source: 'synthetic', collectedAt: changeAt(day16),
  values: Object.fromEntries(equipment.map(id => [id, { value: 120, state: 'diff' }])),
};
const session = testSession(['analytics:view']);
const ok = (data: unknown): ApiResponse<unknown> => ({ outcome: 'ok', data, assessments: [
  { kind: 'collection', state: 'unknown', reason: 'source_unavailable' }, { kind: 'coverage', state: 'unknown', reason: 'source_unavailable' },
], trust: null, correlationId: 'synthetic-lent-range' });

function answer({ endpoint }: MenuQuery): ApiResponse<unknown> {
  switch (endpoint) {
    case 'configuration.tree':
      return ok({
        equipment, nodes: [{ id: rowId, item, label: item.item, level: 2, kind: 'leaf', hasChildren: false, expanded: false, differences: 1 }],
        offset: 0, totalVisible: 1, totalItems: 1, expanded: [], sameColumns: [], firstItem: rowId,
        counts: { all: 1, review: 1, diff: 1, missing: 0, violation: 0 },
      });
    case 'configuration.lending': return ok({ linkedMotion: motion });
    case 'configuration.history':
      return ok({ item: item.item, valueType: 'number', series: equipment.map(id => ({ equipment: id, points: [
        { at: `${period.from}Z`, value: 120 }, { at: changeAt(day16), value: 125 }, { at: changeAt(day17), value: 130 },
      ] })) });
    case 'hwTime.runs': {
      const daily = [day16, day17, day18].flatMap(day => equipment.map(equipmentId => {
        const judgement = { value: 3, lower: 2, upper: 4, status: 'normal' };
        return {
          id: `${day}/${equipmentId}`, equipmentId, at: `${day}T00:00:00`, moduleId: motion.module, motion: motion.motion,
          seconds: 3, judgement, motions: { Pump: judgement }, module: judgement,
        };
      }));
      const response = ok({ daily, points: [], bounds: [], total: daily.length, shown: 0 });
      return { ...response, assessments: [...response.assessments, { kind: 'processing_delay', state: 'clear' }] };
    }
    default: return { ...ok(null), outcome: 'empty' };
  }
}

const originalScrollIntoView = HTMLElement.prototype.scrollIntoView;
let restoreGeometry: () => void;
beforeEach(() => {
  vi.stubGlobal('localStorage', memoryStorage());
  vi.stubGlobal('sessionStorage', memoryStorage());
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} unobserve() {} });
  HTMLElement.prototype.scrollIntoView = vi.fn();
  restoreGeometry = stubCompactTableGeometry(1440);
  canvas.options.length = 0;
});
afterEach(() => {
  cleanup();
  restoreGeometry();
  if (originalScrollIntoView) HTMLElement.prototype.scrollIntoView = originalScrollIntoView;
  else Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView');
  vi.unstubAllGlobals();
});

async function mount({ connected }: { connected: boolean }) {
  const menus = connected ? manifests : manifests.map(menu => ({
    ...menu, lentPanels: menu.lentPanels?.map(binding => ({ ...binding, outputs: undefined })),
  }));
  const registry = createRegistry({
    permissions: [menuPermission('analytics:view')], spaces: [testSpace({ homeMenuId: 'configuration' })],
    groups: [
      { id: groupId('configuration'), space: spaceId('mars'), label: { ko: '설정', en: 'Configuration' }, icon: Settings },
      { id: groupId('hwTime'), space: spaceId('mars'), label: { ko: 'HW Time', en: 'HW Time' }, icon: Settings },
    ],
    menus: [...menus, ...hwTimeMenus],
  });
  const search = new URLSearchParams({ v: '1', scopeId: 'MEM', ...period, status: 'all', trendItem: rowId });
  for (const id of equipment) search.append('selectedEquipmentIds', id);
  if (connected) search.set('hwDays', `${day16}/${day16}`);
  window.history.replaceState(null, '', `/mars/configuration?${search}`);
  const menuQuery = vi.fn(async (request: MenuQuery) => answer(request));
  const adapter = testAdapter({ session: () => session, menuQuery });
  const Screen = registry.menuById('configuration')!.component!;
  const view = render(<I18nProvider><PlatformProvider adapter={adapter} registry={registry}>
    <Suspense fallback={null}><Screen params={{}} /></Suspense>
    <AnalysisSelectionChipZone />
  </PlatformProvider></I18nProvider>);
  await act(async () => { await vi.dynamicImportSettled(); });
  const plot = await waitFor(() => {
    const element = view.container.querySelector<HTMLElement>('[data-configuration-lent-hwtime] [role="img"]');
    expect(element).not.toBeNull();
    const brushEnd = canvas.handlers.get(element!)?.get('brushEnd');
    expect(brushEnd).toBeDefined();
    return { element: element!, brushEnd: brushEnd! };
  }, { timeout: 5000 });
  const lent = within(plot.element.closest<HTMLElement>('[data-configuration-lent-hwtime]')!);
  const pick = async (index: number) => act(async () => plot.brushEnd({ areas: [{ coordRange: [index, index] }] }));
  const chip = () => view.container.querySelector('[data-analysis-chip-edit="hwDays"]');
  const historyReads = () => menuQuery.mock.calls.filter(([request]) => request.endpoint === 'configuration.history');
  const highlight = () => {
    const options = canvas.options as { xAxis?: { type: string }; series?: { id: string; data: unknown }[] }[];
    const settings = options.findLast(option => option.xAxis?.type === 'time' && option.series?.some(series => series.id === equipment[0]));
    return settings?.series?.find(series => series.id === `__line-highlight-${equipment[0]}`)?.data;
  };
  await waitFor(() => expect(view.container.querySelector('[data-configuration-numeric] [role="img"]')).not.toBeNull(), { timeout: 5000 });
  await settleQueries();
  return { lent, pick, chip, historyReads, highlight };
}

const addressDays = () => new URLSearchParams(window.location.search).get('hwDays');

it('keeps the real lent trend, address, date chip and setting history in sync through drag, clear and Back', async () => {
  const { lent, pick, chip, historyReads, highlight } = await mount({ connected: true });
  const expectDay = (day: string, value: number) => {
    expect(addressDays()).toBe(`${day}/${day}`);
    expect(chip()?.textContent).toContain(`${day} – ${day}`);
    expect(lent.getByText(`선택 구간: ${day} – ${day}`)).toBeVisible();
    expect(highlight()).toEqual([[Date.parse(changeAt(day)), value]]);
  };
  expect(historyReads()).toHaveLength(1);
  expectDay(day16, 125);
  await pick(1);
  expectDay(day17, 130);
  await userEvent.click(lent.getByRole('button', { name: '지우기' }));
  expect(addressDays()).toBeNull();
  expect(chip()).toBeNull();
  expect(lent.queryByText(/선택 구간:/)).toBeNull();
  expect(highlight()).toBeUndefined();
  await act(async () => window.history.back());
  await waitFor(() => expectDay(day17, 130));
  await settleQueries();
  expect(historyReads()).toHaveLength(1);
});

it('writes a keyboard range and removes the setting highlight on a day with no change point', async () => {
  const { lent, chip, historyReads, highlight } = await mount({ connected: true });
  expect(highlight()).toEqual([[Date.parse(changeAt(day16)), 125]]);
  const user = userEvent.setup();
  act(() => lent.getByRole('group', { name: '차트 지점' }).focus());
  screen.getByRole('button', { name: '구간 선택' }).focus();
  await user.keyboard('{Enter}');
  const dialog = within(screen.getByRole('dialog', { name: '시작과 끝으로 구간 선택' }));
  expect(dialog.getByRole('combobox', { name: '구간 시작' })).toHaveFocus();
  await user.keyboard('{Enter}{End}{Enter}');
  dialog.getByRole('button', { name: '선택' }).focus();
  await user.keyboard('{Enter}');
  expect(addressDays()).toBe(`${day18}/${day18}`);
  expect(chip()?.textContent).toContain(`${day18} – ${day18}`);
  expect(lent.getByText(`선택 구간: ${day18} – ${day18}`)).toBeVisible();
  expect(highlight()).toBeUndefined();
  await settleQueries();
  expect(historyReads()).toHaveLength(1);
});

it('shows the picked dates without a global apply action in the connected category trend', async () => {
  const { lent, pick } = await mount({ connected: true });
  await pick(1);
  expect(lent.getByText(`선택 구간: ${day17} – ${day17}`)).toBeVisible();
  expect(lent.queryByRole('button', { name: '분석 구간으로 적용' })).toBeNull();
});

it('keeps an unconnected lent trend range in that chart', async () => {
  const { lent, pick, chip, highlight } = await mount({ connected: false });
  await pick(1);
  expect(lent.getByText('선택 구간: 11-17 – 11-17')).toBeVisible();
  expect(addressDays()).toBeNull();
  expect(chip()).toBeNull();
  expect(highlight()).toBeUndefined();
});
