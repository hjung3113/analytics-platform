import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { I18nProvider, PlatformProvider, createRegistry } from '@ap/kernel';
import { noContext, testAdapter, testSession, testSpace } from '@ap/kernel/testing';
import { EQUIPMENT_SELECTION_DIMENSION, groupId, spaceId } from '@ap/contracts';
import { House } from 'lucide-react';
import { useState } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { AnalysisChartFrame } from '../AnalysisChartFrame';
import type { EChartProps } from '../EChart';
import { chartPointKey } from '../chartStatus';
import { bars, marks, pointKey, type Mark } from './barSelectionCases';

let plot: EChartProps;
vi.mock('../EChartImpl', () => ({ default: (props: EChartProps) => {
  plot = props;
  return <div role="img" aria-label={props.ariaLabel} />;
} }));
afterEach(() => { cleanup(); window.history.replaceState(null, '', '/'); });
const setOutput = { panelId: 'bars', key: 'equipment' };
const registry = createRegistry({
  spaces: [testSpace()], groups: [{ id: groupId('overview'), label: { ko: '개요', en: 'Overview' }, icon: House, space: spaceId('mars') }],
  menus: [{
    id: 'home', group: groupId('overview'), primary: true, label: { ko: '홈', en: 'Home' }, description: { ko: '', en: '' },
    path: '/', icon: House, permission: 'platform:view', requiresScope: false, context: noContext, pageType: 'analysis',
    query: { mode: 'live' }, features: { export: false, savedView: false, annotate: false, compare: false },
    pageKeys: [setOutput.key], repeatedPageKeys: [setOutput.key], contextResetKeys: [setOutput.key],
    panels: [{ id: setOutput.panelId, title: { ko: '설비', en: 'Equipment' }, queryInputs: {}, displayInputs: {}, grain: 'day', endpoints: [],
      outputs: [{ key: setOutput.key, action: 'select', selection: { shape: 'set', dimension: EQUIPMENT_SELECTION_DIMENSION } }] }],
  }],
});
const session = testSession(['platform:view']);
const adapter = testAdapter({ session: () => session });

const gestures = ['initial', 'click', 'replace', 'repeat', 'shift-add', 'meta-add', 'ctrl-add',
  'ctrl-context-tail', 'add-same', 'table-select', 'picker', 'picker-replace', 'picker-add', 'right-menu', 'double-drill', 'brush',
  'restore', 'reset'] as const;

const cases = marks.flatMap(mark => gestures.map(gesture => ({ name: `${mark.name}/${gesture}`, mark, gesture })));
const picker = () => screen.getByRole('combobox', { name: '차트 지점 선택' });
const summary = () => screen.queryByRole('region', { name: '선택 요약' });
const brush = () => screen.getByRole('button', { name: '구간 선택' });

function fixture(mark: Mark, { binding, restored, onActivate, url, mode, nonselectable }: {
  binding: 'local' | 'controlled' | 'callback'; restored?: string; onActivate: () => void;
  url?: boolean; mode?: 'percent' | 'signed-percent'; nonselectable?: string;
}) {
  const series = bars(mark, { sign: mode === 'signed-percent' ? -1 : 1 });
  const format = (value: number) => `exact(${value.toFixed(2)})`;
  const rawStackMode = mark.stacked ? 'stack' as const : 'none' as const;
  const stackMode = mode ? 'percent' as const : rawStackMode;
  const onChange = vi.fn();
  function Frame() {
    const [keys, setKeys] = useState<readonly string[]>(restored ? [restored] : []);
    const markSelection = binding === 'local' ? undefined : {
      pointKeys: binding === 'controlled' ? keys : undefined,
      onChange: (next: { pointKeys?: readonly string[] }, options?: { replace: boolean }) => {
        onChange(next, options);
        if (next.pointKeys) setKeys(next.pointKeys);
      },
    };
    const props = {
      chartId: 'synthetic-bars', title: 'Synthetic bars', series, xType: 'category' as const, unit: 's', valueFormat: format,
      stackMode, reaggregation: 'sum' as const, markSelection,
      analysisSelectionOutput: url ? setOutput : undefined,
      isPointSelectable: nonselectable ? (point: { x: string }) => point.x !== nonselectable : undefined,
      pointActions: [{ id: 'inspect', label: 'Inspect', onSelect: vi.fn() }],
      pointActivation: { on: 'dblclick' as const, onActivate },
    };
    return mark.horizontal
      ? <AnalysisChartFrame {...props} orientation="horizontal" horizontal={{ startAlign: mark.lanes }} />
      : <AnalysisChartFrame {...props} />;
  }
  render(<I18nProvider>{url ? <PlatformProvider registry={registry} adapter={adapter}><Frame /></PlatformProvider> : <Frame />}</I18nProvider>);
  return onChange;
}

const expectMarks = (labels: string[]) => {
  const option = JSON.stringify(plot.option);
  // Each selected value is independently identifiable regardless of its native or custom paint path.
  for (const label of ['exact(61.00) kW', 'exact(82.00) kW', 'exact(83.00) kW']) {
    expect(option.includes(label), label).toBe(labels.includes(label));
  }
};

