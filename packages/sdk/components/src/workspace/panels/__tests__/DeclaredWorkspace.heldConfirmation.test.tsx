// @vitest-environment jsdom
import { useState } from 'react';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { House } from 'lucide-react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  CHART_PANEL_OUTPUT_KEY, contextCapabilities, EQUIPMENT_SELECTION_DIMENSION, groupId, NO_FEATURES,
  type MenuChartFields, type PanelDeclaration, type PanelInstance, type Session,
} from '@ap/contracts';
import { createRegistry, I18nProvider, PlatformProvider } from '@ap/kernel';
import { memoryStorage, testAdapter, testMenu, testSession, testSpace } from '@ap/kernel/testing';
import { DetailPanelSlotProvider } from '@ap/ui';
import { installResizeObserver } from '../../../dock/__tests__/harness';
import { DeclaredWorkspace, declaredWorkspace, panelSlots, tabs, type MadeChartPanel, type OpenPanel, type WorkspacePanels } from '../../../index';

await vi.hoisted(async () => (await import('../../../testing-engines')).mockEchartsCanvas());

const text = (ko: string, en = ko) => ({ ko, en });
const declared = (id: string, title: string): PanelDeclaration => ({
  id, title: text(title), queryInputs: { context: ['time'] }, displayInputs: {}, outputs: [], grain: `${id}Grain`,
  endpoints: [{ id: `orders.${id}`, menuId: 'orders', permission: 'platform:view' }], pieces: ['QueryView'],
});
const FIELDS: MenuChartFields = {
  measures: [{ id: 'quantity', label: text('수량'), unit: 'ea', reaggregation: 'sum' }],
  breakdowns: [{ id: 'equipmentId', label: text('설비'), dimension: EQUIPMENT_SELECTION_DIMENSION }],
  time: { field: 'date', label: text('날짜') },
};
const REGISTRY = createRegistry({
  spaces: [testSpace({ homeMenuId: 'orders' })],
  groups: [{ id: groupId('overview'), label: text('개요'), icon: House, space: testSpace().id }],
  menus: [testMenu({
    id: 'orders', path: '/orders', label: text('주문'), pageType: 'analysis', query: { mode: 'apply' },
    context: contextCapabilities({ time: 'apply' }), pageKeys: [],
    panels: [declared('primary', '기준 차트'), declared('detail', '세부 표')],
    chartFields: FIELDS,
    features: { ...NO_FEATURES },
  })],
});
const RULES = panelSlots({
  source: { panel: 'primary', reserved: 'held-source' },
  keep: { depth: 'held', query: 'held' },
  panels: {
    primary: { role: true },
    detail: { inputs: { eq: { dimension: EQUIPMENT_SELECTION_DIMENSION, shape: 'set' } } },
  },
});

const SECRET_ID = 'EQ-TOP-SECRET-99';

function fakePanels(open: readonly OpenPanel[]): WorkspacePanels<undefined, typeof RULES['declaration']['panels']> {
  return {
    rules: RULES,
    depth: undefined,
    open,
    graph: null,
    refused: { chart: undefined, panels: {}, hold: () => null, edit: () => null },
    offers: {},
    selection: { instances: [], publishers: new Map(), slot: null, stored: false },
    settings: () => null,
    missingPins: [],
    facts: undefined,
    blockSave: () => {},
    notice: null,
    item: () => null,
    openItem: () => {},
    pick: () => {},
    add: () => undefined,
    addChart: () => undefined,
    close: () => {},
    hold: () => {},
    retain: () => {},
    show: () => {},
    follow: () => {},
    retryConfirm: () => {},
    keepConfirmed: () => {},
    pin: () => {},
    edit: () => {},
    workspace: { reveal: null, addition: undefined, removed: null },
  };
}

function makeOpenPanel(over: Partial<OpenPanel> & { instance: PanelInstance; slot: string; panel: string | null }): OpenPanel {
  return {
    by: 'user',
    mode: 'hold',
    held: {},
    item: null,
    problem: null,
    confirmAction: null,
    index: 0,
    numbered: false,
    pin: null,
    closable: true,
    followable: true,
    hideable: true,
    reason: null,
    ...over,
  };
}

