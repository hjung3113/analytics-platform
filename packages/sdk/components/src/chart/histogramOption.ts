import type { EChartsCoreOption } from 'echarts/core';
import { chartTheme, token } from './EChart';
import { kindItemTooltip, type TooltipSegments } from './kindItemTooltip';
import { itemAt, lastAt } from '../itemAt';
import type { HistogramBin, HistogramSpec } from './AnalysisChart';
import { chartDiagnostic, type ChartRow } from './chartRows';
import { statusColor, statusKey, statusMarker, type ChartStatus } from './chartStatus';
import { pieceGapTrim, selectionRing } from './chartMarks';
import { axisName, centredAxisName } from './chartUnit';
import { verticalLines, isFiniteReferenceMark, referenceBandData, referenceLineOption, referenceValues, type ChartReferenceMark } from './referenceMarks';
import { axisEnds, valueAxisLabel } from './valueAxis';
import { DEFAULT_TICKS } from './valueAxisTicks';

/** Histogram numeric axis uses the same sparse tick budget as the frame. */
export function buildHistogramOption({ spec, bins, rows, countLabel, xName, selectedKey, tooltipLines }: {
  spec: HistogramSpec; bins: HistogramBin[]; rows: ChartRow[]; countLabel: string; selectedKey?: string;
  /** What `placeUnits` left on the x axis; the name with its unit when omitted. */
  xName?: string;
  /** The hovered bin's tooltip, in the texts its table row shows. */
  tooltipLines?: (index: number) => TooltipSegments | undefined;
}): EChartsCoreOption {
  const theme = chartTheme();
  const ids = new Set<string>();
  const declared = spec.referenceMarks ?? spec.referenceLines?.map<ChartReferenceMark>(line => ({ ...line, type: 'line', axis: 'x' })) ?? [];
  const references = declared.filter(mark => {
    const id = mark.type === 'line' ? mark.id : undefined;
    if (!isFiniteReferenceMark(mark) || (id !== undefined && ids.has(id))) {
      chartDiagnostic('histogram: non-finite or duplicate reference mark dropped');
      return false;
    }
    if (id !== undefined) ids.add(id);
    return true;
  });
  let min = bins[0]?.start ?? 0; let max = bins.at(-1)?.end ?? 1;
  for (const value of referenceValues(references, 'x', { bandExtent: 'optional' })) { min = Math.min(min, value); max = Math.max(max, value); }
  if (min < (bins[0]?.start ?? 0) || max > (bins.at(-1)?.end ?? 1)) {
    const span = { min, max }; const xEnds = axisEnds(extent => extent.min, extent => extent.max);
    min = xEnds.min(span); max = xEnds.max(span);
  }
  const yReferences = referenceValues(references, 'y', { bandExtent: 'required' });
  const bands = referenceBandData(theme, references);
  const sharedMax = spec.yMax !== undefined && Number.isFinite(spec.yMax) && spec.yMax > 0
    ? Math.max(spec.yMax, ...bins.map(bin => bin.count), ...yReferences) : undefined;
  // Menu-fixed maximum (`yMax`) wins: only round noisy floats outwards to a short label, never widen to a coarser step (#4560 C1).
  const fixedMax = sharedMax === undefined ? undefined : (() => {
    const decimals = Math.min(100, Math.max(0, 2 - Math.floor(Math.log10(sharedMax))));
    const nearest = Number(sharedMax.toFixed(decimals));
    return nearest >= sharedMax ? nearest : Number((nearest + 10 ** -decimals).toFixed(decimals));
  })();
  const continuity = spec.markContinuity;
  const lines = referenceLineOption(theme, references, { histogramMidpoint: min / 2 + max / 2 });
  const yMin = Math.min(0, ...yReferences);
  const ends = axisEnds(() => yMin, extent => sharedMax ?? Math.max(extent.max, ...yReferences));
  const statusPeaks: { bin: HistogramBin; status: ChartStatus }[] = [];
  for (const [i, bin] of bins.entries()) {
    const status = itemAt(rows, i).status;
    if (!status) continue;
    const previous = rows[i - 1]?.status;
    if (previous && itemAt(bins, i - 1).end === bin.start && statusKey(previous) === statusKey(status)) {
      if (bin.count > lastAt(statusPeaks).bin.count) statusPeaks[statusPeaks.length - 1] = { bin, status };
    } else statusPeaks.push({ bin, status });
  }
  return {
    ...(continuity ? { dataZoom: [] } : {}),
    grid: { top: 32, bottom: 56, left: 40, right: 40, outerBoundsMode: 'same', outerBoundsContain: 'axisLabel' },
    tooltip: kindItemTooltip<{ dataIndex: number; seriesIndex?: number }>(p => {
      if (p.seriesIndex !== undefined && p.seriesIndex !== 0) return undefined;
      return tooltipLines?.(p.dataIndex);
    }),
    xAxis: { type: 'value', min, max, ...(continuity ? { animation: false } : {}), ...centredAxisName(spec.xLabel, spec.xUnit, xName),
      splitNumber: DEFAULT_TICKS, axisLine: theme.axisLine, axisLabel: { ...theme.axisLabel, hideOverlap: true }, splitLine: { show: false } },
    yAxis: { type: 'value', min: yReferences.length ? ends.min : yMin,
            ...(fixedMax !== undefined || yReferences.length ? { max: fixedMax ?? ends.max } : {}),
      ...(continuity ? { animation: false } : {}),
      minInterval: 1, ...(verticalLines(references).length > 1 ? { name: countLabel } : axisName(countLabel, { name: countLabel, unit: '' })),
      // The second label row uses the space above the axis, so the name moves into the empty margin beside it.
      ...(verticalLines(references).length > 1 ? { nameLocation: 'middle', nameGap: 32 } : {}), axisLine: theme.axisLine, axisLabel: valueAxisLabel(theme.axisLabel), splitLine: theme.splitLine },
    series: [
      { type: 'custom', ...(continuity ? { id: 'histogram-bins' } : {}), clip: true, emphasis: { disabled: true }, encode: { x: [0, 1], y: 2 },
        renderItem: (params: { dataIndex: number }, api: { value: (dimension: number) => unknown; coord: (point: unknown[]) => number[]; visual: (key: string) => string }) => {
          const [left, top] = api.coord([api.value(0), api.value(2)]);
          const [right, baseline] = api.coord([api.value(1), 0]);
          const selected = selectedKey !== undefined && rows[params.dataIndex]?.key === selectedKey;
          const rawWidth = Math.max(0, (right ?? NaN) - (left ?? NaN));
          const height = Math.max(0, (baseline ?? NaN) - (top ?? NaN));
          const bin = bins[params.dataIndex];
          const prev = params.dataIndex > 0 ? bins[params.dataIndex - 1] : undefined;
          const touchesPrev = !!bin && !!prev && bin.count > 0 && prev.count > 0 && prev.end === bin.start;
          const trim = touchesPrev ? pieceGapTrim(rawWidth) : 0;
          const x = (left ?? NaN) + trim;
          const width = rawWidth - trim;
          return { type: 'rect', shape: { x, y: top, width, height },
            ...(trim > 0 ? { extra: { hitRect: { x: left, y: top, width: rawWidth, height } } } : {}),
            ...(continuity ? { transition: ['shape'] } : {}),
            style: { fill: api.visual('color'), ...(selected ? { stroke: token('chart-selection-outline'), lineWidth: selectionRing(selected) } : {}) } };
        },
        data: bins.map((bin, i) => {
          const { key, status } = itemAt(rows, i);
          return { ...(continuity ? { id: key } : {}), value: [bin.start, bin.end, bin.count], itemStyle: { color: status ? statusColor(status) : token('chart-series-1') } };
        }),
        ...(!continuity || lines.data?.length ? { markLine: lines } : {}),
        ...(bands.length ? { markArea: { silent: true, data: bands } } : {}),
      },
      ...(!continuity || statusPeaks.length ? [{ type: 'scatter', ...(continuity ? { id: 'histogram-status' } : {}), silent: true, tooltip: { show: false }, symbolSize: 0, z: 3,
        data: statusPeaks.map(({ bin, status }) => ({
          value: [bin.start + (bin.end - bin.start) / 2, bin.count], label: { ...statusMarker(status), position: 'top' },
        })) }] : []),
    ],
  };
}
