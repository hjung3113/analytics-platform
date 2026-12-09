import { type AnalysisChartFrameProps, type PanelWorkspaceProps } from '@ap/components';
import { I18nProvider } from '@ap/kernel';
import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { comparisonUnits } from '../../prototype/comparisonUnits';
import { DAYS, EQUIPMENT } from '../../prototype/timeCompareFixture';
import { RccDrillPanels } from '../RccDrillPanels';
import RccTimeCompare from '../RccTimeCompare';

vi.mock('@ap/kernel', async importOriginal => ({
  ...await importOriginal<typeof import('@ap/kernel')>(),
  usePlatform: () => ({ setPage: vi.fn(), revision: 0 }),
  useQueryContext: () => ({ scopeId: 'MEM' }),
}));

// The page frame and charts print what the menu declares; their drawing is the SDK's.
vi.mock('@ap/components', async importOriginal => ({
  ...await importOriginal<typeof import('@ap/components')>(),
  PlatformPage: ({ description }: { description?: ReactNode }) => <header data-page-description="">{description}</header>,
  AnalysisChart: () => null,
  AnalysisChartFrame: ({ chartId, description }: AnalysisChartFrameProps) => <div data-chart={chartId}>{description}</div>,
  PageFilterBar: () => null,
  PanelWorkspace: ({ panels }: PanelWorkspaceProps) => <>{panels.map(({ id, render }) => <div key={id} data-panel={id}>{render()}</div>)}</>,
  PlatformDataTable: () => null,
}));

const units = comparisonUnits('combined', {});
const unit = units[0]!;
const PPID = 'PPID: Operation 하나를 수행하는 레시피 흐름. PPID 하나는 여러 Recipe로 이루어집니다.';
const LAYER = 'L1·L2 (PPID-204 · L2): 묶음 이름의 Layer 순번. PPID 안에서 L1 Process가 나올 때마다 하나씩 늘어납니다.';
const L1_TOTAL = 'L1 총시간: Recipe 실행 전체(L1 Process) 시간. 비교 묶음에 든 모든 Layer의 실행을 함께 셉니다. 묶음 이름의 L1·L2(Layer 순번)와 다릅니다.';

function chartHtml(html: string, chartId: string) {
  const start = html.indexOf(`data-chart="${chartId}"`);
  expect(start, chartId).toBeGreaterThan(-1);
  return html.slice(start, html.indexOf('</div>', start));
}

describe('RCC states what its abbreviations mean where they are read (#3764 UX-06)', () => {
  it('declares RCC in the page description beside the title', () => {
    const html = renderToStaticMarkup(<I18nProvider><RccTimeCompare /></I18nProvider>);
    expect(html).toContain('RCC: 프로세스 시간 분석. 레시피별로 설비의 프로세스와 그 안 각 스텝의 시간 산포를 봅니다.');
  });

  it.each([
    ['rcc-totals', 0],
    ['rcc-layers', 1],
  ] as const)('declares PPID and the Layer number in the %s chart description', (chartId, depth) => {
    const html = renderToStaticMarkup(<I18nProvider>
      <RccDrillPanels units={units} unit={unit} usage={undefined} step={undefined} targets={EQUIPMENT}
        days={DAYS.slice(-1)} structure="A" counts={{ A: 9, B: 3 }} baseline={null} equipment={null}
        depth={depth} resetDrill={{ unit: null, layer: null, step: null, equipment: null }} targetCount={EQUIPMENT.length} />
    </I18nProvider>);
    const chart = chartHtml(html, chartId);
    expect(chart).toContain(PPID);
    expect(chart).toContain(LAYER);
    // Only the total chart's title reads «L1 총시간»; the Layer chart does not repeat it.
    if (chartId === 'rcc-totals') expect(chart).toContain(L1_TOTAL);
    else expect(chart).not.toContain(L1_TOTAL);
  });
});
