import { formatNumber, type Text } from '@ap/contracts';
import {
  AnalysisChart, AnalysisChartFrame, LegendTree, PageFilterBar, PanelWorkspace, column,
  heatmapMinCanvasHeight, preset, rowPitchChartHeight, split, tabs, workspace,
  type AnalysisChartHorizontalOptions, type ChartPoint, type ChartSeries, type HeatmapCell, type LegendTreeNode,
  type WorkspaceRole, type WorkspaceTree,
} from '@ap/components';
import { useI18n, useMessages, usePlatform } from '@ap/kernel';
import { StatusBadge } from '@ap/ui';
import { RCC_MESSAGES as M } from '../messages';
import { layerLabel, usageLabel, type ComparisonUnit } from '../prototype/comparisonUnits';
import {
  STRUCTURE_TYPES, STRUCTURES, comparisonFor, layerTimes, stepValue, totalTimes,
  type Cohort, type EQUIPMENT, type Step, type Structure,
} from '../prototype/timeCompareFixture';
import { StepEvidence } from './StepEvidence';

const BAR_ROW_PITCH = 24;
const BAR_PANEL_HEIGHT = 400;
// Panel chrome around the row-pitch plot (title, toolbar, legend, hint); the plot's own height is the SDK's `rowPitchChartHeight`.
const BAR_PANEL_CHROME = 80;
const MATRIX_ROW_PITCH = 17;
const MATRIX_PANEL_HEIGHT = 440;
// Panel chrome around the heatmap plot (title, toolbar, legend, selection line); the plot's own least height is the SDK's `heatmapMinCanvasHeight`.
const MATRIX_PANEL_CHROME = 96;
const MATRIX_COLOR_LIMIT = 1.6;
const TREE_SHARE = 18;
const COLORS = ['chart-series-1', 'chart-series-2', 'chart-series-3', 'chart-series-4'] as const;
function seriesColor(index: number) {
  const color = COLORS[index % COLORS.length];
  if (color === undefined) throw new Error(`Missing RCC series color at index ${index}`);
  return color;
}
const treeVisibility = new Set<string>();
const keepTreeVisibility = () => {};
const STEP_CHARTS = split([38, tabs('steps')], [62, tabs('matrix')]);
const compareLayout = <K extends string>(chart: WorkspaceTree<K>, previous?: K) => {
  const top = split<K | 'tree'>([TREE_SHARE, tabs('tree')], [100 - TREE_SHARE, chart]);
  return preset('comparison', M.title, previous ? column<K | 'tree'>([55, top], [45, tabs(previous)]) : top);
};

type Props = {
  units: ComparisonUnit[];
  unit: ComparisonUnit;
  usage: Cohort | undefined;
  step: Step | undefined;
  targets: readonly typeof EQUIPMENT[number][];
  days: readonly string[];
  structure: Structure;
  counts: Record<Structure, number>;
  baseline: string | null;
  equipment: string | null;
  depth: number;
  resetDrill: Record<string, null>;
  targetCount: number;
};

