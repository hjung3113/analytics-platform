import { useRef, useState } from 'react';
import { fireEvent, within } from '@testing-library/dom';
import { AnalysisChart } from '@ap/components';
import { CHART_MARKS, heatmapSharedMeanings, heatmapStates, type HeatmapSample } from 'virtual:state-designs';
import { StateCard, StateCollectionShell, useSampleReach } from './StateCollection';

const previewClass = {
  'narrow-ramp': 'w-52 max-w-full',
  'compact-box': 'w-72 max-w-full',
  'scroll-box': '[&_.overflow-y-auto[tabindex]]:max-h-36',
} satisfies Record<NonNullable<HeatmapSample['layout']>, string>;

function assertNever(step: never): never {
  throw new Error(`Unhandled heatmap reach step: ${JSON.stringify(step)}`);
}

function HeatmapSamplePreview({ stateId, sample }: { stateId: string; sample: HeatmapSample }) {
  const [markKeys, setMarkKeys] = useState<readonly string[]>([]);
  const [lastAction, setLastAction] = useState<string | null>(null);
  const [cells, setCells] = useState(sample.spec.cells);
  const container = useRef<HTMLDivElement>(null);
  const spec = {
    ...sample.spec,
    cells,
    ...(sample.activation === 'execute-and-details' && {
      onCellClick: (x: string, y: string) => setLastAction(`상세: ${y} · ${x}`),
    }),
    ...(sample.activation && {
      cellActivation: { on: 'click' as const, onActivate: (x: string, y: string) => setLastAction(`실행: ${y} · ${x}`) },
    }),
  };

  const reach = useSampleReach(sample.steps, async (step, signal) => {
    const root = container.current;
    if (!root) return;
    const scope = within(root);
    switch (step.kind) {
      case 'enable-brush': {
        const button = await scope.findByRole('button', { name: '구간 선택' });
        if (!signal.aborted) fireEvent.click(button);
        break;
      }
      case 'open-table':
      case 'close-table': {
        const button = await scope.findByRole('button', { name: '표로 보기' });
        if (!signal.aborted) fireEvent.click(button);
        break;
      }
      case 'select': {
        const label = `선택 ${step.y} · ${step.x}`;
        const box = await scope.findByRole('checkbox', { name: name => name === label || name.startsWith(`${label} · `) });
        if (!signal.aborted && box.getAttribute('aria-checked') !== 'true') fireEvent.click(box);
        break;
      }
      case 'update-value':
        setCells(previous => previous.map(cell =>
          cell.x === step.x && cell.y === step.y ? { ...cell, value: step.value } : cell,
        ));
        break;
      default:
        assertNever(step);
    }
  });

  // Fit the cells in a narrow plot while leaving the chart controls and legend at card width.
  const layoutClass = stateId === 'cell-label-overflow'
    ? '[&_[role=img]]:max-w-28'
    : sample.layout && previewClass[sample.layout];
  return (
    <div ref={container} data-sample-reach={reach.status} className="space-y-2">
      <div className={layoutClass}>
        <AnalysisChart
          chartId={`sb-state-${stateId}`}
          title={sample.title}
          unit={sample.unit}
          height={sample.height ?? 180}
          spec={spec}
          markSelection={sample.bindMarkSelection ? { keys: markKeys, onChange: setMarkKeys } : undefined}
        />
      </div>
      {lastAction && <p className="text-tiny text-text-secondary">마지막 동작: {lastAction}</p>}
      {reach.status === 'failed' && <p role="alert">{reach.error}</p>}
    </div>
  );
}

export function HeatmapStateCollection() {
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
          launchLabel="예시 적용"
          sample={'sample' in design ? () => <HeatmapSamplePreview stateId={stateId} sample={design.sample} /> : undefined}
        />
      ))}
    </StateCollectionShell>
  );
}

