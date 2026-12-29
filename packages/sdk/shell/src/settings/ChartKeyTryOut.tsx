import { useMemo } from 'react';
import { Timeline, type TimelineChunk, type TimelineData, type TimelinePaint, type TimelineRows, type TimelineView } from '@ap/components';
import { useI18n } from '@ap/kernel';
import { T } from './text';

const MINUTE = 60_000, SPAN = 12 * 60 * MINUTE, START = Date.UTC(2026, 0, 5), ROWS = 12, CYCLES = 24;
/** Made-up bars: each row runs once a cycle, for a length and in a state that follow from the two numbers. */
const bars = Array.from({ length: CYCLES * ROWS }, (_, index) => {
  const cycle = Math.floor(index / ROWS), row = index % ROWS, start = START + cycle * SPAN / CYCLES + row * MINUTE;
  return { row, start, end: Math.min(START + SPAN, start + (8 + (cycle * 5 + row * 3) % 11) * MINUTE), color: (cycle + row * 2) % 7 === 0 ? 2 : (cycle + row) % 3 === 0 ? 1 : 0 };
});
const chunk: TimelineChunk = {
  key: 'try', from: START, to: START + SPAN, carried: 0, start: Float64Array.from(bars, ({ start }) => start), end: Float64Array.from(bars, ({ end }) => end), barId: index => `try-${index}`,
};
const data: TimelineData = { revision: 'try', domain: [START, START + SPAN], chunks: [chunk] };
const placements: TimelineRows['placements'] = new Map([[chunk.key, { row: Uint32Array.from(bars, ({ row }) => row) }]]);
const colorOf: TimelinePaint['colorOf'] = new Map([[chunk.key, Uint8Array.from(bars, ({ color }) => color)]]);

/** The real timeline. It reads the keys of the account, so a change works here at once. */
export default function ChartKeyTryOut({ view }: { view: TimelineView }) {
  const { lang, tx } = useI18n();
  const rows = useMemo<TimelineRows>(() => ({ rows: Array.from({ length: ROWS }, (_, row) => ({ id: `row-${row}`, label: T.equipmentNumber[lang].replace('{n}', String(row + 1)) })), placements }), [lang]);
  const paint = useMemo<TimelinePaint>(() => ({ palette: [
    { colorToken: 'chart-series-1', label: T.running[lang], emphasis: false }, { colorToken: 'chart-series-2', label: T.idle[lang], emphasis: false }, { colorToken: 'chart-series-3', label: T.stopped[lang], emphasis: false },
  ], colorOf }), [lang]);
  return <Timeline ariaLabel={tx(T.tryOut)} description={tx(T.tryOutHint)} height={340} data={data} rows={rows} paint={paint} view={view} />;
}
