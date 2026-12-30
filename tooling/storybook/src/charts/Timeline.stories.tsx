import { useMemo, useState } from 'react';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { AnalysisChart, Timeline, useTimelineView, type TimeScatterSpec, type TimelineChunk, type TimelineData, type TimelinePaint, type TimelineProps, type TimelineRows } from '@ap/components';
import { groupId, spaceId } from '@ap/contracts';
import { createRegistry, PlatformProvider, type PlatformLocation } from '@ap/kernel';
import { testAdapter, testMenu, testSession, testSpace } from '@ap/kernel/testing';
import { Gauge } from 'lucide-react';
import { guidedPage } from '../guidance';

const T0 = Date.UTC(2026, 10, 16, 0, 0, 0);
const S = 1000;
const DAY = 24 * 3600 * S;

function buildSynthetic() {
  const entries: { start: number; end: number; row: number; ordinary: number; emphasis: number }[] = [];

  // PM1 (row 0): long Process (120s) interleaved with short Purge (3s) and Stabilize (8s), plus rare marks.
  for (let t = 0, cycle = 0; t + 131 * S <= DAY; t += 131 * S, cycle++) {
    const rare = cycle % 90 === 45;
    entries.push(
      { start: T0 + t, end: T0 + t + 120 * S, row: 0, ordinary: 0, emphasis: 0 },
      { start: T0 + t + 120 * S, end: T0 + t + 123 * S, row: 0, ordinary: 2, emphasis: rare ? 1 : 0 },
      { start: T0 + t + 123 * S, end: T0 + t + 131 * S, row: 0, ordinary: 1, emphasis: 0 },
    );
  }
  // VTM1 (row 1) & LL1 (row 2): periodic transfers with occasional emphasis marks.
  for (let t = 0, cycle = 0; t + 180 * S <= DAY; t += 180 * S, cycle++) {
    entries.push(
      { start: T0 + t, end: T0 + t + 45 * S, row: 1, ordinary: 1, emphasis: cycle % 70 === 20 ? 2 : 0 },
      { start: T0 + t + 60 * S, end: T0 + t + 150 * S, row: 2, ordinary: 0, emphasis: 0 },
    );
  }
  entries.sort((a, b) => a.start - b.start);

  const chunk: TimelineChunk = {
    key: 'day',
    from: T0,
    to: T0 + DAY,
    carried: 0,
    start: Float64Array.from(entries, e => e.start),
    end: Float64Array.from(entries, e => e.end),
    barId: i => `bar-${i}`,
  };
  const data: TimelineData = { revision: 'demo', domain: [T0, T0 + DAY], chunks: [chunk] };
  const rows: TimelineRows = {
    rows: [
      { id: 'pm1', label: 'PM1' },
      { id: 'vtm1', label: 'VTM1' },
      { id: 'll1', label: 'LL1' },
    ],
    placements: new Map([['day', { row: Uint32Array.from(entries, e => e.row) }]]),
  };
  const ordinaryPaint: TimelinePaint = {
    palette: [
      { colorToken: 'chart-series-4', label: 'Process', emphasis: false },
      { colorToken: 'chart-series-3', label: 'Stabilize', emphasis: false },
      { colorToken: 'chart-series-5', label: 'Purge', emphasis: false },
    ],
    colorOf: new Map([['day', Uint8Array.from(entries, e => e.ordinary)]]),
  };
  const emphasisPaint: TimelinePaint = {
    palette: [
      { colorToken: 'chart-remainder', label: '나머지', emphasis: false },
      { colorToken: 'chart-series-1', label: '강조 A', emphasis: true },
      { colorToken: 'chart-series-5', label: '강조 B', emphasis: true },
    ],
    colorOf: new Map([['day', Uint8Array.from(entries, e => e.emphasis)]]),
  };
  return { data, rows, ordinaryPaint, emphasisPaint };
}

const { data, rows, ordinaryPaint, emphasisPaint } = buildSynthetic();

const HOUR = 3_600_000, START = Date.UTC(2026, 0, 1), DAY_ROWS = 40, CYCLES = 72;
function buildDayZoom() {
  const gap = { from: START + 12 * HOUR, to: START + 14 * HOUR };
  const starts: number[] = [], ends: number[] = [], positions: number[] = [], colors: number[] = [];
  for (let cycle = 0; cycle < CYCLES; cycle++) {
    for (let row = 0; row < DAY_ROWS; row++) {
      const start = START + cycle * DAY / CYCLES + row * 3000;
      const end = start + (8 + (cycle + row) % 8) * 60_000;
      if (start < gap.to && end > gap.from) continue;
      starts.push(start);
      ends.push(end);
      positions.push(row);
      colors.push((row + cycle) % 3);
    }
  }
  const chunk: TimelineChunk = {
    key: 'day', from: START, to: START + DAY, carried: 0,
    start: Float64Array.from(starts), end: Float64Array.from(ends), barId: index => `bar-${index}`,
  };
  const dayData: TimelineData = { revision: 'day', domain: [START, START + DAY], chunks: [chunk], gaps: [gap] };
  const dayRows: TimelineRows = {
    rows: Array.from({ length: DAY_ROWS }, (_, row) => ({ id: `row-${row}`, label: `설비 ${row + 1}` })),
    placements: new Map([[chunk.key, { row: Uint32Array.from(positions) }]]),
  };
  const dayPaint: TimelinePaint = {
    palette: [
      { colorToken: 'chart-series-1', label: '가동', emphasis: false },
      { colorToken: 'chart-series-2', label: '대기', emphasis: false },
      { colorToken: 'chart-series-3', label: '정지', emphasis: false },
    ],
    colorOf: new Map([[chunk.key, Uint8Array.from(colors)]]),
  };
  return { dayData, dayRows, dayPaint };
}
const { dayData, dayRows, dayPaint } = buildDayZoom();

