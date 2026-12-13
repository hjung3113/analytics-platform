import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { emptyGlobal, type ApiResponse } from '@ap/contracts';
import type { OperationTimeData } from '../../endpoints';
import OperationTimeScreen from '../OperationTime';

const QUERY_FROM = '2026-09-25T09:00:00';
const QUERY_TO = '2026-09-26T09:00:00';
const response: ApiResponse<OperationTimeData> = {
  outcome: 'ok',
  data: { ranking: [{ equipmentId: 'ETCH0122', room: 'ETCH', minutes: 120 }], equipmentId: 'ETCH0122', missingEquipment: null, lanes: [] },
  assessments: [], trust: null, correlationId: 'clas-terms',
};

// No DOM environment in this package: the flow chart is stubbed to print the description the screen declares for it.
vi.mock('@ap/kernel', async importOriginal => ({
  ...(await importOriginal<typeof import('@ap/kernel')>()),
  useMenuQuery: vi.fn(() => ({ status: 'success', response, showingPrevious: false, resultParams: { eqp: 'ETCH0122', days: '' } })),
  useI18n: () => ({ lang: 'ko', tx: (text: { ko: string }) => text.ko }),
  useAnalysisSelectionInputs: () => ({ applied: [], rejected: [] }),
  usePlatform: () => ({ pageParam: (key: string) => (key === 'eqp' ? 'ETCH0122' : null), global: { from: QUERY_FROM, to: QUERY_TO }, setPage: vi.fn() }),
  useQueryContext: () => ({ ...emptyGlobal, from: QUERY_FROM, to: QUERY_TO }),
}));
vi.mock('@ap/components', () => ({
  PlatformPage: ({ children }: { children?: unknown }) => <>{children as never}</>,
  QueryView: ({ children }: { children: (data: unknown, accepted: typeof response) => unknown }) => children(response.data, response) as never,
  DataTrustIndicator: () => null,
  AnalysisLayout: ({ breakdown }: { breakdown: { node: unknown } }) => <>{breakdown.node as never}</>,
  AnalysisChart: () => null,
  LaneTimeline: ({ description }: { description?: unknown }) => <figure data-chart="module-flow">{description as never}</figure>,
  RecoverButton: () => null,
  ReturnLink: () => null,
  StateMessage: () => null,
  StatCard: () => null,
}));

describe('CLAS module flow states what its row names mean (#3764 UX-06)', () => {
  it('declares the LL · TM · CH meanings in the flow chart description, beside the period', () => {
    const html = renderToStaticMarkup(<OperationTimeScreen />);
    const flow = html.slice(html.indexOf('data-chart="module-flow"'));
    expect(flow).toContain('합성 데이터 · ');
    expect(flow).toContain('LL1·LL2: Load Lock(대기압 ↔ 진공 전환실) · TM: Transfer Module(이송 로봇실) · CH1–CH3: Chamber(공정실).');
  });
});
