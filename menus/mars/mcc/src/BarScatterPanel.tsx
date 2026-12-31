import { memo, useMemo } from 'react';
import { formatNumber } from '@ap/contracts';
import { AnalysisChart, type TimeScatterSpec, type TimelinePaint, type TimelineView } from '@ap/components';
import { useI18n, useMessages } from '@ap/kernel';
import { MCC_MESSAGES } from './messages';
import { BAR_SCATTER_LIMIT, type RangeBarRef, type RangeBarsResult } from './rangeBars';
import { rangeBarTime } from './rangeBarTime';
import type { MccSummary } from './summary';

export type BarScatterPanelProps = {
  readonly result: RangeBarsResult;
  readonly hasRange: boolean;
  readonly domain: readonly [number, number];
  readonly summary: MccSummary;
  readonly modules: ReadonlyMap<string, MccSummary['modules'][number]>;
  readonly paint: TimelinePaint;
  readonly view: TimelineView;
  readonly selectedBarId: string | null;
  readonly onSelectBar: (bar: RangeBarRef | null) => void;
};

export const BarScatterPanel = memo(function BarScatterPanel({
  result,
  hasRange,
  domain,
  summary,
  modules,
  paint,
  view,
  selectedBarId,
  onSelectBar,
}: BarScatterPanelProps) {
  const m = useMessages(MCC_MESSAGES);
  const { lang } = useI18n();

  const caption = useMemo(() => {
    const count = formatNumber(result.total, lang);
    const parts: string[] = [];
    if (hasRange) {
      const from = rangeBarTime(result.range[0], domain, 'seconds');
      const to = rangeBarTime(result.range[1], domain, 'seconds');
      parts.push(m(result.partial ? 'barPanelRangePartialCount' : 'barPanelRangeCount', { from, to, count }));
    } else {
      parts.push(m(result.partial ? 'barPanelWholePeriodPartial' : 'barPanelWholePeriod', { count }));
    }
    if (result.readingChunks > 0) parts.push(m('barPanelReadingShort'));
    if (result.failedChunks > 0) parts.push(m('barPanelFailedShort'));
    if (result.hasGap) parts.push(m('barPanelHasGap'));
    if (result.carriedIn > 0) {
      parts.push(m('scatterStartedBefore', { count: formatNumber(result.carriedIn, lang) }));
    }
    if (result.cutAtDomainEnd > 0) {
      parts.push(m('scatterCutAtEnd', { count: formatNumber(result.cutAtDomainEnd, lang) }));
    }
    return parts.join(' · ');
  }, [
    result.total, result.partial, result.range, result.readingChunks, result.failedChunks,
    result.hasGap, result.carriedIn, result.cutAtDomainEnd, hasRange, domain, m, lang,
  ]);

  const { points, groups, barById } = useMemo(() => {
    const used = new Set<number>();
    const modName = (id: string) => modules.get(id)?.name ?? id;
    const byId = new Map<string, RangeBarRef>();
    const pts = result.scatterBars.map(ref => {
      byId.set(ref.id, ref);
      const colors = paint.colorOf.get(ref.chunkKey);
      const colorIdx = colors?.[ref.index] ?? 0;
      used.add(colorIdx);
      const kind = summary.kinds[ref.kind];
      const mod = kind ? modName(kind.moduleId) : '';
      const motion = kind ? kind.motion : '';
      return {
        id: ref.id,
        x: ref.start,
        y: Math.max(0, ref.end - ref.start) / 1000,
        group: String(colorIdx),
        label: kind ? `${mod} · ${motion} · ${rangeBarTime(ref.start, domain, 'milliseconds')}` : ref.id,
      };
    });
    const grps = paint.palette.flatMap((entry, i) =>
      used.has(i) ? [{ id: String(i), label: entry.label, color: entry.colorToken, ...(entry.soft && { soft: true }) }] : [],
    );
    return { points: pts, groups: grps, barById: byId };
  }, [result.scatterBars, paint, summary.kinds, modules, domain]);

  const selectedInScatter = selectedBarId !== null && barById.has(selectedBarId) ? selectedBarId : null;

  const spec = useMemo<TimeScatterSpec>(() => ({
    kind: 'scatter',
    xType: 'time',
    density: 'quiet',
    timeView: view,
    xTitle: false,
    xLabel: m('barListColStart'),
    yLabel: m('barListColLength'),
    points,
    groups,
    selectedId: selectedInScatter,
    onSelectedChange: id => {
      if (id === null) {
        onSelectBar(null);
        return;
      }
      const ref = barById.get(id);
      if (ref) onSelectBar(ref);
    },
  }), [points, groups, barById, view, m, selectedInScatter, onSelectBar]);

  if (result.scatterOverLimit) {
    return (
      <div data-mcc-scatter-panel="" className="flex h-full min-h-0 flex-col items-center justify-center gap-1 p-4 text-center text-xs text-text-secondary">
        <p role="status">
          {m('scatterOverLimit', {
            count: formatNumber(result.scatterTotal, lang),
            limit: formatNumber(BAR_SCATTER_LIMIT, lang),
          })}
        </p>
        <p className="tabular-nums">{caption}</p>
      </div>
    );
  }

  if (result.scatterTotal === 0) {
    const statusText = result.readingChunks > 0
      ? m('barPanelReading')
      : result.failedChunks > 0
        ? m('barPanelFailed')
        : result.total > 0
          ? null
          : result.hasGap
            ? m('barPanelGapEmpty')
            : m('barPanelEmpty');
    return (
      <div data-mcc-scatter-panel="" className="flex h-full min-h-0 flex-col items-center justify-center gap-1 p-4 text-center text-xs text-text-secondary">
        {statusText !== null && <p role="status">{statusText}</p>}
        <p role={statusText === null ? 'status' : undefined} className="tabular-nums">{caption}</p>
      </div>
    );
  }

  return (
    <div data-mcc-scatter-panel="" className="flex h-full min-h-0 flex-col">
      <AnalysisChart
        chartId="mcc-range-scatter"
        title={<span className="sr-only">{m('scatterTitle')}</span>}
        size="fill"
        unit={m('secondsUnit')}
        trust={null}
        showSelectionSummary={false}
        legendCaption={<span role="status" title={caption} className="block truncate tabular-nums">{caption}</span>}
        spec={spec}
      />
    </div>
  );
});
