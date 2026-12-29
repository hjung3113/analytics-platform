import { FoldVertical, MoveHorizontal, Rows4, Undo2, UnfoldVertical, ZoomIn, ZoomOut, type LucideIcon } from 'lucide-react';
import { Button, FocusTooltip, InfoTip } from '@ap/ui';
import { useMessages } from '@ap/kernel';
import { ChartTableToggle } from '../ChartInteractionToolbar';
import { chartToolVariant } from '../chartChrome';
import { CHART_MESSAGES } from '../messages';
import { chartActionById, type ChartActionId } from '../input/chartActions';
import { bindingLabel, VIEW_UNDO_BINDING } from '../input/chartBinding';
import type { ChartKeymap } from '../input/chartKeymap';
import { overviewKeyLabels } from './timelineKeys';

type ToolAction = 'time.zoomIn' | 'time.zoomOut' | 'view.all' | 'rows.taller' | 'rows.shorter' | 'undo';
type Language = 'ko' | 'en';

export function TimelineHelp({ keymap, lang, descriptionId, overview }: { keymap: ChartKeymap; lang: Language; descriptionId: string; overview: boolean }) {
  const m = useMessages(CHART_MESSAGES);
  const line = (...ids: ChartActionId[]) => ids.flatMap(id => {
    const binding = keymap.bindings.get(id);
    return binding ? [`${bindingLabel(binding, lang)}: ${chartActionById(id).label[lang]}`] : [];
  }).join(' · ');
  const zoom = keymap.bindings.get('time.zoomIn') === 'Plus' && keymap.bindings.get('time.zoomOut') === 'Minus'
    ? `+ −: ${chartActionById('time.zoomIn').label[lang]}, ${chartActionById('time.zoomOut').label[lang]}`
    : line('time.zoomIn', 'time.zoomOut');
  const groups = [
    { heading: m('timelineHelpMouse'), lines: [
      line('time.zoom'), line('rows.zoom'), line('both.zoom'), line('time.pan'), line('range.pick', 'view.drag'),
      m('timelineHelpTimeAxis'), m('timelineHelpRowNames'), m('timelineHelpDoubleClick'),
      overview ? m('timelineOverviewMouse', { strip: m('timelineOverview') }) : '',
    ] },
    { heading: m('timelineHelpKeyboard'), lines: [
      zoom, line('rows.taller', 'rows.shorter'),
      [`${bindingLabel(VIEW_UNDO_BINDING, lang)}: ${m('timelineUndo')}`, line('view.all')].filter(Boolean).join(' · '),
      m('timelineHelpNavigate'), m('timelineHelpEnter'), m('timelineHelpRange'), m('timelineHelpEscape'),
      overview ? m('timelineOverviewKeys', { ...overviewKeyLabels(lang), strip: m('timelineOverview') }) : '',
    ] },
  ];
  return <InfoTip label={m('laneHowToInteract')} descriptionId={descriptionId}>
    <div className="max-h-[calc(var(--radix-tooltip-content-available-height,100dvh)-1rem)] space-y-2 overflow-auto">
      {groups.map(({ heading, lines }) => <div key={heading}>
        <p className="font-semibold">{heading}</p>
        {lines.filter(Boolean).map(text => <p key={text}>{text}</p>)}
      </div>)}
    </div>
  </InfoTip>;
}

const ICONS: Record<ToolAction, LucideIcon> = {
  'time.zoomIn': ZoomIn, 'time.zoomOut': ZoomOut, 'view.all': MoveHorizontal,
  'rows.taller': UnfoldVertical, 'rows.shorter': FoldVertical, undo: Undo2,
};

export function TimelineTools({ keymap, lang, actions, allRows, toggleAllRows, canGoBack, table, toggleTable }: {
  keymap: ChartKeymap;
  lang: Language;
  actions: Record<ToolAction, () => void>;
  allRows: boolean;
  toggleAllRows: () => void;
  canGoBack: boolean;
  table: boolean;
  toggleTable?: () => void;
}) {
  const m = useMessages(CHART_MESSAGES);
  const tool = (id: ToolAction) => {
    const label = id === 'undo' ? m('timelineUndo') : chartActionById(id).label[lang];
    const binding = id === 'undo' ? VIEW_UNDO_BINDING : keymap.bindings.get(id);
    const text = binding ? `${label} (${bindingLabel(binding, lang)})` : label;
    const disabled = id === 'undo' && !canGoBack, Icon = ICONS[id];
    return <FocusTooltip label={disabled ? `${text} · ${m('timelineNoUndo')}` : text}>
      {/* eslint-disable-next-line shadcn/no-restyle -- keep the ghost variant's resting fill while the button remains a pointer target for undoing an open run */}
      <Button type="button" size="icon-xs" variant={chartToolVariant(true, false)} className="aria-disabled:opacity-50 aria-disabled:hover:bg-transparent"
        aria-label={label} aria-disabled={id === 'undo' ? disabled : undefined} onClick={actions[id]}>
        <Icon className="size-3.5" aria-hidden />
      </Button>
    </FocusTooltip>;
  };
  const separator = <span className="mx-1 h-4 border-l border-border-subtle" aria-hidden="true" />;
  return <>
    {tool('time.zoomIn')}{tool('time.zoomOut')}{tool('view.all')}
    {separator}
    {tool('rows.taller')}{tool('rows.shorter')}
    <FocusTooltip label={m('timelineAllRows')}>
      <Button type="button" size="icon-xs" variant={chartToolVariant(true, allRows)} aria-label={m('timelineAllRows')} aria-pressed={allRows} onClick={toggleAllRows}>
        <Rows4 className="size-3.5" aria-hidden />
      </Button>
    </FocusTooltip>
    {separator}
    {tool('undo')}
    {toggleTable && <>{separator}<ChartTableToggle compact shown={table} toggle={toggleTable} /></>}
  </>;
}
