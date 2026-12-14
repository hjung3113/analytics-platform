import type { Meta, StoryObj } from '@storybook/react-vite';
import { useRef, useState } from 'react';
import { userEvent, within } from 'storybook/test';
import { AnalysisChart } from '@ap/components';
import { Button } from '@ap/ui';
import { CHART_MARKS, heatmapSharedMeanings, heatmapStates, type HeatmapSample } from 'virtual:state-designs';
import { StateCard, StateCollectionShell } from './StateCollection';

function HeatmapSamplePreview({ stateId, sample }: { stateId: string; sample: HeatmapSample }) {
  const [markKeys, setMarkKeys] = useState<readonly string[]>([]);
  const [lastAction, setLastAction] = useState<string | null>(null);
  const [updated, setUpdated] = useState(false);
  const container = useRef<HTMLDivElement>(null);
  const update = sample.previewValueUpdate;
  const spec = {
    ...sample.spec,
    ...(updated && update && { cells: sample.spec.cells.map(cell =>
      cell.x === update.x && cell.y === update.y ? { ...cell, value: update.value } : cell,
    ) }),
    ...(sample.previewActivation === 'execute-and-details' && {
      onCellClick: (x: string, y: string) => setLastAction(`상세: ${y} · ${x}`),
    }),
    ...(sample.previewActivation && {
      cellActivation: { on: 'click' as const, onActivate: (x: string, y: string) => setLastAction(`실행: ${y} · ${x}`) },
    }),
  };

  const run = async () => {
    if (!container.current) return;
    const scope = within(container.current);
    if (sample.previewAction === 'toggle-brush') {
      const brush = scope.getByRole('button', { name: '구간 선택' });
      if (brush.getAttribute('aria-pressed') !== 'true') await userEvent.click(brush);
      return;
    }
    const table = scope.getByRole('button', { name: '표로 보기' });
    if (table.getAttribute('aria-pressed') !== 'true') await userEvent.click(table);
    for (const { x, y } of sample.previewCells ?? []) {
      const box = scope.getByRole('checkbox', { name: name => name === `선택 ${y} · ${x}` || name.startsWith(`선택 ${y} · ${x} · `) });
      if (box.getAttribute('aria-checked') !== 'true') await userEvent.click(box);
    }
    if (sample.previewCells && sample.previewAction !== 'open-table') await userEvent.click(table);
  };

  const previewClass: Partial<Record<NonNullable<HeatmapSample['previewAction']>, string>> = {
    'narrow-ramp': 'w-52 max-w-full',
    'compact-box': 'w-72 max-w-full',
    'scroll-box': '[&_.overflow-y-auto[tabindex]]:max-h-36',
  };
  return (
    <div ref={container} className="space-y-2">
      {(sample.previewCells || sample.previewAction === 'open-table' || sample.previewAction === 'toggle-brush') && (
        <Button type="button" variant="secondary" size="sm" onClick={run}>예시 적용</Button>
      )}
      {update && <Button type="button" variant="secondary" size="sm" onClick={() => setUpdated(value => !value)}>표본 값 갱신</Button>}
      <div className={sample.previewAction && previewClass[sample.previewAction]}>
        <AnalysisChart
          chartId={`sb-state-${stateId}`}
          title={sample.title}
          unit={sample.unit}
          height={sample.height ?? 180}
          spec={spec}
          markSelection={sample.previewAction === 'bind-mark-selection' ? { keys: markKeys, onChange: setMarkKeys } : undefined}
        />
      </div>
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
    for (const stateId of ['table-view', 'brush-mode']) {
      const card = canvasElement.querySelector<HTMLElement>(`[data-state-card="${stateId}"]`);
      if (card) await userEvent.click(within(card).getByRole('button', { name: '예시 적용' }));
    }
  },
};
