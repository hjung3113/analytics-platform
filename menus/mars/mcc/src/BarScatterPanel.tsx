import { memo, useMemo } from 'react';
import { formatDateTime, formatNumber } from '@ap/contracts';
import { AnalysisChart, type TimeScatterSpec, type TimelinePaint, type TimelineView } from '@ap/components';
import { useI18n, useMessages } from '@ap/kernel';
import { MCC_MESSAGES } from './messages';
import { BAR_SCATTER_LIMIT, type RangeBarRef, type RangeBarsResult } from './rangeBars';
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
  readonly onSelectBar: (bar: RangeBarRef) => void;
};

function formatClock(ms: number, onlyDay: boolean): string {
  const iso = new Date(Math.round(ms)).toISOString();
  return onlyDay ? iso.slice(11, 23) : iso.slice(5, 23).replace('T', ' ');
}

function formatEdge(ms: number, onlyDay: boolean): string {
  const iso = new Date(Math.round(ms)).toISOString();
  return onlyDay ? iso.slice(11, 19) : iso.slice(5, 19).replace('T', ' ');
}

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

  const onlyDay = useMemo(
    () => formatDateTime(new Date(domain[0])).slice(0, 10) === formatDateTime(new Date(domain[1] - 1)).slice(0, 10),
    [domain],
  );

  const caption = useMemo(() => {
    const count = formatNumber(result.total, lang);
    const parts: string[] = [];
    if (hasRange) {
      const from = formatEdge(result.range[0], onlyDay);
      const to = formatEdge(result.range[1], onlyDay);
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
    result.hasGap, result.carriedIn, result.cutAtDomainEnd, hasRange, onlyDay, m, lang,
  ]);

  const barById = useMemo(
    () => new Map(result.scatterBars.map(ref => [ref.id, ref] as const)),
    [result.scatterBars],
  );

  const selectedInScatter = selectedBarId !== null && barById.has(selectedBarId) ? selectedBarId : null;

  const spec = useMemo<TimeScatterSpec>(() => {
    const used = new Set<number>();
    const modName = (id: string) => modules.get(id)?.name ?? id;
    const points = result.scatterBars.map(ref => {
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
        label: kind ? `${mod} · ${motion} · ${formatClock(ref.start, onlyDay)}` : ref.id,
      };
    });
    const groups = paint.palette.flatMap((entry, i) =>
      used.has(i) ? [{ id: String(i), label: entry.label, color: entry.colorToken, ...(entry.soft && { soft: true }) }] : [],
    );
    return {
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
        if (id === null) return;
        const ref = barById.get(id);
        if (ref) onSelectBar(ref);
      },
    };
  }, [result.scatterBars, paint, summary.kinds, modules, onlyDay, view, m, selectedInScatter, barById, onSelectBar]);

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
    const emptyText = result.readingChunks > 0
        ? m('barPanelReading')
        : result.failedChunks > 0
          ? m('barPanelFailed')
          : result.total > 0
            ? caption
            : result.hasGap
              ? m('barPanelGapEmpty')
              : m('barPanelEmpty');
    return (
      <div data-mcc-scatter-panel="" className="flex h-full min-h-0 flex-col items-center justify-center gap-1 p-4 text-center text-xs text-text-secondary">
        <p role="status">{emptyText}</p>
        {result.total === 0 && <p className="tabular-nums">{caption}</p>}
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
