import type { Meta, StoryObj } from '@storybook/react-vite';
import { Timeline, type TimelineChunk, type TimelineData, type TimelinePaint, type TimelineRows } from '@ap/components';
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