export function RccDrillPanels({ units, unit, usage, step, targets, days, structure, counts, baseline, equipment, depth, resetDrill, targetCount }: Props) {
  const m = useMessages(M);
  const { lang } = useI18n();
  const { setPage } = usePlatform();
  const held = targets.filter(item => item.structure !== structure);
  const eligible = targets.filter(item => item.structure === structure);
  const focus = eligible.find(item => item.id === equipment)?.id ?? null;
  const unitText = m('seconds');
  const baselineLabel = baseline ?? m('median');
  const numberText = (value: number) => formatNumber(value, lang, { maximumFractionDigits: 2 });
  // PPID and the Layer number in cohort labels (PPID-204 · L2) are read beside these charts (#3764 UX-06).
  const cohortTerms = <><p>{m('abbrPpid')}</p><p>{m('abbrLayer')}</p></>;
  // The title's L1 is the Process level, not the Layer number; the total counts every Layer of the cohort (#3764 UX-06 C2).
  // The first chart also says what RCC is: the page head draws no description (#4694).
  const totalTerms = <><p>{m('abbrRcc')}</p><p>{m('abbrL1Total')}</p>{cohortTerms}</>;
  const metric = days.length === 1 ? m('dailyMetric') : `${m('dailyMetric')} · ${m('periodMetric', { count: days.length })}`;
  const drillTo = (patch: Record<string, string | null>) => setPage(patch, { focus: 'drill' });

  // Tall enough that the last row and the value axis are in view; more rows than fit still scroll inside the plot.
  const barPanelHeight = Math.max(BAR_PANEL_HEIGHT, BAR_PANEL_CHROME + rowPitchChartHeight(targets.length, BAR_ROW_PITCH));
  const commonBars = {
    unit: unitText, xType: 'category', orientation: 'horizontal', canApplyRange: false, summary: 'quiet',
    size: 'fill', valueFormat: numberText,
    horizontal: { rowPitch: BAR_ROW_PITCH, rowLabelWidth: 'auto', activeCategory: equipment },
  } as const;

  const totalRole = (id: string, title: Text, usages: readonly Cohort[], previous = false): WorkspaceRole => ({
    title, height: barPanelHeight,
    render: () => {
      const { rows, baseline: numericBaseline } = totalTimes(days, usages, structure, baseline, targets);
      const bars: ChartSeries[] = [
        { id: 'l1-total', name: m('comparable'), color: COLORS[0], points: rows.map(item => [item.id, item.held ? null : item.total]) },
        { id: 'l1-held', name: m('held'), color: 'chart-remainder', points: rows.filter(item => item.held).map(item => [item.id, item.total]) },
      ];
      return <AnalysisChartFrame {...commonBars} chartId={`rcc-${id}`} title={m('l1')} series={bars} description={totalTerms}
        legendPlacement="top" referenceMarks={numericBaseline === null ? undefined : [{ type: 'line', axis: 'x', value: numericBaseline, label: '' }]}
        toolbarStart={numericBaseline === null ? undefined : <span className="t-caption text-text-secondary">{baselineLabel} · {numberText(numericBaseline)} {unitText}</span>}
        pointActivation={previous ? undefined : { on: 'dblclick', onActivate: point => drillTo({ unit: unit.id, equipment: point.x }) }}
        isPointSelectable={point => previous || point.seriesId === 'l1-total'} />;
    },
  });

  const layerRole = (previous = false): WorkspaceRole => ({
    title: previous ? previousTitle(M.layerTimes) : M.layerTimes, height: barPanelHeight,
    render: () => {
      const layers = layerTimes(days, unit.usages, targets);
      const series: ChartSeries[] = layers.map((layer, i) => ({
        id: layer.id, name: `${layerLabel(layer)} · ${layer.recipe}`, color: seriesColor(i),
        points: layer.points.map(([id, value]) => [id, held.some(item => item.id === id) ? null : value]),
      }));
      // One layer has nothing to start-align: the SDK draws a plain bar, so the row total is its value label (chart.md §value labels).
      const lanes = series.length > 1;
      const valueLabels: AnalysisChartHorizontalOptions['valueLabels'] = lanes ? 'segment' : 'total';
      const rowGroups = {
        header: m('structure'),
        byCategory: new Map(targets.map(item => [item.id, { group: item.structure === structure ? structure : `${item.structure} · ${m('held')}` }])),
      };
      return <AnalysisChartFrame {...commonBars} chartId="rcc-layers" title={m('layerTimes')} series={series} description={cohortTerms}
        emphasisFocus="none" legendPlacement="top" stacked horizontal={{ ...commonBars.horizontal, startAlign: lanes, rowGroups, emptyCategoryLabel: m('held'), valueLabels }}
        reaggregation="sum"
        toolbarStart={lanes ? <span className="t-caption text-text-secondary">{m('startAlign')}</span> : undefined}
        pointActivation={previous ? undefined : { on: 'dblclick', onActivate: point => drillTo({ layer: point.seriesId, equipment: point.x }) }}
        isPointSelectable={point => point.value !== null} />;
    },
  });

  let treeSpec: { key: string; title: Text; nodes: LegendTreeNode[] } = {
    key: 'unit', title: M.cohort, nodes: units.map(item => ({ id: item.id, label: item.label, drillOnly: true })),
  };
  let evidence;
  let stepRoles: { steps: WorkspaceRole; matrix: WorkspaceRole } | undefined;
  if (depth > 0) {
    treeSpec = { key: 'layer', title: M.layer, nodes: unit.usages.map(item => ({
      id: item.id, label: `${layerLabel(item)} · ${item.recipe}`, drillOnly: true,
    })) };
  }

  if (usage) {
    const comparison = comparisonFor(days, structure, baseline, usage, targets);
    const stepRows = STRUCTURES[structure].map(item => ({ ...item, label: m('stepLabel', { no: item.no, seq: item.seq }) }));
    const columns = comparison.equipment.map(item => ({ ...item, label: item.id.slice('EQ'.length) }));
    const series: ChartSeries[] = stepRows.map((item, i) => ({
      id: item.id, name: item.label, color: seriesColor(i),
      points: comparison.equipment.map(equipmentRow => [equipmentRow.id, equipmentRow.steps[item.id] ?? null]),
    }));
    const cells: HeatmapCell[] = stepRows.flatMap(item => columns.map(col => ({
      x: col.label, y: item.label, value: col.held ? null : stepValue(col.steps, item.id) - stepValue(comparison.stepBaseline, item.id),
    })));
    const selectedRow = stepRows.find(item => item.id === step?.id);
    const selectedColumn = columns.find(item => item.id === focus);
    const selectedCell = selectedRow && selectedColumn ? {
      x: selectedColumn.label, y: selectedRow.label, label: `${selectedRow.label} · ${selectedColumn.id}`,
    } : null;
    const categoryValueMarks = {
      label: m('actualL1'),
      // Held rows have no Step bars, so they get no actual-L1 mark either.
      byCategory: new Map(comparison.equipment.map(item => [item.id, item.held ? null : item.total])),
    };
    const toStep = (point: ChartPoint) => drillTo({ step: point.seriesId, equipment: point.x });
    // Every Step row and the heatmap x-axis in view (#2755). A shorter stored stack row rises once for a new or increased preference (#2786).
    const matrixPanelHeight = Math.max(MATRIX_PANEL_HEIGHT, MATRIX_PANEL_CHROME + heatmapMinCanvasHeight(stepRows.length, MATRIX_ROW_PITCH));
    stepRoles = {
      steps: {
        title: step ? previousTitle(M.stepTimes) : M.stepTimes, height: MATRIX_PANEL_HEIGHT,
        render: () => <AnalysisChartFrame {...commonBars} chartId="rcc-steps" title={m('stepTimes')} series={series} stacked
          legend={false} visibleSeriesIds={series.map(item => item.id)} emphasisFocus="none"
          horizontal={{ ...commonBars.horizontal, categoryValueMarks, emptyCategoryLabel: m('held') }}
          toolbarStart={<span className="t-caption text-text-secondary"><span aria-hidden>◆ </span>{categoryValueMarks.label}</span>}
          pointActivation={{ on: 'dblclick', onActivate: toStep }} isPointSelectable={point => point.value !== null} />,
      },
      matrix: {
        title: M.matrix, height: matrixPanelHeight,
        render: () => <AnalysisChart chartId="rcc-step-matrix" title={m('matrix')} size="fill" unit={unitText} legendPlacement="top"
          legendCaption={m('delta')} spec={{
            kind: 'heatmap', minRowHeight: MATRIX_ROW_PITCH, valueFormat: value => `${value > 0 ? '+' : ''}${numberText(value)}`,
            // The heatmap y-axis starts at the bottom. Keep cells in reading order for the table.
            xLabels: columns.map(item => item.label), yLabels: stepRows.map(item => item.label).reverse(), cells,
            nullLabel: m('held'), selectedCell,
            scale: { type: 'diverging', pivot: 0, pivotLabel: m('sameAsBaseline'), domain: [-MATRIX_COLOR_LIMIT, MATRIX_COLOR_LIMIT] },
            cellActivation: { on: 'click', onActivate: (x, y) => {
              const target = columns.find(item => item.label === x);
              const selectedStep = stepRows.find(item => item.label === y);
              if (target && selectedStep && !target.held) drillTo({ step: selectedStep.id, equipment: target.id });
            } },
          }} />,
      },
    };
    treeSpec = { key: 'step', title: M.step, nodes: stepRows.map(item => ({ id: item.id, label: item.label, drillOnly: true })) };
    if (step) {
      evidence = <StepEvidence cohort={usage} {...{ days, structure, step, baseline, baselineLabel, targets }}
        equipment={focus} baselineValue={stepValue(comparison.stepBaseline, step.id)} onClearFocus={() => setPage({ equipment: null })} />;
    }
  }

  const structureText = (type: Structure) => m('structureOption', { type, count: counts[type] });
  const tree: WorkspaceRole = {
    title: treeSpec.title,
    render: () => <div className="h-full min-h-0 overflow-auto">
      <LegendTree key={treeSpec.key} label={treeSpec.title[lang]} nodes={treeSpec.nodes}
        currentId={treeSpec.key === 'step' ? step?.id : undefined}
        visible={treeVisibility} onVisibleChange={keepTreeVisibility} drillOnName onDrill={id => drillTo({ [treeSpec.key]: id, equipment: focus })} />
    </div>,
  };
  const common = { key: `rcc-comparison-side-${depth}`, label: M.title, mode: 'stack' as const, compact: { below: 0 } };
  let panelProps;
  if (stepRoles && step) {
    panelProps = workspace({ ...common, primary: 'steps', roles: { ...stepRoles, tree }, layout: compareLayout(STEP_CHARTS) });
  } else if (stepRoles) {
    panelProps = workspace({ ...common, primary: 'steps', roles: { ...stepRoles, layers: layerRole(true), tree }, layout: compareLayout(STEP_CHARTS, 'layers') });
  } else if (depth > 0) {
    panelProps = workspace({ ...common, primary: 'layers', roles: { layers: layerRole(), totals: totalRole('totals', previousTitle(M.l1), unit.usages, true), tree }, layout: compareLayout(tabs('layers'), 'totals') });
  } else {
    panelProps = workspace({ ...common, primary: 'totals', roles: { totals: totalRole('totals', M.l1, unit.usages), tree }, layout: compareLayout(tabs('totals')) });
  }
  return <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-2">
    <PageFilterBar label={m('cohort')} collapsible defaultCollapsed preferenceKey="rcc-comparison-options" summaryItems={[
      { key: 'structure', label: m('structure'), value: structureText(structure) },
      { key: 'baseline', label: m('baseline'), value: baselineLabel },
    ]} fields={[
      { kind: 'select', key: 'structure', testId: 'rcc-structure', label: m('structure'), value: structure,
        options: STRUCTURE_TYPES.filter(type => counts[type] > 0).map(type => ({ value: type, label: structureText(type) })),
        onValueChange: value => setPage({ ...resetDrill, structure: value, baseline: null }) },
      { kind: 'select', key: 'baseline', testId: 'rcc-baseline', label: m('baseline'), value: baseline ?? '', emptyOptionLabel: m('median'),
        options: eligible.map(item => ({ value: item.id, label: item.id })), onValueChange: value => setPage({ baseline: value || null }) },
    ]} />
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
      <StatusBadge tone="neutral">{m('synthetic')}</StatusBadge>
      <strong className="t-caption font-medium text-text-primary">{usage ? usageLabel(usage) : unit.label}</strong>
      <span className="t-caption text-text-secondary">{metric}</span>
      {targetCount > targets.length && <span className="t-caption text-text-secondary">{m('targetPartial', { shown: targets.length, total: targetCount })}</span>}
      {held.length > 0 && <span data-testid="rcc-held" className="inline-flex items-center gap-1.5 t-caption text-text-secondary">
        <StatusBadge tone="neutral">{m('held')}</StatusBadge> {held.map(item => item.id).join(', ')}
      </span>}
    </div>
    {evidence}
    <div className="min-h-0 flex-1"><PanelWorkspace key={depth} {...panelProps} /></div>
  </div>;
}

function previousTitle(title: Text) {
  return { ko: `${M.previous.ko} · ${title.ko}`, en: `${M.previous.en} · ${title.en}` };
}
