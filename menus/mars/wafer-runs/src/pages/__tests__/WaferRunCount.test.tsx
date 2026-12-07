import { renderToStaticMarkup } from 'react-dom/server';
import type { ReactNode } from 'react';
import { expect, it, vi } from 'vitest';
import type { AnalysisChartFrameProps } from '@ap/components';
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