it.each(cases)('$name', async ({ mark, gesture }) => {
  const alpha = pointKey(mark.slot, 'Alpha');
  const beta = pointKey(mark.slot, 'Beta');
  const initial = pointKey(0, 'Alpha');
  const alphaSummary = `Alpha · Series ${mark.slot} · exact(61.00) kW`;
  const betaSummary = `Beta · Series ${mark.slot} · exact(${82 + mark.slot}.00) kW`;
  const onActivate = vi.fn();
  const controlled = gesture === 'restore' || gesture === 'table-select' || gesture === 'ctrl-context-tail';
  fixture(mark, { binding: controlled ? 'controlled' : 'local', restored: gesture === 'restore' ? beta : undefined, onActivate });
  await screen.findByRole('img');
  const send = (name: string, row: number, event?: object) =>
    act(() => plot.onEvents?.[name]?.({ seriesId: `s${mark.slot}`, dataIndex: row, event: { event } }, { dispatchAction: vi.fn() } as never));
  const click = (row: number, event?: object) => send('click', row, event);
  let picked = initial;
  let chosen: string[] = [];
  let range = false;
  switch (gesture) {
    case 'initial': break;
    case 'click': click(0); chosen = [alphaSummary]; picked = alpha; break;
    case 'replace': click(0); click(1); chosen = [betaSummary]; picked = beta; break;
    case 'repeat': click(0); click(0); chosen = [alphaSummary]; picked = alpha; break;
    case 'shift-add':
    case 'meta-add':
    case 'ctrl-add':
      click(0);
      click(1, { [`${gesture.split('-')[0]}Key`]: true });
      chosen = [alphaSummary, betaSummary]; picked = beta;
      break;
    case 'ctrl-context-tail': {
      click(0);
      const event = new MouseEvent('contextmenu', { ctrlKey: true, button: 0, buttons: 1, cancelable: true });
      send('mousedown', 1, { ctrlKey: true });
      send('contextmenu', 1, event);
      click(1, { button: 0 });
      expect(event.defaultPrevented).toBe(true);
      expect(screen.queryByRole('menu')).toBeNull();
      chosen = [alphaSummary, betaSummary]; picked = beta;
      break;
    }
    case 'add-same': click(0); click(0, { shiftKey: true }); chosen = [alphaSummary]; picked = alpha; break;
    case 'table-select': {
      fireEvent.click(screen.getByRole('button', { name: '표로 보기' }));
      const row = within(screen.getByRole('row', { name: /^Beta/ }));
      const button = row.getByRole('button', { name: betaSummary.replace(' kW', '') });
      fireEvent.click(button);
      expect(button).toHaveAttribute('aria-pressed', 'true');
      fireEvent.click(screen.getByRole('button', { name: '표로 보기' }));
      chosen = [betaSummary]; picked = beta;
      break;
    }
    case 'picker': fireEvent.change(picker(), { target: { value: beta } }); picked = beta; break;
    case 'picker-replace':
    case 'picker-add': {
      click(0);
      fireEvent.change(picker(), { target: { value: beta } });
      expectMarks([alphaSummary.split(' · ').at(-1)!]);
      const add = gesture === 'picker-add';
      fireEvent.click(screen.getByRole('button', { name: add ? '선택에 지점 추가' : '이 지점만 선택' }));
      chosen = add ? [alphaSummary, betaSummary] : [betaSummary];
      picked = beta;
      break;
    }
    case 'right-menu': {
      send('contextmenu', 1, new MouseEvent('contextmenu', { button: 2, buttons: 2 }));
      const inspect = await screen.findByRole('menuitem', { name: 'Inspect' });
      fireEvent.keyDown(inspect, { key: 'Escape' });
      picked = beta;
      break;
    }
    case 'double-drill':
      send('dblclick', 1);
      expect(onActivate).toHaveBeenCalledExactlyOnceWith({ x: 'Beta', seriesId: `s${mark.slot}`, value: 82 + mark.slot });
      picked = beta;
      break;
    case 'brush':
      if (mark.lanes) {
        expect(brush()).toBeDisabled();
        fireEvent.click(brush());
        expect(plot.brushCursor).toEqual({ brushType: false });
      } else {
        fireEvent.click(brush());
        act(() => plot.onEvents?.brushEnd?.({ areas: [{ coordRange: [0, 1] }] }, { dispatchAction: vi.fn() } as never));
        range = true;
      }
      break;
    case 'restore': chosen = [betaSummary]; picked = beta; break;
    case 'reset': click(1); fireEvent.click(screen.getByRole('button', { name: '초기화' })); break;
  }
  expect(picker()).toHaveValue(picked);
  expect(summary()?.textContent?.includes('Alpha – Beta') ?? false).toBe(range);
  if (chosen.length) expect(screen.getByText(chosen.join(' / '), { selector: 'p[aria-live]' })).toBeInTheDocument();
  else expect(screen.queryByText(/· Series \d · exact/, { selector: 'p[aria-live]' })).toBeNull();
  expectMarks(chosen.map(label => label.split(' · ').at(-1)!));
});

