import { formatText, type Lang } from '@ap/kernel';
import { COMPONENTS_MESSAGES } from '../messages';
import type { HistogramBin, HistogramSpec } from './AnalysisChart';
import { chartDiagnostic, type ChartRow } from './chartRows';
import { histogramBinKey, writtenOnce, type KindProjection } from './analysisChartShared';
import { boundaryPrecision, shareNumber, sharePrecision, sharesRound, shareText, valueText, valueWriter, WHOLE } from './chartNumbers';
import { buildHistogramOption } from './histogramOption';
import { centredUnitAxis, valueWithUnit, withUnit } from './chartUnit';
import { distinctStatuses, statusGlyph, statusText } from './chartStatus';

import { itemAt } from '../itemAt';
/** Allocation limit, including explicit counts. Width requests exceeding it are rejected, never widened. */
const MAX_BINS = 512;
const COUNT_TOLERANCE = 1e-9;
/** Division can put an exact decimal boundary a few ULPs below/above its integer bin index. */
const BOUNDARY_ULPS = 4;
const snapInteger = (value: number) => Math.abs(value - Math.round(value)) <= Number.EPSILON * Math.max(1, Math.abs(value)) * BOUNDARY_ULPS ? Math.round(value) : value;
/** Edge cleanup may move an edge by at most this share of the bin width, so it removes float noise but never reshapes bins. */
const EDGE_TOLERANCE = 1e-9;
/** Interior edges drop accumulated float noise (0.1 * 3 → 0.3) only when that moves them by a negligible share of the bin
 * width; otherwise the raw edge stays. Membership is then decided only against these emitted edges. */
const edge = (value: number, step: number) => {
  const rounded = Number(value.toPrecision(15));
  return Math.abs(rounded - value) <= step * EDGE_TOLERANCE ? rounded : value;
};
const invalid = (message: string): HistogramBin[] => { chartDiagnostic(`histogram: ${message}`); return []; };

export function histogramBins(spec: HistogramSpec): HistogramBin[] {
  const { bins: suppliedBins, values: suppliedValues } = spec;
  if (suppliedBins !== undefined) {
    if (suppliedValues !== undefined) return invalid('provide exactly one of bins or values');
    if (spec.binning !== undefined) return invalid('binning only applies to values');
    let previousEnd = -Infinity;
    return suppliedBins.flatMap(bin => {
      const count = Math.round(bin.count);
      if (![bin.start, bin.end, bin.count].every(Number.isFinite) || bin.start >= bin.end || bin.start < previousEnd
        || bin.count < 0 || !Number.isSafeInteger(count) || Math.abs(bin.count - count) > COUNT_TOLERANCE) {
        chartDiagnostic('histogram: invalid or overlapping/out-of-order bin dropped'); return [];
      }
      previousEnd = bin.end;
      return [{ ...bin, count }];
    });
  }
  if (suppliedValues === undefined) return invalid('provide exactly one of bins or values');
  const { width, count, domain } = spec.binning ?? {};
  if (width !== undefined && count !== undefined) return invalid('provide width or count, not both');
  if (width !== undefined && (!Number.isFinite(width) || width <= 0)) return invalid('width must be finite and positive');
  if (count !== undefined && (!Number.isSafeInteger(count) || count <= 0)) return invalid('count must be a positive safe integer');
  if (domain && (!domain.every(Number.isFinite) || domain[0] >= domain[1])) return invalid('domain must be finite and increasing');
  const values = suppliedValues.filter(value => Number.isFinite(value) && (!domain || (value >= domain[0] && value <= domain[1])));
  if (values.length !== suppliedValues.length) chartDiagnostic('histogram: non-finite or out-of-domain values dropped');
  if (!values.length) return [];
  let min = domain?.[0] ?? Infinity; let max = domain?.[1] ?? -Infinity;
  if (!domain) for (const value of values) { min = Math.min(min, value); max = Math.max(max, value); }
  const single = min === max;
  if (single) {
    const span = width ?? Math.max(1, Math.abs(min) * Number.EPSILON * 2);
    min -= span / 2; max += span / 2;
  }
  const span = max - min;
  if (!Number.isFinite(span) || span <= 0) return invalid('domain span is not representable');
  const defaultCount = single ? 1 : Math.ceil(Math.log2(values.length) + 1);
  let requested = count ?? defaultCount;
  if (width !== undefined) requested = single ? 1 : Math.ceil(snapInteger(span / width));
  if (width !== undefined && requested > MAX_BINS) return invalid('width requires more than 512 bins');
  const size = Math.max(1, Math.min(MAX_BINS, requested));
  if (count !== undefined && count > MAX_BINS) chartDiagnostic('histogram: count clamped to 512');
  const step = width ?? span / size;
  const edges = Array.from({ length: size + 1 }, (_, i) => i === 0 ? min : edge(min + i * step, step));
  // Count mode and the centred single-value bin end exactly at max; width mode adds one bin when float rounding left max
  // outside the last edge.
  if (width === undefined || single) edges[size] = max;
  else if (itemAt(edges, size) < max) {
    if (size + 1 > MAX_BINS) return invalid('width requires more than 512 bins');
    edges.push(edge(min + (size + 1) * step, step));
  }
  const bins = edges.slice(1).map((end, i) => ({ start: itemAt(edges, i), end, count: 0 }));
  if (bins.some(bin => !Number.isFinite(bin.end) || bin.start >= bin.end)) return invalid('bin boundaries are not representable');
  const last = bins.length - 1;
  for (const value of values) {
    // Arithmetic estimate, then corrected so every counted value lies in its advertised [start, end) (last bin closed).
    let i = Math.max(0, Math.min(last, Math.floor(snapInteger((value - min) / step))));
    while (i > 0 && value < itemAt(bins, i).start) i--;
    while (i < last && value >= itemAt(bins, i).end) i++;
    itemAt(bins, i).count++;
  }
  return bins;
}