beforeAll(() => { installResizeObserver(); });
beforeEach(() => { vi.stubGlobal('localStorage', memoryStorage()); window.history.replaceState(null, '', '/orders?v=1&scopeId=MEM'); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

function assertNoSecretInDom(container: HTMLElement) {
  expect(container.innerHTML).not.toContain(SECRET_ID);
  for (const el of container.querySelectorAll('[aria-label], [title]')) {
    expect(el.getAttribute('aria-label') ?? '').not.toContain(SECRET_ID);
    expect(el.getAttribute('title') ?? '').not.toContain(SECRET_ID);
  }
}

describe('DeclaredWorkspace held confirmation states', () => {
  it.each([
    ['checking', null, '유지한 설비를 확인하는 중입니다.', null],
    ['unconfirmed', 'keepConfirmed', '유지한 설비 가운데 지금 확인할 수 없는 것이 있어 표시하지 않습니다.', '확인된 설비만 유지'],
    ['unconfirmed', null, '유지한 설비 가운데 지금 확인할 수 없는 것이 있어 표시하지 않습니다.', null],
    ['checkFailed', 'retry', '유지한 설비를 확인하지 못했습니다.', '다시 확인'],
    ['checkFailed', null, '유지한 설비를 확인하지 못했습니다.', null],
  ] as const)('draws %s (confirmAction=%s) for a declared panel without calling body.render or leaking IDs', async (problem, confirmAction, expectedSentence, expectedButton) => {
    const bodyRender = vi.fn(() => <p>본문</p>);
    const retryConfirm = vi.fn();
    const keepConfirmed = vi.fn();
    const withheldInstance: PanelInstance = {
      id: 'detail',
      source: { kind: 'declared', panel: 'detail' },
      inputs: [{ key: 'eq', from: 'held-source.eq', mode: 'hold', value: { shape: 'set', values: [] } }],
      outputs: [],
    };
    const panels = { ...fakePanels([makeOpenPanel({ slot: 'detail', panel: 'detail', instance: withheldInstance, problem, confirmAction })]), retryConfirm, keepConfirmed };
    const props = declaredWorkspace({
      key: 'orders',
      label: text('주문'),
      primary: 'primary',
      roles: { primary: { title: text('기준 차트'), render: () => <p>기준</p> } },
      layout: tabs('primary', '*'),
      panels,
      bodies: {
        detail: (open: OpenPanel) => ({
          title: text(open.held.eq?.selection.shape === 'set' ? open.held.eq.selection.values.join(', ') : '세부 표'),
          render: bodyRender,
        }),
      },
    });

    const scopes = [{ id: 'MEM', label: text('MEM') }] as unknown as Session['scopes'];
    const session = testSession(['platform:view', 'analytics:view'], { scopes });
    const { container } = render(
      <I18nProvider>
        <PlatformProvider adapter={testAdapter({ session: () => session })} registry={REGISTRY}>
          <DetailPanelSlotProvider>
            <DeclaredWorkspace {...props} />
          </DetailPanelSlotProvider>
        </PlatformProvider>
      </I18nProvider>,
    );

    const user = userEvent.setup();
    expect(await screen.findByText(expectedSentence)).toBeTruthy();
    await user.click(screen.getByText('세부 표'));
    expect(bodyRender).not.toHaveBeenCalled();
    // Waiting is no warning: it has no warning box, and it is busy as a panel that loads.
    expect(screen.getByText(expectedSentence).closest('[role="status"]')?.getAttribute('aria-busy')).toBe(problem === 'checking' ? 'true' : null);
    assertNoSecretInDom(container);

    if (expectedButton) {
      const btn = await screen.findByRole('button', { name: expectedButton });
      await user.click(btn);
      if (problem === 'checkFailed') expect(retryConfirm).toHaveBeenCalledTimes(1);
      if (problem === 'unconfirmed') expect(keepConfirmed).toHaveBeenCalledWith('detail');
    } else {
      expect(screen.queryByRole('button', { name: '확인된 설비만 유지' })).toBeNull();
      expect(screen.queryByRole('button', { name: '다시 확인' })).toBeNull();
    }
  });

  it('draws unconfirmed state for a made chart without calling charts.body or leaking IDs', async () => {
    const chartBody = vi.fn((_chart: MadeChartPanel) => <p>차트 본문</p>);
    const keepConfirmed = vi.fn();
    const chartInstance: PanelInstance = {
      id: 'chart-1',
      source: { kind: 'chart', config: { version: 1, kind: 'bar', x: { field: 'equipmentId', type: 'category' }, measures: [{ field: 'quantity' }] } },
      inputs: [{ key: 'eq', from: 'held-source.eq', mode: 'hold', value: { shape: 'set', values: [] } }],
      outputs: [],
    };
    const panels = { ...fakePanels([makeOpenPanel({
      slot: 'saved-instance-chart-1',
      panel: null,
      instance: chartInstance,
      problem: 'unconfirmed',
      confirmAction: 'keepConfirmed',
    })]), keepConfirmed };
    const props = declaredWorkspace({
      key: 'orders',
      label: text('주문'),
      primary: 'primary',
      roles: { primary: { title: text('기준 차트'), render: () => <p>기준</p> } },
      layout: tabs('primary', '*'),
      panels,
      bodies: { detail: { title: text('세부 표'), render: () => <p>표</p> } },
      charts: { body: chartBody },
    });

    const scopes = [{ id: 'MEM', label: text('MEM') }] as unknown as Session['scopes'];
    const session = testSession(['platform:view', 'analytics:view'], { scopes });
    const { container } = render(
      <I18nProvider>
        <PlatformProvider adapter={testAdapter({ session: () => session })} registry={REGISTRY}>
          <DetailPanelSlotProvider>
            <DeclaredWorkspace {...props} />
          </DetailPanelSlotProvider>
        </PlatformProvider>
      </I18nProvider>,
    );

    const user = userEvent.setup();
    expect(await screen.findByText('유지한 설비 가운데 지금 확인할 수 없는 것이 있어 표시하지 않습니다.')).toBeTruthy();
    const tabsEl = [...container.querySelectorAll('.dv-tab')];
    const chartTab = tabsEl.find(el => !el.textContent?.includes('기준 차트'));
    if (chartTab) await user.click(chartTab);
    expect(chartBody).not.toHaveBeenCalled();
    assertNoSecretInDom(container);

    await user.click(await screen.findByRole('button', { name: '확인된 설비만 유지' }));
    expect(keepConfirmed).toHaveBeenCalledWith('saved-instance-chart-1');
  });

  const declaredInstance: PanelInstance = { id: 'detail', source: { kind: 'declared', panel: 'detail' }, inputs: [], outputs: [] };
  const chartInstance: PanelInstance = {
    id: 'chart-1',
    source: { kind: 'chart', config: { version: 1, kind: 'bar', x: { field: 'equipmentId', type: 'category' }, measures: [{ field: 'quantity' }] } },
    inputs: [], outputs: [{ key: CHART_PANEL_OUTPUT_KEY, dimension: EQUIPMENT_SELECTION_DIMENSION, shape: 'set' }],
  };
  type Step = Pick<OpenPanel, 'problem' | 'confirmAction'>;
  const DRAWN: Step = { problem: null, confirmAction: null };

  /** The panel shows `from`; its button moves it to `to`, and `onRecover` runs in the same event. */
  function Recovering({ kind, from, to, onRecover }: { kind: 'declared' | 'chart'; from: Step; to: Step; onRecover?: () => void }) {
    const [step, setStep] = useState(from);
    const recover = () => { setStep(to); onRecover?.(); };
    const open = kind === 'chart'
      ? makeOpenPanel({ slot: 'chart-1', panel: null, instance: chartInstance, ...step })
      : makeOpenPanel({ slot: 'detail', panel: 'detail', instance: declaredInstance, ...step });
    return <DeclaredWorkspace {...declaredWorkspace({
      key: 'orders',
      label: text('주문'),
      primary: 'primary',
      roles: { primary: { title: text('기준 차트'), render: () => <p>기준</p> } },
      layout: tabs('primary', '*'),
      panels: { ...fakePanels([open]), retryConfirm: recover, keepConfirmed: recover },
      bodies: { detail: { title: text('세부 표'), render: () => <button type="button">본문 단추</button> } },
      charts: { body: () => <button type="button">본문 단추</button> },
    })} />;
  }

  async function pressRecovery(props: Parameters<typeof Recovering>[0], name: string) {
    const scopes = [{ id: 'MEM', label: text('MEM') }] as unknown as Session['scopes'];
    const session = testSession(['platform:view', 'analytics:view'], { scopes });
    render(
      <I18nProvider>
        <PlatformProvider adapter={testAdapter({ session: () => session })} registry={REGISTRY}>
          <DetailPanelSlotProvider><button type="button">밖</button><Recovering {...props} /><button type="button">뒤</button></DetailPanelSlotProvider>
        </PlatformProvider>
      </I18nProvider>,
    );
    const user = userEvent.setup();
    const tab = (await screen.findAllByRole('tab')).find(item => !item.textContent?.includes('기준 차트'))!;
    await user.click(tab);
    const button = await screen.findByRole('button', { name });
    const pane = button.closest('[data-dock-panel]');
    expect(pane).toBeTruthy();
    button.focus();
    await user.keyboard('{Enter}');
    await waitFor(() => expect(screen.queryByRole('button', { name })).toBeNull());
    return pane;
  }

  it.each([
    ['다시 확인', 'declared', { problem: 'checkFailed', confirmAction: 'retry' }, { problem: 'checking', confirmAction: null }],
    ['확인된 설비만 유지', 'declared', { problem: 'unconfirmed', confirmAction: 'keepConfirmed' }, DRAWN],
    ['다시 확인', 'chart', { problem: 'checkFailed', confirmAction: 'retry' }, { problem: 'checking', confirmAction: null }],
    ['확인된 설비만 유지', 'chart', { problem: 'unconfirmed', confirmAction: 'keepConfirmed' }, DRAWN],
  ] as const)('keeps keyboard focus in the pane when «%s» of a %s panel goes away', async (name, kind, from, to) => {
    const pane = await pressRecovery({ kind, from, to }, name);
    expect(document.activeElement).toBe(pane);
    if (to.problem === null) {
      await userEvent.setup().tab();
      expect(document.activeElement).toBe(within(pane as HTMLElement).getByRole('button', { name: '본문 단추' }));
    }
  });

  it('leaves focus the user moved elsewhere as the button goes away', async () => {
    await pressRecovery({
      kind: 'declared', from: { problem: 'checkFailed', confirmAction: 'retry' }, to: { problem: 'checking', confirmAction: null },
      onRecover: () => screen.getByRole('button', { name: '밖' }).focus(),
    }, '다시 확인');
    expect(document.activeElement).toBe(screen.getByRole('button', { name: '밖' }));
  });
});
