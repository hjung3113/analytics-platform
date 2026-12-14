import type { Meta, StoryObj } from '@storybook/react-vite';
import { useState } from 'react';
import { userEvent, within } from 'storybook/test';
import { AnalysisChart } from '@ap/components';
import { CHART_MARKS, heatmapSharedMeanings, heatmapStates, type HeatmapSample } from 'virtual:state-designs';
import { StateCard, StateCollectionShell } from './StateCollection';

function HeatmapSamplePreview({ stateId, sample }: { stateId: string; sample: HeatmapSample }) {
  const [markKeys, setMarkKeys] = useState<readonly string[]>([]);
  const [lastAction, setLastAction] = useState<string | null>(null);
  const spec = stateId === 'non-actionable' || stateId === 'controlled-vs-local' || stateId === 'brush-mode'
    ? {
        ...sample.spec,
        onCellClick: (x: string, y: string) => setLastAction(`상세: ${y} · ${x}`),
        cellActivation: { on: 'click' as const, onActivate: (x: string, y: string) => setLastAction(`실행: ${y} · ${x}`) },
      }
    : sample.spec;
  const chart = (
    <AnalysisChart
      chartId={`sb-state-${stateId}`}
      title={sample.title}
      unit={sample.unit}
      height={sample.height ?? 180}
      spec={spec}
      markSelection={sample.previewAction === 'bind-mark-selection' ? { keys: markKeys, onChange: setMarkKeys } : undefined}
    />
  );

  return (
    <div className="space-y-2">
      {sample.previewAction === 'narrow-ramp' ? (
        <div className="w-52 max-w-full">{chart}</div>
      ) : sample.previewAction === 'compact-box' ? (
        <div className="w-72 max-w-full">{chart}</div>
      ) : (
        chart
      )}
      {lastAction && <p className="text-tiny text-text-secondary">마지막 동작: {lastAction}</p>}
    </div>
  );
}

function HeatmapStateCollection() {
  const entries = Object.entries(heatmapStates);
  const renderedCount = entries.filter(([, design]) => !('reason' in design)).length;
  return (
    <StateCollectionShell
      title="chart.heatmap"
      sourcePath="packages/sdk/components/src/chart/heatmap.design.ts"
      meanings={heatmapSharedMeanings}
      totalCount={entries.length}
      renderedCount={renderedCount}
    >
      {entries.map(([stateId, design]) => (
        <StateCard
          key={stateId}
          stateId={stateId}
          label={design.label}
          expected={design.expected}
          interaction={design.interaction}
          reason={'reason' in design ? design.reason : undefined}
          tokens={design.tokens}
          marks={design.marks.map(name => ({ name, value: CHART_MARKS[name] ?? '?' }))}
        >
          {!('reason' in design) && <HeatmapSamplePreview stateId={stateId} sample={design.sample} />}
        </StateCard>
      ))}
    </StateCollectionShell>
  );
}

const meta = {
  title: '상태 모음/chart.heatmap',
  component: HeatmapStateCollection,
  parameters: { layout: 'fullscreen' },
} satisfies Meta<typeof HeatmapStateCollection>;

export default meta;
type Story = StoryObj<typeof meta>;

/** `heatmap.design.ts` 원본에서 자동 생성된 `chart.heatmap` 전체 상태 모음. */
export const AllStates: Story = {
  play: async ({ canvasElement }) => {
    const tableCard = canvasElement.querySelector<HTMLElement>('[data-state-card="table-view"]');
    if (tableCard) {
      const tableBtn = within(tableCard).getByRole('button', { name: '표로 보기' });
      await userEvent.click(tableBtn);
      const firstBox = within(tableCard).getAllByRole('checkbox')[0];
      if (firstBox) await userEvent.click(firstBox);
    }
    const brushCard = canvasElement.querySelector<HTMLElement>('[data-state-card="brush-mode"]');
    if (brushCard) {
      await userEvent.click(within(brushCard).getByRole('button', { name: '구간 선택' }));
    }
  },
};