/** The same validated bins and once-evaluated consumer statuses feed every output. */
export function histogramData(spec: HistogramSpec, lang: Lang): KindProjection {
  const bins = histogramBins(spec);
  const total = bins.reduce((sum, bin) => sum + bin.count, 0);
  const shares = bins.map(bin => total ? bin.count / total * 100 : 0);
  const precision = sharePrecision(shares);
  const edgeText = valueWriter(spec.valueFormat, boundaryPrecision(bins.flatMap(bin => [bin.start, bin.end])), lang);
  const countText = (value: number) => valueText(value, WHOLE, lang);
  const rows = bins.map((bin, i) => ({ key: histogramBinKey(bin),
    // Written where a selection or a tooltip names the bin; the plot itself does not.
    get label() { return `${edgeText(bin.start)}–${edgeText(bin.end)}`; }, value: bin.count, share: itemAt(shares, i),
    status: spec.binStatus?.(bin), color: 'chart-series-1' } satisfies ChartRow));
  const statuses = distinctStatuses(rows.map(row => row.status));
  const hasStatuses = statuses.length > 0;
  const text = (key: keyof typeof COMPONENTS_MESSAGES) => formatText(COMPONENTS_MESSAGES[key], lang);
  const count = text('chartHistogramCount');
  const headers = [withUnit(text('chartHistogramStart'), spec.xUnit), withUnit(text('chartHistogramEnd'), spec.xUnit), count, withUnit(text('chartHistogramShare'), '%')];
  const tableValues = writtenOnce(() => bins.map((bin, i) => {
    const { share, status } = itemAt(rows, i);
    return [edgeText(bin.start), edgeText(bin.end), countText(bin.count), shareNumber(share, precision, lang), ...(hasStatuses ? [statusText(status)] : [])];
  }));
  return {
    rows, total, empty: !bins.length, tableRounds: sharesRound(shares, precision),
    summary: formatText(COMPONENTS_MESSAGES.chartHistogramSummary, lang, { bins: bins.length, total: countText(total), xLabel: withUnit(spec.xLabel, spec.xUnit) }),
    headers: [...headers, ...(hasStatuses ? [text('chartHeaderStatus')] : [])],
    get tableValues() { return tableValues(); },
    wrapColumns: hasStatuses ? [headers.length] : undefined,
    csvHeaders: [...headers, ...(hasStatuses ? [text('chartHeaderStatus'), text('chartHeaderReason')] : [])],
    csvValues: bins.map((bin, i) => {
      const { share, status } = itemAt(rows, i);
      const statusLabel = status ? `${statusGlyph(status)} ${status.label}` : '';
      return [bin.start, bin.end, bin.count, share, ...(hasStatuses ? [statusLabel, status?.reason ?? ''] : [])];
    }),
    legend: [{ label: count, color: 'chart-series-1', symbol: 'rect' }, ...statuses.map(status => ({ label: status.label, color: 'chart-series-1' as const, symbol: 'rect', status }))],
    seriesKeys: [spec.selectedBin === undefined ? [] : rows.map(row => row.key), []],
    unitAxes: () => [centredUnitAxis(spec.xLabel, spec.xUnit)],
    option: (active, _split, [xName] = []) => buildHistogramOption({ spec, bins, rows, countLabel: count, xName, selectedKey: active[0], tooltipLines: index => {
      const row = rows[index];
      return row && [valueWithUnit(row.label, spec.xUnit), `${count}: ${countText(row.value)}`, shareText(row.share, precision, lang), row.status ? statusText(row.status) : undefined];
    } }),
  };
}