/** 행 수백 개와 막대 수십만 개를 4층 입력(`data`·`rows`·`paint`·`view`)으로 그리는 분석용 시간선. */
const meta = {
  title: '데이터 시각화/Timeline',
  component: Timeline,
  parameters: {
    docs: {
      page: guidedPage(
        [
          ['docs/contract/chart.md', '행 수백 개, 막대 수십만 개를 끌고 확대하며 보는 시간선이다'],
          ['docs/contract/chart.md', '픽셀 순위는 강조(최소 폭 포함), 큰 실제 덮임, 최소 폭 순이다'],
        ],
        [['docs/contract/chart.md', 'SDK는 막대·행·색에 뜻을 붙이지 않는다']],
      ),
    },
  },
  args: {
    ariaLabel: '모듈 시간선 24시간',
    data,
    rows,
    paint: ordinaryPaint,
    height: 180,
  },
  argTypes: {
    data: { control: false },
    rows: { control: false },
    paint: { control: false },
  },
} satisfies Meta<typeof Timeline>;

export default meta;
type Story = StoryObj<typeof meta>;

/** 일반 팔레트(`emphasis: false`): 긴 Process 사이에 짧은 Stabilize·Purge가 섞여도 픽셀을 가장 많이 덮는 막대의 색이 보인다. */
export const Ordinary: Story = {};

/** 강조 팔레트(`emphasis: true`): 나머지 회색 막대 위에 선언한 강조 색은 좁은 화면에서도 최소 폭을 포함해 가려지지 않는다. */
export const EmphasisOverRemainder: Story = {
  args: { paint: emphasisPaint },
};

const zoomStory: Pick<Story, 'args' | 'render'> = {
  args: { ariaLabel: '설비 상태 시간선', height: 480, data: dayData, rows: dayRows, paint: dayPaint },
  render: function ZoomChart(args) {
    const [range, setRange] = useState<TimelineProps['range']>([START + 8 * HOUR, START + 11 * HOUR]);
    return <Timeline {...args} range={range} onRangeChange={setRange} />;
  },
};

/** 40행·결측 2시간·초기 선택 구간(08:00–11:00)을 둔 확대·맞춤·스크롤 예시. */
export const Day: Story = { ...zoomStory };

const registry = createRegistry({
  spaces: [testSpace({ homeMenuId: 'storybook' })],
  groups: [{ id: groupId('overview'), label: { ko: '분석', en: 'Analysis' }, icon: Gauge, space: spaceId('mars') }],
  menus: [testMenu({ id: 'storybook', icon: Gauge })],
});
const session = testSession(['platform:view'], { user: { id: 'storybook-timeline' } });
const adapter = testAdapter({
  session: () => session,
  readPreferences: async () => ({
    outcome: 'ok', data: { values: { chartKeys: { v: 1, set: 'letters' } }, importedAt: null },
    assessments: [], trust: null, correlationId: 'timeline-story',
  }),
});
const location: PlatformLocation = {
  read: () => '/', push: () => {}, replace: () => {}, href: url => url, absoluteUrl: url => url,
};

/** 개인 설정에서 글자 키를 고른 사람의 시간선: 도움말과 단추가 그 키를 보인다. */
export const LetterKeys: Story = {
  ...zoomStory,
  decorators: [Story => <PlatformProvider adapter={adapter} registry={registry} location={location} serverPreferences><Story /></PlatformProvider>],
};

const scatterPoints = Array.from({ length: 180 }, (_, i) => ({
  id: `sample-${i + 1}`,
  x: T0 + Math.round((i / 179) * DAY),
  y: Math.round((40 + Math.sin(i / 9) * 18 + (i % 7) * 2.5) * 10) / 10,
  group: i % 3 === 0 ? 'stage-b' : 'stage-a',
  label: `Sample ${i + 1}`,
}));

function TimelineWithScatterDemo() {
  const view = useTimelineView({ initial: { time: [T0 + 8 * HOUR, T0 + 11 * HOUR] } });
  const scatterSpec = useMemo<TimeScatterSpec>(() => ({
    kind: 'scatter',
    xType: 'time',
    xLabel: '시각',
    yLabel: '측정값',
    points: scatterPoints,
    groups: [
      { id: 'stage-a', label: '단계 A' },
      { id: 'stage-b', label: '단계 B' },
    ],
    timeView: view,
  }), [view]);

  return (
    <div className="flex flex-col gap-4">
      <Timeline ariaLabel="모듈 시간선 24시간" data={data} rows={rows} paint={ordinaryPaint} view={view} height={180} overview timeMark />
      <AnalysisChart chartId="timeline-shared-scatter" title="같은 기간의 산점도" unit="ms" height={240} spec={scatterSpec} />
    </div>
  );
}

/** 전체 기간 띠의 창을 끌거나 양 끝을 조절하면 시간선과 산점도가 함께 움직인다. 시간선과 산점도의 휠도 같은 보기를 쓴다. */
export const SharedViewWithTimeScatter: Story = {
  render: () => <TimelineWithScatterDemo />,
};
