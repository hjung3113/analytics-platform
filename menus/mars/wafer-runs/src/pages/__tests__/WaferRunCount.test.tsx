import { renderToStaticMarkup } from 'react-dom/server';
import type { ReactNode } from 'react';
import { expect, it, vi } from 'vitest';
import type { AnalysisChartFrameProps } from '@ap/components';
import * as kernel from '@ap/kernel';
import { MESSAGES } from '../../messages';
import WaferRunCountScreen from '../WaferRunCount';

const { captured } = vi.hoisted(() => ({ captured: vi.fn() }));

vi.mock('@ap/kernel', () => ({
  useDrill: () => ({ levels: [{ key: 'drillEquipment', value: 'FIXTURE01' }] }),
  useI18n: () => ({ lang: 'en' }),
  useMenuQuery: () => ({ response: {
    outcome: 'ok', data: { found: true, equipmentId: 'FIXTURE01', rows: [{ moduleId: 'PM1', runs: null, share: null }] },
  } }),
  useMessages: (messages: Record<string, { en: string }>) => (key: string) => messages[key]!.en,
}));

vi.mock('@ap/components', () => ({
  AnalysisChartFrame: (props: AnalysisChartFrameProps) => { captured(props); return null; },
  DataTrustIndicator: () => null,
  DrillLayout: ({ children }: { children: ReactNode }) => children,
  PlatformPage: ({ children }: { children: ReactNode }) => children,
  QueryView: ({ children, query }: { children: (data: unknown) => ReactNode; query: { response: { data: unknown } } }) => children(query.response.data),
}));

vi.mock('@ap/ui', () => {
  const content = ({ children }: { children: ReactNode }) => children;
  return { Table: content, TableBody: content, TableCaption: content, TableCell: content, TableHead: content, TableHeader: content, TableRow: content };
});

it('passes an unmeasured marker and null count to the horizontal chart', () => {
  renderToStaticMarkup(<WaferRunCountScreen />);
  expect(captured).toHaveBeenCalledWith(expect.objectContaining({
    horizontal: expect.objectContaining({ emptyCategoryLabel: 'Unmeasured' }),
    series: [expect.objectContaining({ points: [['PM1', null]] })],
  }));
});

it('replaces the plot with the all-unmeasured notice when every Module is unmeasured', () => {
  renderToStaticMarkup(<WaferRunCountScreen />);
  expect(captured).toHaveBeenLastCalledWith(expect.objectContaining({
    allEmptyLabel: MESSAGES.allUnmeasured.en,
    series: [expect.objectContaining({ points: [['PM1', null]] })],
  }));
});

it('keeps the equipment chart at depth 1 when every equipment is unmeasured', () => {
  const drill = vi.spyOn(kernel, 'useDrill').mockReturnValue({ levels: [] } as unknown as ReturnType<typeof kernel.useDrill>);
  const query = vi.spyOn(kernel, 'useMenuQuery').mockReturnValue({ response: {
    outcome: 'ok', data: { rows: [{ equipmentId: 'FIXTURE01', runs: null }, { equipmentId: 'FIXTURE02', runs: null }] },
  } } as ReturnType<typeof kernel.useMenuQuery>);
  try {
    renderToStaticMarkup(<WaferRunCountScreen />);
    const props = captured.mock.lastCall?.[0] as AnalysisChartFrameProps;
    expect(props.chartId).toBe('wafer-runs-equipment');
    expect(props.allEmptyLabel).toBeUndefined();
  } finally {
    drill.mockRestore();
    query.mockRestore();
  }
});

it('puts measured, unmeasured and zero-total text on the Module bars without a second table', () => {
  const query = vi.spyOn(kernel, 'useMenuQuery').mockReturnValue({ response: {
    outcome: 'ok', data: { found: true, equipmentId: 'FIXTURE01', rows: [
      { moduleId: 'PM1', runs: 1200, share: 30.5 },
      { moduleId: 'PM2', runs: null, share: null },
      { moduleId: 'PM3', runs: 0, share: null },
    ] },
  } } as ReturnType<typeof kernel.useMenuQuery>);
  const language = vi.spyOn(kernel, 'useI18n').mockReturnValue({ lang: 'ko', setLang: vi.fn(), t: vi.fn(), tx: vi.fn(), text: vi.fn() });
  const messages = vi.spyOn(kernel, 'useMessages').mockReturnValue(key => MESSAGES[key as keyof typeof MESSAGES].ko);
  try {
    const html = renderToStaticMarkup(<WaferRunCountScreen />);
    const horizontal = (captured.mock.lastCall?.[0] as AnalysisChartFrameProps).horizontal;
    expect(horizontal?.rowLabels?.name).toBe('건수 · 비율');
    expect(horizontal?.rowLabels?.text('PM1')).toBe('1,200 · 30.5%');
    expect(horizontal?.rowLabels?.text('PM2')).toBe('미측정');
    expect(horizontal?.rowLabels?.text('PM3')).toBe('전체 0건');
    expect(html).toBe('');
    expect(horizontal?.valueLabels).toBeUndefined();
  } finally {
    query.mockRestore();
    language.mockRestore();
    messages.mockRestore();
  }
});