it.each(marks)('$name/controlled-add-same and callback-only requests', async mark => {
  const alpha = pointKey(mark.slot, 'Alpha');
  const onChange = fixture(mark, { binding: 'controlled', onActivate: vi.fn() });
  await screen.findByRole('img');
  const add = () => act(() => plot.onEvents?.click?.({ seriesId: `s${mark.slot}`, dataIndex: 0, event: { event: { shiftKey: true } } }, {} as never));
  add(); add();
  expect(onChange.mock.calls).toEqual([[{ pointKeys: [alpha] }, { replace: false }], [{ pointKeys: [] }, { replace: false }]]);
  expect(picker()).toHaveValue(alpha);
  expectMarks([]);
  cleanup();
  const propose = fixture(mark, { binding: 'callback', onActivate: vi.fn() });
  await screen.findByRole('img');
  add();
  expect(propose).toHaveBeenCalledExactlyOnceWith({ pointKeys: [alpha] }, { replace: false });
  expect(picker()).toHaveValue(alpha);
  expectMarks([]);
});

it.each(marks)('$name/url-restore-and-add-same', async mark => {
  window.history.replaceState(null, '', '/?v=1&equipment=Beta');
  fixture(mark, { binding: 'local', url: true, onActivate: vi.fn() });
  await screen.findByRole('img');
  const parameters = () => new URLSearchParams(window.location.search).getAll('equipment');
  const labels = () => JSON.stringify(plot.option);
  expect(parameters()).toEqual(['Beta']);
  expect(labels()).toContain('exact(82.00) kW');
  expect(labels().includes('exact(83.00) kW')).toBe(mark.stacked);
  expect(picker()).toHaveValue(pointKey(0, 'Alpha'));
  act(() => plot.onEvents?.click?.({ seriesId: `s${mark.slot}`, dataIndex: 1, event: { event: { shiftKey: true } } }, {} as never));
  expect(parameters()).toEqual([]);
  expect(picker()).toHaveValue(pointKey(mark.slot, 'Beta'));
  expectMarks([]);
  expect(screen.queryByText(/Beta · Series \d · exact/, { selector: 'p[aria-live]' })).toBeNull();
});

it.each(marks)('$name/local-table-and-nonselectable-guards', async mark => {
  fixture(mark, { binding: 'local', nonselectable: 'Beta', onActivate: vi.fn() });
  await screen.findByRole('img');
  expect(within(picker()).queryByRole('option', { name: /^Beta/ })).toBeNull();
  act(() => plot.onEvents?.click?.({ seriesId: `s${mark.slot}`, dataIndex: 1 }, {} as never));
  expect(picker()).toHaveValue(pointKey(0, 'Alpha'));
  expectMarks([]);
  fireEvent.click(screen.getByRole('button', { name: '표로 보기' }));
  expect(within(screen.getByRole('row', { name: /^Alpha/ })).queryByRole('button')).toBeNull();
});

it.each(['percent', 'signed-percent'] as const)('stack-h-lanes/$0-guard', async mode => {
  fixture(marks[6], { binding: 'local', mode, onActivate: vi.fn() });
  await screen.findByRole('img');
  expect(brush()).toBeEnabled();
  expect(JSON.stringify(plot.option)).not.toContain('__spacer');
  act(() => plot.onEvents?.click?.({ seriesId: 's1', dataIndex: 0 }, {} as never));
  if (mode === 'signed-percent') {
    expect(screen.getByText('음수 값이 있어 원래 값으로 쌓아 표시함')).toBeInTheDocument();
    expect(JSON.stringify(plot.option)).toContain('exact(-61.00) kW');
  } else {
    expect(JSON.stringify(plot.option)).toContain('51.7 %');
    expect(screen.getByText('Alpha · Series 1 · exact(61.00) kW', { selector: 'p[aria-live]' })).toBeInTheDocument();
  }
});

it('keeps both exact values in the mixed-chart selection summary', async () => {
  const series = bars(marks[2], { value: 1 });
  series[0]!.name = 'Thin';
  series[1]!.points[0] = ['Alpha', 49];
  series.push({ id: 'line', name: 'Reference', kind: 'line', color: 'chart-series-2', points: [['Alpha', 50]] });
  render(<I18nProvider><AnalysisChartFrame chartId="mixed-stack" title="Mixed stack" series={series} xType="category"
    stacked unit="kW" valueFormat={v => v.toFixed(2)}
    markSelection={{ pointKeys: [pointKey(0, 'Alpha'), chartPointKey({ seriesId: 'line', x: 'Alpha' })], onChange: vi.fn() }} /></I18nProvider>);
  await screen.findByRole('img');
  expect(screen.getByText('Alpha · Thin · 1.00 kW / Alpha · Reference · 50.00 kW', { selector: 'p[aria-live]' })).toBeInTheDocument();
});
